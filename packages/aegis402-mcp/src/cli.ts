#!/usr/bin/env node
const PACKAGE_VERSION = "0.1.0";

function printHelp(): void {
  const helpText = [
    "aegis402-mcp v" + PACKAGE_VERSION,
    "",
    "Runnable stdio Model Context Protocol (MCP) server for the Aegis402 Solana PDA firewall.",
    "",
    "Usage:",
    "  aegis402-mcp [options]",
    "",
    "Options:",
    "  -h, --help       Show this help message and exit",
    "  -v, --version    Print version and exit",
    "",
    "Environment Variables:",
    "  SOLANA_RPC_URL                  Solana JSON-RPC endpoint (default: https://api.devnet.solana.com)",
    "  AEGIS402_PROGRAM_ID             Aegis402 Anchor program ID (default: 3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB)",
    "  AEGIS402_VAULT_POLICY           Base58 VaultPolicy PDA address",
    "  AEGIS402_OWNER_PUBKEY           Owner public key (used with AEGIS402_VAULT_NAME if AEGIS402_VAULT_POLICY is unset)",
    "  AEGIS402_VAULT_NAME             Vault name (1..=32 UTF-8 bytes)",
    "  AEGIS402_AGENT_KEYPAIR          File path to 64-byte JSON keypair or inline JSON array",
    "  AEGIS402_MODE                   enforce | auto-quarantine | red-team (default: enforce)",
    "  AEGIS402_AUTO_QUARANTINE        true | false (default: false)",
    "  AEGIS402_CREATE_MISSING_ATA     true | false (default: false)",
    "",
    "Exposed MCP Tools:",
    "  get_vault_status                Live vault dUSDC balance, 24h budget, allowlist, and freeze state",
    "  pay_x402_url                    Fetch x402 URL through the on-chain PDA firewall",
    "  request_quarantine_approval     Park out-of-policy invoice on-chain (0 tokens moved)",
    "",
  ].join("\n");
  process.stdout.write(helpText);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    printHelp();
    process.exit(0);
  }
  if (args.includes("--version") || args.includes("-v")) {
    process.stdout.write(`${PACKAGE_VERSION}\n`);
    process.exit(0);
  }

  const [{ StdioServerTransport }, { createAegis402McpServer }] =
    await Promise.all([
      import("@modelcontextprotocol/sdk/server/stdio.js"),
      import("./server.js"),
    ]);

  const server = createAegis402McpServer();
  const transport = new StdioServerTransport();

  const inFlightRequestIds = new Set<string | number>();
  let idleWaiters: Array<() => void> = [];

  const notifyIfIdle = (): void => {
    if (inFlightRequestIds.size === 0 && idleWaiters.length > 0) {
      const waiters = idleWaiters;
      idleWaiters = [];
      for (const resolve of waiters) {
        resolve();
      }
    }
  };

  const waitForInFlightRequests = (): Promise<void> => {
    if (inFlightRequestIds.size === 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      idleWaiters.push(resolve);
    });
  };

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
        inFlightRequestIds.delete(message.id);
        notifyIfIdle();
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
        inFlightRequestIds.add(message.id);
      } else if (
        "method" in message &&
        message.method === "notifications/cancelled" &&
        "params" in message &&
        message.params !== null &&
        typeof message.params === "object" &&
        "requestId" in message.params
      ) {
        const cancelledId = (message.params as { requestId?: unknown }).requestId;
        if (typeof cancelledId === "string" || typeof cancelledId === "number") {
          inFlightRequestIds.delete(cancelledId);
          notifyIfIdle();
        }
      }
    }
    previousOnMessage?.(message);
  };

  let forceShuttingDown = false;
  let eofShutdownPromise: Promise<void> | null = null;

  const shutdownOnSignal = async () => {
    if (forceShuttingDown) {
      return;
    }
    forceShuttingDown = true;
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
        await waitForInFlightRequests();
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
  console.error("[aegis402-mcp] MCP stdio server listening");
}

main().catch((err: unknown) => {
  console.error(
    "[aegis402-mcp] Fatal error:",
    err instanceof Error ? (err.stack ?? err.message) : String(err),
  );
  process.exit(1);
});
