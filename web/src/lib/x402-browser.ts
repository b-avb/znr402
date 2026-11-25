import type { X402PaymentProof } from "@aegis402/mcp/types";

const HEX_64_REGEX = /^(?:0x)?([0-9a-fA-F]{64})$/;
const STRICT_BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;

const REQUIRED_PROOF_FIELDS: ReadonlyArray<keyof X402PaymentProof> = [
  "signature",
  "receiptPda",
  "invoiceHash",
  "vaultPolicy",
  "amount",
  "recipient",
  "mint",
];

/**
 * Encodes raw bytes to lowercase hexadecimal without using Node.js Buffer.
 */
export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

/**
 * Decodes a 64-character hex string (with optional `0x` prefix) into 32 bytes
 * using pure Web-standard primitives (zero Node.js Buffer).
 */
export function hexToBytes32(hex: string): Uint8Array {
  const trimmed = hex.trim();
  const match = HEX_64_REGEX.exec(trimmed);
  if (!match?.[1]) {
    throw new Error(
      "invoiceHash must be a 64-character hexadecimal string (32 bytes).",
    );
  }
  const cleanHex = match[1];
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    out[i] = Number.parseInt(cleanHex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToUint8Array(encoded: string): Uint8Array {
  const trimmed = encoded.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length % 4 !== 0 ||
    !STRICT_BASE64_REGEX.test(trimmed)
  ) {
    throw new Error("X-PAYMENT header must be a valid base64 string.");
  }
  let binary: string;
  try {
    binary = atob(trimmed);
  } catch {
    throw new Error("X-PAYMENT header contains invalid base64 encoding.");
  }
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Encodes an X402PaymentProof as UTF-8 base64 JSON matching `@aegis402/mcp`
 * `encodeXPaymentHeader` byte-for-byte in browser runtimes.
 */
export function encodeXPaymentHeaderBrowser(proof: X402PaymentProof): string {
  const utf8Bytes = new TextEncoder().encode(JSON.stringify(proof));
  return uint8ArrayToBase64(utf8Bytes);
}

/**
 * Decodes and validates a base64 `X-PAYMENT` header payload in browser runtimes.
 */
export function decodeXPaymentHeaderBrowser(encoded: string): X402PaymentProof {
  const rawBytes = base64ToUint8Array(encoded);
  let parsed: unknown;
  try {
    const jsonText = new TextDecoder("utf-8", { fatal: true }).decode(rawBytes);
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error("Failed to decode UTF-8 JSON X-PAYMENT header.");
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Decoded X-PAYMENT payload must be a JSON object.");
  }

  const obj = parsed as Record<string, unknown>;
  for (const field of REQUIRED_PROOF_FIELDS) {
    const val = obj[field];
    if (typeof val !== "string" || val.trim().length === 0) {
      throw new Error(
        `Decoded X-PAYMENT payload is missing required string field "${field}".`,
      );
    }
  }

  return {
    signature: obj.signature as string,
    receiptPda: obj.receiptPda as string,
    invoiceHash: obj.invoiceHash as string,
    vaultPolicy: obj.vaultPolicy as string,
    amount: obj.amount as string,
    recipient: obj.recipient as string,
    mint: obj.mint as string,
  };
}
