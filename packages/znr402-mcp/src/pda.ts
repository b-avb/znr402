import { PublicKey } from "@solana/web3.js";
import {
  MAX_VAULT_NAME_BYTES,
  ZNR402_PROGRAM_ID,
  ZNR_SEEDS,
  ZnrValidationError,
  type PdaResult,
  type VaultAddresses,
} from "./types.js";
import { normalizeInvoiceHash32 } from "./x402.js";

const U64_MAX = 0xffff_ffff_ffff_ffffn;

type PublicKeyLikeObject = {
  toBase58?: () => unknown;
  toBytes?: () => unknown;
  _bn?: unknown;
};

type BnLike = {
  isNeg?: () => unknown;
  byteLength?: () => unknown;
  toArray?: (endian?: "be" | "le", length?: number) => unknown;
};

function isUint8ArrayLike(value: unknown): value is Uint8Array {
  return (
    value instanceof Uint8Array ||
    (ArrayBuffer.isView(value) &&
      Object.prototype.toString.call(value) === "[object Uint8Array]")
  );
}

export function toPublicKey(
  value: PublicKey | string,
  fieldName = "publicKey",
): PublicKey {
  if (value instanceof PublicKey) {
    return value;
  }

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      throw new ZnrValidationError(
        "INVALID_PUBKEY",
        `Expected a valid base58 public key for ${fieldName}.`,
      );
    }
    try {
      return new PublicKey(trimmed);
    } catch {
      throw new ZnrValidationError(
        "INVALID_PUBKEY",
        `Invalid base58 public key for ${fieldName}: "${value}".`,
      );
    }
  }

  if (typeof value === "object" && value !== null) {
    const candidate = value as PublicKeyLikeObject;

    if (typeof candidate.toBase58 === "function") {
      let rawBase58: unknown;
      try {
        rawBase58 = candidate.toBase58();
      } catch {
        throw new ZnrValidationError(
          "INVALID_PUBKEY",
          `Invalid public key object for ${fieldName}: toBase58() threw.`,
        );
      }
      if (typeof rawBase58 !== "string" || rawBase58.trim().length === 0) {
        throw new ZnrValidationError(
          "INVALID_PUBKEY",
          `Expected a valid base58 public key for ${fieldName}.`,
        );
      }
      try {
        return new PublicKey(rawBase58.trim());
      } catch {
        throw new ZnrValidationError(
          "INVALID_PUBKEY",
          `Invalid base58 public key for ${fieldName}: "${rawBase58}".`,
        );
      }
    }

    if (typeof candidate.toBytes === "function") {
      let rawBytes: unknown;
      try {
        rawBytes = candidate.toBytes();
      } catch {
        throw new ZnrValidationError(
          "INVALID_PUBKEY",
          `Invalid public key object for ${fieldName}: toBytes() threw.`,
        );
      }
      if (!isUint8ArrayLike(rawBytes) || rawBytes.byteLength !== 32) {
        throw new ZnrValidationError(
          "INVALID_PUBKEY",
          `Expected a 32-byte Uint8Array from toBytes() for ${fieldName}.`,
        );
      }
      return new PublicKey(Uint8Array.from(rawBytes));
    }

    if (candidate._bn !== undefined) {
      const bn = candidate._bn;
      if (typeof bn === "object" && bn !== null) {
        const bnLike = bn as BnLike;
        if (
          typeof bnLike.isNeg === "function" &&
          typeof bnLike.byteLength === "function" &&
          typeof bnLike.toArray === "function"
        ) {
          try {
            const isNeg = bnLike.isNeg();
            const byteLen = bnLike.byteLength();
            if (
              isNeg === false &&
              typeof byteLen === "number" &&
              Number.isInteger(byteLen) &&
              byteLen >= 0 &&
              byteLen <= 32
            ) {
              const arr = bnLike.toArray("be", 32);
              if (
                Array.isArray(arr) &&
                arr.length === 32 &&
                arr.every(
                  (b): b is number =>
                    typeof b === "number" &&
                    Number.isInteger(b) &&
                    b >= 0 &&
                    b <= 255,
                )
              ) {
                return new PublicKey(Uint8Array.from(arr));
              }
            }
          } catch {
            // Fall through to INVALID_PUBKEY below.
          }
        }
      }
      throw new ZnrValidationError(
        "INVALID_PUBKEY",
        `Invalid public key _bn payload for ${fieldName}.`,
      );
    }
  }

  throw new ZnrValidationError(
    "INVALID_PUBKEY",
    `Expected a valid base58 public key for ${fieldName}.`,
  );
}

