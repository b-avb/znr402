import { deriveVaultAddresses } from "@aegis402/mcp/pda";
import {
  AEGIS402_PROGRAM_ID,
  AEGIS_SEEDS,
  MAX_URI_BYTES,
  MAX_VAULT_NAME_BYTES,
  MAX_WHITELIST_LEN,
  SECONDS_PER_DAY,
} from "@aegis402/mcp/types";
import {
  PublicKey,
  SYSVAR_RENT_PUBKEY,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import { bytesToHex } from "@/lib/x402-browser";

export const SPL_TOKEN_PROGRAM_ID = new PublicKey(
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
);

export const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey(
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
);

export const PAYMENT_RECEIPT_MIN_BYTES = 189;
export const PAYMENT_RECEIPT_SPACE = 317;

const IX_INITIALIZE_VAULT = new Uint8Array([
  48, 191, 163, 44, 71, 129, 63, 164,
]);
const IX_UPDATE_POLICY = new Uint8Array([212, 245, 246, 7, 163, 151, 18, 57]);
const IX_SET_FREEZE = new Uint8Array([202, 80, 109, 208, 130, 144, 26, 233]);
const IX_WITHDRAW_OWNER = new Uint8Array([
  229, 130, 29, 107, 229, 152, 167, 190,
]);
const IX_EXECUTE_X402_PAYMENT = new Uint8Array([
  121, 36, 238, 3, 84, 29, 176, 37,
]);

const ACCOUNT_VAULT_POLICY_DISCRIMINATOR = new Uint8Array([
  114, 95, 33, 99, 228, 82, 116, 98,
]);
const ACCOUNT_PAYMENT_RECEIPT_DISCRIMINATOR = new Uint8Array([
  168, 198, 209, 4, 60, 235, 126, 109,
]);

const U64_MAX = 0xffff_ffff_ffff_ffffn;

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

function assertU64(value: bigint, field: string): void {
  if (value < 0n || value > U64_MAX) {
    throw new Error(`${field} must be a valid unsigned 64-bit integer.`);
  }
}

function writeU32LE(target: Uint8Array, offset: number, value: number): number {
  const view = new DataView(
    target.buffer,
    target.byteOffset,
    target.byteLength,
  );
  view.setUint32(offset, value >>> 0, true);
  return offset + 4;
}

function writeU64LE(target: Uint8Array, offset: number, value: bigint): number {
  assertU64(value, "u64");
  const view = new DataView(
    target.buffer,
    target.byteOffset,
    target.byteLength,
  );
  view.setBigUint64(offset, value, true);
  return offset + 8;
}

function readU32LE(source: Uint8Array, offset: number): number {
  if (offset + 4 > source.byteLength) {
    throw new Error("Unexpected EOF while reading u32.");
  }
  const view = new DataView(
    source.buffer,
    source.byteOffset,
    source.byteLength,
  );
  return view.getUint32(offset, true);
}

function readU64LE(source: Uint8Array, offset: number): bigint {
  if (offset + 8 > source.byteLength) {
    throw new Error("Unexpected EOF while reading u64.");
  }
  const view = new DataView(
    source.buffer,
    source.byteOffset,
    source.byteLength,
  );
  return view.getBigUint64(offset, true);
}

function readI64LE(source: Uint8Array, offset: number): bigint {
  if (offset + 8 > source.byteLength) {
    throw new Error("Unexpected EOF while reading i64.");
  }
  const view = new DataView(
    source.buffer,
    source.byteOffset,
    source.byteLength,
  );
  return view.getBigInt64(offset, true);
}

function readPubkey(source: Uint8Array, offset: number): PublicKey {
  if (offset + 32 > source.byteLength) {
    throw new Error("Unexpected EOF while reading PublicKey.");
  }
  return new PublicKey(source.subarray(offset, offset + 32));
}

function validatePolicyArgs(params: {
  agentSigner: PublicKey;
  maxPerTx: bigint;
  dailyCap: bigint;
  whitelist: readonly PublicKey[];
}): void {
  if (params.agentSigner.equals(PublicKey.default)) {
    throw new Error("Agent signer cannot be the default system address.");
  }
  assertU64(params.maxPerTx, "maxPerTx");
  assertU64(params.dailyCap, "dailyCap");
  if (params.maxPerTx <= 0n) {
    throw new Error("Per-transaction limit must be greater than zero.");
  }
  if (params.dailyCap < params.maxPerTx) {
    throw new Error(
      "24-hour spending cap must be greater than or equal to the per-transaction limit.",
    );
  }
  if (params.whitelist.length > MAX_WHITELIST_LEN) {
    throw new Error(
      `Inline allowlist supports at most ${MAX_WHITELIST_LEN} addresses.`,
    );
  }
  const seen = new Set<string>();
  for (const entry of params.whitelist) {
    if (entry.equals(PublicKey.default)) {
      throw new Error("Allowlist cannot include the default address.");
    }
    const base58 = entry.toBase58();
    if (seen.has(base58)) {
      throw new Error(`Duplicate allowlist address: ${base58}`);
    }
    seen.add(base58);
  }
}

export function encodeInitializeVaultData(params: {
  vaultName: string;
  agentSigner: PublicKey;
  maxPerTx: bigint;
  dailyCap: bigint;
  initialWhitelist: readonly PublicKey[];
}): Uint8Array {
  const nameBytes = new TextEncoder().encode(params.vaultName);
  if (nameBytes.byteLength === 0 || nameBytes.byteLength > MAX_VAULT_NAME_BYTES) {
    throw new Error(
      `Vault name must be between 1 and ${MAX_VAULT_NAME_BYTES} UTF-8 bytes.`,
    );
  }
  validatePolicyArgs({
    agentSigner: params.agentSigner,
    maxPerTx: params.maxPerTx,
    dailyCap: params.dailyCap,
    whitelist: params.initialWhitelist,
  });

  const totalLen =
    8 +
    4 +
    nameBytes.byteLength +
    32 +
    8 +
    8 +
    4 +
    32 * params.initialWhitelist.length;
  const out = new Uint8Array(totalLen);
  out.set(IX_INITIALIZE_VAULT, 0);
  let offset = 8;
  offset = writeU32LE(out, offset, nameBytes.byteLength);
  out.set(nameBytes, offset);
  offset += nameBytes.byteLength;
  out.set(params.agentSigner.toBytes(), offset);
  offset += 32;
  offset = writeU64LE(out, offset, params.maxPerTx);
  offset = writeU64LE(out, offset, params.dailyCap);
  offset = writeU32LE(out, offset, params.initialWhitelist.length);
  for (const pk of params.initialWhitelist) {
    out.set(pk.toBytes(), offset);
    offset += 32;
  }
  return out;
}

export function encodeUpdatePolicyData(params: {
  newAgentSigner: PublicKey;
  newMaxPerTx: bigint;
  newDailyCap: bigint;
  newWhitelist: readonly PublicKey[];
}): Uint8Array {
  validatePolicyArgs({
    agentSigner: params.newAgentSigner,
    maxPerTx: params.newMaxPerTx,
    dailyCap: params.newDailyCap,
    whitelist: params.newWhitelist,
  });

  const totalLen = 8 + 32 + 8 + 8 + 4 + 32 * params.newWhitelist.length;
  const out = new Uint8Array(totalLen);
  out.set(IX_UPDATE_POLICY, 0);
  let offset = 8;
  out.set(params.newAgentSigner.toBytes(), offset);
  offset += 32;
  offset = writeU64LE(out, offset, params.newMaxPerTx);
  offset = writeU64LE(out, offset, params.newDailyCap);
  offset = writeU32LE(out, offset, params.newWhitelist.length);
  for (const pk of params.newWhitelist) {
    out.set(pk.toBytes(), offset);
    offset += 32;
  }
  return out;
}

export function encodeSetFreezeData(isFrozen: boolean): Uint8Array {
  const out = new Uint8Array(9);
  out.set(IX_SET_FREEZE, 0);
  out[8] = isFrozen ? 1 : 0;
  return out;
}

export function encodeWithdrawOwnerData(amount: bigint): Uint8Array {
  assertU64(amount, "amount");
  if (amount <= 0n) {
    throw new Error("Withdrawal amount must be greater than zero.");
  }
  const out = new Uint8Array(16);
  out.set(IX_WITHDRAW_OWNER, 0);
  writeU64LE(out, 8, amount);
  return out;
}

export function buildInitializeVaultInstruction(params: {
  owner: PublicKey;
  tokenMint: PublicKey;
  vaultName: string;
  agentSigner: PublicKey;
  maxPerTx: bigint;
  dailyCap: bigint;
  initialWhitelist: readonly PublicKey[];
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? AEGIS402_PROGRAM_ID;
  const derived = deriveVaultAddresses(
    params.owner,
    params.vaultName,
    programId,
  );
  const data = encodeInitializeVaultData({
    vaultName: params.vaultName,
    agentSigner: params.agentSigner,
    maxPerTx: params.maxPerTx,
    dailyCap: params.dailyCap,
    initialWhitelist: params.initialWhitelist,
  });

  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: params.owner, isSigner: true, isWritable: true },
      { pubkey: params.tokenMint, isSigner: false, isWritable: false },
      { pubkey: derived.vaultPolicy, isSigner: false, isWritable: true },
      { pubkey: derived.vaultAuthority, isSigner: false, isWritable: false },
      { pubkey: derived.vaultTokenAccount, isSigner: false, isWritable: true },
      { pubkey: SPL_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(data),
  });
}

