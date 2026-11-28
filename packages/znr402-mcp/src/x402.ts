import { PublicKey } from "@solana/web3.js";
import {
  isSensitiveQueryParamKey,
  readResponseTextBounded,
} from "./security.js";
import {
  MAX_CHALLENGE_BODY_BYTES,
  MAX_URI_BYTES,
  ZnrValidationError,
  type X402Challenge,
  type X402PaymentProof,
} from "./types.js";

const HEX_64_REGEX = /^(?:0x)?([0-9a-fA-F]{64})$/;
const STRICT_BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_XPAYMENT_HEADER_CHARS = 4096;
const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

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

function decodeBase58Strict(encoded: string): Uint8Array | null {
  if (encoded.length === 0) {
    return null;
  }
  let leadingZeros = 0;
  for (let i = 0; i < encoded.length && encoded[i] === "1"; i++) {
    leadingZeros += 1;
  }
  let num = 0n;
  for (let i = 0; i < encoded.length; i++) {
    const ch = encoded[i]!;
    const idx = BASE58_ALPHABET.indexOf(ch);
    if (idx === -1) {
      return null;
    }
    num = num * 58n + BigInt(idx);
  }
  const beBytes: number[] = [];
  while (num > 0n) {
    beBytes.push(Number(num & 0xffn));
    num >>= 8n;
  }
  beBytes.reverse();
  const out = new Uint8Array(leadingZeros + beBytes.length);
  for (let i = 0; i < beBytes.length; i++) {
    out[leadingZeros + i] = beBytes[i]!;
  }
  return out;
}

function isUint8ArrayLike(value: unknown): value is Uint8Array {
  return (
    value instanceof Uint8Array ||
    (ArrayBuffer.isView(value) &&
      Object.prototype.toString.call(value) === "[object Uint8Array]")
  );
}

export function normalizeInvoiceHash32(
  input: Uint8Array | number[] | string,
): Uint8Array {
  if (isUint8ArrayLike(input)) {
    if (input.byteLength !== 32) {
      throw new ZnrValidationError(
        "INVALID_INVOICE_HASH",
        `Invoice hash Uint8Array must be exactly 32 bytes (got ${input.byteLength}).`,
      );
    }
    return new Uint8Array(input);
  }

  if (Array.isArray(input)) {
    if (input.length !== 32) {
      throw new ZnrValidationError(
        "INVALID_INVOICE_HASH",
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
        throw new ZnrValidationError(
          "INVALID_INVOICE_HASH",
          `Invalid byte at index ${i} in invoice hash array.`,
        );
      }
      out[i] = byte;
    }
    return out;
  }

  if (typeof input === "string") {
    const trimmed = input.trim();
    if (trimmed.length === 0) {
      throw new ZnrValidationError(
        "INVALID_INVOICE_HASH",
        "Invoice hash string must not be empty.",
      );
    }
    const hexMatch = HEX_64_REGEX.exec(trimmed);
    if (hexMatch?.[1]) {
      return new Uint8Array(Buffer.from(hexMatch[1], "hex"));
    }
    return sha256Utf8(trimmed);
  }

  throw new ZnrValidationError(
    "INVALID_INVOICE_HASH",
    "Invoice hash must be a 32-byte Uint8Array, number[], 64-char hex string, or non-empty string.",
  );
}

export function invoiceHashToHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

