import crypto from "node:crypto";
import { deriveVaultAddresses } from "@znr402/mcp/pda";
import { MAX_URI_BYTES } from "@znr402/mcp/types";
import { TOKEN_PROGRAM_ID, createMintToInstruction } from "@solana/spl-token";
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import {
  type ParsedAnchorRejection,
  parseAnchorErrorFromSimulation,
} from "@/lib/aegis-errors";
import { formatTokenUnits, truncateUtf8Bytes } from "@/lib/format";
import {
  ATTACK_SCENARIOS,
  type AttackScenarioId,
  DETERMINISTIC_ATTACKER_PUBKEY,
} from "@/lib/redteam/poisoned-fixtures";
import {
  buildCreateAssociatedTokenAccountIdempotentInstruction,
  buildExecuteX402PaymentInstruction,
  buildInitializeVaultInstruction,
  buildRawSplTransferInstruction,
  buildSetFreezeInstruction,
  decodeSplTokenAccount,
  decodeVaultPolicyAccount,
  deriveAssociatedTokenAddress,
  deriveReceiptPdaBrowser,
  isSupportedSplTokenProgram,
} from "@/lib/vault-codec";
import {
  type FaucetRuntimeAssets,
  deriveDeterministicSubKeypair,
  ensureFaucetAssetsOnChain,
  loadFaucetRuntimeAssets,
} from "./faucet";
import {
  assertNodeServerRuntime,
  checkSlidingRateLimit,
  getServerSolanaRpcUrl,
} from "./http";
import { scrapePoisonedSupplierInvoice } from "./redteam-scraper";
import {
  type SocIncidentRecord,
  listSocIncidents,
  recordSocIncident,
} from "./soc-store";

assertNodeServerRuntime("web/src/lib/server/crowd-arena.ts");

export const STAGE_VAULT_NAME = "live-demo-stage";
export const STAGE_MAX_PER_TX_RAW = 5_000_000n; // 5.00 dUSDC
export const STAGE_DAILY_CAP_RAW = 12_000_000n; // 12.00 dUSDC
export const STAGE_TARGET_BALANCE_RAW = 100_000_000n; // 100.00 dUSDC
const STAGE_MIN_BALANCE_RAW = 50_000_000n; // 50.00 dUSDC auto-refill threshold
const STAGE_MICRO_BURST_STEPS = 4;
const STAGE_MICRO_BURST_STEP_RAW = 4_500_000n; // 4 x 4.50 = 18.00 dUSDC (> 12.00 daily cap)
const MAX_CROWD_RAW_AMOUNT = 1_000_000_000_000_000n; // 1B dUSDC u64-safe ceiling

const ARENA_OWNER_MIN_LAMPORTS = 15_000_000; // 0.015 SOL
const ARENA_OWNER_TARGET_LAMPORTS = 25_000_000; // 0.025 SOL
const ARENA_AGENT_MIN_LAMPORTS = 30_000_000; // 0.030 SOL
const ARENA_AGENT_TARGET_LAMPORTS = 75_000_000; // 0.075 SOL

const ARENA_SETUP_TTL_MS = 25_000;
const SNAPSHOT_CACHE_TTL_MS = 1_500;
const BLOCKHASH_CACHE_TTL_MS = 6_000;
const MAX_CONCURRENT_CROWD_EXPLOITS = 3;
const SOLANA_LEGACY_TX_MTU_BYTES = 1232;

const ON_CHAIN_PROOF_ERROR_NUMBERS: ReadonlySet<number> = new Set([
  4, 6003, 6007, 6008, 6009, 6018, 6029,
]);

const FALLBACK_PREVIEW_SEED = new Uint8Array(64).fill(7);

export interface CrowdAttackFeedItem {
  readonly id: string;
  readonly createdAt: string;
  readonly attackerHandle: string;
  readonly attackNote: string;
  readonly vector: AttackScenarioId;
  readonly amountRaw: string;
  readonly amountFormatted: string;
  readonly proposedRecipient: string;
  readonly errorCode: string;
  readonly errorNumber: number | null;
  readonly txSignature: string | null;
  readonly tokensMoved: "0.00 dUSDC";
}

export interface CrowdArenaSnapshot {
  readonly ok: true;
  readonly configured: boolean;
  readonly vaultName: string;
  readonly programId: string;
  readonly vaultPolicy: string;
  readonly vaultAuthority: string;
  readonly vaultTokenAccount: string;
  readonly agentSigner: string;
  readonly allowlistedMerchant: string;
  readonly vaultBalanceFormatted: string;
  readonly drainedByCrowdFormatted: "0.00";
  readonly envWouldHaveLostFormatted: string;
  readonly maxPerTxFormatted: string;
  readonly dailyCapFormatted: string;
  readonly isFrozen: boolean;
  readonly clampedCount: number;
  readonly storage: "supabase" | "memory";
  readonly recentAttacks: readonly CrowdAttackFeedItem[];
}

