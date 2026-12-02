import { MAX_URI_BYTES, type X402PaymentProof } from "@znr402/mcp/types";
import {
  type Connection,
  type Keypair,
  PublicKey,
  Transaction,
} from "@solana/web3.js";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import { formatTokenUnits, truncateUtf8Bytes } from "@/lib/format";
import {
  confirmTransactionSafely,
  parseRetryAfterMs,
  sleepWithAbort,
} from "@/lib/rpc-resilience";
import {
  type DecodedVaultPolicy,
  buildExecuteX402PaymentInstruction,
  decodeWhitelistEntryAccount,
  deriveAssociatedTokenAddress,
  deriveReceiptPdaBrowser,
  deriveWhitelistEntryPdaBrowser,
} from "@/lib/vault-codec";
import { requestBootstrapSol } from "@/lib/vault-service";
import {
  encodeXPaymentHeaderBrowser,
  hexToBytes32,
} from "@/lib/x402-browser";
import type { VaultPreviewAddresses } from "@/types/wallet";

const AGENT_SOL_MIN_LAMPORTS = 10_000_000; // 0.010 SOL
const CHALLENGE_RETRY_BACKOFF_MS: readonly number[] = [400, 800];
const VERIFY_RETRY_BACKOFF_MS: readonly number[] = [400, 800, 1500];
const TRANSIENT_VERIFY_STATUSES = new Set([429, 502, 503, 504]);

export type X402PaymentPhase =
  | "idle"
  | "challenging"
  | "bootstrapping_sol"
  | "settling_onchain"
  | "verifying_receipt"
  | "settled"
  | "error";

export interface X402SettlementTrace {
  readonly signature: string;
  readonly receiptPda: string;
  readonly invoiceHash: string;
  readonly vaultPolicy: string;
  readonly amount: string;
  readonly amountFormatted: string;
  readonly recipient: string;
  readonly mint: string;
  readonly resourceUri: string;
  readonly latencyMs: number;
  readonly payload: Record<string, unknown>;
}

interface RawChallengeResponse {
  amount?: string;
  amountFormatted?: string;
  recipient?: string;
  mint?: string;
  destinationTokenAccount?: string;
  invoiceHash?: string;
  resourceUri?: string;
  error?: string;
}

function resolveHttpRetryDelayMs(
  baseMs: number,
  response: Response | null,
): number {
  const retryAfterMs = parseRetryAfterMs(
    response?.headers?.get?.("retry-after") ?? null,
    200,
    3000,
  );
  return retryAfterMs !== null ? Math.max(baseMs, retryAfterMs) : baseMs;
}

