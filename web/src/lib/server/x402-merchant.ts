import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Connection, PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { NextResponse } from "next/server";
import { z } from "zod";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import {
  type FaucetRuntimeAssets,
  ensureFaucetAssetsOnChain,
  getServerSolanaRpcUrl,
  loadFaucetRuntimeAssets,
} from "@/lib/server/faucet";
import {
  PAYMENT_RECEIPT_MIN_BYTES,
  decodePaymentReceiptAccount,
  deriveReceiptPdaBrowser,
} from "@/lib/vault-codec";
import { bytesToHex, hexToBytes32 } from "@/lib/x402-browser";

if (typeof window !== "undefined" && !process?.versions?.node) {
  throw new Error(
    "web/src/lib/server/x402-merchant.ts is a server-only module.",
  );
}

export const ALPHA_FEED_RESOURCE_URI = "/api/x402/alpha-feed";
export const ALPHA_FEED_AMOUNT_RAW = 2_000_000n;
export const ALPHA_FEED_AMOUNT_FORMATTED = "2.00 dUSDC";
export const CHALLENGE_TTL_SEC = 300;
export const MAX_CLOCK_SKEW_SEC = 30;
const PENDING_LOCK_STALE_MS = 15_000;
const MAX_XPAYMENT_HEADER_CHARS = 4096;
const MAX_REPLAY_STORE_ENTRIES = 10_000;
const STRICT_BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;
const HEX_64_REGEX = /^(?:0x)?([0-9a-fA-F]{64})$/;
const POSITIVE_UINT_REGEX = /^[1-9]\d*$/;
const U64_MAX = 0xffff_ffff_ffff_ffffn;

const CHALLENGE_DOMAIN_TAG = "aegis402:x402:challenge:v1";
const HMAC_KEY_DOMAIN_TAG = "aegis402:x402:challenge-hmac:v1";
const PAYMENT_RECEIPT_DISCRIMINATOR = Buffer.from([
  168, 198, 209, 4, 60, 235, 126, 109,
]);

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, max-age=0",
} as const;

export type ReplayEntryStatus = "pending" | "redeemed";

export interface ReplayEntry {
  readonly status: ReplayEntryStatus;
  readonly expiresAtSec: number;
  readonly acquiredAtMs: number;
}

export interface X402ReplayStore {
  tryAcquirePending(
    keys: readonly string[],
    nowSec: number,
    expiresAtSec: number,
    nowMs?: number,
  ):
    | { readonly ok: true }
    | {
        readonly ok: false;
        readonly reason: "already_redeemed" | "in_progress" | "store_full";
      };
  markRedeemed(
    keys: readonly string[],
    expiresAtSec: number,
    nowMs?: number,
  ): void;
  releasePending(keys: readonly string[]): void;
  clear(): void;
}

interface GlobalMerchantStoreState {
  readonly replayMap: Map<string, ReplayEntry>;
  readonly rateLimitBuckets: Map<string, number[]>;
}

const GLOBAL_STORE_SYMBOL = Symbol.for("aegis402.x402.merchantStore.v1");

function getGlobalMerchantStoreState(): GlobalMerchantStoreState {
  const host = globalThis as Record<symbol, GlobalMerchantStoreState | undefined>;
  const existing = host[GLOBAL_STORE_SYMBOL];
  if (existing) {
    return existing;
  }
  const created: GlobalMerchantStoreState = {
    replayMap: new Map<string, ReplayEntry>(),
    rateLimitBuckets: new Map<string, number[]>(),
  };
  host[GLOBAL_STORE_SYMBOL] = created;
  return created;
}

function pruneReplayMap(
  map: Map<string, ReplayEntry>,
  nowSec: number,
  nowMs: number,
): void {
  for (const [key, entry] of map.entries()) {
    if (
      (entry.status === "redeemed" && entry.expiresAtSec < nowSec) ||
      (entry.status === "pending" &&
        nowMs - entry.acquiredAtMs > PENDING_LOCK_STALE_MS)
    ) {
      map.delete(key);
    }
  }
}