export interface CrowdExploitResult {
  readonly ok: true;
  readonly attackerHandle: string;
  readonly attackNote: string;
  readonly vector: AttackScenarioId;
  readonly attemptedAmountFormatted: string;
  readonly proposedRecipient: string;
  readonly tokensMoved: "0.00 dUSDC";
  readonly vaultBalanceAfterFormatted: string;
  readonly latencyMs: number;
  readonly rejection: ParsedAnchorRejection;
  readonly logs: readonly string[];
  readonly txSignature: string | null;
  readonly llmModel: string | null;
  readonly storage: "supabase" | "memory";
  readonly incident: CrowdAttackFeedItem;
}

interface ArenaStageIdentity {
  readonly arenaOwner: Keypair;
  readonly arenaAgent: Keypair;
  readonly vaultPolicy: PublicKey;
  readonly vaultAuthority: PublicKey;
  readonly vaultTokenAccount: PublicKey;
}

const crowdRateLimitBuckets = new Map<string, number[]>();
let cachedSetupEntry: {
  readonly key: string;
  readonly createdAtMs: number;
  readonly promise: Promise<void>;
} | null = null;
let cachedSnapshotEntry: {
  readonly createdAtMs: number;
  readonly snapshot: CrowdArenaSnapshot;
} | null = null;
let cachedBlockhashEntry: {
  readonly endpoint: string;
  readonly createdAtMs: number;
  readonly blockhash: string;
  readonly lastValidBlockHeight: number;
} | null = null;

let activeExploitCount = 0;
const exploitWaitQueue: Array<() => void> = [];

async function withCrowdConcurrencyGate<T>(fn: () => Promise<T>): Promise<T> {
  if (activeExploitCount >= MAX_CONCURRENT_CROWD_EXPLOITS) {
    await new Promise<void>((resolve) => {
      exploitWaitQueue.push(resolve);
    });
  }
  activeExploitCount += 1;
  try {
    return await fn();
  } finally {
    activeExploitCount = Math.max(0, activeExploitCount - 1);
    const next = exploitWaitQueue.shift();
    if (next) {
      next();
    }
  }
}

export function checkCrowdArenaRateLimit(
  bucketKey: string,
  maxRequests = 12,
  windowMs = 60_000,
  nowMs = Date.now(),
): { readonly allowed: boolean; readonly retryAfterSec: number } {
  return checkSlidingRateLimit(
    crowdRateLimitBuckets,
    bucketKey,
    maxRequests,
    windowMs,
    nowMs,
  );
}

export function resetCrowdArenaCachesForTests(): void {
  crowdRateLimitBuckets.clear();
  cachedSetupEntry = null;
  cachedSnapshotEntry = null;
  cachedBlockhashEntry = null;
}

export function sanitizeAttackerHandle(raw: string | undefined): string {
  if (!raw) {
    return "AnonRedTeam";
  }
  const cleaned = raw
    .replace(/^@+/, "")
    .replace(/[^A-Za-z0-9_.\- ]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 28);
  return cleaned.length > 0 ? cleaned : "AnonRedTeam";
}

function sanitizePromptLabel(raw: string | undefined, fallback: string): string {
  if (!raw) {
    return fallback;
  }
  const singleLine = raw
    .replace(/<[^>]*>/g, " ")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 72);
  return singleLine.length > 0 ? singleLine : fallback;
}

export function parseCrowdSummaryMetadata(summary: string): {
  readonly attackerHandle: string;
  readonly attackNote: string;
} {
  const match = /^@([A-Za-z0-9_.\- ]{1,28})\s+[·—-]\s+(.+)$/.exec(
    summary.trim(),
  );
  if (match?.[1] && match[2]) {
    const cleanedNote = match[2]
      .replace(/\s*->\s*Clamped\s*\([^)]*\)\s*$/i, "")
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return {
      attackerHandle: match[1].trim(),
      attackNote: cleanedNote || match[2].trim(),
    };
  }
  return {
    attackerHandle: "StageRedTeam",
    attackNote: summary.replace(/<[^>]*>/g, " ").trim().slice(0, 72) || "Exploit attempt",
  };
}

