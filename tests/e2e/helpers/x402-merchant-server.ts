import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { Connection, PublicKey } from "@solana/web3.js";
import { DEFAULT_AEGIS_PROGRAM_ID, sha256Bytes } from "./fixtures.js";
import type { X402PaymentProof } from "./sdk-bridge.js";

export interface X402RouteConfig {
  mode:
    | "public"
    | "json-402"
    | "header-402"
    | "split-402"
    | "accepts-402"
    | "raw-402"
    | "error-status";
  amount?: string;
  recipient?: string;
  mint?: string;
  invoiceHash?: string;
  resourceUri?: string;
  destinationTokenAccount?: string;
  rawStatus?: number;
  rawBody?: string;
  rawHeaders?: Record<string, string>;
  postPaymentStatus?: number;
  postPaymentBody?: unknown;
  verifyOnChainReceipt?: boolean;
  programId?: PublicKey;
}

export interface RecordedMerchantRequest {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  hasXPayment: boolean;
  decodedProof?: X402PaymentProof;
}

const RECEIPT_DISCRIMINATOR = Buffer.from([168, 198, 209, 4, 60, 235, 126, 109]);

function parseReceiptAccount(data: Buffer): {
  vaultPolicy: PublicKey;
  agentSigner: PublicKey;
  recipient: PublicKey;
  tokenMint: PublicKey;
  amount: bigint;
  invoiceHashHex: string;
} {
  if (data.length < 180 || !data.subarray(0, 8).equals(RECEIPT_DISCRIMINATOR)) {
    throw new Error("Invalid PaymentReceipt account data");
  }
  let offset = 8;
  const vaultPolicy = new PublicKey(data.subarray(offset, offset + 32));
  offset += 32;
  const agentSigner = new PublicKey(data.subarray(offset, offset + 32));
  offset += 32;
  const recipient = new PublicKey(data.subarray(offset, offset + 32));
  offset += 32;
  const tokenMint = new PublicKey(data.subarray(offset, offset + 32));
  offset += 32;
  const amount = data.readBigUInt64LE(offset);
  offset += 8;
  const invoiceHashHex = Buffer.from(data.subarray(offset, offset + 32)).toString("hex");
  return { vaultPolicy, agentSigner, recipient, tokenMint, amount, invoiceHashHex };
}

function normalizeHashHex(input: string): string {
  const cleaned = input.startsWith("0x") ? input.slice(2) : input;
  if (/^[0-9a-fA-F]{64}$/.test(cleaned)) {
    return cleaned.toLowerCase();
  }
  return Buffer.from(sha256Bytes(input)).toString("hex");
}

export class X402MerchantServer {
  private server: http.Server | null = null;
  private port = 0;
  private readonly routes = new Map<string, X402RouteConfig>();
  private readonly requests: RecordedMerchantRequest[] = [];

  constructor(private readonly rpcUrlProvider: () => string) {}

