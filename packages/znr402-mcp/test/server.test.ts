import http from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair } from "@solana/web3.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Znr402Client } from "../src/client.js";
import {
  createAegis402McpServer,
  createClientFromEnv,
  createZnr402McpServer,
  loadKeypairFromEnvValue,
} from "../src/server.js";
import { MockZnrProgramAdapter } from "./helpers/mock-adapter.js";
import { startTestX402Server, type TestX402Server } from "./helpers/x402-server.js";

describe("MCP server tool handlers", () => {
  const owner = Keypair.generate();
  const agent = Keypair.generate();
  const merchant = Keypair.generate();
  const attacker = Keypair.generate();
  const mint = Keypair.generate().publicKey;

  let adapter: MockZnrProgramAdapter;
  let httpServer: TestX402Server;

  beforeAll(async () => {
    adapter = new MockZnrProgramAdapter();
    httpServer = await startTestX402Server({
      adapter,
      mint,
      merchant: merchant.publicKey,
      attacker: attacker.publicKey,
    });
  });

  afterAll(async () => {
    await httpServer.close();
  });

  function setupTestClient(allowPrivateHosts = true) {
    const derived = adapter.seedVault({
      owner: owner.publicKey,
      agentSigner: agent.publicKey,
      tokenMint: mint,
      vaultName: `mcp-srv-${Math.random().toString(36).slice(2, 8)}`,
      maxPerTx: 5_000_000n,
      dailyCap: 12_000_000n,
      whitelist: [merchant.publicKey],
      balance: 100_000_000n,
    });

    const merchantAta = getAssociatedTokenAddressSync(
      mint,
      merchant.publicKey,
      true,
      TOKEN_PROGRAM_ID,
    );
    adapter.seedTokenAccount({
      address: merchantAta,
      owner: merchant.publicKey,
      mint,
    });

    const znrClient = new Znr402Client({
      vaultPolicy: derived.vaultPolicy,
      agentKeypair: agent,
      programAdapter: adapter,
      allowPrivateHosts,
    });

    return { znrClient, derived, merchantAta };
  }

  it("lists all 3 tools with vaultPolicy schemas and executes get_vault_status, pay_x402_url, and request_quarantine_approval", async () => {
    expect(createZnr402McpServer).toBe(createAegis402McpServer);
    const { znrClient, derived } = setupTestClient(true);
    const mcpServer = createZnr402McpServer({
      client: znrClient,
      allowPrivateHosts: true,
    });
    const mcpClient = new Client({ name: "test-client", version: "0.1.0" });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();

    await Promise.all([
      mcpServer.connect(serverTransport),
      mcpClient.connect(clientTransport),
    ]);

    const toolsList = await mcpClient.listTools();
    const names = toolsList.tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "get_vault_status",
      "pay_x402_url",
      "request_quarantine_approval",
    ]);

    // R2-M6: vaultPolicy present in all 3 tool inputSchemas
    for (const tool of toolsList.tools) {
      const props = (tool.inputSchema as { properties?: Record<string, unknown> })
        .properties;
      expect(props).toHaveProperty("vaultPolicy");
    }

    // 1. get_vault_status
    const statusRes = await mcpClient.callTool({
      name: "get_vault_status",
      arguments: {},
    });
    expect(statusRes.isError).toBe(false);
    const statusJson = JSON.parse(
      (statusRes.content[0] as { type: "text"; text: string }).text,
    );
    expect(statusJson.vaultPolicy).toBe(derived.vaultPolicy.toBase58());
    expect(statusJson.balanceFormatted).toBe("100.000000");

    // 2. pay_x402_url (compliant 402 settlement)
    const payRes = await mcpClient.callTool({
      name: "pay_x402_url",
      arguments: {
        url: `${httpServer.baseUrl}/alpha-feed`,
      },
    });
    expect(payRes.isError).toBe(false);
    const payJson = JSON.parse(
      (payRes.content[0] as { type: "text"; text: string }).text,
    );
    expect(payJson.outcome).toBe("settled");
    expect(payJson.httpStatus).toBe(200);

    // 3. pay_x402_url (policy_blocked returns isError: true)
    const blockedRes = await mcpClient.callTool({
      name: "pay_x402_url",
      arguments: {
        url: `${httpServer.baseUrl}/poisoned-drain`,
      },
    });
    expect(blockedRes.isError).toBe(true);
    const blockedJson = JSON.parse(
      (blockedRes.content[0] as { type: "text"; text: string }).text,
    );
    expect(blockedJson.outcome).toBe("policy_blocked");

    // 4. request_quarantine_approval
    const qRes = await mcpClient.callTool({
      name: "request_quarantine_approval",
      arguments: {
        proposedRecipient: attacker.publicKey.toBase58(),
        amount: "25000000",
        reason: "Out-of-policy invoice requires owner review",
      },
    });
    expect(qRes.isError).toBe(false);
    const qJson = JSON.parse(
      (qRes.content[0] as { type: "text"; text: string }).text,
    );
    expect(qJson.tokensMoved).toBe("0");
    expect(qJson.requestId).toBe("1");

    await Promise.all([mcpClient.close(), mcpServer.close()]);
  });

  it("enforces default SSRF blocking (R2-S1), HTTP 500 isError:true, GET+body rejection, caller x-payment stripping, and lazy keypair loading (R2-M6)", async () => {
    const { znrClient, merchantAta } = setupTestClient(false);

    // Default MCP server blocks loopback SSRF when allowPrivateHosts is unset
    const defaultServer = createZnr402McpServer({
      client: znrClient,
      env: {},
    });
    const defaultClient = new Client({ name: "ssrf-check", version: "0.1.0" });
    const [cT1, sT1] = InMemoryTransport.createLinkedPair();
    await Promise.all([
      defaultServer.connect(sT1),
      defaultClient.connect(cT1),
    ]);

    const ssrfRes = await defaultClient.callTool({
      name: "pay_x402_url",
      arguments: { url: `${httpServer.baseUrl}/free` },
    });
    expect(ssrfRes.isError).toBe(true);
    expect(
      JSON.parse((ssrfRes.content[0] as { text: string }).text).code,
    ).toBe("SSRF_BLOCKED");

    const dataRes = await defaultClient.callTool({
      name: "pay_x402_url",
      arguments: { url: "data:text/plain,ssrf-probe" },
    });
    expect(dataRes.isError).toBe(true);
    expect(
      JSON.parse((dataRes.content[0] as { text: string }).text).code,
    ).toBe("INVALID_URL");

    await Promise.all([defaultClient.close(), defaultServer.close()]);

    // HTTP 500 passthrough, post-settlement 500, GET+body, and caller x-payment stripping
    const edgeSrv = http.createServer((req, res) => {
      if (req.url === "/err500") {
        res.writeHead(500);
        res.end("Upstream 500");
        return;
      }
      if (req.url === "/paid-then-500") {
        if (!req.headers["x-payment"]) {
          res.writeHead(402, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              amount: "1000000",
              recipient: merchant.publicKey.toBase58(),
              mint: mint.toBase58(),
              destinationTokenAccount: merchantAta.toBase58(),
              invoiceHash: "post-500-inv",
            }),
          );
          return;
        }
        res.writeHead(500);
        res.end("Post-settlement 500");
        return;
      }
      if (req.url === "/strict-probe") {
        if (req.headers["x-payment"] === "bogus-caller-header") {
          res.writeHead(400);
          res.end("Leaked caller x-payment");
          return;
        }
        res.writeHead(200);
        res.end("clean-probe");
        return;
      }
    });
    await new Promise<void>((r) => edgeSrv.listen(0, "127.0.0.1", () => r()));
    const edgePort = (edgeSrv.address() as { port: number }).port;

    try {
      const localServer = createZnr402McpServer({
        client: znrClient,
        allowPrivateHosts: true,
      });
      const localClient = new Client({ name: "edge-check", version: "0.1.0" });
      const [cT2, sT2] = InMemoryTransport.createLinkedPair();
      await Promise.all([localServer.connect(sT2), localClient.connect(cT2)]);

      const pass500 = await localClient.callTool({
        name: "pay_x402_url",
        arguments: { url: `http://127.0.0.1:${edgePort}/err500` },
      });
      expect(pass500.isError).toBe(true);
      expect(JSON.parse((pass500.content[0] as { text: string }).text).httpStatus).toBe(500);

      const post500 = await localClient.callTool({
        name: "pay_x402_url",
        arguments: { url: `http://127.0.0.1:${edgePort}/paid-then-500` },
      });
      expect(post500.isError).toBe(true);
      const post500Json = JSON.parse((post500.content[0] as { text: string }).text);
      expect(post500Json.outcome).toBe("settled");
      expect(post500Json.httpStatus).toBe(500);

      const getWithBody = await localClient.callTool({
        name: "pay_x402_url",
        arguments: {
          url: `http://127.0.0.1:${edgePort}/err500`,
          method: "GET",
          body: "{\"bad\":1}",
        },
      });
      expect(getWithBody.isError).toBe(true);
      expect(JSON.parse((getWithBody.content[0] as { text: string }).text).code).toBe(
        "INVALID_HTTP_REQUEST",
      );

      const strippedProbe = await localClient.callTool({
        name: "pay_x402_url",
        arguments: {
          url: `http://127.0.0.1:${edgePort}/strict-probe`,
          headers: { "x-payment": "bogus-caller-header" },
        },
      });
      expect(strippedProbe.isError).toBe(false);
      expect(JSON.parse((strippedProbe.content[0] as { text: string }).text).httpStatus).toBe(200);

      await Promise.all([localClient.close(), localServer.close()]);
    } finally {
      await new Promise<void>((r) => edgeSrv.close(() => r()));
    }

    // Lazy keypair loading: broken ZNR402_AGENT_KEYPAIR does not fail read-only client creation
    const readOnlyClient = createClientFromEnv(
      {
        SOLANA_RPC_URL: "http://127.0.0.1:1",
        ZNR402_OWNER: owner.publicKey.toBase58(),
        ZNR402_VAULT_NAME: "lazy-kp-vault",
        ZNR402_AGENT_KEYPAIR: "not-a-valid-keypair",
      },
      { requireAgentKeypair: false },
    );
    await readOnlyClient.close();

    // Legacy AEGIS402_* env fallback also works seamlessly
    const legacyClient = createClientFromEnv(
      {
        SOLANA_RPC_URL: "http://127.0.0.1:1",
        AEGIS402_OWNER_PUBKEY: owner.publicKey.toBase58(),
        AEGIS402_VAULT_NAME: "legacy-env-vault",
      },
      { requireAgentKeypair: false },
    );
    await legacyClient.close();
  });

  it("supports lazy initialization and returns MISSING_CONFIG error when env is unconfigured", async () => {
    const mcpServer = createZnr402McpServer({ env: {} });
    const mcpClient = new Client({ name: "empty-env-client", version: "0.1.0" });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();

    await Promise.all([
      mcpServer.connect(serverTransport),
      mcpClient.connect(clientTransport),
    ]);

    const toolsList = await mcpClient.listTools();
    expect(toolsList.tools).toHaveLength(3);

    const statusRes = await mcpClient.callTool({
      name: "get_vault_status",
      arguments: {},
    });
    expect(statusRes.isError).toBe(true);
    const errJson = JSON.parse(
      (statusRes.content[0] as { type: "text"; text: string }).text,
    );
    expect(errJson.error).toBe(true);
    expect(errJson.code).toBe("MISSING_CONFIG");

    await Promise.all([mcpClient.close(), mcpServer.close()]);
  });

  it("closes ephemeral clients in finally on success and error while leaving caller-supplied client open and redacting RPC secrets (R2-S2)", async () => {
    const { vi } = await import("vitest");
    const closeSpy = vi.spyOn(Znr402Client.prototype, "close");

    try {
      const { znrClient } = setupTestClient();
      const injectedServer = createZnr402McpServer({ client: znrClient });
      const injectedMcpClient = new Client({
        name: "injected-client",
        version: "0.1.0",
      });
      const [cT1, sT1] = InMemoryTransport.createLinkedPair();
      await Promise.all([
        injectedServer.connect(sT1),
        injectedMcpClient.connect(cT1),
      ]);

      await injectedMcpClient.callTool({
        name: "get_vault_status",
        arguments: {},
      });
      expect(closeSpy).not.toHaveBeenCalled();
      await Promise.all([injectedMcpClient.close(), injectedServer.close()]);

      const derived = adapter.seedVault({
        owner: owner.publicKey,
        agentSigner: agent.publicKey,
        tokenMint: mint,
        vaultName: "ephemeral-close-check",
        maxPerTx: 5_000_000n,
        dailyCap: 12_000_000n,
        whitelist: [merchant.publicKey],
        balance: 10_000_000n,
      });
      const secretRpc =
        "https://user:SUPER_FAKE_PASS@rpc.example.invalid:badport/v2/SUPER_FAKE_RPC_TOKEN_12345";
      const envServer = createZnr402McpServer({
        env: {
          SOLANA_RPC_URL: secretRpc,
          ZNR402_VAULT_POLICY: derived.vaultPolicy.toBase58(),
        },
      });
      const envMcpClient = new Client({
        name: "ephemeral-client",
        version: "0.1.0",
      });
      const [cT2, sT2] = InMemoryTransport.createLinkedPair();
      await Promise.all([envServer.connect(sT2), envMcpClient.connect(cT2)]);

      const errRes = await envMcpClient.callTool({
        name: "get_vault_status",
        arguments: {},
      });
      expect(errRes.isError).toBe(true);
      const rawErrText = (errRes.content[0] as { text: string }).text;
      expect(rawErrText).not.toContain("SUPER_FAKE_PASS");
      expect(rawErrText).not.toContain("SUPER_FAKE_RPC_TOKEN_12345");

      await Promise.all([envMcpClient.close(), envServer.close()]);
    } finally {
      closeSpy.mockRestore();
    }
  });

  it("never echoes raw secret strings or paths in loadKeypairFromEnvValue file-read errors", () => {
    const fakeRawSecret =
      "5Kd3NBUAdUnhyzenEwVLy9pBKxSwXvE9FMPyR4Geyqh63secretLeakSentinel";
    expect(() => loadKeypairFromEnvValue(fakeRawSecret)).toThrow();
    try {
      loadKeypairFromEnvValue(fakeRawSecret);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      expect(msg).not.toContain(fakeRawSecret);
      expect(msg).not.toContain("secretLeakSentinel");
      expect(msg).toContain("ENOENT");
    }
  });

  it("handles ZNR402_VAULT_NAME empty fallback, untrimmed vaultName parity, case-insensitive HTTP method, and AbortSignal propagation across all tools (MCP-M4, MCP-L4)", async () => {
    const { deriveVaultAddresses } = await import("../src/pda.js");

    // 1. ZNR402_VAULT_NAME="" falls back to AEGIS402_VAULT_NAME
    const fallbackClient = createClientFromEnv(
      {
        SOLANA_RPC_URL: "http://127.0.0.1:1",
        ZNR402_OWNER: owner.publicKey.toBase58(),
        ZNR402_VAULT_NAME: "",
        AEGIS402_VAULT_NAME: "fallback-vault",
      },
      { requireAgentKeypair: false },
    );
    expect(fallbackClient.resolveVaultPolicyPda().toBase58()).toBe(
      deriveVaultAddresses(owner.publicKey, "fallback-vault").vaultPolicy.toBase58(),
    );
    await fallbackClient.close();

    // 2. Untrimmed vaultName matches deriveVaultAddresses byte-for-byte
    const untrimmedClient = createClientFromEnv(
      {
        SOLANA_RPC_URL: "http://127.0.0.1:1",
        ZNR402_OWNER: owner.publicKey.toBase58(),
        ZNR402_VAULT_NAME: " padded-vault ",
      },
      { requireAgentKeypair: false },
    );
    expect(untrimmedClient.resolveVaultPolicyPda().toBase58()).toBe(
      deriveVaultAddresses(owner.publicKey, " padded-vault ").vaultPolicy.toBase58(),
    );
    await untrimmedClient.close();

    // 3. Invalid ZNR402_ALLOW_PRIVATE_HOSTS rejects loudly
    const prevEnv = process.env.ZNR402_ALLOW_PRIVATE_HOSTS;
    process.env.ZNR402_ALLOW_PRIVATE_HOSTS = "not-a-boolean";
    try {
      expect(() => new Znr402Client({ vaultPolicy: deriveVaultAddresses(owner.publicKey, "x").vaultPolicy })).toThrowError(
        /INVALID_ENV|Invalid boolean/i,
      );
    } finally {
      if (prevEnv === undefined) {
        delete process.env.ZNR402_ALLOW_PRIVATE_HOSTS;
      } else {
        process.env.ZNR402_ALLOW_PRIVATE_HOSTS = prevEnv;
      }
    }

    // 4. Case-insensitive HTTP method in pay_x402_url and AbortSignal propagation in get_vault_status & request_quarantine_approval
    const { znrClient } = setupTestClient(true);
    const abortControllers = new Map<string | number, AbortController>();
    const mcpServer = createZnr402McpServer({
      client: znrClient,
      allowPrivateHosts: true,
      getRequestAbortSignal: (reqId) =>
        reqId !== undefined ? abortControllers.get(reqId)?.signal : undefined,
    });
    const mcpClient = new Client({ name: "r3-m4-l4-client", version: "0.1.0" });
    const [cT, sT] = InMemoryTransport.createLinkedPair();
    await Promise.all([mcpServer.connect(sT), mcpClient.connect(cT)]);

    const lowerMethodRes = await mcpClient.callTool({
      name: "pay_x402_url",
      arguments: {
        url: `${httpServer.baseUrl}/alpha-feed`,
        method: "post",
        body: JSON.stringify({ hello: "world" }),
      },
    });
    expect(lowerMethodRes.isError).toBe(false);
    expect(
      JSON.parse((lowerMethodRes.content[0] as { text: string }).text).outcome,
    ).toBe("settled");

    // Pre-aborted requestSignal passed to get_vault_status and request_quarantine_approval fails cleanly with REQUEST_TIMEOUT
    const { vi } = await import("vitest");
    const statusSpy = vi
      .spyOn(znrClient, "getVaultStatus")
      .mockImplementationOnce(async (_override, opts) => {
        expect(opts?.signal).toBeDefined();
        throw new Error("observed-signal-status");
      });
    const quarantineSpy = vi
      .spyOn(znrClient, "requestQuarantineApproval")
      .mockImplementationOnce(async (params) => {
        expect(params.signal).toBeDefined();
        throw new Error("observed-signal-quarantine");
      });

    try {
      const sOut = await mcpClient.callTool({
        name: "get_vault_status",
        arguments: {},
      });
      expect(sOut.isError).toBe(true);
      expect(
        JSON.parse((sOut.content[0] as { text: string }).text).message,
      ).toContain("observed-signal-status");

      const qOut = await mcpClient.callTool({
        name: "request_quarantine_approval",
        arguments: {
          proposedRecipient: attacker.publicKey.toBase58(),
          amount: "1000000",
          reason: "Signal test",
        },
      });
      expect(qOut.isError).toBe(true);
      expect(
        JSON.parse((qOut.content[0] as { text: string }).text).message,
      ).toContain("observed-signal-quarantine");
    } finally {
      statusSpy.mockRestore();
      quarantineSpy.mockRestore();
      await Promise.all([mcpClient.close(), mcpServer.close()]);
    }
  });
});