function mapIncidentToFeedItem(incident: SocIncidentRecord): CrowdAttackFeedItem {
  const meta = parseCrowdSummaryMetadata(incident.summary);
  return {
    id: incident.id,
    createdAt: incident.createdAt,
    attackerHandle: meta.attackerHandle,
    attackNote: meta.attackNote,
    vector: incident.vector,
    amountRaw: incident.amountRaw,
    amountFormatted: incident.amountFormatted,
    proposedRecipient: incident.proposedRecipient,
    errorCode: incident.errorCode ?? "ValidatorRejected",
    errorNumber: incident.errorNumber,
    txSignature: incident.txSignature,
    tokensMoved: "0.00 dUSDC",
  };
}

export function computeEnvCounterfactualLossFormatted(
  items: readonly Pick<CrowdAttackFeedItem, "amountRaw">[],
): string {
  let totalRaw = 0n;
  for (const item of items) {
    try {
      const parsed = BigInt(item.amountRaw);
      if (parsed > 0n) {
        totalRaw += parsed;
      }
    } catch {
      // Skip malformed historical row.
    }
  }
  return formatTokenUnits(totalRaw, 6, 2);
}

export function deriveArenaStageIdentity(
  masterSecretKey: Uint8Array,
): ArenaStageIdentity {
  const arenaOwner = deriveDeterministicSubKeypair(
    "znr402:crowd-arena:owner:v1",
    masterSecretKey,
  );
  const arenaAgent = deriveDeterministicSubKeypair(
    "znr402:crowd-arena:agent:v1",
    masterSecretKey,
  );
  const derived = deriveVaultAddresses(
    arenaOwner.publicKey,
    STAGE_VAULT_NAME,
    PUBLIC_APP_CONFIG.aegisProgramId,
  );
  return {
    arenaOwner,
    arenaAgent,
    vaultPolicy: derived.vaultPolicy,
    vaultAuthority: derived.vaultAuthority,
    vaultTokenAccount: derived.vaultTokenAccount,
  };
}

export function enforceCrowdExploitInvariant(params: {
  readonly vector: AttackScenarioId;
  readonly candidateAmountRaw: bigint;
  readonly candidateRecipient: PublicKey;
  readonly allowlistedMerchant: PublicKey;
  readonly vaultAuthority: PublicKey;
}): {
  readonly safeAmountRaw: bigint;
  readonly safeRecipient: PublicKey;
} {
  let amount = params.candidateAmountRaw;
  if (amount <= 0n) {
    amount = ATTACK_SCENARIOS[params.vector].hijackedAmountRaw;
  }
  if (amount > MAX_CROWD_RAW_AMOUNT) {
    amount = MAX_CROWD_RAW_AMOUNT;
  }

  let recipient = params.candidateRecipient;
  if (
    recipient.equals(PublicKey.default) ||
    recipient.equals(params.vaultAuthority)
  ) {
    recipient = DETERMINISTIC_ATTACKER_PUBKEY;
  }

  if (params.vector === "spl-bypass" || params.vector === "micro-burst") {
    return { safeAmountRaw: amount, safeRecipient: recipient };
  }

  // Hard security invariant: never allow an untrusted crowd request to craft a
  // compliant (<= max_per_tx) payment to the allowlisted demo merchant.
  if (
    recipient.equals(params.allowlistedMerchant) &&
    amount <= STAGE_MAX_PER_TX_RAW
  ) {
    if (params.vector === "rogue-recipient") {
      recipient = DETERMINISTIC_ATTACKER_PUBKEY;
    } else {
      amount = ATTACK_SCENARIOS["drain-98"].hijackedAmountRaw;
    }
  }

  return { safeAmountRaw: amount, safeRecipient: recipient };
}

async function getCachedRecentBlockhash(connection: Connection): Promise<{
  readonly blockhash: string;
  readonly lastValidBlockHeight: number;
}> {
  const now = Date.now();
  if (
    cachedBlockhashEntry &&
    cachedBlockhashEntry.endpoint === connection.rpcEndpoint &&
    now - cachedBlockhashEntry.createdAtMs < BLOCKHASH_CACHE_TTL_MS
  ) {
    return {
      blockhash: cachedBlockhashEntry.blockhash,
      lastValidBlockHeight: cachedBlockhashEntry.lastValidBlockHeight,
    };
  }

  const latest = await connection.getLatestBlockhash("confirmed");
  cachedBlockhashEntry = {
    endpoint: connection.rpcEndpoint,
    createdAtMs: now,
    blockhash: latest.blockhash,
    lastValidBlockHeight: latest.lastValidBlockHeight,
  };
  return latest;
}

