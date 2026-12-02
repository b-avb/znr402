import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Keypair } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { deriveVaultAddresses } from "../src/pda.js";

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const pkgRoot = path.resolve(__dirname, "..");
const cliPath = path.join(pkgRoot, "dist/cli.js");

const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function base58Encode(bytes: Uint8Array): string {
  let num = 0n;
  for (const b of bytes) {
    num = (num << 8n) + BigInt(b);
  }
  let out = "";
  while (num > 0n) {
    out = BASE58_ALPHABET[Number(num % 58n)]! + out;
    num /= 58n;
  }
  for (const b of bytes) {
    if (b === 0) out = "1" + out;
    else break;
  }
  return out;
}

interface MockSolanaServer {
  rpcUrl: string;
  expectedSignature: string;
  close: () => Promise<void>;
}

async function startMockSolanaRpcAndWsServer(options?: {
  sendDelayMs?: number;
}): Promise<MockSolanaServer> {
  const sendDelayMs = options?.sendDelayMs ?? 0;
  const expectedSignature = base58Encode(new Uint8Array(64).fill(7));
  const blockhash = Keypair.generate().publicKey.toBase58();
  const confirmedSigs = new Set<string>();
  const openSockets = new Set<Duplex>();
  const subscriptions = new Map<
    number,
    { socket: Duplex; signature: string }
  >();
  let nextSubId = 1;

  const sendWsFrame = (socket: Duplex, opcode: number, payload: Buffer) => {
    if (socket.destroyed) return;
    let header: Buffer;
    if (payload.length < 126) {
      header = Buffer.from([0x80 | opcode, payload.length]);
    } else if (payload.length < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(payload.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(payload.length), 2);
    }
    socket.write(Buffer.concat([header, payload]));
  };

  const sendWsJson = (socket: Duplex, obj: unknown) => {
    sendWsFrame(socket, 0x01, Buffer.from(JSON.stringify(obj), "utf8"));
  };

  const notifySignature = (signature: string) => {
    for (const [subId, sub] of subscriptions.entries()) {
      if (sub.signature === signature) {
        sendWsJson(sub.socket, {
          jsonrpc: "2.0",
          method: "signatureNotification",
          params: {
            result: {
              context: { slot: 2 },
              value: { err: null },
            },
            subscription: subId,
          },
        });
      }
    }
  };

  const handleWsText = (socket: Duplex, text: string) => {
    let msg: { id?: unknown; method?: string; params?: unknown[] };
    try {
      msg = JSON.parse(text) as {
        id?: unknown;
        method?: string;
        params?: unknown[];
      };
    } catch {
      return;
    }

    if (msg.method === "signatureSubscribe") {
      const signature = String(msg.params?.[0] ?? "");
      const subId = nextSubId++;
      subscriptions.set(subId, { socket, signature });
      sendWsJson(socket, {
        jsonrpc: "2.0",
        id: msg.id ?? null,
        result: subId,
      });
      if (confirmedSigs.has(signature)) {
        sendWsJson(socket, {
          jsonrpc: "2.0",
          method: "signatureNotification",
          params: {
            result: {
              context: { slot: 2 },
              value: { err: null },
            },
            subscription: subId,
          },
        });
      }
      return;
    }

    if (msg.method === "signatureUnsubscribe") {
      const subId = Number(msg.params?.[0] ?? 0);
      subscriptions.delete(subId);
      sendWsJson(socket, {
        jsonrpc: "2.0",
        id: msg.id ?? null,
        result: true,
      });
    }
  };

  const handleWsUpgrade = (req: IncomingMessage, socket: Duplex) => {
    const keyHeader = req.headers["sec-websocket-key"];
    const wsKey = Array.isArray(keyHeader) ? keyHeader[0] : keyHeader;
    if (!wsKey) {
      socket.destroy();
      return;
    }

    const accept = crypto
      .createHash("sha1")
      .update(`${wsKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");

    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "\r\n",
      ].join("\r\n"),
    );

    openSockets.add(socket);
    let buffer = Buffer.alloc(0);

    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 2) {
        const b0 = buffer[0]!;
        const b1 = buffer[1]!;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let payloadLen = b1 & 0x7f;
        let offset = 2;

        if (payloadLen === 126) {
          if (buffer.length < 4) return;
          payloadLen = buffer.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          if (buffer.length < 10) return;
          payloadLen = Number(buffer.readBigUInt64BE(2));
          offset = 10;
        }

        const maskLen = masked ? 4 : 0;
        if (buffer.length < offset + maskLen + payloadLen) return;

        let payload = buffer.subarray(
          offset + maskLen,
          offset + maskLen + payloadLen,
        );
        if (masked) {
          const maskKey = buffer.subarray(offset, offset + 4);
          const unmasked = Buffer.alloc(payloadLen);
          for (let i = 0; i < payloadLen; i++) {
            unmasked[i] = payload[i]! ^ maskKey[i % 4]!;
          }
          payload = unmasked;
        }
        buffer = buffer.subarray(offset + maskLen + payloadLen);

        if (opcode === 0x8) {
          socket.end();
          return;
        }
        if (opcode === 0x9) {
          sendWsFrame(socket, 0x0a, payload);
          continue;
        }
        if (opcode === 0x1) {
          handleWsText(socket, payload.toString("utf8"));
        }
      }
    });

    const cleanup = () => {
      openSockets.delete(socket);
      for (const [subId, sub] of subscriptions.entries()) {
        if (sub.socket === socket) {
          subscriptions.delete(subId);
        }
      }
    };
    socket.on("close", cleanup);
    socket.on("error", cleanup);
  };

  const handleRpcCall = async (body: {
    id?: unknown;
    method?: string;
    params?: unknown[];
  }) => {
    const id = body.id ?? null;
    switch (body.method) {
      case "getLatestBlockhash":
        return {
          jsonrpc: "2.0",
          id,
          result: {
            context: { slot: 1 },
            value: { blockhash, lastValidBlockHeight: 100 },
          },
        };
      case "getBlockHeight":
        return { jsonrpc: "2.0", id, result: 1 };
      case "sendTransaction": {
        if (sendDelayMs > 0) {
          await new Promise((r) => setTimeout(r, sendDelayMs));
        }
        confirmedSigs.add(expectedSignature);
        setTimeout(() => notifySignature(expectedSignature), 5);
        return { jsonrpc: "2.0", id, result: expectedSignature };
      }
      case "getSignatureStatuses": {
        const sigs = (body.params?.[0] as string[] | undefined) ?? [];
        return {
          jsonrpc: "2.0",
          id,
          result: {
            context: { slot: 2 },
            value: sigs.map((s) =>
              confirmedSigs.has(s)
                ? {
                    slot: 2,
                    confirmations: 0,
                    err: null,
                    confirmationStatus: "confirmed",
                  }
                : null,
            ),
          },
        };
      }
      case "getAccountInfo":
        return {
          jsonrpc: "2.0",
          id,
          result: { context: { slot: 1 }, value: null },
        };
      case "getMinimumBalanceForRentExemption":
        return { jsonrpc: "2.0", id, result: 1_000_000 };
      case "getEpochInfo":
        return {
          jsonrpc: "2.0",
          id,
          result: {
            epoch: 0,
            slotIndex: 1,
            slotsInEpoch: 432000,
            absoluteSlot: 1,
            blockHeight: 1,
            transactionCount: 1,
          },
        };
      case "getVersion":
        return {
          jsonrpc: "2.0",
          id,
          result: { "solana-core": "1.18.0", "feature-set": 1 },
        };
      case "getFeeForMessage":
        return {
          jsonrpc: "2.0",
          id,
          result: { context: { slot: 1 }, value: 5000 },
        };
      default:
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Method not found: ${body.method}` },
        };
    }
  };

  const handleHttpRequest = (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      void (async () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        const parsed: unknown = JSON.parse(raw);
        const payload = Array.isArray(parsed)
          ? await Promise.all(parsed.map((item) => handleRpcCall(item)))
          : await handleRpcCall(
              parsed as { id?: unknown; method?: string; params?: unknown[] },
            );
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(payload));
      })();
    });
  };

  for (let attempt = 0; attempt < 16; attempt++) {
    const httpSrv = http.createServer(handleHttpRequest);
    httpSrv.on("upgrade", (req, socket) => handleWsUpgrade(req, socket));

    const boundPort = await new Promise<number>((resolve, reject) => {
      httpSrv.once("error", reject);
      httpSrv.listen(0, "127.0.0.1", () => {
        const addr = httpSrv.address();
        resolve(addr && typeof addr === "object" ? addr.port : 0);
      });
    });

    const wsSrv = http.createServer((_req, res) => {
      res.writeHead(426);
      res.end("Upgrade Required");
    });
    wsSrv.on("upgrade", (req, socket) => handleWsUpgrade(req, socket));

    const wsBound = await new Promise<boolean>((resolve) => {
      wsSrv.once("error", () => resolve(false));
      wsSrv.listen(boundPort + 1, "127.0.0.1", () => resolve(true));
    });

    if (wsBound) {
      return {
        rpcUrl: `http://127.0.0.1:${boundPort}`,
        expectedSignature,
        close: async () => {
          for (const sock of openSockets) {
            try {
              sock.destroy();
            } catch {
              // ignore
            }
          }
          openSockets.clear();
          subscriptions.clear();
          await new Promise<void>((r) => wsSrv.close(() => r()));
          await new Promise<void>((r) => httpSrv.close(() => r()));
        },
      };
    }

    await new Promise<void>((r) => wsSrv.close(() => r()));
    await new Promise<void>((r) => httpSrv.close(() => r()));
  }

  throw new Error("Failed to bind adjacent HTTP+WS ports for mock Solana RPC");
}

