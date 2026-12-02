import {
  MAX_REASON_BYTES,
  MAX_URI_BYTES,
  MAX_VAULT_NAME_BYTES,
  MAX_WHITELIST_LEN,
  SECONDS_PER_DAY,
} from "@znr402/mcp/types";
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
export const QUARANTINE_REQUEST_MIN_BYTES = 142;
export const QUARANTINE_REQUEST_SPACE = 270;

const ACCOUNT_VAULT_POLICY_DISCRIMINATOR = new Uint8Array([
  114, 95, 33, 99, 228, 82, 116, 98,
]);
const ACCOUNT_PAYMENT_RECEIPT_DISCRIMINATOR = new Uint8Array([
  168, 198, 209, 4, 60, 235, 126, 109,
]);
const ACCOUNT_QUARANTINE_REQUEST_DISCRIMINATOR = new Uint8Array([
  94, 232, 49, 38, 159, 63, 243, 125,
]);

export type QuarantineStatusVariant = "Pending" | "Approved" | "Rejected";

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

export interface DecodedQuarantineRequest {
  readonly vaultPolicy: PublicKey;
  readonly requestId: bigint;
  readonly proposedRecipient: PublicKey;
  readonly amount: bigint;
  readonly invoiceHash: Uint8Array;
  readonly invoiceHashHex: string;
  readonly reason: string;
  readonly status: QuarantineStatusVariant;
  readonly createdAt: bigint;
  readonly resolvedAt: bigint;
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
  const vaultName = new TextDecoder("utf-8", { fatal: true }).decode(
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
  const frozenByte = raw[offset]!;
  if (frozenByte !== 0 && frozenByte !== 1) {
    throw new Error(
      `Invalid boolean byte for VaultPolicy.is_frozen (${frozenByte}).`,
    );
  }
  const isFrozen = frozenByte === 1;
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

export function decodeQuarantineRequestAccount(
  raw: Uint8Array,
): DecodedQuarantineRequest {
  if (raw.byteLength < QUARANTINE_REQUEST_MIN_BYTES) {
    throw new Error("Account data is too short to be a QuarantineRequest.");
  }
  assertDiscriminator(
    raw,
    ACCOUNT_QUARANTINE_REQUEST_DISCRIMINATOR,
    "QuarantineRequest",
  );

  let offset = 8;
  const vaultPolicy = readPubkey(raw, offset);
  offset += 32;
  const requestId = readU64LE(raw, offset);
  offset += 8;
  const proposedRecipient = readPubkey(raw, offset);
  offset += 32;
  const amount = readU64LE(raw, offset);
  offset += 8;
  const invoiceHash = raw.slice(offset, offset + 32);
  offset += 32;

  const reasonLen = readU32LE(raw, offset);
  offset += 4;
  if (
    reasonLen > MAX_REASON_BYTES ||
    offset + reasonLen + 1 + 8 * 2 + 1 > raw.byteLength
  ) {
    throw new Error("Invalid QuarantineRequest.reason length.");
  }
  const reason = new TextDecoder("utf-8", { fatal: true }).decode(
    raw.subarray(offset, offset + reasonLen),
  );
  offset += reasonLen;

  const statusByte = raw[offset]!;
  offset += 1;
  let status: QuarantineStatusVariant;
  if (statusByte === 0) {
    status = "Pending";
  } else if (statusByte === 1) {
    status = "Approved";
  } else if (statusByte === 2) {
    status = "Rejected";
  } else {
    throw new Error(`Invalid QuarantineRequest.status variant (${statusByte}).`);
  }

  const createdAt = readI64LE(raw, offset);
  offset += 8;
  const resolvedAt = readI64LE(raw, offset);
  offset += 8;
  const bump = raw[offset]!;

  return {
    vaultPolicy,
    requestId,
    proposedRecipient,
    amount,
    invoiceHash,
    invoiceHashHex: bytesToHex(invoiceHash),
    reason,
    status,
    createdAt,
    resolvedAt,
    bump,
  };
}

export const SPL_TOKEN_ACCOUNT_BYTES = 165;

export function decodeSplTokenAccount(raw: Uint8Array): DecodedSplTokenAccount {
  if (raw.byteLength < SPL_TOKEN_ACCOUNT_BYTES) {
    throw new Error(
      `Invalid SPL TokenAccount byte length (${raw.byteLength}; expected 165).`,
    );
  }
  const accountState = raw[108];
  if (accountState !== 1 && accountState !== 2) {
    throw new Error(
      `Uninitialized or invalid SPL TokenAccount state (${String(accountState)}).`,
    );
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
  const windowResetPending =
    nowUnixSec > policy.windowStartTs &&
    nowUnixSec - policy.windowStartTs > SECONDS_PER_DAY;
  const effectiveSpent = windowResetPending ? 0n : policy.spentInWindow;
  return policy.dailyCap > effectiveSpent
    ? policy.dailyCap - effectiveSpent
    : 0n;
}

export const WHITELIST_ENTRY_LEGACY_SPACE = 8 + 32 + 32 + 8 + 1;
export const WHITELIST_ENTRY_SPACE = WHITELIST_ENTRY_LEGACY_SPACE + 8;
export const WHITELIST_ENTRY_DISCRIMINATOR = new Uint8Array([
  51, 70, 173, 81, 219, 192, 234, 62,
]);
export const PAYMENT_RECEIPT_DISCRIMINATOR = new Uint8Array([
  168, 198, 209, 4, 60, 235, 126, 109,
]);

export interface DecodedWhitelistEntry {
  readonly vaultPolicy: PublicKey;
  readonly recipient: PublicKey;
  readonly addedAt: bigint;
  readonly bump: number;
  readonly maxPerTx: bigint;
}

export function decodeWhitelistEntryAccount(
  raw: Uint8Array,
): DecodedWhitelistEntry {
  if (raw.byteLength < WHITELIST_ENTRY_LEGACY_SPACE) {
    throw new Error("Account data is too short to be a WhitelistEntry.");
  }
  assertDiscriminator(raw, WHITELIST_ENTRY_DISCRIMINATOR, "WhitelistEntry");
  const vaultPolicy = readPubkey(raw, 8);
  const recipient = readPubkey(raw, 40);
  const addedAt = readI64LE(raw, 72);
  const bump = raw[80]!;
  const maxPerTx =
    raw.byteLength >= WHITELIST_ENTRY_SPACE ? readU64LE(raw, 81) : 0n;
  return {
    vaultPolicy,
    recipient,
    addedAt,
    bump,
    maxPerTx,
  };
}