function truncateUtf8Local(value: string, maxBytes: number): string {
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

function sanitizeResourceUriSecrets(rawUri: string): {
  sanitized: string;
  originAndPath: string;
} {
  // Strip fragment (#...) and userinfo without percent-encoding valid UTF-8 pathnames
  const withoutHash = rawUri.split("#", 1)[0] ?? rawUri;
  const withoutUserinfo = withoutHash.replace(
    /^((?:https?|wss?):\/\/)[^/@\s]+@/i,
    "$1",
  );

  const qIdx = withoutUserinfo.indexOf("?");
  if (qIdx === -1) {
    return { sanitized: withoutUserinfo, originAndPath: withoutUserinfo };
  }

  const originAndPath = withoutUserinfo.slice(0, qIdx);
  const rawQuery = withoutUserinfo.slice(qIdx + 1);
  if (rawQuery.length === 0) {
    return { sanitized: originAndPath, originAndPath };
  }

  const keptPairs: string[] = [];
  for (const pair of rawQuery.split("&")) {
    if (pair.length === 0) {
      continue;
    }
    const eqIdx = pair.indexOf("=");
    const key = eqIdx >= 0 ? pair.slice(0, eqIdx) : pair;
    if (isSensitiveQueryParamKey(key)) {
      continue;
    }
    keptPairs.push(pair);
  }

  const sanitized =
    keptPairs.length > 0
      ? `${originAndPath}?${keptPairs.join("&")}`
      : originAndPath;
  return { sanitized, originAndPath };
}

export function boundResourceUri(
  rawUri: string,
  maxBytes = MAX_URI_BYTES,
): string {
  const trimmed = rawUri.trim();
  const { sanitized, originAndPath } = sanitizeResourceUriSecrets(trimmed);

  if (Buffer.byteLength(sanitized, "utf8") <= maxBytes) {
    return sanitized;
  }
  if (
    originAndPath.length > 0 &&
    Buffer.byteLength(originAndPath, "utf8") <= maxBytes
  ) {
    return originAndPath;
  }
  try {
    const parsed = new URL(originAndPath);
    const canonicalOriginAndPath = `${parsed.origin}${parsed.pathname}`;
    if (Buffer.byteLength(canonicalOriginAndPath, "utf8") <= maxBytes) {
      return canonicalOriginAndPath;
    }
  } catch {
    // Fall through to UTF-8 code-point truncation for non-URL strings.
  }
  return truncateUtf8Local(originAndPath || sanitized, maxBytes);
}

function parsePositiveBigInt(value: unknown, fieldName: string): bigint {
  let parsed: bigint;
  if (typeof value === "bigint") {
    parsed = value;
  } else if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new ZnrValidationError(
        "INVALID_AMOUNT",
        `${fieldName} must be a safe positive integer <= ${Number.MAX_SAFE_INTEGER} (got ${value}); use a decimal string for larger u64 values.`,
      );
    }
    parsed = BigInt(value);
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) {
      throw new ZnrValidationError(
        "INVALID_AMOUNT",
        `${fieldName} must be a positive base-10 integer string (got "${value}").`,
      );
    }
    parsed = BigInt(trimmed);
  } else {
    throw new ZnrValidationError(
      "INVALID_X402_CHALLENGE",
      `Missing or invalid ${fieldName} in x402 challenge.`,
    );
  }

  if (parsed <= 0n || parsed > 0xffff_ffff_ffff_ffffn) {
    throw new ZnrValidationError(
      "INVALID_AMOUNT",
      `${fieldName} must be within u64 range [1, 2^64 - 1].`,
    );
  }
  return parsed;
}

function parsePubkeyField(value: unknown, fieldName: string): PublicKey {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ZnrValidationError(
      "INVALID_X402_CHALLENGE",
      `Missing ${fieldName} in x402 challenge.`,
    );
  }
  try {
    return new PublicKey(value.trim());
  } catch {
    throw new ZnrValidationError(
      "INVALID_PUBKEY",
      `Invalid Solana public key for ${fieldName}: "${value}".`,
    );
  }
}

