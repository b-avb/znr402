#!/usr/bin/env node
import { redactSecrets } from "./security.js";

const PACKAGE_VERSION = "0.1.0";
const DEFAULT_EOF_DRAIN_TIMEOUT_MS = 15_000;

function printHelp(): void {
  const helpText = [
    "znr402-mcp v" + PACKAGE_VERSION,
    "",
    "Runnable stdio Model Context Protocol (MCP) server for the ZNR402 Solana PDA firewall.",
    "",
    "Usage:",
    "  znr402-mcp [options]",
    "",
    "Options:",
    "  -h, --help       Show this help message and exit",
    "  -v, --version    Print version and exit",
    "",
    "Environment Variables (AEGIS402_* legacy aliases also supported):",
    "  SOLANA_RPC_URL                  Solana JSON-RPC endpoint (default: https://api.devnet.solana.com)",
    "  ZNR402_PROGRAM_ID               ZNR402 Anchor program ID (default: 3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB)",
    "  ZNR402_VAULT_POLICY             Base58 VaultPolicy PDA address",
    "  ZNR402_OWNER                    Owner public key (used with ZNR402_VAULT_NAME if ZNR402_VAULT_POLICY is unset)",
    "  ZNR402_VAULT_NAME               Vault name (1..=32 non-whitespace UTF-8 bytes)",
    "  ZNR402_AGENT_KEYPAIR            File path to 64-byte JSON keypair or inline JSON array",
    "  ZNR402_MODE                     enforce | auto-quarantine | red-team (default: enforce)",
    "  ZNR402_AUTO_QUARANTINE          true | false (default: false)",
    "  ZNR402_CREATE_MISSING_ATA       true | false (default: false)",
    "  ZNR402_ALLOW_PRIVATE_HOSTS      true | false (default: false; blocks private/loopback SSRF)",
    "  ZNR402_HTTP_TIMEOUT_MS          HTTP fetch timeout in milliseconds (default: 15000)",
    "",
    "Exposed MCP Tools:",
    "  get_vault_status                Live vault dUSDC balance, 24h budget, allowlist, and freeze state",
    "  pay_x402_url                    Fetch x402 URL through the on-chain PDA firewall",
    "  request_quarantine_approval     Park out-of-policy invoice on-chain (0 tokens moved)",
    "",
  ].join("\n");
  process.stdout.write(helpText);
}

