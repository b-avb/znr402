import {
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";

export const SPL_TOKEN_PROGRAM_ID = new PublicKey(
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
);

export const TOKEN_2022_PROGRAM_ID = new PublicKey(
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
);

export const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey(
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
);

export function isSupportedSplTokenProgram(owner: PublicKey): boolean {
  return owner.equals(SPL_TOKEN_PROGRAM_ID) || owner.equals(TOKEN_2022_PROGRAM_ID);
}

export const U64_MAX = 0xffff_ffff_ffff_ffffn;

export function assertU64(value: bigint, field: string): void {
  if (value < 0n || value > U64_MAX) {
    throw new Error(`${field} must be a valid unsigned 64-bit integer.`);
  }
}

export function writeU32LE(
  target: Uint8Array,
  offset: number,
  value: number,
): number {
  const view = new DataView(
    target.buffer,
    target.byteOffset,
    target.byteLength,
  );
  view.setUint32(offset, value >>> 0, true);
  return offset + 4;
}

export function writeU64LE(
  target: Uint8Array,
  offset: number,
  value: bigint,
): number {
  assertU64(value, "u64");
  const view = new DataView(
    target.buffer,
    target.byteOffset,
    target.byteLength,
  );
  view.setBigUint64(offset, value, true);
  return offset + 8;
}

export function readU32LE(source: Uint8Array, offset: number): number {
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

export function readU64LE(source: Uint8Array, offset: number): bigint {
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

export function readI64LE(source: Uint8Array, offset: number): bigint {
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

export function readPubkey(source: Uint8Array, offset: number): PublicKey {
  if (offset + 32 > source.byteLength) {
    throw new Error("Unexpected EOF while reading PublicKey.");
  }
  return new PublicKey(source.subarray(offset, offset + 32));
}

export function assertDiscriminator(
  raw: Uint8Array,
  expected: Uint8Array,
  accountName: string,
): void {
  for (let i = 0; i < 8; i++) {
    if (raw[i] !== expected[i]) {
      throw new Error(`Account discriminator does not match ${accountName}.`);
    }
  }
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
    data: Buffer.from(new Uint8Array([1])),
  });
}