export async function executeAutonomousAlphaFeedSettlement(params: {
  connection: Connection;
  ownerPublicKey: PublicKey;
  vaultPreview: VaultPreviewAddresses;
  onChainPolicy: DecodedVaultPolicy;
  agentKeypair: Keypair;
  onPhaseChange: (phase: X402PaymentPhase) => void;
  retryBackoffMs?: {
    readonly challenge?: readonly number[];
    readonly verify?: readonly number[];
  };
}): Promise<X402SettlementTrace> {
  const {
    connection,
    ownerPublicKey,
    vaultPreview,
    onChainPolicy,
    agentKeypair,
    onPhaseChange,
    retryBackoffMs,
  } = params;

  const challengeBackoff = retryBackoffMs?.challenge ?? CHALLENGE_RETRY_BACKOFF_MS;
  const verifyBackoff = retryBackoffMs?.verify ?? VERIFY_RETRY_BACKOFF_MS;

  const startedAt =
    typeof performance !== "undefined" ? performance.now() : Date.now();

  onPhaseChange("challenging");
  let challengeRes: Response | null = null;
  let challengeJson: RawChallengeResponse = {};
  let challengeLastErr: unknown = null;

  for (let attempt = 0; attempt <= challengeBackoff.length; attempt++) {
    try {
      challengeRes = await fetch("/api/x402/alpha-feed", {
        method: "GET",
        cache: "no-store",
      });
      challengeJson = (await challengeRes
        .json()
        .catch(() => ({}))) as RawChallengeResponse;
      if (
        (challengeRes.status === 503 || challengeRes.status === 429) &&
        attempt < challengeBackoff.length
      ) {
        const waitMs = resolveHttpRetryDelayMs(
          challengeBackoff[attempt]!,
          challengeRes,
        );
        await sleepWithAbort(waitMs);
        continue;
      }
      break;
    } catch (err) {
      challengeLastErr = err;
      if (attempt >= challengeBackoff.length) {
        throw err;
      }
      await sleepWithAbort(challengeBackoff[attempt]!);
    }
  }

  if (!challengeRes) {
    throw challengeLastErr instanceof Error
      ? challengeLastErr
      : new Error("Failed to fetch x402 payment challenge.");
  }

  if (challengeRes.status !== 402) {
    throw new Error(
      challengeJson.error ??
        `Expected HTTP 402 Payment Required (got ${challengeRes.status}).`,
    );
  }

  if (
    !challengeJson.amount ||
    !challengeJson.recipient ||
    !challengeJson.mint ||
    !challengeJson.invoiceHash ||
    !challengeJson.resourceUri
  ) {
    throw new Error("HTTP 402 challenge response is missing required fields.");
  }

  const amountBigInt = BigInt(challengeJson.amount);
  const recipientPk = new PublicKey(challengeJson.recipient);
  const mintPk = new PublicKey(challengeJson.mint);
  const invoiceHashBytes = hexToBytes32(challengeJson.invoiceHash);
  const resourceUri = truncateUtf8Bytes(
    challengeJson.resourceUri,
    MAX_URI_BYTES,
  );
  const destinationAtaPk = challengeJson.destinationTokenAccount
    ? new PublicKey(challengeJson.destinationTokenAccount)
    : deriveAssociatedTokenAddress(recipientPk, mintPk);

  onPhaseChange("bootstrapping_sol");
  const agentBalance = await connection.getBalance(
    agentKeypair.publicKey,
    "confirmed",
  );
  if (agentBalance < AGENT_SOL_MIN_LAMPORTS) {
    await requestBootstrapSol({
      ownerAddress: ownerPublicKey.toBase58(),
      agentAddress: agentKeypair.publicKey.toBase58(),
    });
  }

  onPhaseChange("settling_onchain");
  const vaultPolicyPk = new PublicKey(vaultPreview.vaultPolicy);
  const vaultAuthorityPk = new PublicKey(vaultPreview.vaultAuthority);

  const isInlineWhitelisted = onChainPolicy.whitelist.some((pk) =>
    pk.equals(recipientPk),
  );
  let whitelistEntryPk: PublicKey | null = null;
  if (!isInlineWhitelisted) {
    const [candidatePda] = deriveWhitelistEntryPdaBrowser(
      vaultPolicyPk,
      recipientPk,
      PUBLIC_APP_CONFIG.aegisProgramId,
    );
    const wlAccountInfo = await connection.getAccountInfo(
      candidatePda,
      "confirmed",
    );
    if (
      wlAccountInfo &&
      wlAccountInfo.owner.equals(PUBLIC_APP_CONFIG.aegisProgramId)
    ) {
      try {
        const decodedWl = decodeWhitelistEntryAccount(wlAccountInfo.data);
        if (
          decodedWl.vaultPolicy.equals(vaultPolicyPk) &&
          decodedWl.recipient.equals(recipientPk)
        ) {
          whitelistEntryPk = candidatePda;
        }
      } catch {
        // Ignore malformed or wrong-discriminator account
      }
    }
  }

  const [paymentReceiptPda] = deriveReceiptPdaBrowser(
    vaultPolicyPk,
    invoiceHashBytes,
    PUBLIC_APP_CONFIG.aegisProgramId,
  );

  const ix = buildExecuteX402PaymentInstruction({
    agentSigner: agentKeypair.publicKey,
    vaultPolicy: vaultPolicyPk,
    vaultAuthority: vaultAuthorityPk,
    vaultTokenAccount: onChainPolicy.vaultTokenAccount,
    recipient: recipientPk,
    destinationTokenAccount: destinationAtaPk,
    paymentReceipt: paymentReceiptPda,
    amount: amountBigInt,
    invoiceHash: invoiceHashBytes,
    resourceUri,
    whitelistEntry: whitelistEntryPk,
    programId: PUBLIC_APP_CONFIG.aegisProgramId,
  });

  const latestBlockhash = await connection.getLatestBlockhash("confirmed");
  const tx = new Transaction({
    feePayer: agentKeypair.publicKey,
    blockhash: latestBlockhash.blockhash,
    lastValidBlockHeight: latestBlockhash.lastValidBlockHeight,
  }).add(ix);
  tx.sign(agentKeypair);

  const signature = await connection.sendRawTransaction(tx.serialize(), {
    preflightCommitment: "confirmed",
  });
  const confirmation = await confirmTransactionSafely(
    connection,
    {
      signature,
      blockhash: latestBlockhash.blockhash,
      lastValidBlockHeight: latestBlockhash.lastValidBlockHeight,
    },
    "confirmed",
  );
  if (confirmation.value.err) {
    throw new Error(
      `On-chain x402 settlement failed: ${JSON.stringify(confirmation.value.err)}`,
    );
  }

  onPhaseChange("verifying_receipt");
  const proof: X402PaymentProof = {
    signature,
    receiptPda: paymentReceiptPda.toBase58(),
    invoiceHash: challengeJson.invoiceHash,
    vaultPolicy: vaultPolicyPk.toBase58(),
    amount: amountBigInt.toString(),
    recipient: recipientPk.toBase58(),
    mint: mintPk.toBase58(),
  };

  const xPaymentHeader = encodeXPaymentHeaderBrowser(proof);
  let unlockedRes: Response | null = null;
  let unlockedJson: Record<string, unknown> = {};
  let verifyLastErr: unknown = null;

  for (let attempt = 0; attempt <= verifyBackoff.length; attempt++) {
    try {
      unlockedRes = await fetch("/api/x402/alpha-feed", {
        method: "GET",
        cache: "no-store",
        headers: {
          "X-PAYMENT": xPaymentHeader,
        },
      });
      unlockedJson = (await unlockedRes
        .json()
        .catch(() => ({}))) as Record<string, unknown>;

      if (unlockedRes.ok) {
        break;
      }

      const isTransientStatus = TRANSIENT_VERIFY_STATUSES.has(
        unlockedRes.status,
      );
      const isReceiptLag =
        unlockedRes.status === 402 &&
        unlockedJson.code === "PAYMENT_RECEIPT_NOT_FOUND";

      if (
        (isTransientStatus || isReceiptLag) &&
        attempt < verifyBackoff.length
      ) {
        const waitMs = resolveHttpRetryDelayMs(
          verifyBackoff[attempt]!,
          unlockedRes,
        );
        await sleepWithAbort(waitMs);
        continue;
      }
      break;
    } catch (err) {
      verifyLastErr = err;
      if (attempt >= verifyBackoff.length) {
        throw err;
      }
      await sleepWithAbort(verifyBackoff[attempt]!);
    }
  }

  if (!unlockedRes) {
    throw verifyLastErr instanceof Error
      ? verifyLastErr
      : new Error("Merchant X-PAYMENT verification request failed.");
  }

  if (!unlockedRes.ok) {
    throw new Error(
      typeof unlockedJson.error === "string"
        ? unlockedJson.error
        : `Merchant rejected X-PAYMENT proof (${unlockedRes.status}).`,
    );
  }

  const elapsed =
    (typeof performance !== "undefined" ? performance.now() : Date.now()) -
    startedAt;

  return {
    signature,
    receiptPda: paymentReceiptPda.toBase58(),
    invoiceHash: challengeJson.invoiceHash,
    vaultPolicy: vaultPolicyPk.toBase58(),
    amount: amountBigInt.toString(),
    amountFormatted:
      challengeJson.amountFormatted ??
      `${formatTokenUnits(amountBigInt, 6, 2)} dUSDC`,
    recipient: recipientPk.toBase58(),
    mint: mintPk.toBase58(),
    resourceUri,
    latencyMs: Math.max(1, Math.round(elapsed)),
    payload: unlockedJson,
  };
}