function getHeaderInsensitive(
  headers: Headers,
  ...names: string[]
): string | undefined {
  for (const name of names) {
    const value = headers.get(name);
    if (value !== null && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

function pickFirstPresent(...candidates: unknown[]): unknown {
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null) {
      continue;
    }
    if (typeof candidate === "string") {
      if (candidate.trim().length === 0) {
        continue;
      }
      return candidate;
    }
    return candidate;
  }
  return undefined;
}

function selectSolanaAcceptEntry(
  acceptsList: unknown[] | undefined,
): Record<string, unknown> | undefined {
  if (!acceptsList || acceptsList.length === 0) {
    return undefined;
  }
  const objects = acceptsList.filter(
    (entry): entry is Record<string, unknown> =>
      entry !== null && typeof entry === "object" && !Array.isArray(entry),
  );
  if (objects.length === 0) {
    return undefined;
  }
  const explicitSolana = objects.find(
    (entry) =>
      typeof entry.network === "string" &&
      /^solana(?:$|[-:_])/i.test(entry.network.trim()),
  );
  if (explicitSolana) {
    return explicitSolana;
  }
  const networkAgnostic = objects.find(
    (entry) =>
      entry.network === undefined ||
      (typeof entry.network === "string" && entry.network.trim().length === 0),
  );
  return networkAgnostic ?? objects[0];
}

export async function parseX402Challenge(
  response: Response,
  requestUrl?: string,
  maxChallengeBytes = MAX_CHALLENGE_BODY_BYTES,
  signal?: AbortSignal,
): Promise<X402Challenge> {
  const bodyText = await readResponseTextBounded(
    response,
    maxChallengeBytes,
    "x402 challenge body",
    signal,
  );
  let jsonBody: Record<string, unknown> = {};

  if (bodyText.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(bodyText);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        jsonBody = parsed as Record<string, unknown>;
      }
    } catch {
      // Allow header-only 402 challenges with non-JSON body text.
    }
  }

  const acceptsList = Array.isArray(jsonBody.accepts)
    ? (jsonBody.accepts as unknown[])
    : undefined;
  const firstAccept = selectSolanaAcceptEntry(acceptsList);

  const extraObj =
    firstAccept?.extra !== null &&
    typeof firstAccept?.extra === "object" &&
    !Array.isArray(firstAccept?.extra)
      ? (firstAccept.extra as Record<string, unknown>)
      : undefined;

  const rawAmount = pickFirstPresent(
    jsonBody.amount,
    firstAccept?.maxAmountRequired,
    firstAccept?.amount,
    getHeaderInsensitive(response.headers, "x-payment-amount", "x-402-amount"),
  );

  const rawRecipient = pickFirstPresent(
    jsonBody.recipient,
    firstAccept?.payTo,
    firstAccept?.recipient,
    getHeaderInsensitive(
      response.headers,
      "x-payment-recipient",
      "x-402-recipient",
    ),
  );

  const rawMint = pickFirstPresent(
    jsonBody.mint,
    firstAccept?.asset,
    firstAccept?.mint,
    getHeaderInsensitive(response.headers, "x-payment-mint", "x-402-mint"),
  );

  const rawResourceUri = pickFirstPresent(
    jsonBody.resourceUri,
    firstAccept?.resource,
    getHeaderInsensitive(
      response.headers,
      "x-payment-resource-uri",
      "x-402-resource-uri",
    ),
    requestUrl,
    response.url,
    "https://x402.resource/unknown",
  );

  if (typeof rawResourceUri !== "string" || rawResourceUri.trim().length === 0) {
    throw new ZnrValidationError(
      "INVALID_X402_CHALLENGE",
      "x402 challenge resourceUri must be a non-empty string.",
    );
  }

  const amount = parsePositiveBigInt(rawAmount, "amount");
  const recipient = parsePubkeyField(rawRecipient, "recipient");
  const mint = parsePubkeyField(rawMint, "mint");
  const resourceUri = boundResourceUri(rawResourceUri, MAX_URI_BYTES);

  const rawDestAta = pickFirstPresent(
    jsonBody.destinationTokenAccount,
    extraObj?.destinationTokenAccount,
    getHeaderInsensitive(
      response.headers,
      "x-payment-token-account",
      "x-402-token-account",
    ),
  );
  const destinationTokenAccount =
    rawDestAta !== undefined
      ? parsePubkeyField(rawDestAta, "destinationTokenAccount")
      : undefined;

  const rawInvoiceHash = pickFirstPresent(
    jsonBody.invoiceHash,
    jsonBody.invoiceId,
    extraObj?.invoiceHash,
    extraObj?.invoiceId,
    getHeaderInsensitive(
      response.headers,
      "x-payment-invoice-hash",
      "x-402-invoice-hash",
      "x-payment-invoice-id",
    ),
  );

  const invoiceHashInput =
    rawInvoiceHash !== undefined
      ? typeof rawInvoiceHash === "string"
        ? rawInvoiceHash.trim()
        : (rawInvoiceHash as Uint8Array | number[])
      : `${resourceUri}|${amount.toString()}|${recipient.toBase58()}|${mint.toBase58()}`;

  const invoiceHashBytes = normalizeInvoiceHash32(invoiceHashInput);
  const invoiceHashHex = invoiceHashToHex(invoiceHashBytes);

  return {
    amount,
    recipient,
    mint,
    invoiceHashBytes,
    invoiceHashHex,
    resourceUri,
    destinationTokenAccount,
    raw: {
      ...jsonBody,
      bodyText,
    },
  };
}

