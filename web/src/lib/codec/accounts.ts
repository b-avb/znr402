import {
  MAX_URI_BYTES,
  MAX_VAULT_NAME_BYTES,
  MAX_WHITELIST_LEN,
  SECONDS_PER_DAY,
} from "@aegis402/mcp/types";
import type { PublicKey } from "@solana/web3.js";
import { bytesToHex } from "@/lib/x402-browser";
import {
  assertDiscriminator,
  readI64LE,
  readPubkey,
  readU32LE,
  readU64LE,
} from "./primitives";

export const PAYMENT_RECEIPT_MIN_BYTES = 189;
export const PAYMENT_RECEIPT_SPACE = 317;

const ACCOUNT_VAULT_POLICY_DISCRIMINATOR = new Uint8Array([
  114, 95, 33, 99, 228, 82, 116, 98,
]);
const ACCOUNT_PAYMENT_RECEIPT_DISCRIMINATOR = new Uint8Array([
  168, 198, 209, 4, 60, 235, 126, 109,
]);

export interface DecodedVaultPolicy {
  readonly owner: PublicKey;
  readonly agentSigner: PublicKey;
  readonly tokenMint: PublicKey;
  readonly vaultTokenAccount: PublicKey;
  readonly vaultName: string;
  readonly maxPerTx: bigint;
  readonly dailyCap: bigint;
  readonly spentInWindow: bigint;
  readonly windowStartTs: bigint;
  readonly isFrozen: boolean;
  readonly whitelist: PublicKey[];
  readonly totalSettled: bigint;
  readonly quarantineCount: bigint;
  readonly policyBump: number;
  readonly authorityBump: number;
}

export interface DecodedPaymentReceipt {
  readonly vaultPolicy: PublicKey;
  readonly agentSigner: PublicKey;
  readonly recipient: PublicKey;
  readonly tokenMint: PublicKey;
  readonly amount: bigint;
  readonly invoiceHash: Uint8Array;
  readonly invoiceHashHex: string;
  readonly resourceUri: string;
  readonly paidAt: bigint;
  readonly bump: number;
}

export interface DecodedSplTokenAccount {
  readonly mint: PublicKey;
  readonly owner: PublicKey;
  readonly amount: bigint;
}

export function decodeVaultPolicyAccount(raw: Uint8Array): DecodedVaultPolicy {
  if (raw.byteLength < 8 + 32 * 4 + 4 + 8 * 4 + 1 + 4 + 8 * 2 + 2) {
    throw new Error("Account data is too short to be a VaultPolicy.");
  }
  assertDiscriminator(raw, ACCOUNT_VAULT_POLICY_DISCRIMINATOR, "VaultPolicy");

  let offset = 8;
  const owner = readPubkey(raw, offset);
  offset += 32;
  const agentSigner = readPubkey(raw, offset);
  offset += 32;
  const tokenMint = readPubkey(raw, offset);
  offset += 32;
  const vaultTokenAccount = readPubkey(raw, offset);
  offset += 32;

  const nameLen = readU32LE(raw, offset);
  offset += 4;
  if (nameLen > MAX_VAULT_NAME_BYTES || offset + nameLen > raw.byteLength) {
    throw new Error("Invalid VaultPolicy.vault_name length.");
  }
  const vaultName = new TextDecoder().decode(
    raw.subarray(offset, offset + nameLen),
  );
  offset += nameLen;

  const maxPerTx = readU64LE(raw, offset);
  offset += 8;
  const dailyCap = readU64LE(raw, offset);
  offset += 8;
  const spentInWindow = readU64LE(raw, offset);
  offset += 8;
  const windowStartTs = readI64LE(raw, offset);
  offset += 8;

  if (offset + 1 > raw.byteLength) {
    throw new Error("Unexpected EOF reading is_frozen.");
  }
  const isFrozen = raw[offset] !== 0;
  offset += 1;

  const whitelistLen = readU32LE(raw, offset);
  offset += 4;
  if (
    whitelistLen > MAX_WHITELIST_LEN ||
    offset + whitelistLen * 32 > raw.byteLength
  ) {
    throw new Error("Invalid VaultPolicy.whitelist length.");
  }
  const whitelist: PublicKey[] = [];
  for (let i = 0; i < whitelistLen; i++) {
    whitelist.push(readPubkey(raw, offset));
    offset += 32;
  }

  const totalSettled = readU64LE(raw, offset);
  offset += 8;
  const quarantineCount = readU64LE(raw, offset);
  offset += 8;

  if (offset + 2 > raw.byteLength) {
    throw new Error("Unexpected EOF reading bumps.");
  }
  const policyBump = raw[offset]!;
  const authorityBump = raw[offset + 1]!;

  return {
    owner,
    agentSigner,
    tokenMint,
    vaultTokenAccount,
    vaultName,
    maxPerTx,
    dailyCap,
    spentInWindow,
    windowStartTs,
    isFrozen,
    whitelist,
    totalSettled,
    quarantineCount,
    policyBump,
    authorityBump,
  };
}