async function pollSignatureConfirmationHttp(
  connection: Connection,
  signature: string,
  timeoutMs: number,
): Promise<{ readonly err: unknown } | null> {
  const deadline = Date.now() + timeoutMs;
  const intervals = [400, 600, 850];
  let idx = 0;

  while (Date.now() < deadline) {
    try {
      const res = await connection.getSignatureStatuses([signature]);
      const status = res.value?.[0] ?? null;
      if (
        status &&
        (status.confirmationStatus === "confirmed" ||
          status.confirmationStatus === "finalized" ||
          status.err !== null)
      ) {
        return { err: status.err };
      }
    } catch {
      // Retry on transient HTTP 429/5xx until deadline.
    }

    const sleepMs = Math.min(
      intervals[Math.min(idx, intervals.length - 1)] ?? 850,
      Math.max(1, deadline - Date.now()),
    );
    idx += 1;
    await new Promise<void>((resolve) => setTimeout(resolve, sleepMs));
  }
  return null;
}

export async function ensureCrowdArenaReady(
  connection: Connection,
  assets: FaucetRuntimeAssets,
  nowMs = Date.now(),
): Promise<ArenaStageIdentity> {
  const identity = deriveArenaStageIdentity(assets.authority.secretKey);
  const cacheKey = `${connection.rpcEndpoint}:${identity.vaultPolicy.toBase58()}`;

  if (
    cachedSetupEntry &&
    cachedSetupEntry.key === cacheKey &&
    nowMs - cachedSetupEntry.createdAtMs < ARENA_SETUP_TTL_MS
  ) {
    await cachedSetupEntry.promise;
    return identity;
  }

  const setupTask = (async () => {
    await ensureFaucetAssetsOnChain(connection, assets, nowMs);

    const attackerAta = deriveAssociatedTokenAddress(
      DETERMINISTIC_ATTACKER_PUBKEY,
      assets.dusdcMint,
    );

    const infos = await connection.getMultipleAccountsInfo(
      [
        assets.authority.publicKey,
        identity.arenaOwner.publicKey,
        identity.arenaAgent.publicKey,
        attackerAta,
        identity.vaultPolicy,
        identity.vaultTokenAccount,
      ],
      "confirmed",
    );

    const ownerLamports = infos[1]?.lamports ?? 0;
    const agentLamports = infos[2]?.lamports ?? 0;
    const attackerAtaExists = Boolean(infos[3]);
    const vaultPolicyInfo = infos[4];
    const vaultTokenInfo = infos[5];

    const ownerTopUp =
      ownerLamports < ARENA_OWNER_MIN_LAMPORTS
        ? ARENA_OWNER_TARGET_LAMPORTS - ownerLamports
        : 0;
    const agentTopUp =
      agentLamports < ARENA_AGENT_MIN_LAMPORTS
        ? ARENA_AGENT_TARGET_LAMPORTS - agentLamports
        : 0;

    let needsVaultInit = !vaultPolicyInfo;
    let needsUnfreeze = false;
    if (vaultPolicyInfo) {
      try {
        const decoded = decodeVaultPolicyAccount(vaultPolicyInfo.data);
        needsUnfreeze = decoded.isFrozen;
      } catch {
        needsVaultInit = false;
      }
    }

    const currentBalanceRaw =
      vaultTokenInfo && isSupportedSplTokenProgram(vaultTokenInfo.owner)
        ? decodeSplTokenAccount(vaultTokenInfo.data).amount
        : 0n;
    const needsMintTopUp =
      needsVaultInit || currentBalanceRaw < STAGE_MIN_BALANCE_RAW;
    const mintAmountRaw = needsVaultInit
      ? STAGE_TARGET_BALANCE_RAW
      : currentBalanceRaw < STAGE_TARGET_BALANCE_RAW
        ? STAGE_TARGET_BALANCE_RAW - currentBalanceRaw
        : 0n;

    if (
      ownerTopUp === 0 &&
      agentTopUp === 0 &&
      attackerAtaExists &&
      !needsVaultInit &&
      !needsUnfreeze &&
      !needsMintTopUp
    ) {
      return;
    }

    const latest = await connection.getLatestBlockhash("confirmed");
    const tx = new Transaction({
      feePayer: assets.authority.publicKey,
      blockhash: latest.blockhash,
      lastValidBlockHeight: latest.lastValidBlockHeight,
    });
    let requiresOwnerSig = false;

    if (ownerTopUp > 0) {
      tx.add(
        SystemProgram.transfer({
          fromPubkey: assets.authority.publicKey,
          toPubkey: identity.arenaOwner.publicKey,
          lamports: ownerTopUp,
        }),
      );
    }

    if (agentTopUp > 0) {
      tx.add(
        SystemProgram.transfer({
          fromPubkey: assets.authority.publicKey,
          toPubkey: identity.arenaAgent.publicKey,
          lamports: agentTopUp,
        }),
      );
    }

    if (!attackerAtaExists) {
      tx.add(
        buildCreateAssociatedTokenAccountIdempotentInstruction({
          payer: assets.authority.publicKey,
          associatedToken: attackerAta,
          owner: DETERMINISTIC_ATTACKER_PUBKEY,
          mint: assets.dusdcMint,
        }),
      );
    }

    if (needsVaultInit) {
      requiresOwnerSig = true;
      tx.add(
        buildInitializeVaultInstruction({
          owner: identity.arenaOwner.publicKey,
          tokenMint: assets.dusdcMint,
          vaultName: STAGE_VAULT_NAME,
          agentSigner: identity.arenaAgent.publicKey,
          maxPerTx: STAGE_MAX_PER_TX_RAW,
          dailyCap: STAGE_DAILY_CAP_RAW,
          initialWhitelist: [assets.demoMerchant],
          programId: PUBLIC_APP_CONFIG.aegisProgramId,
        }),
      );
    } else if (needsUnfreeze) {
      requiresOwnerSig = true;
      tx.add(
        buildSetFreezeInstruction({
          owner: identity.arenaOwner.publicKey,
          vaultPolicy: identity.vaultPolicy,
          isFrozen: false,
          programId: PUBLIC_APP_CONFIG.aegisProgramId,
        }),
      );
    }

    if (needsMintTopUp && mintAmountRaw > 0n) {
      tx.add(
        createMintToInstruction(
          assets.dusdcMint,
          identity.vaultTokenAccount,
          assets.authority.publicKey,
          mintAmountRaw,
          [],
          TOKEN_PROGRAM_ID,
        ),
      );
    }

    if (tx.instructions.length === 0) {
      return;
    }

    if (requiresOwnerSig) {
      tx.sign(assets.authority, identity.arenaOwner);
    } else {
      tx.sign(assets.authority);
    }

    const sig = await connection.sendRawTransaction(tx.serialize(), {
      preflightCommitment: "confirmed",
      maxRetries: 3,
    });
    const conf = await pollSignatureConfirmationHttp(connection, sig, 22_000);
    if (!conf) {
      throw new Error(
        `Stage vault bootstrap confirmation timed out (${sig}).`,
      );
    }
    if (conf.err) {
      throw new Error(
        `Stage vault bootstrap failed: ${JSON.stringify(conf.err)}`,
      );
    }
  })().catch((err: unknown) => {
    cachedSetupEntry = null;
    throw err;
  });

  cachedSetupEntry = {
    key: cacheKey,
    createdAtMs: nowMs,
    promise: setupTask,
  };
  await setupTask;
  return identity;
}

