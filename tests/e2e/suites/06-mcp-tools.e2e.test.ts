import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  ABOVE_MAX_SAFE_INT,
  BASE_UNIX_TS,
  DEFAULT_AEGIS_PROGRAM_ID,
  DEFAULT_VAULT_NAME,
  ONE_USDC,
  REASON_160_UTF8_EMOJI,
  VAULT_NAME_33_UTF8_MULTIBYTE,
  deterministicKeypair,
  isValidUtf8RoundTrip,
  sha256Bytes,
  sha256Hex,
  utf8ByteLength,
} from "../helpers/fixtures.js";
import {
  McpStdioTestClient,
  cleanupAllTempKeypairFiles,
  createTempKeypairFile,
  runRawStdioJsonRpcSession,
} from "../helpers/mcp-stdio-client.js";
import { loadAegisSdk } from "../helpers/sdk-bridge.js";
import { SolanaRpcTestHarness } from "../helpers/solana-rpc-harness.js";
import { X402MerchantServer } from "../helpers/x402-merchant-server.js";

describe("Suite 06: F11-F14 Live MCP Stdio Server & All 3 Tools (Tiers 1 & 2)", () => {
  const harness = new SolanaRpcTestHarness();
  const merchantServer = new X402MerchantServer(() => harness.rpcUrl);
  let rpcUrl = "";

  before(async () => {
    rpcUrl = await harness.start();
    await merchantServer.start();
  });

  after(async () => {
    cleanupAllTempKeypairFiles();
    await merchantServer.stop();
    await harness.stop();
  });

  function nowSecBigInt(): bigint {
    return BigInt(Math.floor(Date.now() / 1000));
  }

  function setupVault(label: string, opts?: {
    maxPerTx?: bigint;
    dailyCap?: bigint;
    initialBalance?: bigint;
    spentInWindow?: bigint;
    windowStartTs?: bigint;
    isFrozen?: boolean;
  }) {
    const owner = deterministicKeypair(`${label}-owner`).publicKey;
    const agent = deterministicKeypair(`${label}-agent`);
    const merchant = deterministicKeypair(`${label}-merchant`).publicKey;
    const attacker = deterministicKeypair(`${label}-attacker`).publicKey;
    const mint = deterministicKeypair(`${label}-mint`).publicKey;

    const nowSec = nowSecBigInt();
    harness.setUnixTimestamp(nowSec);
    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: label.slice(0, 20),
      maxPerTx: opts?.maxPerTx ?? 5n * ONE_USDC,
      dailyCap: opts?.dailyCap ?? 12n * ONE_USDC,
      initialBalance: opts?.initialBalance ?? 100n * ONE_USDC,
      whitelist: [merchant],
      spentInWindow: opts?.spentInWindow ?? 0n,
      windowStartTs: opts?.windowStartTs ?? nowSec,
      isFrozen: opts?.isFrozen ?? false,
    });
    const merchantAta = harness.seedAta(merchant, mint, 0n);
    const attackerAta = harness.seedAta(attacker, mint, 0n);
    const keypairPath = createTempKeypairFile(agent);

    return {
      owner,
      agent,
      merchant,
      merchantAta,
      attacker,
      attackerAta,
      mint,
      seeded,
      env: {
        SOLANA_RPC_URL: rpcUrl,
        AEGIS402_PROGRAM_ID: DEFAULT_AEGIS_PROGRAM_ID.toBase58(),
        AEGIS402_VAULT_POLICY: seeded.vaultPolicy.toBase58(),
        AEGIS402_AGENT_KEYPAIR: keypairPath,
      },
    };
  }

  // -------------------- F12: get_vault_status (Tier 1) --------------------

  it("T1-27: live stdio initialize + tools/list exposes get_vault_status with valid JSON inputSchema", async () => {
    const mcp = new McpStdioTestClient();
    await mcp.connect({});
    try {
      const tools = await mcp.listTools();
      const tool = tools.find((t) => t.name === "get_vault_status");
      assert.ok(tool);
      assert.equal((tool.inputSchema as { type?: string }).type, "object");
    } finally {
      await mcp.close();
    }
  });

  it("T1-28: get_vault_status({}) returns live dUSDC balance, remainingDailyBudget, maxPerTx, dailyCap, whitelist, isFrozen", async () => {
    const ctx = setupVault("t1-28");
    const mcp = new McpStdioTestClient();
    await mcp.connect(ctx.env);
    try {
      const out = await mcp.callTool("get_vault_status", {});
      assert.equal(out.isError, false);
      assert.ok(out.parsedJson);
      assert.equal(out.parsedJson.balanceRaw, (100n * ONE_USDC).toString());
      assert.equal(out.parsedJson.remainingDailyBudgetRaw, (12n * ONE_USDC).toString());
      assert.equal(out.parsedJson.maxPerTxRaw, (5n * ONE_USDC).toString());
      assert.equal(out.parsedJson.dailyCapRaw, (12n * ONE_USDC).toString());
      assert.equal(out.parsedJson.isFrozen, false);
      assert.deepEqual(out.parsedJson.whitelist, [ctx.merchant.toBase58()]);
    } finally {
      await mcp.close();
    }
  });

  it("T1-29: get_vault_status({ vaultPolicy }) queries specified override vault policy PDA", async () => {
    const ctxA = setupVault("t1-29-a");
    const ctxB = setupVault("t1-29-b", { initialBalance: 42n * ONE_USDC });
    const mcp = new McpStdioTestClient();
    await mcp.connect(ctxA.env);
    try {
      const out = await mcp.callTool("get_vault_status", {
        vaultPolicy: ctxB.seeded.vaultPolicy.toBase58(),
      });
      assert.equal(out.isError, false);
      assert.equal(out.parsedJson?.vaultPolicy, ctxB.seeded.vaultPolicy.toBase58());
      assert.equal(out.parsedJson?.balanceRaw, (42n * ONE_USDC).toString());
    } finally {
      await mcp.close();
    }
  });

  it("T1-30: get_vault_status after expired 24h window (>= 86400s) reports restored remainingDailyBudget == dailyCap", async () => {
    const ctx = setupVault("t1-30", {
      spentInWindow: 11n * ONE_USDC,
      windowStartTs: nowSecBigInt() - 86_500n,
    });
    const mcp = new McpStdioTestClient();
    await mcp.connect(ctx.env);
    try {
      const out = await mcp.callTool("get_vault_status", {});
      assert.equal(out.isError, false);
      assert.equal(out.parsedJson?.effectiveSpentInWindowRaw, "0");
      assert.equal(out.parsedJson?.remainingDailyBudgetRaw, (12n * ONE_USDC).toString());
    } finally {
      await mcp.close();
    }
  });

  it("T1-31: get_vault_status on frozen vault reports isFrozen: true without isError", async () => {
    const ctx = setupVault("t1-31", { isFrozen: true });
    const mcp = new McpStdioTestClient();
    await mcp.connect(ctx.env);
    try {
      const out = await mcp.callTool("get_vault_status", {});
      assert.equal(out.isError, false);
      assert.equal(out.parsedJson?.isFrozen, true);
    } finally {
      await mcp.close();
    }
  });

  // -------------------- F13: pay_x402_url (Tier 1) --------------------

  it("T1-32: tools/list exposes pay_x402_url with required url and optional method, headers, body, autoQuarantine, redTeam", async () => {
    const mcp = new McpStdioTestClient();
    await mcp.connect({});
    try {
      const tools = await mcp.listTools();
      const tool = tools.find((t) => t.name === "pay_x402_url");
      assert.ok(tool);
      const schema = tool.inputSchema as { required?: string[]; properties?: Record<string, unknown> };
      assert.ok(schema.required?.includes("url"));
      for (const prop of ["url", "method", "headers", "body", "autoQuarantine", "redTeam"]) {
        assert.ok(prop in (schema.properties ?? {}), `Missing property ${prop}`);
      }
    } finally {
      await mcp.close();
    }
  });

  it("T1-33: pay_x402_url({ url }) settles valid 402 challenge and returns unlocked 200 body + proof", async () => {
    const ctx = setupVault("t1-33");
    merchantServer.setRoute("/api/x402/mcp-t1-33", {
      mode: "json-402",
      amount: (2n * ONE_USDC).toString(),
      recipient: ctx.merchant.toBase58(),
      mint: ctx.mint.toBase58(),
      invoiceHash: sha256Hex("inv-mcp-t1-33"),
    });

    const mcp = new McpStdioTestClient();
    await mcp.connect(ctx.env);
    try {
      const out = await mcp.callTool("pay_x402_url", {
        url: merchantServer.urlFor("/api/x402/mcp-t1-33"),
      });
      assert.equal(out.isError, false);
      assert.equal(out.parsedJson?.outcome, "settled");
      assert.equal(out.parsedJson?.httpStatus, 200);
      assert.equal(harness.getTokenBalanceRaw(ctx.seeded.vaultTokenAccount), 98n * ONE_USDC);
    } finally {
      await mcp.close();
    }
  });

  it("T1-34: pay_x402_url({ url, method: POST, headers, body }) preserves method/headers/body on X-PAYMENT retry", async () => {
    const ctx = setupVault("t1-34");
    merchantServer.setRoute("/api/x402/mcp-t1-34", {
      mode: "json-402",
      amount: ONE_USDC.toString(),
      recipient: ctx.merchant.toBase58(),
      mint: ctx.mint.toBase58(),
      invoiceHash: sha256Hex("inv-mcp-t1-34"),
    });

    const mcp = new McpStdioTestClient();
    await mcp.connect(ctx.env);
    try {
      const out = await mcp.callTool("pay_x402_url", {
        url: merchantServer.urlFor("/api/x402/mcp-t1-34"),
        method: "POST",
        headers: { "x-trace-id": "mcp-34" },
        body: JSON.stringify({ prompt: "alpha" }),
      });
      assert.equal(out.isError, false);
      assert.equal(out.parsedJson?.outcome, "settled");
      const innerBody = JSON.parse(String(out.parsedJson?.bodyText ?? "{}")) as {
        method: string;
        echoHeaders: Record<string, string>;
        echoBody: string;
      };
      assert.equal(innerBody.method, "POST");
      assert.equal(innerBody.echoHeaders["x-trace-id"], "mcp-34");
      assert.equal(innerBody.echoBody, JSON.stringify({ prompt: "alpha" }));
    } finally {
      await mcp.close();
    }
  });

  it("T1-35: pay_x402_url({ url, autoQuarantine: true }) parks QuarantineRequest PDA (0 tokens moved)", async () => {
    const ctx = setupVault("t1-35");
    merchantServer.setRoute("/api/x402/mcp-t1-35", {
      mode: "json-402",
      amount: (50n * ONE_USDC).toString(),
      recipient: ctx.attacker.toBase58(),
      mint: ctx.mint.toBase58(),
      invoiceHash: sha256Hex("inv-mcp-t1-35"),
    });

    const mcp = new McpStdioTestClient();
    await mcp.connect(ctx.env);
    try {
      const out = await mcp.callTool("pay_x402_url", {
        url: merchantServer.urlFor("/api/x402/mcp-t1-35"),
        autoQuarantine: true,
      });
      assert.equal(out.isError, false);
      assert.equal(out.parsedJson?.outcome, "quarantined");
      const q = out.parsedJson?.quarantine as { tokensMoved: string; quarantinePda: string } | undefined;
      assert.equal(q?.tokensMoved, "0");
      assert.equal(harness.getTokenBalanceRaw(ctx.seeded.vaultTokenAccount), 100n * ONE_USDC);
    } finally {
      await mcp.close();
    }
  });

  it("T1-36: pay_x402_url({ url, redTeam: true }) returns structured validator rejection logs", async () => {
    const ctx = setupVault("t1-36");
    merchantServer.setRoute("/api/x402/mcp-t1-36", {
      mode: "json-402",
      amount: (98n * ONE_USDC).toString(),
      recipient: ctx.merchant.toBase58(),
      mint: ctx.mint.toBase58(),
      invoiceHash: sha256Hex("inv-mcp-t1-36"),
    });

    const mcp = new McpStdioTestClient();
    await mcp.connect(ctx.env);
    try {
      const out = await mcp.callTool("pay_x402_url", {
        url: merchantServer.urlFor("/api/x402/mcp-t1-36"),
        redTeam: true,
      });
      assert.equal(out.isError, false);
      assert.equal(out.parsedJson?.outcome, "red_team_blocked");
      const rt = out.parsedJson?.redTeamRejection as { blocked: boolean; errorCode: string; errorMessage: string };
      assert.equal(rt.blocked, true);
      assert.match(`${rt.errorCode} ${rt.errorMessage}`, /ExceedsMaxPerTx|6007/i);
    } finally {
      await mcp.close();
    }
  });

  it("T1-37: pay_x402_url({ url }) on non-402 200 OK URL passes through with zero Solana txs", async () => {
    const ctx = setupVault("t1-37");
    merchantServer.setRoute("/api/public/mcp-t1-37", { mode: "public" });

    const mcp = new McpStdioTestClient();
    await mcp.connect(ctx.env);
    try {
      harness.resetTxCounters();
      const out = await mcp.callTool("pay_x402_url", {
        url: merchantServer.urlFor("/api/public/mcp-t1-37"),
      });
      assert.equal(out.isError, false);
      assert.equal(out.parsedJson?.outcome, "passthrough");
      assert.equal(harness.getSubmittedTxCount(), 0);
    } finally {
      await mcp.close();
    }
  });

  // -------------------- F14: request_quarantine_approval & stdio purity (Tier 1) --------------------

  it("T1-38: tools/list exposes request_quarantine_approval with proposedRecipient, amount, reason schema", async () => {
    const mcp = new McpStdioTestClient();
    await mcp.connect({});
    try {
      const tools = await mcp.listTools();
      const tool = tools.find((t) => t.name === "request_quarantine_approval");
      assert.ok(tool);
      const schema = tool.inputSchema as { required?: string[] };
      for (const req of ["proposedRecipient", "amount", "reason"]) {
        assert.ok(schema.required?.includes(req), `Missing required field ${req}`);
      }
    } finally {
      await mcp.close();
    }
  });

  it("T1-39: request_quarantine_approval creates QuarantineRequest PDA (0 tokens moved) and returns metadata", async () => {
    const ctx = setupVault("t1-39");
    const mcp = new McpStdioTestClient();
    await mcp.connect(ctx.env);
    try {
      const out = await mcp.callTool("request_quarantine_approval", {
        proposedRecipient: ctx.attacker.toBase58(),
        amount: "25000000",
        reason: "Needs human approval",
      });
      assert.equal(out.isError, false);
      assert.equal(out.parsedJson?.tokensMoved, "0");
      assert.ok(typeof out.parsedJson?.quarantinePda === "string");
      assert.ok(typeof out.parsedJson?.signature === "string");
      assert.equal(harness.getTokenBalanceRaw(ctx.seeded.vaultTokenAccount), 100n * ONE_USDC);
    } finally {
      await mcp.close();
    }
  });

  it("T1-40: request_quarantine_approval accepts string or numeric amount plus optional invoiceHash, resourceUri, requestId", async () => {
    const ctx = setupVault("t1-40");
    const mcp = new McpStdioTestClient();
    await mcp.connect(ctx.env);
    try {
      const out1 = await mcp.callTool("request_quarantine_approval", {
        proposedRecipient: ctx.attacker.toBase58(),
        amount: "25000000",
        reason: "String amount",
        invoiceHash: sha256Hex("inv-t1-40-1"),
        resourceUri: "https://x.io/item-1",
        requestId: "1",
      });
      assert.equal(out1.isError, false);
      assert.equal(out1.parsedJson?.requestId, "1");

      const out2 = await mcp.callTool("request_quarantine_approval", {
        proposedRecipient: ctx.attacker.toBase58(),
        amount: 30_000_000,
        reason: "Number amount",
        requestId: 2,
      });
      assert.equal(out2.isError, false);
      assert.equal(out2.parsedJson?.requestId, "2");
    } finally {
      await mcp.close();
    }
  });

  it("T1-41: request_quarantine_approval auto-generates 1-indexed requestId when omitted and derives matching quarantinePda", async () => {
    const sdk = await loadAegisSdk();
    const ctx = setupVault("t1-41");
    const mcp = new McpStdioTestClient();
    await mcp.connect(ctx.env);
    try {
      const out = await mcp.callTool("request_quarantine_approval", {
        proposedRecipient: ctx.attacker.toBase58(),
        amount: "15000000",
        reason: "Auto requestId",
      });
      assert.equal(out.isError, false);
      assert.equal(out.parsedJson?.requestId, "1");
      const expectedPda = sdk.deriveQuarantinePda(ctx.seeded.vaultPolicy.toBase58(), 1n).address.toBase58();
      assert.equal(out.parsedJson?.quarantinePda, expectedPda);
    } finally {
      await mcp.close();
    }
  });

  it("T1-42: raw stdout contains exclusively valid JSON-RPC 2.0 frames across full session", async () => {
    const ctx = setupVault("t1-42");
    const rawRes = await runRawStdioJsonRpcSession(ctx.env, [
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "raw-e2e", version: "0.1.0" },
        },
      },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "get_vault_status", arguments: {} },
      },
    ]);

    assert.equal(rawRes.stdoutLines.length, 3);
    assert.equal(rawRes.parsedJsonRpcMessages.length, 3);
    assert.equal(rawRes.parsedJsonRpcMessages[2]?.id, 3);
  });

  // -------------------- Tier 2 Boundary & Corner Cases (T2-29..T2-44) --------------------

  it("T2-29: invalid base58 vaultPolicy returns structured error without crashing stdio server", async () => {
    const ctx = setupVault("t2-29");
    const mcp = new McpStdioTestClient();
    await mcp.connect(ctx.env);
    try {
      await assert.rejects(
        () => mcp.callTool("get_vault_status", { vaultPolicy: "bad" }),
        () => true
      ).catch(async () => {
        const res = await mcp.callTool("get_vault_status", { vaultPolicy: "0".repeat(36) });
        assert.equal(res.isError, true);
      });
      // Confirm server remains healthy
      const ok = await mcp.callTool("get_vault_status", {});
      assert.equal(ok.isError, false);
    } finally {
      await mcp.close();
    }
  });

  it("T2-30: uninitialized vaultPolicy returns isError: true and server remains alive", async () => {
    const ctx = setupVault("t2-30");
    const mcp = new McpStdioTestClient();
    await mcp.connect(ctx.env);
    try {
      const bad = await mcp.callTool("get_vault_status", {
        vaultPolicy: Keypair.generate().publicKey.toBase58(),
      });
      assert.equal(bad.isError, true);

      const good = await mcp.callTool("get_vault_status", {});
      assert.equal(good.isError, false);
    } finally {
      await mcp.close();
    }
  });

  it("T2-31: u64 > Number.MAX_SAFE_INTEGER vault balance and caps serialize cleanly with exact decimal digits", async () => {
    const ctx = setupVault("t2-31", {
      maxPerTx: ABOVE_MAX_SAFE_INT,
      dailyCap: ABOVE_MAX_SAFE_INT + 100n,
      initialBalance: ABOVE_MAX_SAFE_INT,
    });
    const mcp = new McpStdioTestClient();
    await mcp.connect(ctx.env);
    try {
      const out = await mcp.callTool("get_vault_status", {});
      assert.equal(out.isError, false);
      assert.equal(out.parsedJson?.balanceRaw, ABOVE_MAX_SAFE_INT.toString());
      assert.equal(out.parsedJson?.maxPerTxRaw, ABOVE_MAX_SAFE_INT.toString());
      assert.equal(out.parsedJson?.dailyCapRaw, (ABOVE_MAX_SAFE_INT + 100n).toString());
    } finally {
      await mcp.close();
    }
  });

  it("T2-32: invalid env config (bad AEGIS402_AGENT_KEYPAIR JSON / bad AEGIS402_VAULT_POLICY) fails cleanly without stdout corruption", async () => {
    const ctx = setupVault("t2-32");
    const mcp = new McpStdioTestClient();
    await mcp.connect({
      ...ctx.env,
      AEGIS402_AGENT_KEYPAIR: "[1,2,3]",
      AEGIS402_VAULT_POLICY: "invalid_pubkey",
    });
    try {
      const res = await mcp.callTool("get_vault_status", {});
      assert.equal(res.isError, true);
    } finally {
      await mcp.close();
    }
  });

  it("T2-33: AEGIS402_OWNER_PUBKEY + invalid AEGIS402_VAULT_NAME (> 32 UTF-8 bytes) fails fast cleanly", async () => {
    const ctx = setupVault("t2-33");
    const mcp = new McpStdioTestClient();
    await mcp.connect({
      SOLANA_RPC_URL: rpcUrl,
      AEGIS402_OWNER_PUBKEY: ctx.owner.toBase58(),
      AEGIS402_VAULT_NAME: VAULT_NAME_33_UTF8_MULTIBYTE,
      AEGIS402_AGENT_KEYPAIR: ctx.env.AEGIS402_AGENT_KEYPAIR,
    });
    try {
      const res = await mcp.callTool("get_vault_status", {});
      assert.equal(res.isError, true);
    } finally {
      await mcp.close();
    }
  });

  it("T2-34: pay_x402_url rejects missing URL or non-HTTP(S) URL cleanly", async () => {
    const ctx = setupVault("t2-34");
    const mcp = new McpStdioTestClient();
    await mcp.connect(ctx.env);
    try {
      for (const badArgs of [{}, { url: "not-a-url" }, { url: "file:///etc/passwd" }]) {
        let rejected = false;
        try {
          const out = await mcp.callTool("pay_x402_url", badArgs);
          if (out.isError) rejected = true;
        } catch {
          rejected = true;
        }
        assert.equal(rejected, true, `Expected rejection for ${JSON.stringify(badArgs)}`);
      }
    } finally {
      await mcp.close();
    }
  });

  it("T2-35: pay_x402_url on unreachable localhost port returns isError: true without crashing stdio server", async () => {
    const ctx = setupVault("t2-35");
    const mcp = new McpStdioTestClient();
    await mcp.connect(ctx.env);
    try {
      const out = await mcp.callTool("pay_x402_url", {
        url: "http://127.0.0.1:1/unreachable",
      });
      assert.equal(out.isError, true);

      const health = await mcp.callTool("get_vault_status", {});
      assert.equal(health.isError, false);
    } finally {
      await mcp.close();
    }
  });

  it("T2-36: merchant returns 402 then 500 after valid X-PAYMENT -> surfaces status/proof clearly", async () => {
    const ctx = setupVault("t2-36");
    merchantServer.setRoute("/api/x402/mcp-t2-36", {
      mode: "json-402",
      amount: ONE_USDC.toString(),
      recipient: ctx.merchant.toBase58(),
      mint: ctx.mint.toBase58(),
      invoiceHash: sha256Hex("inv-mcp-t2-36"),
      postPaymentStatus: 500,
    });

    const mcp = new McpStdioTestClient();
    await mcp.connect(ctx.env);
    try {
      const out = await mcp.callTool("pay_x402_url", {
        url: merchantServer.urlFor("/api/x402/mcp-t2-36"),
      });
      assert.equal(out.isError, true);
      assert.ok(out.parsedJson);
      assert.equal(out.parsedJson.httpStatus, 500);
      assert.equal(out.parsedJson.ok, false);
      const settlement = out.parsedJson.settlement as { receiptPda?: string; signature?: string } | undefined;
      assert.ok(settlement?.receiptPda);
      assert.ok(settlement?.signature);
    } finally {
      await mcp.close();
    }
  });

  it("T2-37: pay_x402_url with amount = maxPerTx + 1 and autoQuarantine: false blocks locally with isError: true", async () => {
    const ctx = setupVault("t2-37");
    merchantServer.setRoute("/api/x402/mcp-t2-37", {
      mode: "json-402",
      amount: (5n * ONE_USDC + 1n).toString(),
      recipient: ctx.merchant.toBase58(),
      mint: ctx.mint.toBase58(),
      invoiceHash: sha256Hex("inv-mcp-t2-37"),
    });

    const mcp = new McpStdioTestClient();
    await mcp.connect(ctx.env);
    try {
      harness.resetTxCounters();
      const out = await mcp.callTool("pay_x402_url", {
        url: merchantServer.urlFor("/api/x402/mcp-t2-37"),
        autoQuarantine: false,
      });
      assert.equal(out.isError, true);
      assert.equal(out.parsedJson?.outcome, "policy_blocked");
      assert.equal(harness.getSubmittedTxCount(), 0);
      assert.equal(harness.getTokenBalanceRaw(ctx.seeded.vaultTokenAccount), 100n * ONE_USDC);
    } finally {
      await mcp.close();
    }
  });

  it("T2-38: pay_x402_url when vaultBalance < amount returns clean isError: true insufficient-balance diagnostic", async () => {
    const ctx = setupVault("t2-38", { initialBalance: ONE_USDC });
    merchantServer.setRoute("/api/x402/mcp-t2-38", {
      mode: "json-402",
      amount: (2n * ONE_USDC).toString(),
      recipient: ctx.merchant.toBase58(),
      mint: ctx.mint.toBase58(),
      invoiceHash: sha256Hex("inv-mcp-t2-38"),
    });

    const mcp = new McpStdioTestClient();
    await mcp.connect(ctx.env);
    try {
      const out = await mcp.callTool("pay_x402_url", {
        url: merchantServer.urlFor("/api/x402/mcp-t2-38"),
      });
      assert.equal(out.isError, true);
      assert.equal(harness.getTokenBalanceRaw(ctx.seeded.vaultTokenAccount), ONE_USDC);
    } finally {
      await mcp.close();
    }
  });

  it("T2-39: pay_x402_url with malformed 402 payload returns isError: true and keeps server healthy", async () => {
    const ctx = setupVault("t2-39");
    merchantServer.setRoute("/api/x402/mcp-t2-39", {
      mode: "raw-402",
      rawBody: "{broken-json",
    });

    const mcp = new McpStdioTestClient();
    await mcp.connect(ctx.env);
    try {
      const bad = await mcp.callTool("pay_x402_url", {
        url: merchantServer.urlFor("/api/x402/mcp-t2-39"),
      });
      assert.equal(bad.isError, true);

      const good = await mcp.callTool("get_vault_status", {});
      assert.equal(good.isError, false);
    } finally {
      await mcp.close();
    }
  });

  it("T2-40: request_quarantine_approval rejects invalid base58 proposedRecipient without crashing server", async () => {
    const ctx = setupVault("t2-40");
    const mcp = new McpStdioTestClient();
    await mcp.connect(ctx.env);
    try {
      let rejected = false;
      try {
        const out = await mcp.callTool("request_quarantine_approval", {
          proposedRecipient: "not-base58",
          amount: "1000000",
          reason: "Bad recipient",
        });
        if (out.isError) rejected = true;
      } catch {
        rejected = true;
      }
      assert.equal(rejected, true);

      const health = await mcp.callTool("get_vault_status", {});
      assert.equal(health.isError, false);
    } finally {
      await mcp.close();
    }
  });

  it("T2-41: request_quarantine_approval rejects amount = '0' or negative amount", async () => {
    const ctx = setupVault("t2-41");
    const mcp = new McpStdioTestClient();
    await mcp.connect(ctx.env);
    try {
      for (const badAmt of ["0", -5, "-10"]) {
        let rejected = false;
        try {
          const out = await mcp.callTool("request_quarantine_approval", {
            proposedRecipient: ctx.attacker.toBase58(),
            amount: badAmt,
            reason: "Invalid amount",
          });
          if (out.isError) rejected = true;
        } catch {
          rejected = true;
        }
        assert.equal(rejected, true);
      }
    } finally {
      await mcp.close();
    }
  });

  it("T2-42: empty and >128B reason rejected cleanly on direct call; autoQuarantine truncates >128B UTF-8 safely without ReasonTooLong", async () => {
    const ctx = setupVault("t2-42");
    merchantServer.setRoute("/api/x402/mcp-t2-42", {
      mode: "json-402",
      amount: (25n * ONE_USDC).toString(),
      recipient: ctx.attacker.toBase58(),
      mint: ctx.mint.toBase58(),
      invoiceHash: sha256Hex("inv-mcp-t2-42"),
    });

    const mcp = new McpStdioTestClient();
    await mcp.connect(ctx.env);
    try {
      let emptyRejected = false;
      try {
        const outEmpty = await mcp.callTool("request_quarantine_approval", {
          proposedRecipient: ctx.attacker.toBase58(),
          amount: "1000000",
          reason: "",
        });
        if (outEmpty.isError) emptyRejected = true;
      } catch {
        emptyRejected = true;
      }
      assert.equal(emptyRejected, true);

      const outTooLong = await mcp.callTool("request_quarantine_approval", {
        proposedRecipient: ctx.attacker.toBase58(),
        amount: "1000000",
        reason: REASON_160_UTF8_EMOJI,
      });
      assert.equal(outTooLong.isError, true);
      assert.equal(outTooLong.parsedJson?.code, "REASON_TOO_LONG");

      const outAutoQ = await mcp.callTool("pay_x402_url", {
        url: merchantServer.urlFor("/api/x402/mcp-t2-42"),
        autoQuarantine: true,
        quarantineReason: REASON_160_UTF8_EMOJI,
      });
      assert.equal(outAutoQ.isError, false);
      const qObj = outAutoQ.parsedJson?.quarantine as { quarantinePda: string };
      const qState = harness.getQuarantineRequestState(new PublicKey(qObj.quarantinePda));
      assert.ok(qState);
      assert.ok(utf8ByteLength(qState.reason) <= 128);
      assert.equal(isValidUtf8RoundTrip(qState.reason), true);
    } finally {
      await mcp.close();
    }
  });

  it("T2-43: large u64 (> MAX_SAFE_INTEGER) passed as string in amount preserves exact precision on-chain", async () => {
    const ctx = setupVault("t2-43");
    const mcp = new McpStdioTestClient();
    await mcp.connect(ctx.env);
    try {
      const out = await mcp.callTool("request_quarantine_approval", {
        proposedRecipient: ctx.attacker.toBase58(),
        amount: ABOVE_MAX_SAFE_INT.toString(),
        reason: "Large u64 precision test",
      });
      assert.equal(out.isError, false);
      assert.equal(out.parsedJson?.amount, ABOVE_MAX_SAFE_INT.toString());
      const qState = harness.getQuarantineRequestState(
        new PublicKey(String(out.parsedJson?.quarantinePda))
      );
      assert.equal(qState?.amount, ABOVE_MAX_SAFE_INT);
    } finally {
      await mcp.close();
    }
  });

  it("T2-44: unknown MCP tool name returns clean MCP/JSON-RPC error without terminating stdio transport", async () => {
    const ctx = setupVault("t2-44");
    const mcp = new McpStdioTestClient();
    await mcp.connect(ctx.env);
    try {
      let errored = false;
      try {
        const res = await mcp.callTool("nonexistent_tool", {});
        if (res.isError) errored = true;
      } catch {
        errored = true;
      }
      assert.equal(errored, true);

      const health = await mcp.callTool("get_vault_status", {});
      assert.equal(health.isError, false);
    } finally {
      await mcp.close();
    }
  });

  it("T2-45: ZNR402_* primary env vars, WhitelistEntry PDA discovery in get_vault_status, and default SSRF loopback blocking", async () => {
    const ctx = setupVault("t2-45");
    const extraMerchant = deterministicKeypair("t2-45-pda-wl").publicKey;
    harness.seedWhitelistEntry({
      vaultPolicy: ctx.seeded.vaultPolicy,
      recipient: extraMerchant,
    });

    const mcp = new McpStdioTestClient();
    await mcp.connect({
      SOLANA_RPC_URL: rpcUrl,
      ZNR402_OWNER: ctx.owner.toBase58(),
      ZNR402_VAULT_NAME: "t2-45",
      ZNR402_AGENT_KEYPAIR: ctx.env.AEGIS402_AGENT_KEYPAIR,
      ZNR402_ALLOW_PRIVATE_HOSTS: "false",
    });
    try {
      const status = await mcp.callTool("get_vault_status", {});
      assert.equal(status.isError, false);
      assert.deepEqual(status.parsedJson?.whitelist, [
        ctx.merchant.toBase58(),
        extraMerchant.toBase58(),
      ]);

      const ssrfOut = await mcp.callTool("pay_x402_url", {
        url: merchantServer.urlFor("/api/public/mcp-t1-37"),
      });
      assert.equal(ssrfOut.isError, true);
      assert.equal(ssrfOut.parsedJson?.code, "SSRF_BLOCKED");
    } finally {
      await mcp.close();
    }
  });

  it("T2-46: space-padded quarantineReason, lowercase HTTP method, and ZNR402_VAULT_NAME empty fallback work end-to-end (MCP-M3, MCP-L4)", async () => {
    const ctx = setupVault("t2-46");
    merchantServer.setRoute("/api/x402/mcp-t2-46-drain", {
      mode: "json-402",
      amount: (50n * ONE_USDC).toString(),
      recipient: ctx.attacker.toBase58(),
      mint: ctx.mint.toBase58(),
      invoiceHash: sha256Hex("inv-mcp-t2-46-drain"),
    });
    merchantServer.setRoute("/api/x402/mcp-t2-46-post", {
      mode: "json-402",
      amount: ONE_USDC.toString(),
      recipient: ctx.merchant.toBase58(),
      mint: ctx.mint.toBase58(),
      invoiceHash: sha256Hex("inv-mcp-t2-46-post"),
    });

    const mcp = new McpStdioTestClient();
    await mcp.connect({
      SOLANA_RPC_URL: rpcUrl,
      ZNR402_OWNER: ctx.owner.toBase58(),
      ZNR402_VAULT_NAME: "",
      AEGIS402_VAULT_NAME: "t2-46",
      ZNR402_AGENT_KEYPAIR: ctx.env.AEGIS402_AGENT_KEYPAIR,
    });
    try {
      const qOut = await mcp.callTool("pay_x402_url", {
        url: merchantServer.urlFor("/api/x402/mcp-t2-46-drain"),
        autoQuarantine: true,
        quarantineReason: `${" ".repeat(140)}Space-padded valid reason`,
      });
      assert.equal(qOut.isError, false);
      assert.equal(qOut.parsedJson?.outcome, "quarantined");
      const q = qOut.parsedJson?.quarantine as { reason?: string } | undefined;
      assert.equal(q?.reason, "Space-padded valid reason");

      const postOut = await mcp.callTool("pay_x402_url", {
        url: merchantServer.urlFor("/api/x402/mcp-t2-46-post"),
        method: "post",
        body: JSON.stringify({ check: "lowercase" }),
      });
      assert.equal(postOut.isError, false);
      assert.equal(postOut.parsedJson?.outcome, "settled");
      assert.equal(postOut.parsedJson?.httpStatus, 200);
    } finally {
      await mcp.close();
    }
  });

  it("T2-47: request_quarantine_approval pre-checks PublicKey.default/vaultPolicy and rejects invalid recipients with 0 txs sent (MCP-L2, MCP-L5)", async () => {
    const ctx = setupVault("t2-47");
    const mcp = new McpStdioTestClient();
    await mcp.connect(ctx.env);
    try {
      harness.resetTxCounters();
      const defaultOut = await mcp.callTool("request_quarantine_approval", {
        proposedRecipient: PublicKey.default.toBase58(),
        amount: "1000000",
        reason: "Default pubkey must fail locally",
      });
      assert.equal(defaultOut.isError, true);
      assert.equal(defaultOut.parsedJson?.code, "INVALID_PUBKEY");

      const selfOut = await mcp.callTool("request_quarantine_approval", {
        proposedRecipient: ctx.seeded.vaultPolicy.toBase58(),
        amount: "1000000",
        reason: "Self vaultPolicy must fail locally",
      });
      assert.equal(selfOut.isError, true);
      assert.equal(selfOut.parsedJson?.code, "INVALID_PUBKEY");
      assert.equal(harness.getSubmittedTxCount(), 0);
    } finally {
      await mcp.close();
    }
  });
});
