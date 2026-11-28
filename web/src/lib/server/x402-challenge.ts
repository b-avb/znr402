import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import type { PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { z } from "zod";
import type { FaucetRuntimeAssets } from "@/lib/server/faucet";
import { bytesToHex, hexToBytes32 } from "@/lib/x402-browser";
import { assertNodeServerRuntime, pubkeyStringSchema } from "./http";

assertNodeServerRuntime("web/src/lib/server/x402-challenge.ts");

export const ALPHA_FEED_RESOURCE_URI = "/api/x402/alpha-feed";
export const ALPHA_FEED_AMOUNT_RAW = 2_000_000n;
export const ALPHA_FEED_AMOUNT_FORMATTED = "2.00 dUSDC";
export const CHALLENGE_TTL_SEC = 300;
export const MAX_CLOCK_SKEW_SEC = 30;

const MAX_XPAYMENT_HEADER_CHARS = 4096;
const STRICT_BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;
const HEX_64_REGEX = /^(?:0x)?([0-9a-fA-F]{64})$/;
const POSITIVE_UINT_REGEX = /^[1-9]\d*$/;
const U64_MAX = 0xffff_ffff_ffff_ffffn;

const CHALLENGE_DOMAIN_TAG = "aegis402:x402:challenge:v1";
const HMAC_KEY_DOMAIN_TAG = "aegis402:x402:challenge-hmac:v1";

function deriveChallengeHmacKey(
  assets: FaucetRuntimeAssets,
  envOverride: NodeJS.ProcessEnv = process.env,
): Buffer {
  const customSecret =
    envOverride.ZNR402_X402_CHALLENGE_SECRET?.trim() ||
    envOverride.AEGIS402_X402_CHALLENGE_SECRET?.trim();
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

  const nonce = params.nonce ? Buffer.from(params.nonce) : randomBytes(8);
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

export function verifyChallengeInvoiceHash(params: {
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
      message:
        "x402 invoice hash failed cryptographic authenticity verification.",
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

export type ValidatedXPaymentProof = z.infer<typeof xPaymentProofSchema>;

export function parseAndValidateXPaymentHeader(rawHeader: string):
  | {
      readonly ok: true;
      readonly proof: ValidatedXPaymentProof;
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