function resolveDrainTimeoutMs(): number {
  const raw =
    process.env.ZNR402_EOF_DRAIN_TIMEOUT_MS?.trim() ||
    process.env.AEGIS402_EOF_DRAIN_TIMEOUT_MS?.trim();
  if (raw && /^\d+$/.test(raw)) {
    const parsed = Number(raw);
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return DEFAULT_EOF_DRAIN_TIMEOUT_MS;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let showHelp = false;
  let showVersion = false;

  for (const arg of args) {
    if (arg === "--help" || arg === "-h") {
      showHelp = true;
    } else if (arg === "--version" || arg === "-v") {
      showVersion = true;
    } else {
      process.stderr.write(
        `[znr402-mcp] Unknown CLI argument: ${arg}\nRun "znr402-mcp --help" for usage.\n`,
      );
      process.exit(2);
    }
  }

  if (showHelp) {
    printHelp();
    process.exit(0);
  }
  if (showVersion) {
    process.stdout.write(`${PACKAGE_VERSION}\n`);
    process.exit(0);
  }

  const [{ StdioServerTransport }, { createZnr402McpServer }] =
    await Promise.all([
      import("@modelcontextprotocol/sdk/server/stdio.js"),
      import("./server.js"),
    ]);

  const inFlightRequests = new Map<
    string | number,
    { method: string; controller: AbortController }
  >();
  const cancelledRequestIds = new Set<string | number>();
  let idleWaiters: Array<() => void> = [];

  const notifyIfIdle = (): void => {
    if (inFlightRequests.size === 0 && idleWaiters.length > 0) {
      const waiters = idleWaiters;
      idleWaiters = [];
      for (const resolve of waiters) {
        resolve();
      }
    }
  };

  const markRequestSettled = (requestId: string | number | undefined): void => {
    if (requestId === undefined) {
      return;
    }
    cancelledRequestIds.delete(requestId);
    if (inFlightRequests.delete(requestId)) {
      notifyIfIdle();
    }
  };

  const waitForInFlightRequests = (): Promise<void> => {
    if (inFlightRequests.size === 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      idleWaiters.push(resolve);
    });
  };

  const server = createZnr402McpServer({
    onToolRequestSettled: (requestId) => {
      if (requestId !== undefined && cancelledRequestIds.has(requestId)) {
        setImmediate(() => {
          markRequestSettled(requestId);
        });
      }
    },
    getRequestAbortSignal: (requestId) =>
      requestId !== undefined
        ? inFlightRequests.get(requestId)?.controller.signal
        : undefined,
  });
  const transport = new StdioServerTransport();

  const originalSend = transport.send.bind(transport);
  transport.send = async (message) => {
    try {
      await originalSend(message);
    } finally {
      if (
        message !== null &&
        typeof message === "object" &&
        "id" in message &&
        (typeof message.id === "string" || typeof message.id === "number") &&
        ("result" in message || "error" in message)
      ) {
        markRequestSettled(message.id);
      }
    }
  };

  const previousOnMessage = transport.onmessage;
  transport.onmessage = (message) => {
    if (message !== null && typeof message === "object") {
      if (
        "id" in message &&
        (typeof message.id === "string" || typeof message.id === "number") &&
        "method" in message &&
        typeof message.method === "string"
      ) {
        inFlightRequests.set(message.id, {
          method: message.method,
          controller: new AbortController(),
        });
      } else if (
        "method" in message &&
        message.method === "notifications/cancelled" &&
        "params" in message &&
        message.params !== null &&
        typeof message.params === "object" &&
        "requestId" in message.params
      ) {
        const cancelledId = (message.params as { requestId?: unknown })
          .requestId;
        if (
          typeof cancelledId === "string" ||
          typeof cancelledId === "number"
        ) {
          cancelledRequestIds.add(cancelledId);
          const entry = inFlightRequests.get(cancelledId);
          if (entry) {
            entry.controller.abort(new Error("MCP request cancelled"));
            // Cancelled tool calls settle via onToolRequestSettled after cleanup;
            // non-tool protocol requests settle on the next turn of the event loop.
            if (entry.method !== "tools/call") {
              setImmediate(() => {
                markRequestSettled(cancelledId);
              });
            }
          }
        }
      }
    }
    previousOnMessage?.(message);
  };

  let forceShuttingDown = false;
  let eofShutdownPromise: Promise<void> | null = null;
  const drainTimeoutMs = resolveDrainTimeoutMs();

  const shutdownOnSignal = async () => {
    if (forceShuttingDown) {
      return;
    }
    forceShuttingDown = true;
    for (const entry of inFlightRequests.values()) {
      entry.controller.abort(new Error("MCP process signal shutdown"));
    }
    try {
      await server.close();
    } finally {
      process.exit(0);
    }
  };

  const shutdownOnEof = () => {
    if (forceShuttingDown || eofShutdownPromise) {
      return eofShutdownPromise ?? Promise.resolve();
    }
    eofShutdownPromise = (async () => {
      try {
        if (inFlightRequests.size > 0) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const timedOut = await Promise.race([
            waitForInFlightRequests().then(() => false),
            new Promise<true>((resolve) => {
              timer = setTimeout(() => resolve(true), drainTimeoutMs);
              timer.unref?.();
            }),
          ]);
          if (timer !== undefined) {
            clearTimeout(timer);
          }
          if (timedOut) {
            for (const entry of inFlightRequests.values()) {
              entry.controller.abort(new Error("MCP stdin EOF drain timeout"));
            }
            inFlightRequests.clear();
          }
        }
        if (!forceShuttingDown) {
          await server.close();
        }
      } finally {
        if (!forceShuttingDown) {
          process.exit(0);
        }
      }
    })();
    return eofShutdownPromise;
  };

  process.on("SIGINT", () => {
    void shutdownOnSignal();
  });
  process.on("SIGTERM", () => {
    void shutdownOnSignal();
  });
  process.stdin.once("end", () => {
    void shutdownOnEof();
  });
  process.stdin.once("close", () => {
    void shutdownOnEof();
  });

  await server.connect(transport);
  if (process.stdin.readableEnded) {
    void shutdownOnEof();
  }
  console.error("[znr402-mcp] MCP stdio server listening");
}

main().catch((err: unknown) => {
  const rpcUrl =
    process.env.SOLANA_RPC_URL?.trim() ||
    process.env.NEXT_PUBLIC_SOLANA_RPC_URL?.trim();
  const rawDiag =
    err instanceof Error ? (err.stack ?? err.message) : String(err);
  console.error("[znr402-mcp] Fatal error:", redactSecrets(rawDiag, rpcUrl));
  process.exit(1);
});
