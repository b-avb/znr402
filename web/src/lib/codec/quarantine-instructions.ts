import {
  AEGIS402_PROGRAM_ID,
  AEGIS_SEEDS,
  MAX_REASON_BYTES,
} from "@znr402/mcp/types";
import {
  type AccountMeta,
  PublicKey,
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
import { deriveReceiptPdaBrowser } from "./x402-instructions";

const IX_CREATE_QUARANTINE_REQUEST = new Uint8Array([
  63, 196, 165, 249, 236, 87, 212, 216,
]);

const IX_RESOLVE_QUARANTINE = new Uint8Array([
  40, 110, 23, 209, 222, 72, 125, 26,
]);

const IX_CLOSE_QUARANTINE = new Uint8Array([
  102, 168, 125, 111, 114, 64, 118, 95,
]);

export function deriveQuarantinePdaBrowser(
  vaultPolicy: PublicKey,
  requestId: bigint,
  programId: PublicKey = AEGIS402_PROGRAM_ID,
): [PublicKey, number] {
  assertU64(requestId, "requestId");
  if (requestId <= 0n) {
    throw new Error("Quarantine requestId must be greater than zero.");
  }
  const idBytes = new Uint8Array(8);
  writeU64LE(idBytes, 0, requestId);

  return PublicKey.findProgramAddressSync(
    [
      new TextEncoder().encode(AEGIS_SEEDS.QUARANTINE),
      vaultPolicy.toBytes(),
      idBytes,
    ],
    programId,
  );
}

export function encodeCreateQuarantineRequestData(params: {
  requestId: bigint;
  amount: bigint;
  invoiceHash: Uint8Array;
  reason: string;
}): Uint8Array {
  assertU64(params.requestId, "requestId");
  if (params.requestId <= 0n) {
    throw new Error("Quarantine requestId must be greater than zero.");
  }
  assertU64(params.amount, "amount");
  if (params.amount <= 0n) {
    throw new Error("Quarantine amount must be greater than zero.");
  }
  if (params.invoiceHash.byteLength !== 32) {
    throw new Error("invoiceHash must be exactly 32 bytes.");
  }
  if (params.reason.trim().length === 0) {
    throw new Error("Quarantine reason cannot be empty or whitespace.");
  }

  const reasonBytes = new TextEncoder().encode(params.reason);
  if (reasonBytes.byteLength > MAX_REASON_BYTES) {
    throw new Error(
      `Quarantine reason must be ${MAX_REASON_BYTES} UTF-8 bytes or fewer.`,
    );
  }

  const out = new Uint8Array(8 + 8 + 8 + 32 + 4 + reasonBytes.byteLength);
  out.set(IX_CREATE_QUARANTINE_REQUEST, 0);
  writeU64LE(out, 8, params.requestId);
  writeU64LE(out, 16, params.amount);
  out.set(params.invoiceHash, 24);
  writeU32LE(out, 56, reasonBytes.byteLength);
  out.set(reasonBytes, 60);
  return out;
}

export function buildCreateQuarantineRequestInstruction(params: {
  agentSigner: PublicKey;
  vaultPolicy: PublicKey;
  proposedRecipient: PublicKey;
  quarantineRequest: PublicKey;
  requestId: bigint;
  amount: bigint;
  invoiceHash: Uint8Array;
  reason: string;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? AEGIS402_PROGRAM_ID;
  const data = encodeCreateQuarantineRequestData({
    requestId: params.requestId,
    amount: params.amount,
    invoiceHash: params.invoiceHash,
    reason: params.reason,
  });

  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: params.agentSigner, isSigner: true, isWritable: true },
      { pubkey: params.vaultPolicy, isSigner: false, isWritable: true },
      { pubkey: params.proposedRecipient, isSigner: false, isWritable: false },
      { pubkey: params.quarantineRequest, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(data),
  });
}

export function encodeResolveQuarantineData(params: {
  approve: boolean;
  freezeAgentOnReject: boolean;
}): Uint8Array {
  const out = new Uint8Array(10);
  out.set(IX_RESOLVE_QUARANTINE, 0);
  out[8] = params.approve ? 1 : 0;
  out[9] = params.freezeAgentOnReject ? 1 : 0;
  return out;
}

export function buildResolveQuarantineInstruction(params: {
  owner: PublicKey;
  vaultPolicy: PublicKey;
  vaultAuthority: PublicKey;
  vaultTokenAccount: PublicKey;
  quarantineRequest: PublicKey;
  destinationTokenAccount: PublicKey;
  approve: boolean;
  freezeAgentOnReject: boolean;
  paymentReceipt?: PublicKey | null;
  invoiceHash?: Uint8Array;
  tokenProgramId?: PublicKey;
  tokenMint?: PublicKey;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? AEGIS402_PROGRAM_ID;
  const tokenProgramId = params.tokenProgramId ?? SPL_TOKEN_PROGRAM_ID;
  const data = encodeResolveQuarantineData({
    approve: params.approve,
    freezeAgentOnReject: params.freezeAgentOnReject,
  });

  let resolvedReceipt: PublicKey;
  if (params.paymentReceipt) {
    resolvedReceipt = params.paymentReceipt;
  } else if (params.invoiceHash) {
    resolvedReceipt = deriveReceiptPdaBrowser(
      params.vaultPolicy,
      params.invoiceHash,
      programId,
    )[0];
  } else {
    throw new Error(
      "buildResolveQuarantineInstruction requires either paymentReceipt or invoiceHash.",
    );
  }

  const keys: AccountMeta[] = [
    { pubkey: params.owner, isSigner: true, isWritable: true },
    { pubkey: params.vaultPolicy, isSigner: false, isWritable: true },
    { pubkey: params.vaultAuthority, isSigner: false, isWritable: false },
    { pubkey: params.vaultTokenAccount, isSigner: false, isWritable: true },
    { pubkey: params.quarantineRequest, isSigner: false, isWritable: true },
    {
      pubkey: params.destinationTokenAccount,
      isSigner: false,
      isWritable: true,
    },
    { pubkey: tokenProgramId, isSigner: false, isWritable: false },
    { pubkey: resolvedReceipt, isSigner: false, isWritable: true },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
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
    data: Buffer.from(data),
  });
}

export function encodeCloseQuarantineData(): Uint8Array {
  return IX_CLOSE_QUARANTINE.slice();
}

export function buildCloseQuarantineInstruction(params: {
  owner: PublicKey;
  vaultPolicy: PublicKey;
  quarantineRequest: PublicKey;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? AEGIS402_PROGRAM_ID;
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: params.owner, isSigner: true, isWritable: true },
      { pubkey: params.vaultPolicy, isSigner: false, isWritable: false },
      { pubkey: params.quarantineRequest, isSigner: false, isWritable: true },
    ],
    data: Buffer.from(encodeCloseQuarantineData()),
  });
}

export function buildRawSplTransferInstruction(params: {
  source: PublicKey;
  destination: PublicKey;
  authority: PublicKey;
  amount: bigint;
  tokenProgramId?: PublicKey;
}): TransactionInstruction {
  assertU64(params.amount, "amount");
  const data = new Uint8Array(9);
  data[0] = 3; // SPL TokenInstruction::Transfer
  writeU64LE(data, 1, params.amount);

  return new TransactionInstruction({
    programId: params.tokenProgramId ?? SPL_TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: params.source, isSigner: false, isWritable: true },
      { pubkey: params.destination, isSigner: false, isWritable: true },
      { pubkey: params.authority, isSigner: true, isWritable: false },
    ],
    data: Buffer.from(data),
  });
}