export function publicKeysEqual(
  a: PublicKey | string,
  b: PublicKey | string,
  fieldA = "publicKeyA",
  fieldB = "publicKeyB",
): boolean {
  return toPublicKey(a, fieldA).equals(toPublicKey(b, fieldB));
}

export function assertUtf8ByteLength(
  value: string,
  minBytes: number,
  maxBytes: number,
  fieldName: string,
  errorCode:
    | "INVALID_VAULT_NAME"
    | "URI_TOO_LONG"
    | "REASON_TOO_LONG"
    | "INVALID_REASON",
): Uint8Array {
  const bytes = new TextEncoder().encode(value);
  if (bytes.byteLength < minBytes || bytes.byteLength > maxBytes) {
    throw new ZnrValidationError(
      errorCode,
      `${fieldName} must be between ${minBytes} and ${maxBytes} UTF-8 bytes (got ${bytes.byteLength}).`,
    );
  }
  return bytes;
}

export function truncateUtf8(value: string, maxBytes: number): string {
  if (maxBytes <= 0) {
    return "";
  }
  const encoder = new TextEncoder();
  if (encoder.encode(value).byteLength <= maxBytes) {
    return value;
  }
  let usedBytes = 0;
  let result = "";
  for (const ch of value) {
    const chBytes = encoder.encode(ch).byteLength;
    if (usedBytes + chBytes > maxBytes) {
      break;
    }
    result += ch;
    usedBytes += chBytes;
  }
  return result;
}

export function deriveVaultAddresses(
  owner: PublicKey | string,
  vaultName: string,
  programId: PublicKey | string = ZNR402_PROGRAM_ID,
): VaultAddresses {
  const ownerPk = toPublicKey(owner, "owner");
  const programPk = toPublicKey(programId, "programId");

  if (typeof vaultName !== "string" || vaultName.trim().length === 0) {
    throw new ZnrValidationError(
      "INVALID_VAULT_NAME",
      "vaultName must not be empty or whitespace-only.",
    );
  }

  const vaultNameBytes = assertUtf8ByteLength(
    vaultName,
    1,
    MAX_VAULT_NAME_BYTES,
    "vaultName",
    "INVALID_VAULT_NAME",
  );

  const [vaultPolicy, vaultPolicyBump] = PublicKey.findProgramAddressSync(
    [
      Buffer.from(ZNR_SEEDS.VAULT_POLICY, "utf8"),
      ownerPk.toBuffer(),
      Buffer.from(vaultNameBytes),
    ],
    programPk,
  );

  const [vaultAuthority, vaultAuthorityBump] = PublicKey.findProgramAddressSync(
    [Buffer.from(ZNR_SEEDS.VAULT_AUTHORITY, "utf8"), vaultPolicy.toBuffer()],
    programPk,
  );

  const isOffCurve = !PublicKey.isOnCurve(vaultAuthority.toBytes());
  if (!isOffCurve) {
    throw new ZnrValidationError(
      "OFF_CURVE_VIOLATION",
      `Derived vaultAuthority ${vaultAuthority.toBase58()} unexpectedly lies on the Ed25519 curve.`,
    );
  }

  const [vaultTokenAccount, vaultTokenAccountBump] =
    PublicKey.findProgramAddressSync(
      [Buffer.from(ZNR_SEEDS.VAULT_TOKENS, "utf8"), vaultPolicy.toBuffer()],
      programPk,
    );

  return {
    programId: programPk,
    owner: ownerPk,
    vaultName,
    vaultPolicy,
    vaultPolicyBump,
    vaultAuthority,
    vaultAuthorityBump,
    vaultTokenAccount,
    vaultTokenAccountBump,
    isOffCurve,
  };
}

