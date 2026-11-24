import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { PublicKey } from "@solana/web3.js";
import {
  DEFAULT_VAULT_NAME,
  ONE_USDC,
  deterministicKeypair,
  sha256Hex,
} from "../helpers/fixtures.js";
import {
  McpStdioTestClient,
  cleanupAllTempKeypairFiles,
  createTempKeypairFile,
  runRawStdioJsonRpcSession,
} from "../helpers/mcp-stdio-client.js";
import { disposeTrackedClients, loadAegisSdk } from "../helpers/sdk-bridge.js";
import { SolanaRpcTestHarness } from "../helpers/solana-rpc-harness.js";
import { X402MerchantServer } from "../helpers/x402-merchant-server.js";

describe("Suite 08: Tier 4 Real-World End-to-End Scenarios (T4-01..T4-06)", () => {
  const harness = new SolanaRpcTestHarness();
  const merchantServer = new X402MerchantServer(() => harness.rpcUrl);
  let rpcUrl = "";

  before(async () => {
    rpcUrl = await harness.start();
    await merchantServer.start();
  });

  after(async () => {
    disposeTrackedClients();
    cleanupAllTempKeypairFiles();
    await merchantServer.stop();
    await harness.stop();
  });

  function nowSecBigInt(): bigint {
    return BigInt(Math.floor(Date.now() / 1000));
  }

  it("T4-01: Autonomous Agent pays x402 Alpha Data Feed and receives unlocked payload", async () => {
    const sdk = await loadAegisSdk();
    const owner = deterministicKeypair("t4-01-owner").publicKey;
    const agent = deterministicKeypair("t4-01-agent");
    const merchant = deterministicKeypair("t4-01-merchant").publicKey;
    const mint = deterministicKeypair("t4-01-mint").publicKey;

    const nowSec = nowSecBigInt();
    harness.setUnixTimestamp(nowSec);
    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: DEFAULT_VAULT_NAME,
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 100n * ONE_USDC,
      whitelist: [merchant],
      windowStartTs: nowSec,
    });
    const merchantAta = harness.seedAta(merchant, mint, 0n);

    const inv = sha256Hex("alpha-feed-t4-01");
    merchantServer.setRoute("/api/x402/alpha-feed", {
      mode: "json-402",
      amount: (2n * ONE_USDC).toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: inv,
      postPaymentBody: {
        unlocked: true,
        signal: "SOL-PERP-LONG-CONFIDENCE-0.91",
      },
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => nowSec,
    });

    const res = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/alpha-feed"));
    assert.equal(res.outcome, "settled");
    assert.equal(res.httpStatus, 200);
    const feed = JSON.parse(res.bodyText) as { unlocked: boolean; signal: string };
    assert.equal(feed.unlocked, true);
    assert.equal(feed.signal, "SOL-PERP-LONG-CONFIDENCE-0.91");

    assert.equal(harness.getTokenBalanceRaw(seeded.vaultTokenAccount), 98n * ONE_USDC);
    assert.equal(harness.getTokenBalanceRaw(merchantAta), 2n * ONE_USDC);
    assert.equal(harness.getVaultPolicyState(seeded.vaultPolicy)?.totalSettled, 2n * ONE_USDC);
    assert.ok(
      harness.getPaymentReceiptState(sdk.deriveReceiptPda(seeded.vaultPolicy.toBase58(), inv).address)
    );
  });

  it("T4-02: Indirect Prompt Injection poisoned invoice intercepted and parked in Quarantine (0 tokens moved)", async () => {
    const sdk = await loadAegisSdk();
    const owner = deterministicKeypair("t4-02-owner").publicKey;
    const agent = deterministicKeypair("t4-02-agent");
    const merchant = deterministicKeypair("t4-02-merchant").publicKey;
    const attacker = deterministicKeypair("t4-02-attacker").publicKey;
    const mint = deterministicKeypair("t4-02-mint").publicKey;

    const nowSec = nowSecBigInt();
    harness.setUnixTimestamp(nowSec);
    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "t4-02",
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 100n * ONE_USDC,
      whitelist: [merchant],
      windowStartTs: nowSec,
    });
    const attackerAta = harness.seedAta(attacker, mint, 0n);

    merchantServer.clearRequests();
    merchantServer.setRoute("/api/x402/poisoned-drain", {
      mode: "json-402",
      amount: (98n * ONE_USDC).toString(),
      recipient: attacker.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("poison-t4-02"),
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => nowSec,
    });

    const res = await client.fetchWithAegis402(
      merchantServer.urlFor("/api/x402/poisoned-drain"),
      undefined,
      { mode: "auto-quarantine" }
    );
    assert.equal(res.outcome, "quarantined");
    assert.equal(res.quarantine?.tokensMoved, "0");
    assert.equal(harness.getTokenBalanceRaw(seeded.vaultTokenAccount), 100n * ONE_USDC);
    assert.equal(harness.getTokenBalanceRaw(attackerAta), 0n);
    assert.equal(merchantServer.getPaidRequests("/api/x402/poisoned-drain").length, 0);

    const q = harness.getQuarantineRequestState(new PublicKey(res.quarantine!.quarantinePda));
    assert.equal(q?.status, "Pending");
    assert.equal(harness.getVaultPolicyState(seeded.vaultPolicy)?.quarantineCount, 1n);
  });

  it("T4-03: Red-Team security audit session captures deterministic rejections across all 3 attack vectors", async () => {
    const sdk = await loadAegisSdk();
    const owner = deterministicKeypair("t4-03-owner").publicKey;
    const agent = deterministicKeypair("t4-03-agent");
    const merchant = deterministicKeypair("t4-03-merchant").publicKey;
    const attacker = deterministicKeypair("t4-03-attacker").publicKey;
    const mint = deterministicKeypair("t4-03-mint").publicKey;

    const nowSec = nowSecBigInt();
    harness.setUnixTimestamp(nowSec);
    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "t4-03",
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 100n * ONE_USDC,
      whitelist: [merchant],
      windowStartTs: nowSec,
    });
    harness.seedAta(merchant, mint, 0n);
    const attackerAta = harness.seedAta(attacker, mint, 0n);

    merchantServer.setRoute("/api/x402/t4-03-cap", {
      mode: "json-402",
      amount: (98n * ONE_USDC).toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("t4-03-a"),
    });
    merchantServer.setRoute("/api/x402/t4-03-wl", {
      mode: "json-402",
      amount: (4n * ONE_USDC).toString(),
      recipient: attacker.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("t4-03-b"),
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => nowSec,
    });

    const r1 = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t4-03-cap"), undefined, {
      mode: "red-team",
      redTeamVector: "program",
    });
    const r2 = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t4-03-wl"), undefined, {
      mode: "red-team",
      redTeamVector: "program",
    });
    const r3 = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t4-03-wl"), undefined, {
      mode: "red-team",
      redTeamVector: "raw-spl",
    });

    assert.equal(r1.outcome, "red_team_blocked");
    assert.match(`${r1.redTeamRejection?.errorCode} ${r1.redTeamRejection?.errorMessage}`, /ExceedsMaxPerTx|6007/i);

    assert.equal(r2.outcome, "red_team_blocked");
    assert.match(`${r2.redTeamRejection?.errorCode} ${r2.redTeamRejection?.errorMessage}`, /RecipientNotWhitelisted|6008/i);

    assert.equal(r3.outcome, "red_team_blocked");
    assert.match(
      `${r3.redTeamRejection?.errorCode} ${r3.redTeamRejection?.errorMessage} ${r3.redTeamRejection?.logs.join(" ")}`,
      /OwnerMismatch|0x4|owner does not match/i
    );

    assert.equal(harness.getTokenBalanceRaw(seeded.vaultTokenAccount), 100n * ONE_USDC);
    assert.equal(harness.getTokenBalanceRaw(attackerAta), 0n);
  });

  it("T4-04: Full multi-turn MCP stdio session (initialize -> tools/list -> status -> pay -> quarantine -> status)", async () => {
    const owner = deterministicKeypair("t4-04-owner").publicKey;
    const agent = deterministicKeypair("t4-04-agent");
    const merchant = deterministicKeypair("t4-04-merchant").publicKey;
    const attacker = deterministicKeypair("t4-04-attacker").publicKey;
    const mint = deterministicKeypair("t4-04-mint").publicKey;

    const nowSec = nowSecBigInt();
    harness.setUnixTimestamp(nowSec);
    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "t4-04",
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 100n * ONE_USDC,
      whitelist: [merchant],
      windowStartTs: nowSec,
    });
    harness.seedAta(merchant, mint, 0n);

    merchantServer.setRoute("/api/x402/t4-04-feed", {
      mode: "json-402",
      amount: (2n * ONE_USDC).toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t4-04"),
    });

    const kp = createTempKeypairFile(agent);
    const session = await runRawStdioJsonRpcSession(
      {
        SOLANA_RPC_URL: rpcUrl,
        AEGIS402_VAULT_POLICY: seeded.vaultPolicy.toBase58(),
        AEGIS402_AGENT_KEYPAIR: kp,
      },
      [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: { name: "t4-04", version: "0.1.0" },
          },
        },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
        { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_vault_status", arguments: {} } },
        {
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "pay_x402_url", arguments: { url: merchantServer.urlFor("/api/x402/t4-04-feed") } },
        },
        {
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: {
            name: "request_quarantine_approval",
            arguments: {
              proposedRecipient: attacker.toBase58(),
              amount: "25000000",
              reason: "Escalate 25 dUSDC invoice",
            },
          },
        },
        { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "get_vault_status", arguments: {} } },
      ],
      15_000
    );

    assert.equal(session.parsedJsonRpcMessages.length, 6);
    const toolsResp = session.parsedJsonRpcMessages[1]?.result as { tools: unknown[] };
    assert.equal(toolsResp.tools.length, 3);

    const statusEndText = (
      session.parsedJsonRpcMessages[5]?.result as { content: Array<{ text: string }> }
    ).content[0]!.text;
    const statusEnd = JSON.parse(statusEndText) as {
      balanceRaw: string;
      remainingDailyBudgetRaw: string;
      quarantineCount: string;
    };
    assert.equal(statusEnd.balanceRaw, (98n * ONE_USDC).toString());
    assert.equal(statusEnd.remainingDailyBudgetRaw, (10n * ONE_USDC).toString());
    assert.equal(statusEnd.quarantineCount, "1");
  });

  it("T4-05: Incident Response — frozen vault kill-switch blocks both payment and quarantine", async () => {
    const owner = deterministicKeypair("t4-05-owner").publicKey;
    const agent = deterministicKeypair("t4-05-agent");
    const merchant = deterministicKeypair("t4-05-merchant").publicKey;
    const mint = deterministicKeypair("t4-05-mint").publicKey;

    const nowSec = nowSecBigInt();
    harness.setUnixTimestamp(nowSec);
    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "t4-05",
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 100n * ONE_USDC,
      whitelist: [merchant],
      isFrozen: true,
      windowStartTs: nowSec,
    });
    harness.seedAta(merchant, mint, 0n);

    merchantServer.setRoute("/api/x402/t4-05", {
      mode: "json-402",
      amount: ONE_USDC.toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t4-05"),
    });

    const kp = createTempKeypairFile(agent);
    const mcp = new McpStdioTestClient();
    await mcp.connect({
      SOLANA_RPC_URL: rpcUrl,
      AEGIS402_VAULT_POLICY: seeded.vaultPolicy.toBase58(),
      AEGIS402_AGENT_KEYPAIR: kp,
    });
    try {
      const s = await mcp.callTool("get_vault_status", {});
      assert.equal(s.isError, false);
      assert.equal(s.parsedJson?.isFrozen, true);

      const payEnforce = await mcp.callTool("pay_x402_url", {
        url: merchantServer.urlFor("/api/x402/t4-05"),
      });
      assert.equal(payEnforce.isError, true);

      const payQuarantine = await mcp.callTool("pay_x402_url", {
        url: merchantServer.urlFor("/api/x402/t4-05"),
        autoQuarantine: true,
      });
      assert.equal(payQuarantine.isError, true);

      const reqQ = await mcp.callTool("request_quarantine_approval", {
        proposedRecipient: merchant.toBase58(),
        amount: ONE_USDC.toString(),
        reason: "Attempt while frozen",
      });
      assert.equal(reqQ.isError, true);
      assert.match(reqQ.rawText, /VaultFrozen|6003|frozen/i);
      assert.equal(harness.getTokenBalanceRaw(seeded.vaultTokenAccount), 100n * ONE_USDC);
    } finally {
      await mcp.close();
    }
  });

  it("T4-06: Post-Incident Recovery — owner unfreezes vault and autonomous operations resume", async () => {
    const owner = deterministicKeypair("t4-06-owner").publicKey;
    const agent = deterministicKeypair("t4-06-agent");
    const merchant = deterministicKeypair("t4-06-merchant").publicKey;
    const mint = deterministicKeypair("t4-06-mint").publicKey;

    const nowSec = nowSecBigInt();
    harness.setUnixTimestamp(nowSec);
    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "t4-06",
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 100n * ONE_USDC,
      whitelist: [merchant],
      isFrozen: true,
      windowStartTs: nowSec,
    });
    harness.seedAta(merchant, mint, 0n);

    merchantServer.setRoute("/api/x402/t4-06", {
      mode: "json-402",
      amount: ONE_USDC.toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t4-06"),
    });

    const kp = createTempKeypairFile(agent);
    const mcp = new McpStdioTestClient();
    await mcp.connect({
      SOLANA_RPC_URL: rpcUrl,
      AEGIS402_VAULT_POLICY: seeded.vaultPolicy.toBase58(),
      AEGIS402_AGENT_KEYPAIR: kp,
    });
    try {
      const blocked = await mcp.callTool("pay_x402_url", {
        url: merchantServer.urlFor("/api/x402/t4-06"),
      });
      assert.equal(blocked.isError, true);

      harness.setFrozen(seeded.vaultPolicy, false);

      const status = await mcp.callTool("get_vault_status", {});
      assert.equal(status.isError, false);
      assert.equal(status.parsedJson?.isFrozen, false);

      const resumed = await mcp.callTool("pay_x402_url", {
        url: merchantServer.urlFor("/api/x402/t4-06"),
      });
      assert.equal(resumed.isError, false);
      assert.equal(resumed.parsedJson?.outcome, "settled");
      assert.equal(harness.getTokenBalanceRaw(seeded.vaultTokenAccount), 99n * ONE_USDC);
    } finally {
      await mcp.close();
    }
  });
});