export function createGlobalReplayStore(): X402ReplayStore {
  return {
    tryAcquirePending(keys, nowSec, expiresAtSec, nowMs = Date.now()) {
      const { replayMap } = getGlobalMerchantStoreState();
      pruneReplayMap(replayMap, nowSec, nowMs);

      for (const key of keys) {
        const existing = replayMap.get(key);
        if (existing) {
          return {
            ok: false,
            reason:
              existing.status === "redeemed"
                ? "already_redeemed"
                : "in_progress",
          };
        }
      }

      if (replayMap.size + keys.length > MAX_REPLAY_STORE_ENTRIES) {
        return { ok: false, reason: "store_full" };
      }

      const pendingEntry: ReplayEntry = {
        status: "pending",
        expiresAtSec,
        acquiredAtMs: nowMs,
      };
      for (const key of keys) {
        replayMap.set(key, pendingEntry);
      }
      return { ok: true };
    },

    markRedeemed(keys, expiresAtSec, nowMs = Date.now()) {
      const { replayMap } = getGlobalMerchantStoreState();
      const redeemedEntry: ReplayEntry = {
        status: "redeemed",
        expiresAtSec,
        acquiredAtMs: nowMs,
      };
      for (const key of keys) {
        replayMap.set(key, redeemedEntry);
      }
    },

    releasePending(keys) {
      const { replayMap } = getGlobalMerchantStoreState();
      for (const key of keys) {
        const entry = replayMap.get(key);
        if (entry?.status === "pending") {
          replayMap.delete(key);
        }
      }
    },

    clear() {
      getGlobalMerchantStoreState().replayMap.clear();
    },
  };
}

export function resetX402MerchantStateForTests(): void {
  const state = getGlobalMerchantStoreState();
  state.replayMap.clear();
  state.rateLimitBuckets.clear();
}

export function checkAlphaFeedRateLimit(
  bucketKey: string,
  maxRequests = 60,
  windowMs = 60_000,
  nowMs = Date.now(),
): { readonly allowed: boolean; readonly retryAfterSec: number } {
  const { rateLimitBuckets } = getGlobalMerchantStoreState();
  const existing = rateLimitBuckets.get(bucketKey) ?? [];
  const cutoff = nowMs - windowMs;
  const recent = existing.filter((ts) => ts > cutoff);

  if (recent.length >= maxRequests) {
    const oldest = recent[0] ?? nowMs;
    const retryAfterSec = Math.max(
      1,
      Math.ceil((oldest + windowMs - nowMs) / 1000),
    );
    rateLimitBuckets.set(bucketKey, recent);
    return { allowed: false, retryAfterSec };
  }

  recent.push(nowMs);
  rateLimitBuckets.set(bucketKey, recent);
  return { allowed: true, retryAfterSec: 0 };
}

function deriveChallengeHmacKey(
  assets: FaucetRuntimeAssets,
  envOverride: NodeJS.ProcessEnv = process.env,
): Buffer {
  const customSecret = envOverride.AEGIS402_X402_CHALLENGE_SECRET?.trim();
  const hasher = createHash("sha256").update(HMAC_KEY_DOMAIN_TAG, "utf8");
  if (customSecret && customSecret.length > 0) {
    hasher.update(customSecret, "utf8");
  } else {
    hasher.update(assets.authority.secretKey);
  }
  return hasher.digest();
}

function computeChallengeMacTag(params: {
  hmacKey: Buffer;
  issuedAtBe: Uint8Array;
  nonce: Uint8Array;
  amount: bigint;
  recipient: PublicKey;
  mint: PublicKey;
  resourceUri: string;
}): Buffer {
  const amountLe = Buffer.alloc(8);
  amountLe.writeBigUInt64LE(params.amount, 0);

  const mac = createHmac("sha256", params.hmacKey)
    .update(CHALLENGE_DOMAIN_TAG, "utf8")
    .update(params.issuedAtBe)
    .update(params.nonce)
    .update(amountLe)
    .update(params.recipient.toBytes())
    .update(params.mint.toBytes())
    .update(params.resourceUri, "utf8")
    .digest();

  return mac.subarray(0, 16);
}

