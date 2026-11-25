import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair } from "@solana/web3.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Aegis402Client } from "../src/client.js";
import { createAegis402McpServer, loadKeypairFromEnvValue } from "../src/server.js";
import { MockAegisProgramAdapter } from "./helpers/mock-adapter.js";
import { startTestX402Server, type TestX402Server } from "./helpers/x402-server.js";

describe("MCP server tool handlers", () => {
  const owner = Keypair.generate();
  const agent = Keypair.generate();
  const merchant = Keypair.generate();
  const attacker = Keypair.generate();
  const mint = Keypair.generate().publicKey;

  let adapter: MockAegisProgramAdapter;
  let httpServer: TestX402Server;

  beforeAll(async () => {
    adapter = new MockAegisProgramAdapter();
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

  function setupTestClient() {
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
      false,
      TOKEN_PROGRAM_ID,
    );
    adapter.seedTokenAccount({
      address: merchantAta,
      owner: merchant.publicKey,
      mint,
    });

    const aegisClient = new Aegis402Client({
      vaultPolicy: derived.vaultPolicy,
      agentKeypair: agent,
      programAdapter: adapter,
    });

    return { aegisClient, derived };
  }

  it("lists all 3 tools and executes get_vault_status, pay_x402_url, and request_quarantine_approval", async () => {
    const { aegisClient, derived } = setupTestClient();
    const mcpServer = createAegis402McpServer({ client: aegisClient });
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

  it("supports lazy initialization and returns MISSING_CONFIG error when env is unconfigured", async () => {
    const mcpServer = createAegis402McpServer({ env: {} });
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

  it("closes ephemeral clients in finally on success and error while leaving caller-supplied client open", async () => {
    const { vi } = await import("vitest");
    const closeSpy = vi.spyOn(Aegis402Client.prototype, "close");

    try {
      // 1. Caller-supplied client should NOT be closed by tool handlers.
      const { aegisClient } = setupTestClient();
      const injectedServer = createAegis402McpServer({ client: aegisClient });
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

      // 2. Ephemeral client created from env MUST be closed in finally even when RPC fails.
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
      const envServer = createAegis402McpServer({
        env: {
          SOLANA_RPC_URL: "http://127.0.0.1:1",
          AEGIS402_VAULT_POLICY: derived.vaultPolicy.toBase58(),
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
      expect(closeSpy).toHaveBeenCalledTimes(1);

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
});