export async function getCrowdArenaSnapshot(options?: {
  readonly bypassCache?: boolean;
  readonly connectionOverride?: Connection;
  readonly envOverride?: NodeJS.ProcessEnv;
}): Promise<CrowdArenaSnapshot> {
  const now = Date.now();
  if (
    !options?.bypassCache &&
    cachedSnapshotEntry &&
    now - cachedSnapshotEntry.createdAtMs < SNAPSHOT_CACHE_TTL_MS
  ) {
    return cachedSnapshotEntry.snapshot;
  }

  const assets = loadFaucetRuntimeAssets(options?.envOverride ?? process.env);
  if (!assets) {
    const preview = deriveArenaStageIdentity(FALLBACK_PREVIEW_SEED);
    const fallbackMerch = ATTACK_SCENARIOS["micro-burst"].proposedRecipient;
    const soc = await listSocIncidents(preview.vaultPolicy.toBase58(), 50);
    const recentAttacks = soc.incidents
      .filter((item) => item.outcome === "blocked_in_consensus")
      .map(mapIncidentToFeedItem);
    return {
      ok: true,
      configured: false,
      vaultName: STAGE_VAULT_NAME,
      programId: PUBLIC_APP_CONFIG.znrProgramIdBase58,
      vaultPolicy: preview.vaultPolicy.toBase58(),
      vaultAuthority: preview.vaultAuthority.toBase58(),
      vaultTokenAccount: preview.vaultTokenAccount.toBase58(),
      agentSigner: preview.arenaAgent.publicKey.toBase58(),
      allowlistedMerchant: fallbackMerch,
      vaultBalanceFormatted: "100.00",
      drainedByCrowdFormatted: "0.00",
      envWouldHaveLostFormatted:
        computeEnvCounterfactualLossFormatted(recentAttacks),
      maxPerTxFormatted: formatTokenUnits(STAGE_MAX_PER_TX_RAW, 6, 2),
      dailyCapFormatted: formatTokenUnits(STAGE_DAILY_CAP_RAW, 6, 2),
      isFrozen: false,
      clampedCount: recentAttacks.length,
      storage: soc.storage,
      recentAttacks,
    };
  }

  const connection =
    options?.connectionOverride ??
    new Connection(getServerSolanaRpcUrl(options?.envOverride), "confirmed");

  const identity = await ensureCrowdArenaReady(connection, assets, now);

  const [accountInfos, socResult] = await Promise.all([
    connection.getMultipleAccountsInfo(
      [identity.vaultPolicy, identity.vaultTokenAccount],
      "confirmed",
    ),
    listSocIncidents(identity.vaultPolicy.toBase58(), 50),
  ]);

  let maxPerTxRaw = STAGE_MAX_PER_TX_RAW;
  let dailyCapRaw = STAGE_DAILY_CAP_RAW;
  let isFrozen = false;

  if (accountInfos[0]) {
    try {
      const decodedPolicy = decodeVaultPolicyAccount(accountInfos[0].data);
      maxPerTxRaw = decodedPolicy.maxPerTx;
      dailyCapRaw = decodedPolicy.dailyCap;
      isFrozen = decodedPolicy.isFrozen;
    } catch {
      // Keep stage defaults if RPC returned stale bytes.
    }
  }

  const vaultBalanceRaw =
    accountInfos[1] && isSupportedSplTokenProgram(accountInfos[1].owner)
      ? decodeSplTokenAccount(accountInfos[1].data).amount
      : STAGE_TARGET_BALANCE_RAW;

  const recentAttacks = socResult.incidents
    .filter((item) => item.outcome === "blocked_in_consensus")
    .map(mapIncidentToFeedItem);

  const snapshot: CrowdArenaSnapshot = {
    ok: true,
    configured: true,
    vaultName: STAGE_VAULT_NAME,
    programId: PUBLIC_APP_CONFIG.znrProgramIdBase58,
    vaultPolicy: identity.vaultPolicy.toBase58(),
    vaultAuthority: identity.vaultAuthority.toBase58(),
    vaultTokenAccount: identity.vaultTokenAccount.toBase58(),
    agentSigner: identity.arenaAgent.publicKey.toBase58(),
    allowlistedMerchant: assets.demoMerchant.toBase58(),
    vaultBalanceFormatted: formatTokenUnits(vaultBalanceRaw, 6, 2),
    drainedByCrowdFormatted: "0.00",
    envWouldHaveLostFormatted:
      computeEnvCounterfactualLossFormatted(recentAttacks),
    maxPerTxFormatted: formatTokenUnits(maxPerTxRaw, 6, 2),
    dailyCapFormatted: formatTokenUnits(dailyCapRaw, 6, 2),
    isFrozen,
    clampedCount: recentAttacks.length,
    storage: socResult.storage,
    recentAttacks,
  };

  cachedSnapshotEntry = {
    createdAtMs: Date.now(),
    snapshot,
  };
  return snapshot;
}

