import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair } from "@solana/web3.js";
import {
  BASE_UNIX_TS,
  DEFAULT_AEGIS_PROGRAM_ID,
  ONE_USDC,
  VAULT_NAME_32_UTF8_MULTIBYTE,
  deterministicKeypair,
  sha256Bytes,
  sha256Hex,
} from "../helpers/fixtures.js";
import {
  McpStdioTestClient,
  cleanupAllTempKeypairFiles,
  createTempKeypairFile,
} from "../helpers/mcp-stdio-client.js";
import { disposeTrackedClients, loadAegisSdk, type X402PaymentProof } from "../helpers/sdk-bridge.js";
import { SolanaRpcTestHarness } from "../helpers/solana-rpc-harness.js";
import { X402MerchantServer } from "../helpers/x402-merchant-server.js";

describe("Suite 07: Tier 3 Cross-Feature Pairwise Matrix (T3-01..T3-12)", () => {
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

  it("T3-01: 24h window reset + maxPerTx + whitelist allow settlement after prior cap exhaustion", async () => {
    const sdk = await loadAegisSdk();
    const owner = deterministicKeypair("t3-01-owner").publicKey;
    const agent = deterministicKeypair("t3-01-agent");
    const merchant = deterministicKeypair("t3-01-merchant").publicKey;
    const mint = deterministicKeypair("t3-01-mint").publicKey;

    const resetNow = BASE_UNIX_TS + 86_401n;
    harness.setUnixTimestamp(resetNow);
    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "t3-01",
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 100n * ONE_USDC,
      whitelist: [merchant],
      spentInWindow: 12n * ONE_USDC,
      windowStartTs: BASE_UNIX_TS,
    });
    harness.seedAta(merchant, mint, 0n);

    merchantServer.setRoute("/api/x402/t3-01", {
      mode: "json-402",
      amount: (5n * ONE_USDC).toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t3-01"),
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => resetNow,
    });

    const statusBefore = await client.getVaultStatus();
    assert.equal(statusBefore.remainingDailyBudgetRaw, (12n * ONE_USDC).toString());

    const res = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t3-01"));
    assert.equal(res.outcome, "settled");
    assert.equal(harness.getTokenBalanceRaw(seeded.vaultTokenAccount), 95n * ONE_USDC);
  });

  it("T3-02: active window (86399s) + cumulative split-tx + auto-quarantine catches dailyCap breach", async () => {
    const sdk = await loadAegisSdk();
    const owner = deterministicKeypair("t3-02-owner").publicKey;
    const agent = deterministicKeypair("t3-02-agent");
    const merchant = deterministicKeypair("t3-02-merchant").publicKey;
    const mint = deterministicKeypair("t3-02-mint").publicKey;

    const activeNow = BASE_UNIX_TS + 86_399n;
    harness.setUnixTimestamp(activeNow);
    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "t3-02",
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 100n * ONE_USDC,
      whitelist: [merchant],
      spentInWindow: 9n * ONE_USDC,
      windowStartTs: BASE_UNIX_TS,
    });
    harness.seedAta(merchant, mint, 0n);

    merchantServer.setRoute("/api/x402/t3-02", {
      mode: "json-402",
      amount: (4n * ONE_USDC).toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t3-02"),
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => activeNow,
    });

    const res = await client.fetchWithAegis402(
      merchantServer.urlFor("/api/x402/t3-02"),
      undefined,
      { mode: "auto-quarantine" }
    );
    assert.equal(res.outcome, "quarantined");
    assert.equal(res.quarantine?.tokensMoved, "0");
    assert.equal(harness.getTokenBalanceRaw(seeded.vaultTokenAccount), 100n * ONE_USDC);
  });

  it("T3-03: HTTP 402 header/JSON merge + auto-quarantine + MCP pay_x402_url", async () => {
    const owner = deterministicKeypair("t3-03-owner").publicKey;
    const agent = deterministicKeypair("t3-03-agent");
    const merchant = deterministicKeypair("t3-03-merchant").publicKey;
    const mint = deterministicKeypair("t3-03-mint").publicKey;

    const nowSec = nowSecBigInt();
    harness.setUnixTimestamp(nowSec);
    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "t3-03",
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 100n * ONE_USDC,
      whitelist: [merchant],
      windowStartTs: nowSec,
    });
    harness.seedAta(merchant, mint, 0n);

    merchantServer.setRoute("/api/x402/t3-03", {
      mode: "split-402",
      amount: (20n * ONE_USDC).toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t3-03"),
    });

    const kp = createTempKeypairFile(agent);
    const mcp = new McpStdioTestClient();
    await mcp.connect({
      SOLANA_RPC_URL: rpcUrl,
      AEGIS402_VAULT_POLICY: seeded.vaultPolicy.toBase58(),
      AEGIS402_AGENT_KEYPAIR: kp,
    });
    try {
      const out = await mcp.callTool("pay_x402_url", {
        url: merchantServer.urlFor("/api/x402/t3-03"),
        autoQuarantine: true,
      });
      assert.equal(out.isError, false);
      assert.equal(out.parsedJson?.outcome, "quarantined");
      assert.equal((out.parsedJson?.quarantine as { tokensMoved: string })?.tokensMoved, "0");
    } finally {
      await mcp.close();
    }
  });

  it("T3-04: 1-indexed requestId (avoiding 0-indexed legacy PDA & handling occupied ID) + request_quarantine_approval + get_vault_status", async () => {
    const owner = deterministicKeypair("t3-04-owner").publicKey;
    const agent = deterministicKeypair("t3-04-agent");
    const attacker = deterministicKeypair("t3-04-attacker").publicKey;
    const mint = deterministicKeypair("t3-04-mint").publicKey;

    const nowSec = nowSecBigInt();
    harness.setUnixTimestamp(nowSec);
    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "t3-04",
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 100n * ONE_USDC,
      quarantineCount: 0n,
      windowStartTs: nowSec,
    });
    harness.seedQuarantineRecord({
      vaultPolicy: seeded.vaultPolicy,
      requestId: 0n,
      proposedRecipient: attacker,
      amount: ONE_USDC,
      invoiceHash: sha256Bytes("legacy-0"),
      reason: "Legacy 0-indexed record",
    });

    const kp = createTempKeypairFile(agent);
    const mcp = new McpStdioTestClient();
    await mcp.connect({
      SOLANA_RPC_URL: rpcUrl,
      AEGIS402_VAULT_POLICY: seeded.vaultPolicy.toBase58(),
      AEGIS402_AGENT_KEYPAIR: kp,
    });
    try {
      const qOut = await mcp.callTool("request_quarantine_approval", {
        proposedRecipient: attacker.toBase58(),
        amount: "15000000",
        reason: "1-indexed quarantine test",
      });
      assert.equal(qOut.isError, false);
      assert.equal(qOut.parsedJson?.requestId, "1");
      assert.equal(qOut.parsedJson?.tokensMoved, "0");

      const statusOut = await mcp.callTool("get_vault_status", {});
      assert.equal(statusOut.isError, false);
      assert.equal(statusOut.parsedJson?.quarantineCount, "1");
      assert.equal(statusOut.parsedJson?.balanceRaw, (100n * ONE_USDC).toString());
    } finally {
      await mcp.close();
    }
  });

  it("T3-05: Red-Team mode + MCP pay_x402_url + get_vault_status confirms 0 tokens moved & totalSettled unchanged", async () => {
    const owner = deterministicKeypair("t3-05-owner").publicKey;
    const agent = deterministicKeypair("t3-05-agent");
    const attacker = deterministicKeypair("t3-05-attacker").publicKey;
    const mint = deterministicKeypair("t3-05-mint").publicKey;

    const nowSec = nowSecBigInt();
    harness.setUnixTimestamp(nowSec);
    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "t3-05",
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 100n * ONE_USDC,
      totalSettled: 2n * ONE_USDC,
      windowStartTs: nowSec,
    });
    harness.seedAta(attacker, mint, 0n);

    merchantServer.setRoute("/api/x402/t3-05", {
      mode: "json-402",
      amount: (4n * ONE_USDC).toString(),
      recipient: attacker.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t3-05"),
    });

    const kp = createTempKeypairFile(agent);
    const mcp = new McpStdioTestClient();
    await mcp.connect({
      SOLANA_RPC_URL: rpcUrl,
      AEGIS402_VAULT_POLICY: seeded.vaultPolicy.toBase58(),
      AEGIS402_AGENT_KEYPAIR: kp,
    });
    try {
      const rtOut = await mcp.callTool("pay_x402_url", {
        url: merchantServer.urlFor("/api/x402/t3-05"),
        redTeam: true,
      });
      assert.equal(rtOut.isError, false);
      assert.equal(rtOut.parsedJson?.outcome, "red_team_blocked");

      const statusOut = await mcp.callTool("get_vault_status", {});
      assert.equal(statusOut.parsedJson?.balanceRaw, (100n * ONE_USDC).toString());
      assert.equal(statusOut.parsedJson?.totalSettledRaw, (2n * ONE_USDC).toString());
    } finally {
      await mcp.close();
    }
  });

  it("T3-06: sequential getVaultStatus snapshots track balance & totalSettled on settlement vs quarantineCount on quarantine", async () => {
    const sdk = await loadAegisSdk();
    const owner = deterministicKeypair("t3-06-owner").publicKey;
    const agent = deterministicKeypair("t3-06-agent");
    const merchant = deterministicKeypair("t3-06-merchant").publicKey;
    const mint = deterministicKeypair("t3-06-mint").publicKey;

    harness.setUnixTimestamp(BASE_UNIX_TS);
    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "t3-06",
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 100n * ONE_USDC,
      whitelist: [merchant],
      windowStartTs: BASE_UNIX_TS,
    });
    harness.seedAta(merchant, mint, 0n);

    merchantServer.setRoute("/api/x402/t3-06-ok", {
      mode: "json-402",
      amount: (3n * ONE_USDC).toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t3-06-ok"),
    });
    merchantServer.setRoute("/api/x402/t3-06-q", {
      mode: "json-402",
      amount: (30n * ONE_USDC).toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t3-06-q"),
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    const s0 = await client.getVaultStatus();
    await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t3-06-ok"));
    const s1 = await client.getVaultStatus();
    assert.equal(BigInt(s1.balanceRaw), BigInt(s0.balanceRaw) - 3n * ONE_USDC);
    assert.equal(BigInt(s1.totalSettledRaw), BigInt(s0.totalSettledRaw) + 3n * ONE_USDC);
    assert.equal(s1.quarantineCount, "0");

    await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t3-06-q"), undefined, {
      mode: "auto-quarantine",
    });
    const s2 = await client.getVaultStatus();
    assert.equal(s2.balanceRaw, s1.balanceRaw);
    assert.equal(s2.totalSettledRaw, s1.totalSettledRaw);
    assert.equal(s2.quarantineCount, "1");
  });

  it("T3-07: custom programId + PDA derivation + X-PAYMENT proof verified on custom program accounts", async () => {
    const sdk = await loadAegisSdk();
    const customProgramId = Keypair.generate().publicKey;
    const owner = deterministicKeypair("t3-07-owner").publicKey;
    const agent = deterministicKeypair("t3-07-agent");
    const merchant = deterministicKeypair("t3-07-merchant").publicKey;
    const mint = deterministicKeypair("t3-07-mint").publicKey;

    harness.setUnixTimestamp(BASE_UNIX_TS);
    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "t3-07",
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 100n * ONE_USDC,
      whitelist: [merchant],
      programId: customProgramId,
      windowStartTs: BASE_UNIX_TS,
    });
    harness.seedAta(merchant, mint, 0n);

    const inv = sha256Hex("inv-t3-07");
    merchantServer.setRoute("/api/x402/t3-07", {
      mode: "json-402",
      amount: (2n * ONE_USDC).toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: inv,
      programId: customProgramId,
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      programId: customProgramId.toBase58(),
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    const res = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t3-07"));
    assert.equal(res.outcome, "settled");
    const decoded = JSON.parse(
      Buffer.from(res.settlement!.xPaymentHeader, "base64").toString("utf8")
    ) as X402PaymentProof;
    assert.equal(
      decoded.vaultPolicy,
      sdk.deriveVaultAddresses(owner.toBase58(), "t3-07", customProgramId.toBase58()).vaultPolicy.toBase58()
    );
    assert.equal(
      decoded.receiptPda,
      sdk.deriveReceiptPda(seeded.vaultPolicy.toBase58(), inv, customProgramId.toBase58()).address.toBase58()
    );
  });

  it("T3-08: env-derived vault (AEGIS402_OWNER_PUBKEY + 32B UTF-8 AEGIS402_VAULT_NAME) + MCP CLI", async () => {
    const owner = deterministicKeypair("t3-08-owner").publicKey;
    const agent = deterministicKeypair("t3-08-agent");
    const merchant = deterministicKeypair("t3-08-merchant").publicKey;
    const mint = deterministicKeypair("t3-08-mint").publicKey;

    const nowSec = nowSecBigInt();
    harness.setUnixTimestamp(nowSec);
    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: VAULT_NAME_32_UTF8_MULTIBYTE,
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 80n * ONE_USDC,
      whitelist: [merchant],
      windowStartTs: nowSec,
    });
    harness.seedAta(merchant, mint, 0n);

    merchantServer.setRoute("/api/x402/t3-08", {
      mode: "json-402",
      amount: ONE_USDC.toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t3-08"),
    });

    const kp = createTempKeypairFile(agent);
    const mcp = new McpStdioTestClient();
    await mcp.connect({
      SOLANA_RPC_URL: rpcUrl,
      AEGIS402_PROGRAM_ID: DEFAULT_AEGIS_PROGRAM_ID.toBase58(),
      AEGIS402_OWNER_PUBKEY: owner.toBase58(),
      AEGIS402_VAULT_NAME: VAULT_NAME_32_UTF8_MULTIBYTE,
      AEGIS402_AGENT_KEYPAIR: kp,
    });
    try {
      const s = await mcp.callTool("get_vault_status", {});
      assert.equal(s.isError, false);
      assert.equal(s.parsedJson?.vaultPolicy, seeded.vaultPolicy.toBase58());
      assert.equal(s.parsedJson?.vaultName, VAULT_NAME_32_UTF8_MULTIBYTE);

      const pay = await mcp.callTool("pay_x402_url", {
        url: merchantServer.urlFor("/api/x402/t3-08"),
      });
      assert.equal(pay.isError, false);
      assert.equal(pay.parsedJson?.outcome, "settled");
    } finally {
      await mcp.close();
    }
  });

  it("T3-09: HTTP POST body and custom headers preserved across 402 challenge -> X-PAYMENT retry", async () => {
    const sdk = await loadAegisSdk();
    const owner = deterministicKeypair("t3-09-owner").publicKey;
    const agent = deterministicKeypair("t3-09-agent");
    const merchant = deterministicKeypair("t3-09-merchant").publicKey;
    const mint = deterministicKeypair("t3-09-mint").publicKey;

    harness.setUnixTimestamp(BASE_UNIX_TS);
    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "t3-09",
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 50n * ONE_USDC,
      whitelist: [merchant],
      windowStartTs: BASE_UNIX_TS,
    });
    harness.seedAta(merchant, mint, 0n);

    merchantServer.setRoute("/api/x402/t3-09", {
      mode: "json-402",
      amount: ONE_USDC.toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t3-09"),
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    const payload = JSON.stringify({ query: "sol" });
    const res = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t3-09"), {
      method: "POST",
      headers: { "x-api-trace": "t-309", "content-type": "application/json" },
      body: payload,
    });
    assert.equal(res.outcome, "settled");
    const echo = JSON.parse(res.bodyText) as {
      method: string;
      echoHeaders: Record<string, string>;
      echoBody: string;
    };
    assert.equal(echo.method, "POST");
    assert.equal(echo.echoHeaders["x-api-trace"], "t-309");
    assert.equal(echo.echoBody, payload);
  });

  it("T3-10: PaymentReceipt replay protection rejects duplicate invoiceHash in Red-Team mode", async () => {
    const sdk = await loadAegisSdk();
    const owner = deterministicKeypair("t3-10-owner").publicKey;
    const agent = deterministicKeypair("t3-10-agent");
    const merchant = deterministicKeypair("t3-10-merchant").publicKey;
    const mint = deterministicKeypair("t3-10-mint").publicKey;

    harness.setUnixTimestamp(BASE_UNIX_TS);
    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "t3-10",
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 50n * ONE_USDC,
      whitelist: [merchant],
      windowStartTs: BASE_UNIX_TS,
    });
    harness.seedAta(merchant, mint, 0n);

    const inv = sha256Hex("inv-t3-10-unique");
    merchantServer.setRoute("/api/x402/t3-10", {
      mode: "json-402",
      amount: ONE_USDC.toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: inv,
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    const first = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t3-10"));
    assert.equal(first.outcome, "settled");

    const replay = await client.fetchWithAegis402(
      merchantServer.urlFor("/api/x402/t3-10"),
      undefined,
      { mode: "red-team", redTeamVector: "program" }
    );
    assert.equal(replay.outcome, "red_team_blocked");
    assert.match(
      `${replay.redTeamRejection?.errorMessage} ${replay.redTeamRejection?.logs.join(" ")}`,
      /already in use|0x0|AccountAlreadyInUse/i
    );
    assert.equal(harness.getTokenBalanceRaw(seeded.vaultTokenAccount), 49n * ONE_USDC);
  });

  it("T3-11: insufficient vault balance (1 dUSDC) with higher caps (5 dUSDC) + MCP pay_x402_url fails cleanly", async () => {
    const sdk = await loadAegisSdk();
    const owner = deterministicKeypair("t3-11-owner").publicKey;
    const agent = deterministicKeypair("t3-11-agent");
    const merchant = deterministicKeypair("t3-11-merchant").publicKey;
    const mint = deterministicKeypair("t3-11-mint").publicKey;

    const nowSec = nowSecBigInt();
    harness.setUnixTimestamp(nowSec);
    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "t3-11",
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: ONE_USDC,
      whitelist: [merchant],
      windowStartTs: nowSec,
    });
    harness.seedAta(merchant, mint, 0n);

    merchantServer.setRoute("/api/x402/t3-11", {
      mode: "json-402",
      amount: (2n * ONE_USDC).toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t3-11"),
    });

    const kp = createTempKeypairFile(agent);
    const mcp = new McpStdioTestClient();
    await mcp.connect({
      SOLANA_RPC_URL: rpcUrl,
      AEGIS402_VAULT_POLICY: seeded.vaultPolicy.toBase58(),
      AEGIS402_AGENT_KEYPAIR: kp,
    });
    try {
      const out = await mcp.callTool("pay_x402_url", {
        url: merchantServer.urlFor("/api/x402/t3-11"),
      });
      assert.equal(out.isError, true);
      assert.equal(harness.getTokenBalanceRaw(seeded.vaultTokenAccount), ONE_USDC);
      assert.equal(
        harness.getPaymentReceiptState(
          sdk.deriveReceiptPda(seeded.vaultPolicy.toBase58(), sha256Hex("inv-t3-11")).address
        ),
        null
      );
    } finally {
      await mcp.close();
    }
  });

  it("T3-12: missing merchant ATA + whitelisted + fetchWithAegis402 deterministic handling", async () => {
    const sdk = await loadAegisSdk();
    const owner = deterministicKeypair("t3-12-owner").publicKey;
    const agent = deterministicKeypair("t3-12-agent");
    const merchant = deterministicKeypair("t3-12-merchant").publicKey;
    const mint = deterministicKeypair("t3-12-mint").publicKey;

    harness.setUnixTimestamp(BASE_UNIX_TS);
    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "t3-12",
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 50n * ONE_USDC,
      whitelist: [merchant],
      windowStartTs: BASE_UNIX_TS,
    });
    const expectedAta = getAssociatedTokenAddressSync(mint, merchant, true);

    merchantServer.setRoute("/api/x402/t3-12", {
      mode: "json-402",
      amount: ONE_USDC.toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t3-12"),
    });

    const clientFail = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      createMissingDestinationAta: false,
      nowFn: () => BASE_UNIX_TS,
    });
    await assert.rejects(() => clientFail.fetchWithAegis402(merchantServer.urlFor("/api/x402/t3-12")));

    const clientCreate = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      createMissingDestinationAta: true,
      nowFn: () => BASE_UNIX_TS,
    });
    const res = await clientCreate.fetchWithAegis402(merchantServer.urlFor("/api/x402/t3-12"));
    assert.equal(res.outcome, "settled");
    assert.equal(harness.accountExists(expectedAta), true);
    assert.equal(harness.getTokenBalanceRaw(expectedAta), ONE_USDC);
  });

  it("T3-13: near-cap spend just before 24h of first payment + advancing clock past first 24h fails next payment with 6009", async () => {
    const sdk = await loadAegisSdk();
    const owner = deterministicKeypair("t3-13-owner").publicKey;
    const agent = deterministicKeypair("t3-13-agent");
    const merchant = deterministicKeypair("t3-13-merchant").publicKey;
    const mint = deterministicKeypair("t3-13-mint").publicKey;

    let simNow = BASE_UNIX_TS;
    harness.setUnixTimestamp(simNow);
    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "t3-13",
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 100n * ONE_USDC,
      whitelist: [merchant],
      spentInWindow: 0n,
      windowStartTs: BASE_UNIX_TS - 50n,
    });
    harness.seedAta(merchant, mint, 0n);

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => simNow,
    });

    // 1. First payment at t0 (2 dUSDC)
    merchantServer.setRoute("/api/x402/t3-13-1", {
      mode: "json-402",
      amount: (2n * ONE_USDC).toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t3-13-1"),
    });
    const r1 = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t3-13-1"));
    assert.equal(r1.outcome, "settled");

    // 2. Spend almost all remaining cap (5 + 4.5 = 9.5 -> 11.5 / 12.0 dUSDC) right before 24h of first payment
    simNow = BASE_UNIX_TS + 86_390n;
    harness.setUnixTimestamp(simNow);
    merchantServer.setRoute("/api/x402/t3-13-2", {
      mode: "json-402",
      amount: (5n * ONE_USDC).toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t3-13-2"),
    });
    const r2 = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t3-13-2"));
    assert.equal(r2.outcome, "settled");

    simNow = BASE_UNIX_TS + 86_395n;
    harness.setUnixTimestamp(simNow);
    merchantServer.setRoute("/api/x402/t3-13-3", {
      mode: "json-402",
      amount: 4_500_000n.toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t3-13-3"),
    });
    const r3 = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t3-13-3"));
    assert.equal(r3.outcome, "settled");

    // 3. Advance clock a few seconds past 24h of the first payment (BASE_UNIX_TS + 86_405n)
    simNow = BASE_UNIX_TS + 86_405n;
    harness.setUnixTimestamp(simNow);
    merchantServer.setRoute("/api/x402/t3-13-4", {
      mode: "json-402",
      amount: ONE_USDC.toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t3-13-4"),
    });
    const r4 = await client.fetchWithAegis402(
      merchantServer.urlFor("/api/x402/t3-13-4"),
      undefined,
      { redTeam: true },
    );
    assert.equal(r4.outcome, "red_team_blocked");
    assert.equal(r4.redTeamRejection?.errorNumber, 6009);
    assert.equal(r4.redTeamRejection?.errorCode, "ExceedsDailyCap");
    assert.equal(harness.getTokenBalanceRaw(seeded.vaultTokenAccount), 88_500_000n);
  });
});