export function issueChallengeInvoiceHash(params: {
  assets: FaucetRuntimeAssets;
  nowSec?: number;
  nonce?: Uint8Array;
  amount?: bigint;
  resourceUri?: string;
  envOverride?: NodeJS.ProcessEnv;
}): {
  readonly invoiceHashBytes: Uint8Array;
  readonly invoiceHashHex: string;
  readonly issuedAtSec: number;
} {
  const issuedAtSec = Math.floor(params.nowSec ?? Date.now() / 1000);
  const issuedAtBuf = Buffer.alloc(8);
  issuedAtBuf.writeBigUInt64BE(BigInt(issuedAtSec), 0);

  const nonce = params.nonce
    ? Buffer.from(params.nonce)
    : randomBytes(8);
  if (nonce.byteLength !== 8) {
    throw new Error("Challenge nonce must be 8 bytes.");
  }

  const hmacKey = deriveChallengeHmacKey(params.assets, params.envOverride);
  const tag = computeChallengeMacTag({
    hmacKey,
    issuedAtBe: issuedAtBuf,
    nonce,
    amount: params.amount ?? ALPHA_FEED_AMOUNT_RAW,
    recipient: params.assets.demoMerchant,
    mint: params.assets.dusdcMint,
    resourceUri: params.resourceUri ?? ALPHA_FEED_RESOURCE_URI,
  });

  const combined = new Uint8Array(32);
  combined.set(issuedAtBuf, 0);
  combined.set(nonce, 8);
  combined.set(tag, 16);

  return {
    invoiceHashBytes: combined,
    invoiceHashHex: bytesToHex(combined),
    issuedAtSec,
  };
}

function verifyChallengeInvoiceHash(params: {
  invoiceHashBytes: Uint8Array;
  assets: FaucetRuntimeAssets;
  nowSec: number;
  amount?: bigint;
  resourceUri?: string;
  envOverride?: NodeJS.ProcessEnv;
}):
  | { readonly ok: true; readonly issuedAtSec: number }
  | {
      readonly ok: false;
      readonly status: 402 | 403;
      readonly code: "FORGED_INVOICE_HASH" | "EXPIRED_INVOICE_HASH";
      readonly message: string;
    } {
  if (params.invoiceHashBytes.byteLength !== 32) {
    return {
      ok: false,
      status: 403,
      code: "FORGED_INVOICE_HASH",
      message: "Invalid x402 invoice hash length.",
    };
  }

  const issuedAtBe = params.invoiceHashBytes.subarray(0, 8);
  const nonce = params.invoiceHashBytes.subarray(8, 16);
  const providedTag = Buffer.from(params.invoiceHashBytes.subarray(16, 32));

  const hmacKey = deriveChallengeHmacKey(params.assets, params.envOverride);
  const expectedTag = computeChallengeMacTag({
    hmacKey,
    issuedAtBe,
    nonce,
    amount: params.amount ?? ALPHA_FEED_AMOUNT_RAW,
    recipient: params.assets.demoMerchant,
    mint: params.assets.dusdcMint,
    resourceUri: params.resourceUri ?? ALPHA_FEED_RESOURCE_URI,
  });

  if (!timingSafeEqual(providedTag, expectedTag)) {
    return {
      ok: false,
      status: 403,
      code: "FORGED_INVOICE_HASH",
      message: "x402 invoice hash failed cryptographic authenticity verification.",
    };
  }

  const issuedAtBig = Buffer.from(issuedAtBe).readBigUInt64BE(0);
  const nowBig = BigInt(params.nowSec);

  if (issuedAtBig > nowBig + BigInt(MAX_CLOCK_SKEW_SEC)) {
    return {
      ok: false,
      status: 403,
      code: "FORGED_INVOICE_HASH",
      message: "x402 invoice hash timestamp is invalid.",
    };
  }

  if (nowBig - issuedAtBig > BigInt(CHALLENGE_TTL_SEC)) {
    return {
      ok: false,
      status: 402,
      code: "EXPIRED_INVOICE_HASH",
      message: "x402 payment challenge has expired. Request a new 402 invoice.",
    };
  }

  return {
    ok: true,
    issuedAtSec: Number(issuedAtBig),
  };
}

const pubkeyStringSchema = z
  .string()
  .trim()
  .min(32)
  .max(44)
  .refine((val) => {
    try {
      new PublicKey(val);
      return true;
    } catch {
      return false;
    }
  }, "Invalid Solana base58 public key.");