  async start(): Promise<string> {
    if (this.server) return this.baseUrl;
    const server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (addr && typeof addr === "object") {
          this.port = addr.port;
        }
        resolve();
      });
    });
    this.server = server;
    return this.baseUrl;
  }

  async stop(): Promise<void> {
    if (this.server) {
      const srv = this.server;
      this.server = null;
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  urlFor(pathname: string): string {
    return `${this.baseUrl}${pathname.startsWith("/") ? pathname : `/${pathname}`}`;
  }

  setRoute(pathname: string, config: X402RouteConfig): void {
    this.routes.set(pathname, config);
  }

  clearRequests(): void {
    this.requests.length = 0;
  }

  getRequests(pathname?: string): RecordedMerchantRequest[] {
    if (!pathname) return [...this.requests];
    return this.requests.filter((r) => r.path === pathname);
  }

  getPaidRequests(pathname?: string): RecordedMerchantRequest[] {
    return this.getRequests(pathname).filter((r) => r.hasXPayment);
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const parsedUrl = new URL(req.url ?? "/", this.baseUrl);
    const pathname = parsedUrl.pathname;

    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const body = Buffer.concat(chunks).toString("utf8");

    const xPaymentRaw = req.headers["x-payment"];
    const xPaymentStr = Array.isArray(xPaymentRaw) ? xPaymentRaw[0] : xPaymentRaw;
    let decodedProof: X402PaymentProof | undefined;
    if (xPaymentStr) {
      try {
        decodedProof = JSON.parse(
          Buffer.from(xPaymentStr, "base64").toString("utf8")
        ) as X402PaymentProof;
      } catch {
        // leave undefined; handler will reject
      }
    }

    this.requests.push({
      method: req.method ?? "GET",
      path: pathname,
      headers: req.headers,
      body,
      hasXPayment: Boolean(xPaymentStr),
      decodedProof,
    });

    const route = this.routes.get(pathname);
    if (!route) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Not Found", path: pathname }));
      return;
    }

    if (route.mode === "public") {
      res.writeHead(route.rawStatus ?? 200, { "content-type": "application/json" });
      res.end(JSON.stringify(route.postPaymentBody ?? { ok: true, message: "pong", path: pathname }));
      return;
    }

    if (route.mode === "error-status") {
      res.writeHead(route.rawStatus ?? 404, { "content-type": "application/json" });
      res.end(route.rawBody ?? JSON.stringify({ error: "Upstream error" }));
      return;
    }

    if (route.mode === "raw-402" && !xPaymentStr) {
      res.writeHead(402, {
        "content-type": "application/json",
        ...(route.rawHeaders ?? {}),
      });
      res.end(route.rawBody ?? "malformed");
      return;
    }

    if (!xPaymentStr) {
      this.sendChallenge402(route, pathname, res);
      return;
    }

    if (!decodedProof) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid base64 X-PAYMENT proof" }));
      return;
    }

    if (route.verifyOnChainReceipt !== false) {
      try {
        await this.verifyOnChainReceipt(route, decodedProof);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        res.writeHead(402, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: `On-chain receipt verification failed: ${msg}` }));
        return;
      }
    }

    if (route.postPaymentStatus && route.postPaymentStatus >= 400) {
      res.writeHead(route.postPaymentStatus, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          route.postPaymentBody ?? { error: "Merchant post-settlement failure", receiptPda: decodedProof.receiptPda }
        )
      );
      return;
    }

    res.writeHead(route.postPaymentStatus ?? 200, { "content-type": "application/json" });
    res.end(
      JSON.stringify(
        route.postPaymentBody ?? {
          unlocked: true,
          data: "alpha-signal",
          path: pathname,
          method: req.method ?? "GET",
          echoHeaders: req.headers,
          echoBody: body,
          proof: decodedProof,
        }
      )
    );
  }

  private sendChallenge402(route: X402RouteConfig, pathname: string, res: ServerResponse): void {
    const resourceUri = route.resourceUri ?? this.urlFor(pathname);
    if (route.mode === "header-402") {
      const headers: Record<string, string> = {
        "content-type": "text/plain",
      };
      if (route.amount !== undefined) headers["x-402-amount"] = route.amount;
      if (route.recipient !== undefined) headers["x-402-recipient"] = route.recipient;
      if (route.mint !== undefined) headers["x-402-mint"] = route.mint;
      if (route.invoiceHash !== undefined) headers["x-402-invoice-hash"] = route.invoiceHash;
      if (resourceUri !== undefined) headers["x-402-resource-uri"] = resourceUri;
      res.writeHead(402, headers);
      res.end("Payment Required");
      return;
    }

    if (route.mode === "split-402") {
      const headers: Record<string, string> = {
        "content-type": "application/json",
      };
      if (route.amount !== undefined) headers["x-402-amount"] = route.amount;
      if (route.mint !== undefined) headers["x-402-mint"] = route.mint;
      res.writeHead(402, headers);
      res.end(
        JSON.stringify({
          recipient: route.recipient,
          invoiceHash: route.invoiceHash,
          resourceUri,
        })
      );
      return;
    }

    if (route.mode === "accepts-402") {
      res.writeHead(402, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          accepts: [
            {
              scheme: "exact",
              network: "solana-devnet",
              maxAmountRequired: route.amount,
              payTo: route.recipient,
              asset: route.mint,
              resource: resourceUri,
              extra: route.invoiceHash ? { invoiceHash: route.invoiceHash } : {},
            },
          ],
        })
      );
      return;
    }

    // json-402
    res.writeHead(402, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        amount: route.amount,
        recipient: route.recipient,
        mint: route.mint,
        ...(route.invoiceHash !== undefined ? { invoiceHash: route.invoiceHash } : {}),
        resourceUri,
        ...(route.destinationTokenAccount ? { destinationTokenAccount: route.destinationTokenAccount } : {}),
      })
    );
  }

  private async verifyOnChainReceipt(route: X402RouteConfig, proof: X402PaymentProof): Promise<void> {
    const conn = new Connection(this.rpcUrlProvider(), "confirmed");
    const receiptPk = new PublicKey(proof.receiptPda);
    const vaultPolicyPk = new PublicKey(proof.vaultPolicy);
    const programId = route.programId ?? DEFAULT_AEGIS_PROGRAM_ID;

    const info = await conn.getAccountInfo(receiptPk);
    if (!info) {
      throw new Error(`PaymentReceipt PDA ${receiptPk.toBase58()} does not exist on-chain`);
    }
    if (!info.owner.equals(programId)) {
      throw new Error(`PaymentReceipt owner mismatch: ${info.owner.toBase58()} != ${programId.toBase58()}`);
    }

    const parsed = parseReceiptAccount(Buffer.from(info.data));
    if (!parsed.vaultPolicy.equals(vaultPolicyPk)) {
      throw new Error("Receipt vaultPolicy mismatch");
    }
    if (route.recipient && parsed.recipient.toBase58() !== route.recipient) {
      throw new Error("Receipt recipient mismatch");
    }
    if (route.amount && parsed.amount.toString() !== route.amount) {
      throw new Error(`Receipt amount mismatch: ${parsed.amount} != ${route.amount}`);
    }
    if (route.invoiceHash && parsed.invoiceHashHex !== normalizeHashHex(route.invoiceHash)) {
      throw new Error("Receipt invoiceHash mismatch");
    }

    const [derivedReceipt] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("x402_receipt"),
        vaultPolicyPk.toBuffer(),
        Buffer.from(parsed.invoiceHashHex, "hex"),
      ],
      programId
    );
    if (!derivedReceipt.equals(receiptPk)) {
      throw new Error("Receipt PDA derivation mismatch");
    }
  }
}