export function buildUpdatePolicyInstruction(params: {
  owner: PublicKey;
  vaultPolicy: PublicKey;
  newAgentSigner: PublicKey;
  newMaxPerTx: bigint;
  newDailyCap: bigint;
  newWhitelist: readonly PublicKey[];
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? AEGIS402_PROGRAM_ID;
  const data = encodeUpdatePolicyData({
    newAgentSigner: params.newAgentSigner,
    newMaxPerTx: params.newMaxPerTx,
    newDailyCap: params.newDailyCap,
    newWhitelist: params.newWhitelist,
  });

  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: params.owner, isSigner: true, isWritable: false },
      { pubkey: params.vaultPolicy, isSigner: false, isWritable: true },
    ],
    data: Buffer.from(data),
  });
}

export function buildSetFreezeInstruction(params: {
  owner: PublicKey;
  vaultPolicy: PublicKey;
  isFrozen: boolean;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? AEGIS402_PROGRAM_ID;
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: params.owner, isSigner: true, isWritable: false },
      { pubkey: params.vaultPolicy, isSigner: false, isWritable: true },
    ],
    data: Buffer.from(encodeSetFreezeData(params.isFrozen)),
  });
}

export function buildWithdrawOwnerInstruction(params: {
  owner: PublicKey;
  vaultPolicy: PublicKey;
  vaultAuthority: PublicKey;
  vaultTokenAccount: PublicKey;
  ownerTokenAccount: PublicKey;
  amount: bigint;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? AEGIS402_PROGRAM_ID;
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: params.owner, isSigner: true, isWritable: false },
      { pubkey: params.vaultPolicy, isSigner: false, isWritable: false },
      { pubkey: params.vaultAuthority, isSigner: false, isWritable: false },
      { pubkey: params.vaultTokenAccount, isSigner: false, isWritable: true },
      { pubkey: params.ownerTokenAccount, isSigner: false, isWritable: true },
      { pubkey: SPL_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(encodeWithdrawOwnerData(params.amount)),
  });
}