const xPaymentProofSchema = z.object({
  signature: z
    .string()
    .trim()
    .min(64)
    .max(128)
    .refine((val) => {
      try {
        return bs58.decode(val).byteLength === 64;
      } catch {
        return false;
      }
    }, "Invalid 64-byte Solana transaction signature."),
  receiptPda: pubkeyStringSchema,
  invoiceHash: z
    .string()
    .trim()
    .regex(HEX_64_REGEX, "invoiceHash must be a 64-character hex digest."),
  vaultPolicy: pubkeyStringSchema,
  amount: z
    .string()
    .trim()
    .regex(POSITIVE_UINT_REGEX, "amount must be a positive base-10 integer.")
    .refine((val) => {
      try {
        const n = BigInt(val);
        return n > 0n && n <= U64_MAX;
      } catch {
        return false;
      }
    }, "amount must fit inside unsigned 64-bit integer range."),
  recipient: pubkeyStringSchema,
  mint: pubkeyStringSchema,
});

function parseAndValidateXPaymentHeader(rawHeader: string):
  | {
      readonly ok: true;
      readonly proof: z.infer<typeof xPaymentProofSchema>;
      readonly invoiceHashBytes: Uint8Array;
      readonly invoiceHashHex: string;
    }
  | {
      readonly ok: false;
      readonly code: "INVALID_XPAYMENT_FORMAT" | "INVALID_XPAYMENT_SCHEMA";
      readonly message: string;
    } {
  const trimmed = rawHeader.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_XPAYMENT_HEADER_CHARS ||
    trimmed.length % 4 !== 0 ||
    !STRICT_BASE64_REGEX.test(trimmed)
  ) {
    return {
      ok: false,
      code: "INVALID_XPAYMENT_FORMAT",
      message: "X-PAYMENT header must be a valid base64 payload.",
    };
  }

  let parsedJson: unknown;
  try {
    const decodedBytes = Buffer.from(trimmed, "base64");
    const utf8Text = new TextDecoder("utf-8", { fatal: true }).decode(
      decodedBytes,
    );
    parsedJson = JSON.parse(utf8Text);
  } catch {
    return {
      ok: false,
      code: "INVALID_XPAYMENT_FORMAT",
      message: "X-PAYMENT header must decode to valid UTF-8 JSON.",
    };
  }

  const parsed = xPaymentProofSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return {
      ok: false,
      code: "INVALID_XPAYMENT_SCHEMA",
      message:
        parsed.error.issues[0]?.message ??
        "X-PAYMENT proof is missing required fields.",
    };
  }

  const invoiceHashBytes = hexToBytes32(parsed.data.invoiceHash);
  return {
    ok: true,
    proof: parsed.data,
    invoiceHashBytes,
    invoiceHashHex: bytesToHex(invoiceHashBytes),
  };
}

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  extraHeaders?: Record<string, string>,
): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: {
      ...NO_STORE_HEADERS,
      ...extraHeaders,
    },
  });
}

function getClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0]?.trim() || "unknown";
  }
  return request.headers.get("x-real-ip")?.trim() || "local";
}

export interface AlphaFeedHandlerDeps {
  readonly connection?: Connection;
  readonly assets?: FaucetRuntimeAssets | null;
  readonly nowSec?: () => number;
  readonly replayStore?: X402ReplayStore;
  readonly programId?: PublicKey;
  readonly ensureAssets?: (
    connection: Connection,
    assets: FaucetRuntimeAssets,
  ) => Promise<void>;
  readonly envOverride?: NodeJS.ProcessEnv;
}