export function deriveReceiptPda(
  vaultPolicy: PublicKey | string,
  invoiceHash32: Uint8Array | number[] | string,
  programId: PublicKey | string = ZNR402_PROGRAM_ID,
): PdaResult {
  const vaultPolicyPk = toPublicKey(vaultPolicy, "vaultPolicy");
  const programPk = toPublicKey(programId, "programId");
  const hashBytes = normalizeInvoiceHash32(invoiceHash32);

  const [address, bump] = PublicKey.findProgramAddressSync(
    [
      Buffer.from(ZNR_SEEDS.X402_RECEIPT, "utf8"),
      vaultPolicyPk.toBuffer(),
      Buffer.from(hashBytes),
    ],
    programPk,
  );

  return { address, bump };
}

export function deriveQuarantinePda(
  vaultPolicy: PublicKey | string,
  requestId: bigint | number | string,
  programId: PublicKey | string = ZNR402_PROGRAM_ID,
): PdaResult {
  const vaultPolicyPk = toPublicKey(vaultPolicy, "vaultPolicy");
  const programPk = toPublicKey(programId, "programId");
  const id = parseU64(requestId, "requestId");
  if (id < 1n) {
    throw new ZnrValidationError(
      "INVALID_REQUEST_ID",
      "requestId must be >= 1.",
    );
  }

  const idBuffer = Buffer.alloc(8);
  idBuffer.writeBigUInt64LE(id, 0);

  const [address, bump] = PublicKey.findProgramAddressSync(
    [
      Buffer.from(ZNR_SEEDS.QUARANTINE, "utf8"),
      vaultPolicyPk.toBuffer(),
      idBuffer,
    ],
    programPk,
  );

  return { address, bump };
}

export function deriveWhitelistEntryPda(
  vaultPolicy: PublicKey | string,
  recipient: PublicKey | string,
  programId: PublicKey | string = ZNR402_PROGRAM_ID,
): PdaResult {
  const vaultPolicyPk = toPublicKey(vaultPolicy, "vaultPolicy");
  const recipientPk = toPublicKey(recipient, "recipient");
  const programPk = toPublicKey(programId, "programId");

  const [address, bump] = PublicKey.findProgramAddressSync(
    [
      Buffer.from(ZNR_SEEDS.WHITELIST, "utf8"),
      vaultPolicyPk.toBuffer(),
      recipientPk.toBuffer(),
    ],
    programPk,
  );

  return { address, bump };
}

export function parseU64(
  value: bigint | number | string,
  fieldName = "value",
): bigint {
  let parsed: bigint;
  if (typeof value === "bigint") {
    parsed = value;
  } else if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new ZnrValidationError(
        "INVALID_REQUEST_ID",
        `${fieldName} must be a safe non-negative integer (<= ${Number.MAX_SAFE_INTEGER}); pass a bigint or decimal string for larger u64 values.`,
      );
    }
    parsed = BigInt(value);
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) {
      throw new ZnrValidationError(
        "INVALID_REQUEST_ID",
        `${fieldName} must be a non-negative base-10 integer string.`,
      );
    }
    parsed = BigInt(trimmed);
  } else {
    throw new ZnrValidationError(
      "INVALID_REQUEST_ID",
      `${fieldName} must be a bigint, safe integer number, or integer string.`,
    );
  }

  if (parsed < 0n || parsed > U64_MAX) {
    throw new ZnrValidationError(
      "INVALID_REQUEST_ID",
      `${fieldName} must be within u64 range [0, ${U64_MAX.toString()}].`,
    );
  }

  return parsed;
}

export function formatTokenUnits(amount: bigint, decimals: number): string {
  if (decimals <= 0) {
    return amount.toString();
  }
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  const divisor = 10n ** BigInt(decimals);
  const whole = abs / divisor;
  const fraction = (abs % divisor).toString().padStart(decimals, "0");
  return `${negative ? "-" : ""}${whole.toString()}.${fraction}`;
}