export function deriveAssociatedTokenAddress(
  owner: PublicKey,
  mint: PublicKey,
): PublicKey {
  const [ata] = PublicKey.findProgramAddressSync(
    [owner.toBytes(), SPL_TOKEN_PROGRAM_ID.toBytes(), mint.toBytes()],
    ASSOCIATED_TOKEN_PROGRAM_ID,
  );
  return ata;
}

export function buildCreateAssociatedTokenAccountIdempotentInstruction(params: {
  payer: PublicKey;
  associatedToken: PublicKey;
  owner: PublicKey;
  mint: PublicKey;
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: ASSOCIATED_TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: params.payer, isSigner: true, isWritable: true },
      { pubkey: params.associatedToken, isSigner: false, isWritable: true },
      { pubkey: params.owner, isSigner: false, isWritable: false },
      { pubkey: params.mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: SPL_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    // Associated Token Account Program instruction index 1 = CreateIdempotent
    data: Buffer.from(new Uint8Array([1])),
  });
}

export function decodeVaultPolicyAccount(raw: Uint8Array): DecodedVaultPolicy {
  if (raw.byteLength < 8 + 32 * 4 + 4 + 8 * 4 + 1 + 4 + 8 * 2 + 2) {
    throw new Error("Account data is too short to be a VaultPolicy.");
  }
  for (let i = 0; i < 8; i++) {
    if (raw[i] !== ACCOUNT_VAULT_POLICY_DISCRIMINATOR[i]) {
      throw new Error("Account discriminator does not match VaultPolicy.");
    }
  }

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

export function deriveReceiptPdaBrowser(
  vaultPolicy: PublicKey,
  invoiceHash32: Uint8Array,
  programId: PublicKey = AEGIS402_PROGRAM_ID,
): [PublicKey, number] {
  if (invoiceHash32.byteLength !== 32) {
    throw new Error("invoiceHash must be exactly 32 bytes.");
  }
  return PublicKey.findProgramAddressSync(
    [
      new TextEncoder().encode(AEGIS_SEEDS.X402_RECEIPT),
      vaultPolicy.toBytes(),
      invoiceHash32,
    ],
    programId,
  );
}

export function deriveWhitelistEntryPdaBrowser(
  vaultPolicy: PublicKey,
  recipient: PublicKey,
  programId: PublicKey = AEGIS402_PROGRAM_ID,
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [
      new TextEncoder().encode(AEGIS_SEEDS.WHITELIST),
      vaultPolicy.toBytes(),
      recipient.toBytes(),
    ],
    programId,
  );
}