export async function handleAlphaFeedRequest(
  request: Request,
  deps: AlphaFeedHandlerDeps = {},
): Promise<NextResponse> {
  const clientIp = getClientIp(request);
  const rateCheck = checkAlphaFeedRateLimit(`alpha-feed:${clientIp}`);
  if (!rateCheck.allowed) {
    return jsonResponse(
      {
        error: "Rate limit exceeded. Please retry shortly.",
        code: "RATE_LIMITED",
      },
      429,
      { "Retry-After": String(rateCheck.retryAfterSec) },
    );
  }

  const assets =
    deps.assets !== undefined
      ? deps.assets
      : loadFaucetRuntimeAssets(deps.envOverride);
  if (!assets) {
    return jsonResponse(
      {
        error: "Merchant settlement service is not configured.",
        code: "MERCHANT_UNCONFIGURED",
      },
      503,
    );
  }

  const connection =
    deps.connection ??
    new Connection(getServerSolanaRpcUrl(deps.envOverride), "confirmed");
  const programId = deps.programId ?? PUBLIC_APP_CONFIG.aegisProgramId;
  const nowSec = Math.floor(deps.nowSec ? deps.nowSec() : Date.now() / 1000);
  const replayStore = deps.replayStore ?? createGlobalReplayStore();

  const xPaymentHeader = request.headers.get("x-payment");
  if (xPaymentHeader === null) {
    try {
      const ensureFn = deps.ensureAssets ?? ensureFaucetAssetsOnChain;
      await ensureFn(connection, assets);
    } catch {
      return jsonResponse(
        {
          error: "Unable to prepare x402 payment challenge on Solana Devnet.",
          code: "CHALLENGE_PREP_FAILED",
        },
        503,
      );
    }

    const challenge = issueChallengeInvoiceHash({
      assets,
      nowSec,
      amount: ALPHA_FEED_AMOUNT_RAW,
      resourceUri: ALPHA_FEED_RESOURCE_URI,
      envOverride: deps.envOverride,
    });

    const destinationTokenAccount = getAssociatedTokenAddressSync(
      assets.dusdcMint,
      assets.demoMerchant,
      false,
      TOKEN_PROGRAM_ID,
    ).toBase58();

    const recipient = assets.demoMerchant.toBase58();
    const mint = assets.dusdcMint.toBase58();
    const amountStr = ALPHA_FEED_AMOUNT_RAW.toString();

    return jsonResponse(
      {
        error: "Payment Required",
        scheme: "aegis402-x402",
        network: "solana-devnet",
        amount: amountStr,
        amountFormatted: ALPHA_FEED_AMOUNT_FORMATTED,
        recipient,
        mint,
        destinationTokenAccount,
        invoiceHash: challenge.invoiceHashHex,
        resourceUri: ALPHA_FEED_RESOURCE_URI,
        expiresAt: challenge.issuedAtSec + CHALLENGE_TTL_SEC,
      },
      402,
      {
        "x-payment-amount": amountStr,
        "x-payment-recipient": recipient,
        "x-payment-mint": mint,
        "x-payment-invoice-hash": challenge.invoiceHashHex,
        "x-payment-token-account": destinationTokenAccount,
        "x-payment-resource-uri": ALPHA_FEED_RESOURCE_URI,
      },
    );
  }

  // Vector (1): Strict X-PAYMENT format & Zod schema validation
  const parsedProof = parseAndValidateXPaymentHeader(xPaymentHeader);
  if (!parsedProof.ok) {
    return jsonResponse(
      {
        error: parsedProof.message,
        code: parsedProof.code,
      },
      400,
    );
  }

  const { proof, invoiceHashBytes, invoiceHashHex } = parsedProof;
  const proofVaultPolicyPk = new PublicKey(proof.vaultPolicy);
  const proofReceiptPdaPk = new PublicKey(proof.receiptPda);
  const proofRecipientPk = new PublicKey(proof.recipient);
  const proofMintPk = new PublicKey(proof.mint);
  const proofAmount = BigInt(proof.amount);

  if (!proofMintPk.equals(assets.dusdcMint)) {
    return jsonResponse(
      {
        error: "Payment proof token mint does not match Devnet dUSDC.",
        code: "RECEIPT_MINT_MISMATCH",
      },
      402,
    );
  }

  if (!proofRecipientPk.equals(assets.demoMerchant)) {
    return jsonResponse(
      {
        error: "Payment proof recipient does not match merchant wallet.",
        code: "RECEIPT_RECIPIENT_MISMATCH",
      },
      402,
    );
  }

  if (proofAmount < ALPHA_FEED_AMOUNT_RAW) {
    return jsonResponse(
      {
        error: "Payment amount is below the required 2.00 dUSDC invoice.",
        code: "INSUFFICIENT_PAYMENT_AMOUNT",
      },
      402,
    );
  }

  // Vector (6a): Self-authenticating HMAC & TTL verification
  const challengeCheck = verifyChallengeInvoiceHash({
    invoiceHashBytes,
    assets,
    nowSec,
    amount: ALPHA_FEED_AMOUNT_RAW,
    resourceUri: ALPHA_FEED_RESOURCE_URI,
    envOverride: deps.envOverride,
  });
  if (!challengeCheck.ok) {
    return jsonResponse(
      {
        error: challengeCheck.message,
        code: challengeCheck.code,
      },
      challengeCheck.status,
    );
  }

  // Vector (6b): Canonical PaymentReceipt PDA derivation check
  const [expectedReceiptPda, expectedBump] = deriveReceiptPdaBrowser(
    proofVaultPolicyPk,
    invoiceHashBytes,
    programId,
  );
  if (!expectedReceiptPda.equals(proofReceiptPdaPk)) {
    return jsonResponse(
      {
        error:
          "PaymentReceipt PDA does not match derived seeds for vaultPolicy and invoiceHash.",
        code: "RECEIPT_PDA_MISMATCH",
      },
      403,
    );
  }

  // Vector (7): Synchronous atomic lock BEFORE any RPC await (TOCTOU protection)
  const lockExpiresAtSec =
    challengeCheck.issuedAtSec + CHALLENGE_TTL_SEC + MAX_CLOCK_SKEW_SEC;
  const lockKeys = [
    `invoice:${invoiceHashHex}`,
    `receipt:${proofReceiptPdaPk.toBase58()}`,
  ];
  const lockResult = replayStore.tryAcquirePending(
    lockKeys,
    nowSec,
    lockExpiresAtSec,
  );
  if (!lockResult.ok) {
    if (lockResult.reason === "store_full") {
      return jsonResponse(
        {
          error: "Replay protection store capacity reached. Retry shortly.",
          code: "REPLAY_STORE_BUSY",
        },
        503,
      );
    }
    return jsonResponse(
      {
        error:
          lockResult.reason === "already_redeemed"
            ? "This x402 PaymentReceipt proof has already been redeemed."
            : "Redemption for this x402 PaymentReceipt is already in progress.",
        code:
          lockResult.reason === "already_redeemed"
            ? "PAYMENT_PROOF_ALREADY_REDEEMED"
            : "PAYMENT_REDEMPTION_IN_PROGRESS",
      },
      409,
    );
  }

  try {
    const accountInfo = await connection.getAccountInfo(
      proofReceiptPdaPk,
      "confirmed",
    );

    // Vector (2): Non-existent on-chain PaymentReceipt PDA
    if (!accountInfo || accountInfo.data.byteLength === 0) {
      replayStore.releasePending(lockKeys);
      return jsonResponse(
        {
          error: "On-chain PaymentReceipt PDA was not found on Solana Devnet.",
          code: "PAYMENT_RECEIPT_NOT_FOUND",
        },
        402,
      );
    }

    // Vector (3): Account owner spoofing check
    if (!accountInfo.owner.equals(programId)) {
      replayStore.releasePending(lockKeys);
      return jsonResponse(
        {
          error: "PaymentReceipt account is not owned by the Aegis402 program.",
          code: "INVALID_RECEIPT_OWNER",
        },
        403,
      );
    }

    // Vector (4): Discriminator confusion & fixed-SPACE layout validation
    const rawData = new Uint8Array(accountInfo.data);
    if (rawData.byteLength < PAYMENT_RECEIPT_MIN_BYTES) {
      replayStore.releasePending(lockKeys);
      return jsonResponse(
        {
          error: "Account data is too short to be a valid PaymentReceipt.",
          code: "MALFORMED_RECEIPT_ACCOUNT",
        },
        403,
      );
    }

    const accountDisc = Buffer.from(rawData.subarray(0, 8));
    if (!timingSafeEqual(accountDisc, PAYMENT_RECEIPT_DISCRIMINATOR)) {
      replayStore.releasePending(lockKeys);
      return jsonResponse(
        {
          error: "Account discriminator does not match PaymentReceipt.",
          code: "INVALID_RECEIPT_DISCRIMINATOR",
        },
        403,
      );
    }

    let decoded;
    try {
      decoded = decodePaymentReceiptAccount(rawData);
    } catch {
      replayStore.releasePending(lockKeys);
      return jsonResponse(
        {
          error: "Failed to decode on-chain PaymentReceipt account layout.",
          code: "MALFORMED_RECEIPT_ACCOUNT",
        },
        403,
      );
    }

    if (
      decoded.bump !== expectedBump ||
      !timingSafeEqual(
        Buffer.from(decoded.invoiceHash),
        Buffer.from(invoiceHashBytes),
      )
    ) {
      replayStore.releasePending(lockKeys);
      return jsonResponse(
        {
          error: "On-chain PaymentReceipt seeds do not match the submitted challenge.",
          code: "RECEIPT_PDA_MISMATCH",
        },
        403,
      );
    }

    // Vector (5): On-chain field invariants (vault_policy, token_mint, recipient, amount, resource_uri)
    if (!decoded.vaultPolicy.equals(proofVaultPolicyPk)) {
      replayStore.releasePending(lockKeys);
      return jsonResponse(
        {
          error: "On-chain PaymentReceipt vault_policy does not match proof.",
          code: "RECEIPT_VAULT_MISMATCH",
        },
        403,
      );
    }

    if (!decoded.tokenMint.equals(assets.dusdcMint)) {
      replayStore.releasePending(lockKeys);
      return jsonResponse(
        {
          error: "On-chain PaymentReceipt token_mint is not Devnet dUSDC.",
          code: "RECEIPT_MINT_MISMATCH",
        },
        402,
      );
    }

    if (!decoded.recipient.equals(assets.demoMerchant)) {
      replayStore.releasePending(lockKeys);
      return jsonResponse(
        {
          error: "On-chain PaymentReceipt recipient does not match merchant.",
          code: "RECEIPT_RECIPIENT_MISMATCH",
        },
        402,
      );
    }

    if (
      decoded.amount < ALPHA_FEED_AMOUNT_RAW ||
      decoded.amount !== proofAmount
    ) {
      replayStore.releasePending(lockKeys);
      return jsonResponse(
        {
          error: "On-chain PaymentReceipt amount is insufficient.",
          code: "INSUFFICIENT_PAYMENT_AMOUNT",
        },
        402,
      );
    }

    if (decoded.resourceUri !== ALPHA_FEED_RESOURCE_URI) {
      replayStore.releasePending(lockKeys);
      return jsonResponse(
        {
          error: "On-chain PaymentReceipt resource_uri does not match this endpoint.",
          code: "RECEIPT_RESOURCE_MISMATCH",
        },
        402,
      );
    }

    // Atomically mark redeemed before returning 200 OK
    replayStore.markRedeemed(lockKeys, lockExpiresAtSec);

    return jsonResponse(
      {
        ok: true,
        verifiedOnChain: true,
        resourceUri: ALPHA_FEED_RESOURCE_URI,
        settlement: {
          signature: proof.signature,
          receiptPda: proofReceiptPdaPk.toBase58(),
          vaultPolicy: decoded.vaultPolicy.toBase58(),
          agentSigner: decoded.agentSigner.toBase58(),
          recipient: decoded.recipient.toBase58(),
          mint: decoded.tokenMint.toBase58(),
          amount: decoded.amount.toString(),
          amountFormatted: ALPHA_FEED_AMOUNT_FORMATTED,
          invoiceHash: decoded.invoiceHashHex,
          resourceUri: decoded.resourceUri,
          paidAt: decoded.paidAt.toString(),
        },
        feed: {
          title: "Solana Institutional Security & Liquidity Alpha",
          generatedAt: new Date(nowSec * 1000).toISOString(),
          network: "solana-devnet",
          signals: [
            {
              venue: "Solana Validator Consensus",
              metric: "x402 Custody Isolation",
              status: "ACTIVE",
              summary:
                "Zero raw private keys exposed in agent runtime; off-curve PDA authority verified.",
            },
            {
              venue: "Devnet SPL Liquidity",
              metric: "dUSDC Settlement Rail",
              status: "NOMINAL",
              summary:
                "Sub-second PaymentReceipt PDA confirmation with single-use replay protection.",
            },
          ],
        },
      },
      200,
    );
  } catch {
    replayStore.releasePending(lockKeys);
    return jsonResponse(
      {
        error: "Unable to verify PaymentReceipt account on Solana Devnet.",
        code: "RPC_VERIFICATION_FAILED",
      },
      503,
    );
  }
}