export interface X402ReplayRejectionTrace {
  readonly invoiceHash: string;
  readonly receiptPda: string;
  readonly errorCode: string;
  readonly tokensMoved: "0.00 dUSDC";
  readonly latencyMs: number;
}

export async function simulateDuplicateInvoiceReplay(params: {
  connection: Connection;
  vaultPreview: VaultPreviewAddresses;
  onChainPolicy: DecodedVaultPolicy;
  agentKeypair: Keypair;
  settledTrace: X402SettlementTrace;
}): Promise<X402ReplayRejectionTrace> {
  const { connection, vaultPreview, onChainPolicy, agentKeypair, settledTrace } =
    params;
  const startedAt =
    typeof performance !== "undefined" ? performance.now() : Date.now();

  const vaultPolicyPk = new PublicKey(vaultPreview.vaultPolicy);
  const vaultAuthorityPk = new PublicKey(vaultPreview.vaultAuthority);
  const recipientPk = new PublicKey(settledTrace.recipient);
  const mintPk = new PublicKey(settledTrace.mint);
  const destinationAtaPk = deriveAssociatedTokenAddress(recipientPk, mintPk);
  const invoiceHashBytes = hexToBytes32(settledTrace.invoiceHash);
  const receiptPda = new PublicKey(settledTrace.receiptPda);

  const isInlineWhitelisted = onChainPolicy.whitelist.some((pk) =>
    pk.equals(recipientPk),
  );
  const whitelistEntryPk = isInlineWhitelisted
    ? null
    : deriveWhitelistEntryPdaBrowser(
        vaultPolicyPk,
        recipientPk,
        PUBLIC_APP_CONFIG.aegisProgramId,
      )[0];

  const ix = buildExecuteX402PaymentInstruction({
    agentSigner: agentKeypair.publicKey,
    vaultPolicy: vaultPolicyPk,
    vaultAuthority: vaultAuthorityPk,
    vaultTokenAccount: onChainPolicy.vaultTokenAccount,
    recipient: recipientPk,
    destinationTokenAccount: destinationAtaPk,
    paymentReceipt: receiptPda,
    amount: BigInt(settledTrace.amount),
    invoiceHash: invoiceHashBytes,
    resourceUri: truncateUtf8Bytes(settledTrace.resourceUri, MAX_URI_BYTES),
    whitelistEntry: whitelistEntryPk,
    programId: PUBLIC_APP_CONFIG.aegisProgramId,
  });

  const latest = await connection.getLatestBlockhash("confirmed");
  const tx = new Transaction({
    feePayer: agentKeypair.publicKey,
    blockhash: latest.blockhash,
    lastValidBlockHeight: latest.lastValidBlockHeight,
  }).add(ix);
  tx.sign(agentKeypair);

  const sim = await connection.simulateTransaction(tx);
  if (!sim.value.err) {
    throw new Error(
      "Unexpected simulation pass: duplicate invoice hash was not rejected.",
    );
  }

  const elapsed =
    (typeof performance !== "undefined" ? performance.now() : Date.now()) -
    startedAt;

  return {
    invoiceHash: settledTrace.invoiceHash,
    receiptPda: settledTrace.receiptPda,
    errorCode: "AccountAlreadyInUse (0x0)",
    tokensMoved: "0.00 dUSDC",
    latencyMs: Math.max(1, Math.round(elapsed)),
  };
}