export function encodeExecuteX402PaymentData(params: {
  amount: bigint;
  invoiceHash: Uint8Array;
  resourceUri: string;
}): Uint8Array {
  assertU64(params.amount, "amount");
  if (params.amount <= 0n) {
    throw new Error("Payment amount must be greater than zero.");
  }
  if (params.invoiceHash.byteLength !== 32) {
    throw new Error("invoiceHash must be exactly 32 bytes.");
  }
  const uriBytes = new TextEncoder().encode(params.resourceUri);
  if (uriBytes.byteLength > MAX_URI_BYTES) {
    throw new Error(
      `Resource URI must be ${MAX_URI_BYTES} UTF-8 bytes or fewer.`,
    );
  }

  const out = new Uint8Array(8 + 8 + 32 + 4 + uriBytes.byteLength);
  out.set(IX_EXECUTE_X402_PAYMENT, 0);
  writeU64LE(out, 8, params.amount);
  out.set(params.invoiceHash, 16);
  writeU32LE(out, 48, uriBytes.byteLength);
  out.set(uriBytes, 52);
  return out;
}

export function buildExecuteX402PaymentInstruction(params: {
  agentSigner: PublicKey;
  vaultPolicy: PublicKey;
  vaultAuthority: PublicKey;
  vaultTokenAccount: PublicKey;
  recipient: PublicKey;
  destinationTokenAccount: PublicKey;
  paymentReceipt: PublicKey;
  amount: bigint;
  invoiceHash: Uint8Array;
  resourceUri: string;
  whitelistEntry?: PublicKey | null;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? AEGIS402_PROGRAM_ID;
  const data = encodeExecuteX402PaymentData({
    amount: params.amount,
    invoiceHash: params.invoiceHash,
    resourceUri: params.resourceUri,
  });

  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: params.agentSigner, isSigner: true, isWritable: true },
      { pubkey: params.vaultPolicy, isSigner: false, isWritable: true },
      { pubkey: params.vaultAuthority, isSigner: false, isWritable: false },
      { pubkey: params.vaultTokenAccount, isSigner: false, isWritable: true },
      { pubkey: params.recipient, isSigner: false, isWritable: false },
      {
        pubkey: params.destinationTokenAccount,
        isSigner: false,
        isWritable: true,
      },
      { pubkey: params.paymentReceipt, isSigner: false, isWritable: true },
      { pubkey: SPL_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      {
        pubkey: params.whitelistEntry ?? programId,
        isSigner: false,
        isWritable: false,
      },
    ],
    data: Buffer.from(data),
  });
}

export function decodePaymentReceiptAccount(
  raw: Uint8Array,
): DecodedPaymentReceipt {
  if (raw.byteLength < PAYMENT_RECEIPT_MIN_BYTES) {
    throw new Error("Account data is too short to be a PaymentReceipt.");
  }
  for (let i = 0; i < 8; i++) {
    if (raw[i] !== ACCOUNT_PAYMENT_RECEIPT_DISCRIMINATOR[i]) {
      throw new Error("Account discriminator does not match PaymentReceipt.");
    }
  }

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
