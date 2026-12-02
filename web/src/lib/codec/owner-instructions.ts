import { deriveVaultAddresses } from "@znr402/mcp/pda";
import {
  AEGIS402_PROGRAM_ID,
  MAX_VAULT_NAME_BYTES,
  MAX_WHITELIST_LEN,
} from "@znr402/mcp/types";
import {
  PublicKey,
  SYSVAR_RENT_PUBKEY,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  SPL_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  assertU64,
  writeU32LE,
  writeU64LE,
} from "./primitives";

const IX_INITIALIZE_VAULT = new Uint8Array([
  48, 191, 163, 44, 71, 129, 63, 164,
]);
const IX_UPDATE_POLICY = new Uint8Array([212, 245, 246, 7, 163, 151, 18, 57]);
const IX_SET_FREEZE = new Uint8Array([202, 80, 109, 208, 130, 144, 26, 233]);
const IX_WITHDRAW_OWNER = new Uint8Array([
  229, 130, 29, 107, 229, 152, 167, 190,
]);
const IX_RESET_DAILY_WINDOW = new Uint8Array([
  72, 25, 60, 144, 31, 67, 66, 106,
]);
const IX_CLOSE_PAYMENT_RECEIPT = new Uint8Array([
  192, 42, 180, 252, 51, 166, 11, 158,
]);
const IX_UPSERT_WHITELIST_CAP = new Uint8Array([
  87, 176, 112, 212, 38, 58, 222, 56,
]);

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
  if (
    nameBytes.byteLength === 0 ||
    nameBytes.byteLength > MAX_VAULT_NAME_BYTES
  ) {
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

export function encodeResetDailyWindowData(): Uint8Array {
  return new Uint8Array(IX_RESET_DAILY_WINDOW);
}

export function encodeClosePaymentReceiptData(): Uint8Array {
  return new Uint8Array(IX_CLOSE_PAYMENT_RECEIPT);
}

export function encodeUpsertWhitelistCapData(params: {
  recipient: PublicKey;
  maxPerTx: bigint;
}): Uint8Array {
  if (params.recipient.equals(PublicKey.default)) {
    throw new Error("Allowlist cannot include the default zero address.");
  }
  assertU64(params.maxPerTx, "maxPerTx");
  const out = new Uint8Array(8 + 32 + 8);
  out.set(IX_UPSERT_WHITELIST_CAP, 0);
  out.set(params.recipient.toBytes(), 8);
  writeU64LE(out, 40, params.maxPerTx);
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
  tokenProgramId?: PublicKey;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? AEGIS402_PROGRAM_ID;
  const tokenProgramId = params.tokenProgramId ?? SPL_TOKEN_PROGRAM_ID;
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
      { pubkey: tokenProgramId, isSigner: false, isWritable: false },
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

export function buildResetDailyWindowInstruction(params: {
  owner: PublicKey;
  vaultPolicy: PublicKey;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? AEGIS402_PROGRAM_ID;
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: params.owner, isSigner: true, isWritable: false },
      { pubkey: params.vaultPolicy, isSigner: false, isWritable: true },
    ],
    data: Buffer.from(encodeResetDailyWindowData()),
  });
}

export function buildClosePaymentReceiptInstruction(params: {
  owner: PublicKey;
  vaultPolicy: PublicKey;
  paymentReceipt: PublicKey;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? AEGIS402_PROGRAM_ID;
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: params.owner, isSigner: true, isWritable: true },
      { pubkey: params.vaultPolicy, isSigner: false, isWritable: false },
      { pubkey: params.paymentReceipt, isSigner: false, isWritable: true },
    ],
    data: Buffer.from(encodeClosePaymentReceiptData()),
  });
}

export function buildWithdrawOwnerInstruction(params: {
  owner: PublicKey;
  vaultPolicy: PublicKey;
  vaultAuthority: PublicKey;
  vaultTokenAccount: PublicKey;
  ownerTokenAccount: PublicKey;
  amount: bigint;
  tokenProgramId?: PublicKey;
  tokenMint?: PublicKey;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? AEGIS402_PROGRAM_ID;
  const tokenProgramId = params.tokenProgramId ?? SPL_TOKEN_PROGRAM_ID;
  const keys = [
    { pubkey: params.owner, isSigner: true, isWritable: false },
    { pubkey: params.vaultPolicy, isSigner: false, isWritable: false },
    { pubkey: params.vaultAuthority, isSigner: false, isWritable: false },
    { pubkey: params.vaultTokenAccount, isSigner: false, isWritable: true },
    { pubkey: params.ownerTokenAccount, isSigner: false, isWritable: true },
    { pubkey: tokenProgramId, isSigner: false, isWritable: false },
  ];
  if (tokenProgramId.equals(TOKEN_2022_PROGRAM_ID) && params.tokenMint) {
    keys.push({
      pubkey: params.tokenMint,
      isSigner: false,
      isWritable: false,
    });
  }
  return new TransactionInstruction({
    programId,
    keys,
    data: Buffer.from(encodeWithdrawOwnerData(params.amount)),
  });
}

const IX_ADD_WHITELIST_ENTRY = new Uint8Array([
  150, 200, 2, 55, 226, 43, 50, 203,
]);
const IX_REMOVE_WHITELIST_ENTRY = new Uint8Array([
  134, 164, 192, 96, 65, 236, 254, 209,
]);

export function encodeAddWhitelistEntryData(recipient: PublicKey): Uint8Array {
  if (recipient.equals(PublicKey.default)) {
    throw new Error("Allowlist cannot include the default zero address.");
  }
  const out = new Uint8Array(8 + 32);
  out.set(IX_ADD_WHITELIST_ENTRY, 0);
  out.set(recipient.toBytes(), 8);
  return out;
}

export function encodeRemoveWhitelistEntryData(): Uint8Array {
  return new Uint8Array(IX_REMOVE_WHITELIST_ENTRY);
}

export function buildAddWhitelistEntryInstruction(params: {
  owner: PublicKey;
  vaultPolicy: PublicKey;
  whitelistEntry: PublicKey;
  recipient: PublicKey;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? AEGIS402_PROGRAM_ID;
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: params.owner, isSigner: true, isWritable: true },
      { pubkey: params.vaultPolicy, isSigner: false, isWritable: false },
      { pubkey: params.whitelistEntry, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(encodeAddWhitelistEntryData(params.recipient)),
  });
}

export function buildUpsertWhitelistCapInstruction(params: {
  owner: PublicKey;
  vaultPolicy: PublicKey;
  whitelistEntry: PublicKey;
  recipient: PublicKey;
  maxPerTx: bigint;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? AEGIS402_PROGRAM_ID;
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: params.owner, isSigner: true, isWritable: true },
      { pubkey: params.vaultPolicy, isSigner: false, isWritable: true },
      { pubkey: params.whitelistEntry, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(
      encodeUpsertWhitelistCapData({
        recipient: params.recipient,
        maxPerTx: params.maxPerTx,
      }),
    ),
  });
}

export function buildRemoveWhitelistEntryInstruction(params: {
  owner: PublicKey;
  vaultPolicy: PublicKey;
  whitelistEntry: PublicKey;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? AEGIS402_PROGRAM_ID;
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: params.owner, isSigner: true, isWritable: true },
      { pubkey: params.vaultPolicy, isSigner: false, isWritable: true },
      { pubkey: params.whitelistEntry, isSigner: false, isWritable: true },
    ],
    data: Buffer.from(encodeRemoveWhitelistEntryData()),
  });
}
