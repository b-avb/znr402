import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { deriveVaultAddresses } from "@znr402/mcp/pda";
import {
  MINT_SIZE,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createInitializeMint2Instruction,
  createMintToInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import bs58 from "bs58";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import { decodeSplTokenAccount } from "@/lib/vault-codec";
import {
  assertNodeServerRuntime,
  checkSlidingRateLimit,
  getServerSolanaRpcUrl,
} from "./http";
import { clearSolanaRpcReadCache } from "./solana-rpc-proxy";

assertNodeServerRuntime("web/src/lib/server/faucet.ts");

export { getServerSolanaRpcUrl };

export const DUSDC_DECIMALS = 6;
export const FAUCET_DUSDC_MINT_AMOUNT = 100_000_000n; // 100.00 dUSDC
const OWNER_MIN_LAMPORTS = 15_000_000; // 0.015 SOL
const OWNER_TARGET_LAMPORTS = 25_000_000; // 0.025 SOL
const AGENT_MIN_LAMPORTS = 25_000_000; // 0.025 SOL (covers 6x PaymentReceipt rent in micro-burst)
const AGENT_TARGET_LAMPORTS = 30_000_000; // 0.030 SOL
const FAUCET_MIN_RESERVE_LAMPORTS = Math.round(0.05 * LAMPORTS_PER_SOL);
const SETUP_CACHE_TTL_MS = 30_000;

export interface FaucetRuntimeAssets {
  readonly authority: Keypair;
  readonly dusdcMintKeypair: Keypair;
  readonly dusdcMint: PublicKey;
  readonly demoMerchantKeypair: Keypair;
  readonly demoMerchant: PublicKey;
}

interface CachedSetupEntry {
  readonly promise: Promise<void>;
  readonly createdAtMs: number;
}

const setupPromiseByKey = new Map<string, CachedSetupEntry>();
const rateLimitBuckets = new Map<string, number[]>();

function parseSecretKeyString(raw: string): Keypair {
  const trimmed = raw.trim();
  if (trimmed.startsWith("[")) {
    const parsed: unknown = JSON.parse(trimmed);
    if (
      !Array.isArray(parsed) ||
      parsed.length !== 64 ||
      !parsed.every(
        (n) => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 255,
      )
    ) {
      throw new Error("Secret key JSON array must contain 64 byte integers.");
    }
    return Keypair.fromSecretKey(Uint8Array.from(parsed));
  }

  const decoded = bs58.decode(trimmed);
  if (decoded.byteLength !== 64) {
    throw new Error("Base58 secret key must decode to 64 bytes.");
  }
  return Keypair.fromSecretKey(decoded);
}

export function deriveDeterministicSubKeypair(
  domainTag: string,
  masterSecretKey: Uint8Array,
): Keypair {
  const seed = createHash("sha256")
    .update(domainTag, "utf8")
    .update(masterSecretKey)
    .digest();
  return Keypair.fromSeed(new Uint8Array(seed));
}

export function loadFaucetRuntimeAssets(
  envOverride: NodeJS.ProcessEnv = process.env,
): FaucetRuntimeAssets | null {
  let authority: Keypair | null = null;

  const envSecret =
    envOverride.ZNR402_FAUCET_SECRET_KEY?.trim() ||
    envOverride.AEGIS402_FAUCET_SECRET_KEY?.trim();
  if (envSecret && envSecret.length > 0) {
    authority = parseSecretKeyString(envSecret);
  } else if (envOverride.NODE_ENV !== "production") {
    const localCliKeyPath = join(homedir(), ".config", "solana", "id.json");
    if (existsSync(localCliKeyPath)) {
      try {
        const rawJson = readFileSync(localCliKeyPath, "utf8");
        authority = parseSecretKeyString(rawJson);
      } catch {
        authority = null;
      }
    }
  }

  if (!authority) {
    return null;
  }

  const dusdcMintKeypair = deriveDeterministicSubKeypair(
    "aegis402:devnet:dusdc-mint:v1",
    authority.secretKey,
  );
  const demoMerchantKeypair = deriveDeterministicSubKeypair(
    "aegis402:devnet:demo-merchant:v1",
    authority.secretKey,
  );

  return {
    authority,
    dusdcMintKeypair,
    dusdcMint: dusdcMintKeypair.publicKey,
    demoMerchantKeypair,
    demoMerchant: demoMerchantKeypair.publicKey,
  };
}

export function checkFaucetRateLimit(
  bucketKey: string,
  maxRequests = 8,
  windowMs = 60_000,
  nowMs = Date.now(),
): { readonly allowed: boolean; readonly retryAfterSec: number } {
  return checkSlidingRateLimit(
    rateLimitBuckets,
    bucketKey,
    maxRequests,
    windowMs,
    nowMs,
  );
}

export function resetFaucetRateLimitsForTests(): void {
  rateLimitBuckets.clear();
  setupPromiseByKey.clear();
}

export function invalidateFaucetSetupCache(
  connection: Connection,
  assets: FaucetRuntimeAssets,
): void {
  setupPromiseByKey.delete(
    `${connection.rpcEndpoint}:${assets.dusdcMint.toBase58()}`,
  );
}

export async function ensureFaucetAssetsOnChain(
  connection: Connection,
  assets: FaucetRuntimeAssets,
  nowMs = Date.now(),
): Promise<void> {
  const cacheKey = `${connection.rpcEndpoint}:${assets.dusdcMint.toBase58()}`;
  const existing = setupPromiseByKey.get(cacheKey);
  if (existing && nowMs - existing.createdAtMs < SETUP_CACHE_TTL_MS) {
    return existing.promise;
  }

  const task = (async () => {
    const merchantAta = getAssociatedTokenAddressSync(
      assets.dusdcMint,
      assets.demoMerchant,
    );
    const [mintInfo, merchantAtaInfo] = await Promise.all([
      connection.getAccountInfo(assets.dusdcMint, "confirmed"),
      connection.getAccountInfo(merchantAta, "confirmed"),
    ]);

    if (mintInfo && merchantAtaInfo) {
      return;
    }

    const tx = new Transaction();
    const signers: Keypair[] = [assets.authority];

    if (!mintInfo) {
      const rentLamports =
        await connection.getMinimumBalanceForRentExemption(MINT_SIZE);
      tx.add(
        SystemProgram.createAccount({
          fromPubkey: assets.authority.publicKey,
          newAccountPubkey: assets.dusdcMint,
          space: MINT_SIZE,
          lamports: rentLamports,
          programId: TOKEN_PROGRAM_ID,
        }),
        createInitializeMint2Instruction(
          assets.dusdcMint,
          DUSDC_DECIMALS,
          assets.authority.publicKey,
          null,
          TOKEN_PROGRAM_ID,
        ),
      );
      signers.push(assets.dusdcMintKeypair);
    }

    if (!merchantAtaInfo) {
      tx.add(
        createAssociatedTokenAccountIdempotentInstruction(
          assets.authority.publicKey,
          merchantAta,
          assets.demoMerchant,
          assets.dusdcMint,
          TOKEN_PROGRAM_ID,
        ),
      );
    }

    if (tx.instructions.length > 0) {
      await sendAndConfirmTransaction(connection, tx, signers, {
        commitment: "confirmed",
      });
      clearSolanaRpcReadCache();
    }
  })().catch((err: unknown) => {
    setupPromiseByKey.delete(cacheKey);
    throw err;
  });

  setupPromiseByKey.set(cacheKey, { promise: task, createdAtMs: nowMs });
  return task;
}

export async function executeBootstrapSolTopUp(params: {
  connection: Connection;
  assets: FaucetRuntimeAssets;
  owner: PublicKey;
  agent?: PublicKey | null;
}): Promise<{
  readonly signature: string | null;
  readonly ownerTopUpLamports: number;
  readonly agentTopUpLamports: number;
}> {
  const { connection, assets, owner, agent } = params;
  const distinctAgent =
    agent && !agent.equals(owner) && !agent.equals(PublicKey.default)
      ? agent
      : null;

  const keysToQuery = distinctAgent
    ? [assets.authority.publicKey, owner, distinctAgent]
    : [assets.authority.publicKey, owner];

  const infos = await connection.getMultipleAccountsInfo(
    keysToQuery,
    "confirmed",
  );
  const authorityLamports = infos[0]?.lamports ?? 0;
  const ownerLamports = infos[1]?.lamports ?? 0;
  const agentLamports = distinctAgent ? (infos[2]?.lamports ?? 0) : 0;

  const ownerNeeded =
    ownerLamports < OWNER_MIN_LAMPORTS
      ? OWNER_TARGET_LAMPORTS - ownerLamports
      : 0;
  const agentNeeded =
    distinctAgent && agentLamports < AGENT_MIN_LAMPORTS
      ? AGENT_TARGET_LAMPORTS - agentLamports
      : 0;

  const totalNeeded = ownerNeeded + agentNeeded;
  if (totalNeeded <= 0) {
    return {
      signature: null,
      ownerTopUpLamports: 0,
      agentTopUpLamports: 0,
    };
  }

  if (authorityLamports - totalNeeded < FAUCET_MIN_RESERVE_LAMPORTS) {
    throw new Error(
      "Devnet faucet SOL reserve is temporarily low. Fund your wallet via Solana Devnet faucet.",
    );
  }

  const tx = new Transaction();
  if (ownerNeeded > 0) {
    tx.add(
      SystemProgram.transfer({
        fromPubkey: assets.authority.publicKey,
        toPubkey: owner,
        lamports: ownerNeeded,
      }),
    );
  }
  if (distinctAgent && agentNeeded > 0) {
    tx.add(
      SystemProgram.transfer({
        fromPubkey: assets.authority.publicKey,
        toPubkey: distinctAgent,
        lamports: agentNeeded,
      }),
    );
  }

  const signature = await sendAndConfirmTransaction(
    connection,
    tx,
    [assets.authority],
    { commitment: "confirmed" },
  );
  clearSolanaRpcReadCache();

  return {
    signature,
    ownerTopUpLamports: ownerNeeded,
    agentTopUpLamports: agentNeeded,
  };
}

export async function executeMintVaultDusdc(params: {
  connection: Connection;
  assets: FaucetRuntimeAssets;
  owner: PublicKey;
  vaultName: string;
  agent?: PublicKey | null;
}): Promise<{
  readonly signature: string;
  readonly vaultTokenAccount: string;
  readonly mintedRaw: string;
  readonly mintedFormatted: string;
}> {
  const { connection, assets, owner, vaultName, agent } = params;

  await ensureFaucetAssetsOnChain(connection, assets);

  const derived = deriveVaultAddresses(
    owner,
    vaultName,
    PUBLIC_APP_CONFIG.aegisProgramId,
  );

  const vaultTokenInfo = await connection.getAccountInfo(
    derived.vaultTokenAccount,
    "confirmed",
  );
  if (!vaultTokenInfo || !vaultTokenInfo.owner.equals(TOKEN_PROGRAM_ID)) {
    throw new Error(
      "Vault is not initialized on Solana Devnet yet. Initialize the vault first, then mint 100 dUSDC.",
    );
  }

  const parsedToken = decodeSplTokenAccount(vaultTokenInfo.data);
  if (!parsedToken.mint.equals(assets.dusdcMint)) {
    throw new Error(
      `Vault token mint (${parsedToken.mint.toBase58()}) does not match the Devnet dUSDC mint (${assets.dusdcMint.toBase58()}).`,
    );
  }

  const tx = new Transaction().add(
    createMintToInstruction(
      assets.dusdcMint,
      derived.vaultTokenAccount,
      assets.authority.publicKey,
      FAUCET_DUSDC_MINT_AMOUNT,
      [],
      TOKEN_PROGRAM_ID,
    ),
  );

  if (agent && !agent.equals(owner) && !agent.equals(PublicKey.default)) {
    const [authorityBalance, agentBalance] = await Promise.all([
      connection.getBalance(assets.authority.publicKey, "confirmed"),
      connection.getBalance(agent, "confirmed"),
    ]);
    const agentNeeded =
      agentBalance < AGENT_MIN_LAMPORTS
        ? AGENT_TARGET_LAMPORTS - agentBalance
        : 0;
    if (
      agentNeeded > 0 &&
      authorityBalance - agentNeeded >= FAUCET_MIN_RESERVE_LAMPORTS
    ) {
      tx.add(
        SystemProgram.transfer({
          fromPubkey: assets.authority.publicKey,
          toPubkey: agent,
          lamports: agentNeeded,
        }),
      );
    }
  }

  let signature: string;
  try {
    signature = await sendAndConfirmTransaction(
      connection,
      tx,
      [assets.authority],
      { commitment: "confirmed" },
    );
    clearSolanaRpcReadCache();
  } catch (err: unknown) {
    invalidateFaucetSetupCache(connection, assets);
    throw err;
  }

  return {
    signature,
    vaultTokenAccount: derived.vaultTokenAccount.toBase58(),
    mintedRaw: FAUCET_DUSDC_MINT_AMOUNT.toString(),
    mintedFormatted: "100.00",
  };
}

export async function executeMintTwinEoaDusdc(params: {
  connection: Connection;
  assets: FaucetRuntimeAssets;
  eoaAgent: PublicKey;
}): Promise<{
  readonly signature: string | null;
  readonly eoaTokenAccount: string;
  readonly balanceRaw: string;
  readonly balanceFormatted: string;
}> {
  const { connection, assets, eoaAgent } = params;
  if (eoaAgent.equals(PublicKey.default) || !PublicKey.isOnCurve(eoaAgent.toBytes())) {
    throw new Error("Twin .env EOA comparison wallet must be an on-curve Ed25519 address.");
  }

  await ensureFaucetAssetsOnChain(connection, assets);

  const eoaAta = getAssociatedTokenAddressSync(assets.dusdcMint, eoaAgent);
  const [authorityInfo, eoaSolInfo, eoaAtaInfo] =
    await connection.getMultipleAccountsInfo(
      [assets.authority.publicKey, eoaAgent, eoaAta],
      "confirmed",
    );

  const currentAmount =
    eoaAtaInfo && eoaAtaInfo.owner.equals(TOKEN_PROGRAM_ID)
      ? decodeSplTokenAccount(eoaAtaInfo.data).amount
      : 0n;
  const mintNeeded =
    currentAmount < FAUCET_DUSDC_MINT_AMOUNT
      ? FAUCET_DUSDC_MINT_AMOUNT - currentAmount
      : 0n;
  const eoaLamports = eoaSolInfo?.lamports ?? 0;
  const solNeeded = eoaLamports < 8_000_000 ? 12_000_000 - eoaLamports : 0;

  if (mintNeeded === 0n && solNeeded === 0 && eoaAtaInfo) {
    return {
      signature: null,
      eoaTokenAccount: eoaAta.toBase58(),
      balanceRaw: currentAmount.toString(),
      balanceFormatted: "100.00",
    };
  }

  const authorityLamports = authorityInfo?.lamports ?? 0;
  if (solNeeded > 0 && authorityLamports - solNeeded < FAUCET_MIN_RESERVE_LAMPORTS) {
    throw new Error("Devnet faucet SOL reserve is temporarily low.");
  }

  const tx = new Transaction();
  if (!eoaAtaInfo) {
    tx.add(
      createAssociatedTokenAccountIdempotentInstruction(
        assets.authority.publicKey,
        eoaAta,
        eoaAgent,
        assets.dusdcMint,
        TOKEN_PROGRAM_ID,
      ),
    );
  }
  if (mintNeeded > 0n) {
    tx.add(
      createMintToInstruction(
        assets.dusdcMint,
        eoaAta,
        assets.authority.publicKey,
        mintNeeded,
        [],
        TOKEN_PROGRAM_ID,
      ),
    );
  }
  if (solNeeded > 0) {
    tx.add(
      SystemProgram.transfer({
        fromPubkey: assets.authority.publicKey,
        toPubkey: eoaAgent,
        lamports: solNeeded,
      }),
    );
  }

  const signature = await sendAndConfirmTransaction(
    connection,
    tx,
    [assets.authority],
    { commitment: "confirmed" },
  );
  clearSolanaRpcReadCache();

  return {
    signature,
    eoaTokenAccount: eoaAta.toBase58(),
    balanceRaw: FAUCET_DUSDC_MINT_AMOUNT.toString(),
    balanceFormatted: "100.00",
  };
}