export function encodeXPaymentHeader(proof: X402PaymentProof): string {
  return Buffer.from(JSON.stringify(proof), "utf8").toString("base64");
}

export function decodeXPaymentHeader(encoded: string): X402PaymentProof {
  if (typeof encoded !== "string") {
    throw new ZnrValidationError(
      "INVALID_X402_CHALLENGE",
      "X-PAYMENT header value must be a non-empty base64 string.",
    );
  }
  const trimmed = encoded.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_XPAYMENT_HEADER_CHARS ||
    trimmed.length % 4 !== 0 ||
    !STRICT_BASE64_REGEX.test(trimmed)
  ) {
    throw new ZnrValidationError(
      "INVALID_X402_CHALLENGE",
      "X-PAYMENT header value must be a valid padded base64 string.",
    );
  }

  let parsed: unknown;
  try {
    const decodedBytes = Buffer.from(trimmed, "base64");
    const json = new TextDecoder("utf-8", { fatal: true }).decode(decodedBytes);
    parsed = JSON.parse(json);
  } catch {
    throw new ZnrValidationError(
      "INVALID_X402_CHALLENGE",
      "Failed to decode base64 UTF-8 JSON X-PAYMENT header.",
    );
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ZnrValidationError(
      "INVALID_X402_CHALLENGE",
      "Decoded X-PAYMENT payload must be a JSON object.",
    );
  }

  const obj = parsed as Record<string, unknown>;
  const requiredFields: Array<keyof X402PaymentProof> = [
    "signature",
    "receiptPda",
    "invoiceHash",
    "vaultPolicy",
    "amount",
    "recipient",
    "mint",
  ];

  for (const field of requiredFields) {
    if (typeof obj[field] !== "string" || (obj[field] as string).trim().length === 0) {
      throw new ZnrValidationError(
        "INVALID_X402_CHALLENGE",
        `Decoded X-PAYMENT payload is missing required string field "${field}".`,
      );
    }
  }

  const signature = (obj.signature as string).trim();
  if (signature.length < 64 || signature.length > 128) {
    throw new ZnrValidationError(
      "INVALID_X402_CHALLENGE",
      "Decoded X-PAYMENT signature has invalid length for a 64-byte Solana transaction signature.",
    );
  }
  const sigBytes = decodeBase58Strict(signature);
  if (!sigBytes || sigBytes.byteLength !== 64) {
    throw new ZnrValidationError(
      "INVALID_X402_CHALLENGE",
      "Decoded X-PAYMENT signature is not a valid 64-byte base58 Solana transaction signature.",
    );
  }

  const receiptPda = parsePubkeyField(obj.receiptPda, "receiptPda").toBase58();
  const vaultPolicy = parsePubkeyField(obj.vaultPolicy, "vaultPolicy").toBase58();
  const recipient = parsePubkeyField(obj.recipient, "recipient").toBase58();
  const mint = parsePubkeyField(obj.mint, "mint").toBase58();

  const rawHash = (obj.invoiceHash as string).trim();
  const hexMatch = HEX_64_REGEX.exec(rawHash);
  if (!hexMatch?.[1]) {
    throw new ZnrValidationError(
      "INVALID_INVOICE_HASH",
      "Decoded X-PAYMENT invoiceHash must be a 64-character hex digest.",
    );
  }

  const parsedAmount = parsePositiveBigInt(
    (obj.amount as string).trim(),
    "amount",
  );

  return {
    signature,
    receiptPda,
    invoiceHash: hexMatch[1].toLowerCase(),
    vaultPolicy,
    amount: parsedAmount.toString(),
    recipient,
    mint,
  };
}
