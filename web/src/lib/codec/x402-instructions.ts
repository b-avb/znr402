import {
  AEGIS402_PROGRAM_ID,
  AEGIS_SEEDS,
  MAX_URI_BYTES,
} from "@znr402/mcp/types";
import {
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

const IX_EXECUTE_X402_PAYMENT = new Uint8Array([
  121, 36, 238, 3, 84, 29, 176, 37,
]);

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
  tokenProgramId?: PublicKey;
  tokenMint?: PublicKey;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? AEGIS402_PROGRAM_ID;
  const tokenProgramId = params.tokenProgramId ?? SPL_TOKEN_PROGRAM_ID;
  const data = encodeExecuteX402PaymentData({
    amount: params.amount,
    invoiceHash: params.invoiceHash,
    resourceUri: params.resourceUri,
  });

  const keys = [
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
    { pubkey: tokenProgramId, isSigner: false, isWritable: false },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    {
      pubkey: params.whitelistEntry ?? programId,
      isSigner: false,
      isWritable: false,
    },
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
