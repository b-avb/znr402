import { createHash } from "node:crypto";
import { Keypair, PublicKey } from "@solana/web3.js";

export const DEFAULT_AEGIS_PROGRAM_ID = new PublicKey(
  "3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB"
);

export const ONE_USDC = 1_000_000n;
export const SECONDS_PER_DAY = 86_400n;
export const DEFAULT_DECIMALS = 6;
export const DEFAULT_VAULT_NAME = "prod-agent-01";

export const U64_MAX = 18_446_744_073_709_551_615n;
export const ABOVE_MAX_SAFE_INT = 9_007_199_254_740_993n;

export const BASE_UNIX_TS = 1_760_000_000n;

// Exact UTF-8 boundary fixtures
export const VAULT_NAME_1_BYTE = "a";
export const VAULT_NAME_32_ASCII = "v".repeat(32);
export const VAULT_NAME_32_UTF8_MULTIBYTE = "é".repeat(16); // length === 16, byteLength === 32
export const VAULT_NAME_33_UTF8_MULTIBYTE = "a".repeat(31) + "é"; // length === 32, byteLength === 33

export const URI_128_ASCII = "https://x.io/" + "a".repeat(115); // exact 128 bytes
export const URI_128_UTF8_MULTIBYTE = "https://x.io/" + "é".repeat(57) + "a"; // 13 + 114 + 1 = 128 bytes
export const URI_129_ASCII = "https://x.io/" + "a".repeat(116); // 129 bytes

export const REASON_128_ASCII = "R".repeat(128);
export const REASON_128_UTF8_MULTIBYTE = "🚨".repeat(32); // 32 * 4 = 128 UTF-8 bytes
export const REASON_160_UTF8_EMOJI = "🚨".repeat(40); // 40 * 4 = 160 UTF-8 bytes

export function sha256Bytes(input: string | Uint8Array): Uint8Array {
  return new Uint8Array(createHash("sha256").update(input).digest());
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

/**
 * Deterministically generates a Keypair from a test label so tests are reproducible
 * and zero secret files are ever committed or stored on disk.
 */
export function deterministicKeypair(label: string): Keypair {
  const seed = createHash("sha256").update(`aegis402-e2e:${label}`).digest();
  return Keypair.fromSeed(seed);
}

export function randomKeypair(): Keypair {
  return Keypair.generate();
}

export function utf8ByteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

export function isValidUtf8RoundTrip(value: string): boolean {
  const buf = Buffer.from(value, "utf8");
  return buf.toString("utf8") === value && !value.includes("\uFFFD");
}

export function assertAllUtf8BoundariesValid(): void {
  if (utf8ByteLength(VAULT_NAME_32_ASCII) !== 32) {
    throw new Error("VAULT_NAME_32_ASCII must be 32 bytes");
  }
  if (VAULT_NAME_32_UTF8_MULTIBYTE.length !== 16 || utf8ByteLength(VAULT_NAME_32_UTF8_MULTIBYTE) !== 32) {
    throw new Error("VAULT_NAME_32_UTF8_MULTIBYTE must be 16 chars / 32 bytes");
  }
  if (VAULT_NAME_33_UTF8_MULTIBYTE.length !== 32 || utf8ByteLength(VAULT_NAME_33_UTF8_MULTIBYTE) !== 33) {
    throw new Error("VAULT_NAME_33_UTF8_MULTIBYTE must be 32 chars / 33 bytes");
  }
  if (utf8ByteLength(URI_128_ASCII) !== 128 || utf8ByteLength(URI_128_UTF8_MULTIBYTE) !== 128) {
    throw new Error("URI_128 fixtures must be exactly 128 bytes");
  }
  if (utf8ByteLength(URI_129_ASCII) !== 129) {
    throw new Error("URI_129_ASCII must be 129 bytes");
  }
  if (utf8ByteLength(REASON_128_ASCII) !== 128 || utf8ByteLength(REASON_128_UTF8_MULTIBYTE) !== 128) {
    throw new Error("REASON_128 fixtures must be exactly 128 bytes");
  }
  if (utf8ByteLength(REASON_160_UTF8_EMOJI) !== 160) {
    throw new Error("REASON_160_UTF8_EMOJI must be 160 bytes");
  }
}
