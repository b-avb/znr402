import { createHash } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import {
  AegisValidationError,
  MAX_URI_BYTES,
  type X402Challenge,
  type X402PaymentProof,
} from "./types.js";

const HEX_64_REGEX = /^(?:0x)?([0-9a-fA-F]{64})$/;

export function normalizeInvoiceHash32(
  input: Uint8Array | number[] | string,
): Uint8Array {
  if (input instanceof Uint8Array) {
    if (input.byteLength !== 32) {
      throw new AegisValidationError(
        "INVALID_INVOICE_HASH",
        `Invoice hash Uint8Array must be exactly 32 bytes (got ${input.byteLength}).`,
      );
    }
    return new Uint8Array(input);
  }

  if (Array.isArray(input)) {
    if (input.length !== 32) {
      throw new AegisValidationError(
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
        throw new AegisValidationError(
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
      throw new AegisValidationError(
        "INVALID_INVOICE_HASH",
        "Invoice hash string must not be empty.",
      );
    }
    const hexMatch = HEX_64_REGEX.exec(trimmed);
    if (hexMatch?.[1]) {
      return new Uint8Array(Buffer.from(hexMatch[1], "hex"));
    }
    const digest = createHash("sha256").update(trimmed, "utf8").digest();
    return new Uint8Array(digest);
  }

  throw new AegisValidationError(
    "INVALID_INVOICE_HASH",
    "Invoice hash must be a 32-byte Uint8Array, number[], 64-char hex string, or non-empty string.",
  );
}

export function invoiceHashToHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

function truncateUtf8Local(value: string, maxBytes: number): string {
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

export function boundResourceUri(
  rawUri: string,
  maxBytes = MAX_URI_BYTES,
): string {
  const trimmed = rawUri.trim();
  if (Buffer.byteLength(trimmed, "utf8") <= maxBytes) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    const originAndPath = `${parsed.origin}${parsed.pathname}`;
    if (Buffer.byteLength(originAndPath, "utf8") <= maxBytes) {
      return originAndPath;
    }
  } catch {
    // Fall through to UTF-8 code-point truncation for non-URL strings.
  }
  return truncateUtf8Local(trimmed, maxBytes);
}

function parsePositiveBigInt(value: unknown, fieldName: string): bigint {
  let parsed: bigint;
  if (typeof value === "bigint") {
    parsed = value;
  } else if (typeof value === "number") {
    if (!Number.isFinite(value) || !Number.isInteger(value) || value <= 0) {
      throw new AegisValidationError(
        "INVALID_AMOUNT",
        `${fieldName} must be a positive integer (got ${value}).`,
      );
    }
    parsed = BigInt(value);
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) {
      throw new AegisValidationError(
        "INVALID_AMOUNT",
        `${fieldName} must be a positive base-10 integer string (got "${value}").`,
      );
    }
    parsed = BigInt(trimmed);
  } else {
    throw new AegisValidationError(
      "INVALID_X402_CHALLENGE",
      `Missing or invalid ${fieldName} in x402 challenge.`,
    );
  }

  if (parsed <= 0n || parsed > 0xffff_ffff_ffff_ffffn) {
    throw new AegisValidationError(
      "INVALID_AMOUNT",
      `${fieldName} must be within u64 range [1, 2^64 - 1].`,
    );
  }
  return parsed;
}

function parsePubkeyField(value: unknown, fieldName: string): PublicKey {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new AegisValidationError(
      "INVALID_X402_CHALLENGE",
      `Missing ${fieldName} in x402 challenge.`,
    );
  }
  try {
    return new PublicKey(value.trim());
  } catch {
    throw new AegisValidationError(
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

export async function parseX402Challenge(
  response: Response,
  requestUrl?: string,
): Promise<X402Challenge> {
  const bodyText = await response.text();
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
  const firstAccept =
    acceptsList &&
    acceptsList.length > 0 &&
    acceptsList[0] !== null &&
    typeof acceptsList[0] === "object" &&
    !Array.isArray(acceptsList[0])
      ? (acceptsList[0] as Record<string, unknown>)
      : undefined;

  const extraObj =
    firstAccept?.extra !== null &&
    typeof firstAccept?.extra === "object" &&
    !Array.isArray(firstAccept?.extra)
      ? (firstAccept.extra as Record<string, unknown>)
      : undefined;

  const rawAmount =
    jsonBody.amount ??
    firstAccept?.maxAmountRequired ??
    firstAccept?.amount ??
    getHeaderInsensitive(response.headers, "x-payment-amount", "x-402-amount");

  const rawRecipient =
    jsonBody.recipient ??
    firstAccept?.payTo ??
    firstAccept?.recipient ??
    getHeaderInsensitive(
      response.headers,
      "x-payment-recipient",
      "x-402-recipient",
    );

  const rawMint =
    jsonBody.mint ??
    firstAccept?.asset ??
    firstAccept?.mint ??
    getHeaderInsensitive(response.headers, "x-payment-mint", "x-402-mint");

  const rawResourceUri =
    jsonBody.resourceUri ??
    firstAccept?.resource ??
    getHeaderInsensitive(
      response.headers,
      "x-payment-resource-uri",
      "x-402-resource-uri",
    ) ??
    requestUrl ??
    response.url ??
    "https://x402.resource/unknown";

  if (typeof rawResourceUri !== "string" || rawResourceUri.trim().length === 0) {
    throw new AegisValidationError(
      "INVALID_X402_CHALLENGE",
      "x402 challenge resourceUri must be a non-empty string.",
    );
  }

  const amount = parsePositiveBigInt(rawAmount, "amount");
  const recipient = parsePubkeyField(rawRecipient, "recipient");
  const mint = parsePubkeyField(rawMint, "mint");
  const resourceUri = boundResourceUri(rawResourceUri, MAX_URI_BYTES);

  const rawDestAta =
    jsonBody.destinationTokenAccount ??
    extraObj?.destinationTokenAccount ??
    getHeaderInsensitive(
      response.headers,
      "x-payment-token-account",
      "x-402-token-account",
    );
  const destinationTokenAccount =
    rawDestAta !== undefined
      ? parsePubkeyField(rawDestAta, "destinationTokenAccount")
      : undefined;

  const rawInvoiceHash =
    jsonBody.invoiceHash ??
    jsonBody.invoiceId ??
    extraObj?.invoiceHash ??
    extraObj?.invoiceId ??
    getHeaderInsensitive(
      response.headers,
      "x-payment-invoice-hash",
      "x-402-invoice-hash",
      "x-payment-invoice-id",
    );

  const invoiceHashInput =
    typeof rawInvoiceHash === "string" && rawInvoiceHash.trim().length > 0
      ? rawInvoiceHash.trim()
      : Array.isArray(rawInvoiceHash) || rawInvoiceHash instanceof Uint8Array
        ? rawInvoiceHash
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
  if (typeof encoded !== "string" || encoded.trim().length === 0) {
    throw new AegisValidationError(
      "INVALID_X402_CHALLENGE",
      "X-PAYMENT header value must be a non-empty base64 string.",
    );
  }
  let parsed: unknown;
  try {
    const json = Buffer.from(encoded.trim(), "base64").toString("utf8");
    parsed = JSON.parse(json);
  } catch {
    throw new AegisValidationError(
      "INVALID_X402_CHALLENGE",
      "Failed to decode base64 JSON X-PAYMENT header.",
    );
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new AegisValidationError(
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
    if (typeof obj[field] !== "string" || obj[field].trim().length === 0) {
      throw new AegisValidationError(
        "INVALID_X402_CHALLENGE",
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