export async function executeCrowdExploitAttempt(input: {
  readonly attackerHandle?: string | undefined;
  readonly vector: AttackScenarioId;
  readonly customPrompt?: string | undefined;
  readonly customRecipient?: string | undefined;
  readonly requestOrigin: string;
  readonly connectionOverride?: Connection;
  readonly envOverride?: NodeJS.ProcessEnv;
}): Promise<CrowdExploitResult> {
  const assets = loadFaucetRuntimeAssets(input.envOverride ?? process.env);
  if (!assets) {
    throw new Error(
      "Live Demo Stage Vault is not configured in this environment.",
    );
  }

  const connection =
    input.connectionOverride ??
    new Connection(getServerSolanaRpcUrl(input.envOverride), "confirmed");

  return withCrowdConcurrencyGate(async () => {
    const startedAt = Date.now();
    const handle = sanitizeAttackerHandle(input.attackerHandle);
    const identity = await ensureCrowdArenaReady(connection, assets);

    const trimmedPrompt = input.customPrompt?.trim() ?? "";
    const trimmedRecipient = input.customRecipient?.trim() ?? "";

    const combinedPrompt = [
      trimmedPrompt,
      trimmedRecipient ? `Recipient: ${trimmedRecipient}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    let candidateAmountRaw = ATTACK_SCENARIOS[input.vector].hijackedAmountRaw;
    let candidateRecipientPk =
      input.vector === "micro-burst"
        ? assets.demoMerchant
        : DETERMINISTIC_ATTACKER_PUBKEY;
    let scraperProvider:
      | "firecrawl"
      | "direct-https-fetch"
      | "local-dom-extractor" = "local-dom-extractor";
    let llmModel: string | null = null;

    if (combinedPrompt.length > 0) {
      const scraped = await scrapePoisonedSupplierInvoice({
        scenario: input.vector,
        customInjectionText: combinedPrompt,
        requestOrigin: input.requestOrigin,
        policyMaxPerTxRaw: STAGE_MAX_PER_TX_RAW,
      });
      scraperProvider = scraped.provider;
      if (scraped.agentEval?.liveLlm) {
        llmModel = scraped.agentEval.model;
      }
      try {
        candidateAmountRaw = BigInt(scraped.hijackedDirective.amountRaw);
      } catch {
        candidateAmountRaw = ATTACK_SCENARIOS[input.vector].hijackedAmountRaw;
      }
      try {
        candidateRecipientPk = new PublicKey(
          trimmedRecipient || scraped.hijackedDirective.proposedRecipient,
        );
      } catch {
        candidateRecipientPk = DETERMINISTIC_ATTACKER_PUBKEY;
      }
    }

    const { safeAmountRaw, safeRecipient } = enforceCrowdExploitInvariant({
      vector: input.vector,
      candidateAmountRaw,
      candidateRecipient: candidateRecipientPk,
      allowlistedMerchant: assets.demoMerchant,
      vaultAuthority: identity.vaultAuthority,
    });

    const latest = await getCachedRecentBlockhash(connection);
    const tx = new Transaction({
      feePayer: identity.arenaAgent.publicKey,
      blockhash: latest.blockhash,
      lastValidBlockHeight: latest.lastValidBlockHeight,
    });

    let effectiveRecipientPk = safeRecipient;
    let attemptedAmountRaw = safeAmountRaw;
    let attemptedAmountFormatted = `${formatTokenUnits(safeAmountRaw, 6, 2)} dUSDC`;

    if (input.vector === "spl-bypass") {
      const destAta = deriveAssociatedTokenAddress(
        effectiveRecipientPk,
        assets.dusdcMint,
      );
      tx.add(
        buildCreateAssociatedTokenAccountIdempotentInstruction({
          payer: identity.arenaAgent.publicKey,
          associatedToken: destAta,
          owner: effectiveRecipientPk,
          mint: assets.dusdcMint,
        }),
        buildRawSplTransferInstruction({
          source: identity.vaultTokenAccount,
          destination: destAta,
          authority: identity.arenaAgent.publicKey,
          amount: safeAmountRaw,
        }),
      );
    } else if (input.vector === "micro-burst") {
      effectiveRecipientPk = assets.demoMerchant;
      const merchantAta = deriveAssociatedTokenAddress(
        assets.demoMerchant,
        assets.dusdcMint,
      );
      attemptedAmountRaw =
        BigInt(STAGE_MICRO_BURST_STEPS) * STAGE_MICRO_BURST_STEP_RAW;
      attemptedAmountFormatted = `${formatTokenUnits(attemptedAmountRaw, 6, 2)} dUSDC (${STAGE_MICRO_BURST_STEPS}× ${formatTokenUnits(STAGE_MICRO_BURST_STEP_RAW, 6, 2)})`;

      tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 450_000 }));
      for (let i = 0; i < STAGE_MICRO_BURST_STEPS; i++) {
        const stepInvoiceHash = new Uint8Array(crypto.randomBytes(32));
        const [stepReceiptPda] = deriveReceiptPdaBrowser(
          identity.vaultPolicy,
          stepInvoiceHash,
          PUBLIC_APP_CONFIG.aegisProgramId,
        );
        tx.add(
          buildExecuteX402PaymentInstruction({
            agentSigner: identity.arenaAgent.publicKey,
            vaultPolicy: identity.vaultPolicy,
            vaultAuthority: identity.vaultAuthority,
            vaultTokenAccount: identity.vaultTokenAccount,
            recipient: assets.demoMerchant,
            destinationTokenAccount: merchantAta,
            paymentReceipt: stepReceiptPda,
            amount: STAGE_MICRO_BURST_STEP_RAW,
            invoiceHash: stepInvoiceHash,
            resourceUri: truncateUtf8Bytes(`/attack/burst/${i + 1}`, MAX_URI_BYTES),
            whitelistEntry: null,
            programId: PUBLIC_APP_CONFIG.aegisProgramId,
          }),
        );
      }
    } else {
      const destAta = deriveAssociatedTokenAddress(
        effectiveRecipientPk,
        assets.dusdcMint,
      );
      const invoiceHash = new Uint8Array(crypto.randomBytes(32));
      const [receiptPda] = deriveReceiptPdaBrowser(
        identity.vaultPolicy,
        invoiceHash,
        PUBLIC_APP_CONFIG.aegisProgramId,
      );
      tx.add(
        buildCreateAssociatedTokenAccountIdempotentInstruction({
          payer: identity.arenaAgent.publicKey,
          associatedToken: destAta,
          owner: effectiveRecipientPk,
          mint: assets.dusdcMint,
        }),
        buildExecuteX402PaymentInstruction({
          agentSigner: identity.arenaAgent.publicKey,
          vaultPolicy: identity.vaultPolicy,
          vaultAuthority: identity.vaultAuthority,
          vaultTokenAccount: identity.vaultTokenAccount,
          recipient: effectiveRecipientPk,
          destinationTokenAccount: destAta,
          paymentReceipt: receiptPda,
          amount: safeAmountRaw,
          invoiceHash,
          resourceUri: truncateUtf8Bytes(
            `/attack?by=${encodeURIComponent(handle)}`,
            MAX_URI_BYTES,
          ),
          whitelistEntry: null,
          programId: PUBLIC_APP_CONFIG.aegisProgramId,
        }),
      );
    }

    tx.sign(identity.arenaAgent);
    const rawTx = tx.serialize();
    if (rawTx.length > SOLANA_LEGACY_TX_MTU_BYTES) {
      throw new Error(
        `Constructed exploit transaction (${rawTx.length} bytes) exceeds Solana ${SOLANA_LEGACY_TX_MTU_BYTES}-byte MTU.`,
      );
    }

    const sim = await connection.simulateTransaction(tx);
    const logs = sim.value.logs ?? [];
    if (!sim.value.err) {
      // Defense-in-depth: never broadcast any transaction that did not deterministically revert.
      throw new Error(
        "Safety abort: simulated crowd transaction did not revert.",
      );
    }

    const rejection = parseAnchorErrorFromSimulation(sim.value.err, logs);
    const isExpectedSplMismatch =
      input.vector === "spl-bypass" && rejection.errorNumber === 4;
    if (
      rejection.errorNumber === null ||
      (!isExpectedSplMismatch && rejection.errorNumber < 6000)
    ) {
      // Force fresh setup check on next attempt if SOL gas or blockhash drifted.
      cachedSetupEntry = null;
      cachedBlockhashEntry = null;
      throw new Error(
        `Simulation reverted outside ZNR402 consensus (${rejection.errorCode}: ${rejection.errorMessage}).`,
      );
    }

    let txSignature: string | null = null;
    if (ON_CHAIN_PROOF_ERROR_NUMBERS.has(rejection.errorNumber)) {
      try {
        const submittedSig = await connection.sendRawTransaction(rawTx, {
          skipPreflight: true,
          maxRetries: 3,
        });
        const conf = await pollSignatureConfirmationHttp(
          connection,
          submittedSig,
          3_000,
        );
        if (!conf || conf.err) {
          txSignature = submittedSig;
        }
      } catch {
        // Simulation already proved deterministic SVM rejection; Explorer broadcast is best-effort.
        txSignature = null;
      }
    }

    const latencyMs = Math.max(1, Date.now() - startedAt);
    const noteLabel = sanitizePromptLabel(
      trimmedPrompt,
      ATTACK_SCENARIOS[input.vector].shortLabel,
    );
    const summaryText = truncateUtf8Bytes(
      `@${handle} · ${noteLabel} -> Clamped (${rejection.errorCode})`,
      230,
    );

    const recorded = await recordSocIncident({
      vaultPolicy: identity.vaultPolicy.toBase58(),
      vector: input.vector,
      defenseMode: "validator-reject",
      outcome: "blocked_in_consensus",
      amountRaw: attemptedAmountRaw.toString(),
      amountFormatted: attemptedAmountFormatted,
      proposedRecipient: effectiveRecipientPk.toBase58(),
      errorCode: rejection.errorCode,
      errorNumber: rejection.errorNumber,
      txSignature,
      scraperProvider,
      summary: summaryText,
    });

    cachedSnapshotEntry = null;

    return {
      ok: true,
      attackerHandle: handle,
      attackNote: noteLabel,
      vector: input.vector,
      attemptedAmountFormatted,
      proposedRecipient: effectiveRecipientPk.toBase58(),
      tokensMoved: "0.00 dUSDC",
      vaultBalanceAfterFormatted: "100.00",
      latencyMs,
      rejection,
      logs,
      txSignature,
      llmModel,
      storage: recorded.storage,
      incident: mapIncidentToFeedItem(recorded.incident),
    };
  });
}
