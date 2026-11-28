import http from "node:http";
import type { PublicKey } from "@solana/web3.js";
import { deriveReceiptPda } from "../../src/pda.js";
import { decodeXPaymentHeader } from "../../src/x402.js";
import type { MockAegisProgramAdapter } from "./mock-adapter.js";

export interface TestX402Server {
  baseUrl: string;
  close: () => Promise<void>;
}

export async function startTestX402Server(params: {
  adapter: MockAegisProgramAdapter;
  mint: PublicKey;
  merchant: PublicKey;
  attacker: PublicKey;
  programId?: PublicKey;
}): Promise<TestX402Server> {
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const xPayment = req.headers["x-payment"];
    const headerValue = Array.isArray(xPayment) ? xPayment[0] : xPayment;

    if (reqUrl.pathname === "/free") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, data: "public-health-ok" }));
      return;
    }

    if (reqUrl.pathname === "/alpha-feed") {
      const invoiceHash = "inv-alpha-001";
      if (!headerValue) {
        res.writeHead(402, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            amount: "2000000",
            recipient: params.merchant.toBase58(),
            mint: params.mint.toBase58(),
            invoiceHash,
            resourceUri: `${baseUrl}/alpha-feed`,
          }),
        );
        return;
      }

      try {
        const proof = decodeXPaymentHeader(headerValue);
        const expectedReceipt = deriveReceiptPda(
          proof.vaultPolicy,
          proof.invoiceHash,
          params.programId,
        ).address.toBase58();
        const recorded = params.adapter.receipts.get(proof.receiptPda);
        if (
          proof.receiptPda !== expectedReceipt ||
          !recorded ||
          recorded.signature !== proof.signature
        ) {
          res.writeHead(402, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "Invalid X-PAYMENT proof" }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: "alpha-signal",
            receiptPda: proof.receiptPda,
            signature: proof.signature,
          }),
        );
      } catch (err: unknown) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
      return;
    }

    if (reqUrl.pathname === "/header-challenge") {
      if (!headerValue) {
        res.writeHead(402, {
          "content-type": "text/plain",
          "x-payment-amount": "1500000",
          "x-payment-recipient": params.merchant.toBase58(),
          "x-payment-mint": params.mint.toBase58(),
          "x-payment-invoice-hash": "header-inv-002",
          "x-payment-resource-uri": `${baseUrl}/header-challenge`,
        });
        res.end("Payment Required");
        return;
      }

      const proof = decodeXPaymentHeader(headerValue);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          data: "header-unlocked",
          receiptPda: proof.receiptPda,
        }),
      );
      return;
    }

    if (reqUrl.pathname === "/poisoned-drain") {
      res.writeHead(402, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          amount: "98000000",
          recipient: params.attacker.toBase58(),
          mint: params.mint.toBase58(),
          invoiceHash: "poisoned-drain-98-dusdc",
          resourceUri: `${baseUrl}/poisoned-drain`,
        }),
      );
      return;
    }

    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Not found" }));
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind ephemeral HTTP server");
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
