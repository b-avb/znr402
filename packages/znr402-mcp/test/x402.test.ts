import { createHash } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { ZnrValidationError } from "../src/types.js";
import {
  boundResourceUri,
  decodeXPaymentHeader,
  encodeXPaymentHeader,
  invoiceHashToHex,
  normalizeInvoiceHash32,
  parseX402Challenge,
} from "../src/x402.js";

const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function makeValidBase58Sig(): string {
  const bytes = new Uint8Array(64).fill(9);
  let num = 0n;
  for (const b of bytes) {
    num = (num << 8n) + BigInt(b);
  }
  let out = "";
  while (num > 0n) {
    out = BASE58_ALPHABET[Number(num % 58n)]! + out;
    num /= 58n;
  }
  return out;
}

describe("x402 codec & challenge parser", () => {
  const merchant = Keypair.generate().publicKey;
  const mint = Keypair.generate().publicKey;

  it("normalizes invoice hashes from Uint8Array, number[], 64-hex, and arbitrary UTF-8 strings", () => {
    const expected = createHash("sha256").update("inv-001", "utf8").digest();
    const fromString = normalizeInvoiceHash32("inv-001");
    expect(Buffer.from(fromString).equals(expected)).toBe(true);

    const hex = invoiceHashToHex(fromString);
    const fromHex = normalizeInvoiceHash32(`0x${hex}`);
    expect(Buffer.from(fromHex).equals(expected)).toBe(true);

    const fromArray = normalizeInvoiceHash32(Array.from(expected));
    expect(Buffer.from(fromArray).equals(expected)).toBe(true);

    expect(() => normalizeInvoiceHash32(new Uint8Array(16))).toThrowError(
      ZnrValidationError,
    );
    expect(() => normalizeInvoiceHash32("")).toThrowError(ZnrValidationError);
  });

  it("parses flat JSON, standard accepts[0], header-only, and empty-string fallback HTTP 402 challenges (R2-L1)", async () => {
    const flatResp = new Response(
      JSON.stringify({
        amount: "2000000",
        recipient: merchant.toBase58(),
        mint: mint.toBase58(),
        invoiceHash: "flat-inv-01",
        resourceUri: "https://api.merchant.dev/v1/alpha",
      }),
      { status: 402 },
    );
    const flat = await parseX402Challenge(flatResp);
    expect(flat.amount).toBe(2_000_000n);
    expect(flat.recipient.equals(merchant)).toBe(true);
    expect(flat.mint.equals(mint)).toBe(true);

    const acceptsResp = new Response(
      JSON.stringify({
        amount: "",
        destinationTokenAccount: "",
        accepts: [
          {
            maxAmountRequired: "3500000",
            payTo: merchant.toBase58(),
            asset: mint.toBase58(),
            resource: "https://api.merchant.dev/v2/pro",
            extra: { invoiceHash: "accepts-inv-02" },
          },
        ],
      }),
      { status: 402 },
    );
    const accepts = await parseX402Challenge(acceptsResp);
    expect(accepts.amount).toBe(3_500_000n);
    expect(accepts.destinationTokenAccount).toBeUndefined();
    expect(accepts.resourceUri).toBe("https://api.merchant.dev/v2/pro");

    // Empty response.url with omitted requestUrl falls back cleanly to default URI
    const noUrlResp = new Response(
      JSON.stringify({
        amount: "1000000",
        recipient: merchant.toBase58(),
        mint: mint.toBase58(),
        destinationTokenAccount: null,
      }),
      { status: 402 },
    );
    const noUrlParsed = await parseX402Challenge(noUrlResp);
    expect(noUrlParsed.resourceUri).toBe("https://x402.resource/unknown");
    expect(noUrlParsed.destinationTokenAccount).toBeUndefined();

    const headerResp = new Response("Payment Required", {
      status: 402,
      headers: {
        "x-payment-amount": "1250000",
        "x-payment-recipient": merchant.toBase58(),
        "x-payment-mint": mint.toBase58(),
        "x-payment-invoice-hash": "header-inv-03",
      },
    });
    const headerOnly = await parseX402Challenge(
      headerResp,
      "https://api.merchant.dev/v1/headers?token=superlongquery",
    );
    expect(headerOnly.amount).toBe(1_250_000n);
    expect(headerOnly.recipient.equals(merchant)).toBe(true);
  });

  it("rejects unsafe JS numeric literals (> MAX_SAFE_INTEGER) and >64KiB 402 bodies (R2-M3, R2-S1d)", async () => {
    const unsafeJson = `{"amount": 9007199254740995, "recipient": "${merchant.toBase58()}", "mint": "${mint.toBase58()}"}`;
    await expect(
      parseX402Challenge(
        new Response(unsafeJson, { status: 402 }),
        "https://api.merchant.dev/unsafe",
      ),
    ).rejects.toMatchObject({ code: "INVALID_AMOUNT" });

    const safeStrJson = `{"amount": "9007199254740995", "recipient": "${merchant.toBase58()}", "mint": "${mint.toBase58()}"}`;
    const safeChallenge = await parseX402Challenge(
      new Response(safeStrJson, { status: 402 }),
      "https://api.merchant.dev/safe",
    );
    expect(safeChallenge.amount).toBe(9007199254740995n);

    const oversized = new Response("A".repeat(70 * 1024), { status: 402 });
    await expect(
      parseX402Challenge(oversized, "https://api.merchant.dev/huge"),
    ).rejects.toMatchObject({ code: "RESPONSE_TOO_LARGE" });
  });

  it("strips secret query params in boundResourceUri (R2-E4) and strictly validates X-PAYMENT base64 proofs (R2-L1)", () => {
    const shortSecretUrl =
      "https://merchant.example/api?token=SECRET123&page=2&api-key=KEY99#frag";
    expect(boundResourceUri(shortSecretUrl)).toBe(
      "https://merchant.example/api?page=2",
    );

    const onlySecretUrl = "https://merchant.example/api?token=SECRET123";
    expect(boundResourceUri(onlySecretUrl)).toBe(
      "https://merchant.example/api",
    );

    const longUrl =
      "https://api.merchant.dev/v1/alpha?" + "q=".repeat(80);
    const bounded = boundResourceUri(longUrl);
    expect(Buffer.byteLength(bounded, "utf8")).toBeLessThanOrEqual(128);
    expect(bounded).toBe("https://api.merchant.dev/v1/alpha");

    const proof = {
      signature: makeValidBase58Sig(),
      receiptPda: Keypair.generate().publicKey.toBase58(),
      invoiceHash: "a".repeat(64),
      vaultPolicy: Keypair.generate().publicKey.toBase58(),
      amount: "2000000",
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
    };
    const encoded = encodeXPaymentHeader(proof);
    const decoded = decodeXPaymentHeader(encoded);
    expect(decoded).toEqual(proof);

    // Reject non-strict base64 and invalid proof fields
    expect(() => decodeXPaymentHeader(`${encoded}!!!`)).toThrowError(
      ZnrValidationError,
    );
    const badProofEncoded = Buffer.from(
      JSON.stringify({ ...proof, amount: "-5" }),
      "utf8",
    ).toString("base64");
    expect(() => decodeXPaymentHeader(badProofEncoded)).toThrowError(
      ZnrValidationError,
    );
    const badSigEncoded = Buffer.from(
      JSON.stringify({ ...proof, signature: "not-a-64-byte-sig" }),
      "utf8",
    ).toString("base64");
    expect(() => decodeXPaymentHeader(badSigEncoded)).toThrowError(
      ZnrValidationError,
    );
  });

  it("trims whitespace consistently in normalizeInvoiceHash32 and parseX402Challenge", async () => {
    const expected = createHash("sha256").update("inv-001", "utf8").digest();
    const padded = normalizeInvoiceHash32("  inv-001  ");
    const unpadded = normalizeInvoiceHash32("inv-001");

    expect(Buffer.from(padded).equals(expected)).toBe(true);
    expect(Buffer.from(padded).equals(Buffer.from(unpadded))).toBe(true);

    const hex = invoiceHashToHex(unpadded);
    expect(
      Buffer.from(normalizeInvoiceHash32(`  0x${hex}  `)).equals(
        Buffer.from(normalizeInvoiceHash32(hex)),
      ),
    ).toBe(true);

    let whitespaceErr: unknown;
    try {
      normalizeInvoiceHash32("   ");
    } catch (err) {
      whitespaceErr = err;
    }
    expect(whitespaceErr).toBeInstanceOf(ZnrValidationError);
    expect((whitespaceErr as ZnrValidationError).code).toBe(
      "INVALID_INVOICE_HASH",
    );

    const challengeResp = new Response(
      JSON.stringify({
        amount: "1000",
        recipient: merchant.toBase58(),
        mint: mint.toBase58(),
        invoiceHash: "  inv-001  ",
      }),
      { status: 402 },
    );
    const parsedChallenge = await parseX402Challenge(
      challengeResp,
      "https://api.merchant.dev/v1/trim",
    );
    expect(
      Buffer.from(parsedChallenge.invoiceHashBytes).equals(Buffer.from(padded)),
    ).toBe(true);
  });
});
