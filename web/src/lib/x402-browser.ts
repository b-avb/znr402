import type { X402PaymentProof } from "@znr402/mcp/types";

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
 * Encodes an X402PaymentProof as UTF-8 base64 JSON matching `@znr402/mcp`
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

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr32(x: number, n: number): number {
  return ((x >>> n) | (x << (32 - n))) >>> 0;
}

function sha256Utf8(input: string): Uint8Array {
  const msg = new TextEncoder().encode(input);
  const bitLenHi = Math.floor((msg.length * 8) / 0x1_0000_0000);
  const bitLenLo = (msg.length * 8) >>> 0;

  const padLen = (64 - ((msg.length + 9) % 64)) % 64;
  const totalLen = msg.length + 1 + padLen + 8;
  const padded = new Uint8Array(totalLen);
  padded.set(msg, 0);
  padded[msg.length] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(totalLen - 8, bitLenHi, false);
  view.setUint32(totalLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15]!;
      const w2 = w[i - 2]!;
      const s0 = (rotr32(w15, 7) ^ rotr32(w15, 18) ^ (w15 >>> 3)) >>> 0;
      const s1 = (rotr32(w2, 17) ^ rotr32(w2, 19) ^ (w2 >>> 10)) >>> 0;
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const s1 = (rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 = (h + s1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const s0 = (rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

/**
 * Browser-safe 32-byte invoice hash normalizer matching `@znr402/mcp`
 * `normalizeInvoiceHash32` byte-for-byte with zero Node.js imports.
 */
export function normalizeInvoiceHash32Browser(
  input: Uint8Array | number[] | string,
): Uint8Array {
  if (input instanceof Uint8Array) {
    if (input.byteLength !== 32) {
      throw new Error(
        `Invoice hash Uint8Array must be exactly 32 bytes (got ${input.byteLength}).`,
      );
    }
    return new Uint8Array(input);
  }

  if (Array.isArray(input)) {
    if (input.length !== 32) {
      throw new Error(
        `Invoice hash array must have length 32 (got ${input.length}).`,
      );
    }
    const out = new Uint8Array(32);
    for (let i = 0; i < 32; i++) {
      const byte = input[i];
      if (
        typeof byte !== "number" ||
        !Number.isInteger(byte) ||
        byte < 0 ||
        byte > 255
      ) {
        throw new Error(`Invalid byte at index ${i} in invoice hash array.`);
      }
      out[i] = byte;
    }
    return out;
  }

  if (typeof input === "string") {
    const trimmed = input.trim();
    if (trimmed.length === 0) {
      throw new Error("Invoice hash string must not be empty.");
    }
    if (HEX_64_REGEX.test(trimmed)) {
      return hexToBytes32(trimmed);
    }
    return sha256Utf8(trimmed);
  }

  throw new Error(
    "Invoice hash must be a 32-byte Uint8Array, number[], 64-char hex string, or non-empty string.",
  );
}
