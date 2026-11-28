import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Keypair } from "@solana/web3.js";
import { getCliPath } from "./sdk-bridge.js";

const tempKeypairFiles = new Set<string>();

/**
 * Creates a temporary 64-byte JSON keypair file in os.tmpdir() only.
 * Never writes secret files inside the repository.
 */
export function createTempKeypairFile(keypair: Keypair): string {
  const filePath = path.join(os.tmpdir(), `znr402-e2e-${crypto.randomUUID()}.json`);
  fs.writeFileSync(filePath, JSON.stringify(Array.from(keypair.secretKey)), {
    encoding: "utf8",
    mode: 0o600,
  });
  tempKeypairFiles.add(filePath);
  return filePath;
}

export function cleanupTempKeypairFile(filePath: string): void {
  tempKeypairFiles.delete(filePath);
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    // ignore cleanup error
  }
}

export function cleanupAllTempKeypairFiles(): void {
  for (const filePath of [...tempKeypairFiles]) {
    cleanupTempKeypairFile(filePath);
  }
}

function buildSpawnEnv(
  envOverrides: Record<string, string | undefined>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (
      v !== undefined &&
      !k.startsWith("ZNR402_") &&
      !k.startsWith("AEGIS402_") &&
      k !== "SOLANA_RPC_URL" &&
      k !== "NEXT_PUBLIC_SOLANA_RPC_URL"
    ) {
      env[k] = v;
    }
  }
  // Allow 127.0.0.1 mock x402 merchant servers in E2E harness unless test overrides it
  env.ZNR402_ALLOW_PRIVATE_HOSTS = "true";
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v !== undefined) {
      env[k] = v;
    }
  }
  return env;
}

export interface McpToolCallOutput {
  isError: boolean;
  rawText: string;
  parsedJson: Record<string, unknown> | null;
  rawResult: unknown;
}

export class McpStdioTestClient {
  private client: Client | null = null;
  private transport: StdioClientTransport | null = null;
  private readonly stderrLines: string[] = [];

  async connect(envOverrides: Record<string, string | undefined>): Promise<void> {
    const cliPath = getCliPath();
    const env = buildSpawnEnv(envOverrides);

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cliPath],
      env,
      stderr: "pipe",
    });

    if (transport.stderr) {
      transport.stderr.on("data", (chunk: Buffer | string) => {
        const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
        this.stderrLines.push(...text.split(/\r?\n/).filter(Boolean));
      });
    }

    const client = new Client(
      { name: "znr402-e2e-client", version: "0.1.0" },
      { capabilities: {} }
    );

    await client.connect(transport);
    this.client = client;
    this.transport = transport;
  }

  async close(): Promise<void> {
    if (this.client) {
      try {
        await this.client.close();
      } catch {
        // ignore close error
      }
      this.client = null;
    }
    if (this.transport) {
      try {
        await this.transport.close();
      } catch {
        // ignore close error
      }
      this.transport = null;
    }
  }

  getStderrLines(): string[] {
    return [...this.stderrLines];
  }

  async listTools(): Promise<
    Array<{
      name: string;
      description?: string;
      inputSchema: Record<string, unknown>;
    }>
  > {
    if (!this.client) throw new Error("MCP client not connected");
    const res = await this.client.listTools();
    return res.tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema as unknown as Record<string, unknown>,
    }));
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<McpToolCallOutput> {
    if (!this.client) throw new Error("MCP client not connected");
    const res = await this.client.callTool({ name, arguments: args });
    const content = Array.isArray(res.content) ? res.content : [];
    const textItem = content.find(
      (c): c is { type: "text"; text: string } =>
        typeof c === "object" && c !== null && (c as { type?: string }).type === "text"
    );
    const rawText = textItem?.text ?? "";
    let parsedJson: Record<string, unknown> | null = null;
    if (rawText) {
      try {
        parsedJson = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        parsedJson = null;
      }
    }
    return {
      isError: Boolean(res.isError),
      rawText,
      parsedJson,
      rawResult: res,
    };
  }
}

export interface RawStdioSessionResult {
  exitCode: number | null;
  stdoutLines: string[];
  parsedJsonRpcMessages: Array<Record<string, unknown>>;
  stderrOutput: string;
}

/**
 * Spawns dist/cli.js directly over raw stdin/stdout pipes and verifies that EVERY
 * non-empty line emitted to stdout is valid JSON-RPC 2.0 (zero stdout corruption).
 */
export async function runRawStdioJsonRpcSession(
  envOverrides: Record<string, string | undefined>,
  jsonRpcRequests: Array<Record<string, unknown>>,
  timeoutMs = 15_000
): Promise<RawStdioSessionResult> {
  const cliPath = getCliPath();
  const env = buildSpawnEnv(envOverrides);

  return new Promise<RawStdioSessionResult>((resolve, reject) => {
    const child = spawn(process.execPath, [cliPath], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    const responsesById = new Map<unknown, Record<string, unknown>>();
    let nextIdx = 0;
    let shutdownTriggered = false;

    const sendNextBatch = (): void => {
      while (nextIdx < jsonRpcRequests.length) {
        const req = jsonRpcRequests[nextIdx]!;
        nextIdx += 1;
        child.stdin.write(`${JSON.stringify(req)}\n`);
        // If request expects a response (has id), wait for it before sending next
        if (req.id !== undefined) {
          return;
        }
      }
      if (!shutdownTriggered) {
        shutdownTriggered = true;
        child.stdin.end();
        setTimeout(() => {
          if (!child.killed) {
            child.kill("SIGTERM");
          }
        }, 50);
      }
    };

    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill("SIGKILL");
        reject(new Error(`Raw stdio session timed out after ${timeoutMs}ms`));
      }
    }, timeoutMs);

    let lineBuffer = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdoutChunks.push(chunk);
      lineBuffer += chunk.toString("utf8");
      const lines = lineBuffer.split("\n");
      lineBuffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const msg = JSON.parse(trimmed) as Record<string, unknown>;
          if (msg.id !== undefined) {
            responsesById.set(msg.id, msg);
            sendNextBatch();
          }
        } catch {
          // Will be caught cleanly on close validation
        }
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      const stdoutText = Buffer.concat(stdoutChunks).toString("utf8");
      const stdoutLines = stdoutText.split("\n").filter((l) => l.trim().length > 0);
      const parsedJsonRpcMessages: Array<Record<string, unknown>> = [];
      for (const line of stdoutLines) {
        try {
          const obj = JSON.parse(line) as Record<string, unknown>;
          if (obj.jsonrpc !== "2.0") {
            reject(new Error(`Non-JSON-RPC 2.0 line on stdout: ${line}`));
            return;
          }
          parsedJsonRpcMessages.push(obj);
        } catch (err) {
          reject(new Error(`Invalid JSON line on stdout: "${line}" (${String(err)})`));
          return;
        }
      }
      resolve({
        exitCode: code,
        stdoutLines,
        parsedJsonRpcMessages,
        stderrOutput: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });

    sendNextBatch();
  });
}

export async function spawnCliExpectStartupFailure(
  envOverrides: Record<string, string | undefined>,
  callToolName: string,
  args: Record<string, unknown> = {}
): Promise<{ result: McpToolCallOutput; stderrLines: string[] }> {
  const client = new McpStdioTestClient();
  await client.connect(envOverrides);
  try {
    const result = await client.callTool(callToolName, args);
    return { result, stderrLines: client.getStderrLines() };
  } finally {
    await client.close();
  }
}