function createSpawnEnv(
  rpcUrl: string,
  vaultPolicy: string,
  agent: Keypair,
  extra?: Record<string, string>,
) {
  return {
    PATH: process.env.PATH ?? "",
    SOLANA_RPC_URL: rpcUrl,
    ZNR402_VAULT_POLICY: vaultPolicy,
    ZNR402_AGENT_KEYPAIR: JSON.stringify(Array.from(agent.secretKey)),
    ZNR402_ALLOW_PRIVATE_HOSTS: "true",
    ...extra,
  };
}

describe("stdio MCP integration (compiled dist/cli.js)", () => {
  it("prints help/version via --help/--version and rejects unknown CLI flags with exit code 2 (R2-C2)", async () => {
    expect(fs.existsSync(cliPath)).toBe(true);
    const { stdout, stderr } = await execFileAsync(process.execPath, [
      cliPath,
      "--help",
    ]);
    expect(stdout).toContain("znr402-mcp");
    expect(stdout).toContain("get_vault_status");
    expect(stdout).toContain("pay_x402_url");
    expect(stdout).toContain("request_quarantine_approval");
    expect(stderr).toBe("");

    const verRes = await execFileAsync(process.execPath, [
      cliPath,
      "--version",
    ]);
    expect(verRes.stdout.trim()).toBe("0.1.0");

    const badFlagRes = await new Promise<{ code: number | null; stderr: string }>(
      (resolve) => {
        const child = spawn(process.execPath, [cliPath, "--unknown-flag"], {
          stdio: ["pipe", "pipe", "pipe"],
          env: { PATH: process.env.PATH ?? "" },
        });
        let errText = "";
        child.stderr.on("data", (d: Buffer) => {
          errText += d.toString("utf8");
        });
        child.once("close", (code) => resolve({ code, stderr: errText }));
      },
    );
    expect(badFlagRes.code).toBe(2);
    expect(badFlagRes.stderr).toContain("--unknown-flag");
  });

  it("connects over stdio JSON-RPC, lists all 3 tools, and handles unconfigured tool calls without stdout corruption", async () => {
    expect(fs.existsSync(cliPath)).toBe(true);

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cliPath],
      env: {
        PATH: process.env.PATH ?? "",
      },
      stderr: "pipe",
    });

    const client = new Client({
      name: "stdio-integration-test",
      version: "0.1.0",
    });

    await client.connect(transport);

    const tools = await client.listTools();
    const names = tools.tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "get_vault_status",
      "pay_x402_url",
      "request_quarantine_approval",
    ]);

    const res = await client.callTool({
      name: "get_vault_status",
      arguments: {},
    });
    expect(res.isError).toBe(true);
    const payload = JSON.parse(
      (res.content[0] as { type: "text"; text: string }).text,
    );
    expect(payload.error).toBe(true);
    expect(payload.code).toBe("MISSING_CONFIG");

    await client.close();
  });

  it("exits 0 cleanly on stdin EOF after request_quarantine_approval and rejects unsafe JSON integer literals (R2-M3)", async () => {
    expect(fs.existsSync(cliPath)).toBe(true);
    const mockServer = await startMockSolanaRpcAndWsServer();

    try {
      const owner = Keypair.generate();
      const agent = Keypair.generate();
      const recipient = Keypair.generate();
      const { vaultPolicy } = deriveVaultAddresses(
        owner.publicKey,
        "eof-regression",
      );

      const child = spawn(process.execPath, [cliPath], {
        stdio: ["pipe", "pipe", "pipe"],
        env: createSpawnEnv(mockServer.rpcUrl, vaultPolicy.toBase58(), agent),
      });

      const stdoutLines: string[] = [];
      let stdoutRemainder = "";
      const messages: Array<Record<string, unknown>> = [];
      const waiters: Array<() => void> = [];

      child.stdout.on("data", (chunk: Buffer) => {
        stdoutRemainder += chunk.toString("utf8");
        let idx = stdoutRemainder.indexOf("\n");
        while (idx !== -1) {
          const line = stdoutRemainder.slice(0, idx).trim();
          stdoutRemainder = stdoutRemainder.slice(idx + 1);
          if (line.length > 0) {
            stdoutLines.push(line);
            messages.push(JSON.parse(line) as Record<string, unknown>);
            for (const notify of waiters.splice(0)) {
              notify();
            }
          }
          idx = stdoutRemainder.indexOf("\n");
        }
      });

      const waitForId = async (targetId: number) => {
        const deadline = Date.now() + 5000;
        while (true) {
          const found = messages.find((m) => m.id === targetId);
          if (found) return found;
          if (Date.now() > deadline) {
            throw new Error(`Timed out waiting for JSON-RPC id=${targetId}`);
          }
          await new Promise<void>((resolve) => {
            waiters.push(resolve);
            setTimeout(resolve, 25);
          });
        }
      };

      child.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: { name: "eof-test", version: "0.1.0" },
          },
        }) + "\n",
      );
      await waitForId(1);

      child.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/initialized",
        }) + "\n",
      );

      child.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "request_quarantine_approval",
            arguments: {
              proposedRecipient: recipient.publicKey.toBase58(),
              amount: "25000000",
              reason: "Stdio EOF regression test",
              requestId: "1",
            },
          },
        }) + "\n",
      );

      const toolResp = await waitForId(2);
      const toolResult = toolResp.result as {
        isError?: boolean;
        content: Array<{ type: string; text: string }>;
      };
      expect(toolResult.isError).toBe(false);
      const parsedPayload = JSON.parse(toolResult.content[0]!.text) as {
        tokensMoved: string;
        requestId: string;
        signature: string;
      };
      expect(parsedPayload.tokensMoved).toBe("0");
      expect(parsedPayload.requestId).toBe("1");
      expect(parsedPayload.signature).toBe(mockServer.expectedSignature);

      // R2-M3: raw unsafe JS integer literal (> 9007199254740991) rejected
      child.stdin.write(
        `{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"request_quarantine_approval","arguments":{"proposedRecipient":"${recipient.publicKey.toBase58()}","amount":9007199254740995,"requestId":9007199254740995,"reason":"precision"}}}\n`,
      );
      const unsafeResp = await waitForId(3);
      const unsafeRejected =
        Boolean(unsafeResp.error) ||
        Boolean((unsafeResp.result as { isError?: boolean } | undefined)?.isError);
      expect(unsafeRejected).toBe(true);

      const eofSentAt = Date.now();
      child.stdin.end();

      const exitResult = await new Promise<{
        code: number | null;
        signal: NodeJS.Signals | null;
        timedOut: boolean;
      }>((resolve) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolve({ code: null, signal: "SIGKILL", timedOut: true });
        }, 2000);
        child.once("close", (code, signal) => {
          clearTimeout(timer);
          resolve({ code, signal, timedOut: false });
        });
      });

      const elapsedMs = Date.now() - eofSentAt;
      expect(exitResult.timedOut).toBe(false);
      expect(exitResult.code).toBe(0);
      expect(exitResult.signal).toBeNull();
      expect(elapsedMs).toBeLessThan(2000);
      expect(stdoutRemainder.trim()).toBe("");
      expect(stdoutLines.length).toBeGreaterThanOrEqual(3);
      for (const msg of messages) {
        expect(msg.jsonrpc).toBe("2.0");
      }
    } finally {
      await mockServer.close();
    }
  });

  it("drains in-flight request_quarantine_approval before exiting 0 when stdin closes immediately", async () => {
    expect(fs.existsSync(cliPath)).toBe(true);
    const mockServer = await startMockSolanaRpcAndWsServer({
      sendDelayMs: 50,
    });

    try {
      const owner = Keypair.generate();
      const agent = Keypair.generate();
      const recipient = Keypair.generate();
      const { vaultPolicy } = deriveVaultAddresses(
        owner.publicKey,
        "piped-eof",
      );

      const child = spawn(process.execPath, [cliPath], {
        stdio: ["pipe", "pipe", "pipe"],
        env: createSpawnEnv(mockServer.rpcUrl, vaultPolicy.toBase58(), agent),
      });

      let stdoutText = "";
      child.stdout.on("data", (chunk: Buffer) => {
        stdoutText += chunk.toString("utf8");
      });

      const eofSentAt = Date.now();
      child.stdin.write(
        [
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2024-11-05",
              capabilities: {},
              clientInfo: { name: "piped-eof-test", version: "0.1.0" },
            },
          }),
          JSON.stringify({
            jsonrpc: "2.0",
            method: "notifications/initialized",
          }),
          JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: {
              name: "request_quarantine_approval",
              arguments: {
                proposedRecipient: recipient.publicKey.toBase58(),
                amount: "25000000",
                reason: "Piped EOF drain regression test",
                requestId: "1",
              },
            },
          }),
        ].join("\n") + "\n",
      );
      child.stdin.end();

      const exitResult = await new Promise<{
        code: number | null;
        signal: NodeJS.Signals | null;
        timedOut: boolean;
      }>((resolve) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolve({ code: null, signal: "SIGKILL", timedOut: true });
        }, 4000);
        child.once("close", (code, signal) => {
          clearTimeout(timer);
          resolve({ code, signal, timedOut: false });
        });
      });

      const elapsedMs = Date.now() - eofSentAt;
      expect(exitResult.timedOut).toBe(false);
      expect(exitResult.code).toBe(0);
      expect(exitResult.signal).toBeNull();
      expect(elapsedMs).toBeLessThan(4000);

      const lines = stdoutText
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      const parsed = lines.map(
        (l) => JSON.parse(l) as Record<string, unknown>,
      );
      for (const msg of parsed) {
        expect(msg.jsonrpc).toBe("2.0");
      }

      const initResp = parsed.find((m) => m.id === 1);
      const toolResp = parsed.find((m) => m.id === 2);
      expect(initResp).toBeDefined();
      expect(toolResp).toBeDefined();

      const toolResult = toolResp!.result as {
        isError?: boolean;
        content: Array<{ type: string; text: string }>;
      };
      expect(toolResult.isError).toBe(false);
      const payload = JSON.parse(toolResult.content[0]!.text) as {
        tokensMoved: string;
        requestId: string;
        signature: string;
      };
      expect(payload.tokensMoved).toBe("0");
      expect(payload.requestId).toBe("1");
      expect(payload.signature).toBe(mockServer.expectedSignature);
    } finally {
      await mockServer.close();
    }
  });

  it("bounds shutdownOnEof on hung upstream server (R2-S1c) and propagates cancellation cleanly on notifications/cancelled + EOF (R2-C1)", async () => {
    const mockServer = await startMockSolanaRpcAndWsServer();
    const openHttpResponses: ServerResponse[] = [];
    let reqAbortedByClient = false;
    let onReqArrived: (() => void) | null = null;

    const stallHttp = http.createServer((req, res) => {
      openHttpResponses.push(res);
      onReqArrived?.();
      req.on("close", () => {
        reqAbortedByClient = true;
      });
    });
    await new Promise<void>((r) => stallHttp.listen(0, "127.0.0.1", () => r()));
    const stallPort = (stallHttp.address() as { port: number }).port;

    try {
      const owner = Keypair.generate();
      const agent = Keypair.generate();
      const { vaultPolicy } = deriveVaultAddresses(owner.publicKey, "eof-hang");

      // 1) Hung upstream without cancellation drains within ZNR402_EOF_DRAIN_TIMEOUT_MS (300ms) instead of hanging forever
      const hungArrived = new Promise<void>((resolve) => {
        onReqArrived = resolve;
      });
      const hungChild = spawn(process.execPath, [cliPath], {
        stdio: ["pipe", "pipe", "pipe"],
        env: createSpawnEnv(mockServer.rpcUrl, vaultPolicy.toBase58(), agent, {
          ZNR402_EOF_DRAIN_TIMEOUT_MS: "300",
        }),
      });

      hungChild.stdin.write(
        [
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2024-11-05",
              capabilities: {},
              clientInfo: { name: "hang-eof", version: "0.1.0" },
            },
          }),
          JSON.stringify({
            jsonrpc: "2.0",
            method: "notifications/initialized",
          }),
          JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: {
              name: "pay_x402_url",
              arguments: { url: `http://127.0.0.1:${stallPort}/hang` },
            },
          }),
        ].join("\n") + "\n",
      );
      await hungArrived;
      hungChild.stdin.end();

      const hungExit = await new Promise<{ code: number | null; timedOut: boolean }>(
        (resolve) => {
          const timer = setTimeout(() => {
            hungChild.kill("SIGKILL");
            resolve({ code: null, timedOut: true });
          }, 2000);
          hungChild.once("close", (code) => {
            clearTimeout(timer);
            resolve({ code, timedOut: false });
          });
        },
      );
      expect(hungExit.timedOut).toBe(false);
      expect(hungExit.code).toBe(0);

      // 2) notifications/cancelled + stdin EOF aborts in-flight fetch and waits for handler cleanup
      reqAbortedByClient = false;
      const cancelArrived = new Promise<void>((resolve) => {
        onReqArrived = resolve;
      });
      const cancelChild = spawn(process.execPath, [cliPath], {
        stdio: ["pipe", "pipe", "pipe"],
        env: createSpawnEnv(mockServer.rpcUrl, vaultPolicy.toBase58(), agent),
      });

      cancelChild.stdin.write(
        [
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2024-11-05",
              capabilities: {},
              clientInfo: { name: "cancel-eof", version: "0.1.0" },
            },
          }),
          JSON.stringify({
            jsonrpc: "2.0",
            method: "notifications/initialized",
          }),
          JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: {
              name: "pay_x402_url",
              arguments: { url: `http://127.0.0.1:${stallPort}/hang` },
            },
          }),
        ].join("\n") + "\n",
      );
      await cancelArrived;
      cancelChild.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/cancelled",
          params: { requestId: 2, reason: "user-cancel" },
        }) + "\n",
      );
      cancelChild.stdin.end();

      const cancelExit = await new Promise<{ code: number | null; timedOut: boolean }>(
        (resolve) => {
          const timer = setTimeout(() => {
            cancelChild.kill("SIGKILL");
            resolve({ code: null, timedOut: true });
          }, 2000);
          cancelChild.once("close", (code) => {
            clearTimeout(timer);
            resolve({ code, timedOut: false });
          });
        },
      );
      expect(cancelExit.timedOut).toBe(false);
      expect(cancelExit.code).toBe(0);
      expect(reqAbortedByClient).toBe(true);
    } finally {
      for (const r of openHttpResponses) {
        try {
          r.destroy();
        } catch {
          // ignore
        }
      }
      stallHttp.closeAllConnections?.();
      await new Promise<void>((r) => stallHttp.close(() => r()));
      await mockServer.close();
    }
  });
});
