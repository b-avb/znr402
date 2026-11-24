import { createHash } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { AegisValidationError } from "../src/types.js";
import {
  boundResourceUri,
  decodeXPaymentHeader,
  encodeXPaymentHeader,
  invoiceHashToHex,
  normalizeInvoiceHash32,
  parseX402Challenge,
} from "../src/x402.js";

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
      AegisValidationError,
    );
    expect(() => normalizeInvoiceHash32("")).toThrowError(AegisValidationError);
  });

  it("parses flat JSON, standard accepts[0], and header-only HTTP 402 challenges", async () => {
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
    expect(accepts.resourceUri).toBe("https://api.merchant.dev/v2/pro");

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

  it("bounds resourceUri to <= 128 UTF-8 bytes and round-trips X-PAYMENT base64 proofs", () => {
    const longUrl =
      "https://api.merchant.dev/v1/alpha?" + "q=".repeat(80);
    const bounded = boundResourceUri(longUrl);
    expect(Buffer.byteLength(bounded, "utf8")).toBeLessThanOrEqual(128);
    expect(bounded).toBe("https://api.merchant.dev/v1/alpha");

    const proof = {
      signature: "sig_abc_123",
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
    expect(whitespaceErr).toBeInstanceOf(AegisValidationError);
    expect((whitespaceErr as AegisValidationError).code).toBe(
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