export function decodePaymentReceiptAccount(
  raw: Uint8Array,
): DecodedPaymentReceipt {
  if (raw.byteLength < PAYMENT_RECEIPT_MIN_BYTES) {
    throw new Error("Account data is too short to be a PaymentReceipt.");
  }
  assertDiscriminator(
    raw,
    ACCOUNT_PAYMENT_RECEIPT_DISCRIMINATOR,
    "PaymentReceipt",
  );

  let offset = 8;
  const vaultPolicy = readPubkey(raw, offset);
  offset += 32;
  const agentSigner = readPubkey(raw, offset);
  offset += 32;
  const recipient = readPubkey(raw, offset);
  offset += 32;
  const tokenMint = readPubkey(raw, offset);
  offset += 32;

  const amount = readU64LE(raw, offset);
  offset += 8;

  const invoiceHash = raw.slice(offset, offset + 32);
  offset += 32;

  const uriLen = readU32LE(raw, offset);
  offset += 4;
  if (uriLen > MAX_URI_BYTES || offset + uriLen + 9 > raw.byteLength) {
    throw new Error("Invalid PaymentReceipt.resource_uri length.");
  }
  const resourceUri = new TextDecoder("utf-8", { fatal: true }).decode(
    raw.subarray(offset, offset + uriLen),
  );
  offset += uriLen;

  const paidAt = readI64LE(raw, offset);
  offset += 8;

  if (offset + 1 > raw.byteLength) {
    throw new Error("Unexpected EOF reading PaymentReceipt.bump.");
  }
  const bump = raw[offset]!;

  return {
    vaultPolicy,
    agentSigner,
    recipient,
    tokenMint,
    amount,
    invoiceHash,
    invoiceHashHex: bytesToHex(invoiceHash),
    resourceUri,
    paidAt,
    bump,
  };
}

export function decodeSplTokenAccount(raw: Uint8Array): DecodedSplTokenAccount {
  if (raw.byteLength < 72) {
    throw new Error("Account data is too short to be an SPL TokenAccount.");
  }
  const mint = readPubkey(raw, 0);
  const owner = readPubkey(raw, 32);
  const amount = readU64LE(raw, 64);
  return { mint, owner, amount };
}

export function computeRemainingDailyBudget(
  policy: DecodedVaultPolicy,
  nowUnixSec = BigInt(Math.floor(Date.now() / 1000)),
): bigint {
  const elapsed =
    nowUnixSec > policy.windowStartTs ? nowUnixSec - policy.windowStartTs : 0n;
  const effectiveSpent =
    elapsed >= SECONDS_PER_DAY ? 0n : policy.spentInWindow;
  return policy.dailyCap > effectiveSpent
    ? policy.dailyCap - effectiveSpent
    : 0n;
}
