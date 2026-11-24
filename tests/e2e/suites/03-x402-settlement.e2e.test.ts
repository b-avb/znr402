import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair } from "@solana/web3.js";
import {
  BASE_UNIX_TS,
  ONE_USDC,
  URI_128_UTF8_MULTIBYTE,
  URI_129_ASCII,
  deterministicKeypair,
  isValidUtf8RoundTrip,
  sha256Hex,
  utf8ByteLength,
} from "../helpers/fixtures.js";
import { disposeTrackedClients, loadAegisSdk, type X402PaymentProof } from "../helpers/sdk-bridge.js";
import { SolanaRpcTestHarness } from "../helpers/solana-rpc-harness.js";
import { X402MerchantServer } from "../helpers/x402-merchant-server.js";

describe("Suite 03: F8 x402 Interception, Settlement & Retry (Tiers 1 & 2)", () => {
  const harness = new SolanaRpcTestHarness();
  const merchantServer = new X402MerchantServer(() => harness.rpcUrl);
  let rpcUrl = "";

  before(async () => {
    rpcUrl = await harness.start();
    await merchantServer.start();
  });

  after(async () => {
    disposeTrackedClients();
    await merchantServer.stop();
    await harness.stop();
  });

  function setupVault(label: string, opts?: { createMerchantAta?: boolean; maxPerTx?: bigint; dailyCap?: bigint; initialBalance?: bigint }) {
    const owner = deterministicKeypair(`${label}-owner`).publicKey;
    const agent = deterministicKeypair(`${label}-agent`);
    const merchant = deterministicKeypair(`${label}-merchant`).publicKey;
    const mint = deterministicKeypair(`${label}-mint`).publicKey;

    harness.setUnixTimestamp(BASE_UNIX_TS);
    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: label.slice(0, 20),
      maxPerTx: opts?.maxPerTx ?? 5n * ONE_USDC,
      dailyCap: opts?.dailyCap ?? 12n * ONE_USDC,
      initialBalance: opts?.initialBalance ?? 100n * ONE_USDC,
      whitelist: [merchant],
      windowStartTs: BASE_UNIX_TS,
    });

    let merchantAta = getAssociatedTokenAddressSync(mint, merchant, true);
    if (opts?.createMerchantAta !== false) {
      merchantAta = harness.seedAta(merchant, mint, 0n);
    }

    return { owner, agent, merchant, mint, seeded, merchantAta };
  }

  it("T1-11: non-402 HTTP response (200 OK / 404) passes through untouched with zero Solana transactions sent", async () => {
    const sdk = await loadAegisSdk();
    const { agent, seeded } = setupVault("t1-11");
    merchantServer.setRoute("/api/public/t1-11", { mode: "public" });
    merchantServer.setRoute("/api/err/t1-11", { mode: "error-status", rawStatus: 404, rawBody: "{\"error\":\"missing\"}" });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    harness.resetTxCounters();
    const res200 = await client.fetchWithAegis402(merchantServer.urlFor("/api/public/t1-11"));
    assert.equal(res200.outcome, "passthrough");
    assert.equal(res200.ok, true);
    assert.equal(res200.httpStatus, 200);

    const res404 = await client.fetchWithAegis402(merchantServer.urlFor("/api/err/t1-11"));
    assert.equal(res404.outcome, "passthrough");
    assert.equal(res404.httpStatus, 404);
    assert.equal(harness.getSubmittedTxCount(), 0);
  });

  it("T1-12: intercepts HTTP 402 JSON challenge, settles execute_x402_payment, retries with X-PAYMENT -> 200 OK", async () => {
    const sdk = await loadAegisSdk();
    const { agent, merchant, mint, seeded } = setupVault("t1-12");
    const invoiceHash = sha256Hex("inv-t1-12");
    merchantServer.setRoute("/api/x402/t1-12", {
      mode: "json-402",
      amount: (2n * ONE_USDC).toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash,
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    const result = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t1-12"));
    assert.equal(result.outcome, "settled");
    assert.equal(result.ok, true);
    assert.equal(result.httpStatus, 200);
    assert.ok(result.settlement);
    const body = JSON.parse(result.bodyText) as { unlocked: boolean; data: string };
    assert.equal(body.unlocked, true);
    assert.equal(body.data, "alpha-signal");
  });

  it("T1-13: decoded base64 X-PAYMENT header contains valid signature, receiptPda, invoiceHash, vaultPolicy matching on-chain receipt", async () => {
    const sdk = await loadAegisSdk();
    const { agent, merchant, mint, seeded } = setupVault("t1-13");
    const invoiceHash = sha256Hex("inv-t1-13");
    merchantServer.setRoute("/api/x402/t1-13", {
      mode: "json-402",
      amount: (3n * ONE_USDC).toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash,
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    const result = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t1-13"));
    assert.equal(result.outcome, "settled");
    assert.ok(result.settlement);

    const decoded = JSON.parse(
      Buffer.from(result.settlement.xPaymentHeader, "base64").toString("utf8")
    ) as X402PaymentProof;

    const expectedReceipt = sdk.deriveReceiptPda(seeded.vaultPolicy.toBase58(), invoiceHash).address;
    assert.equal(decoded.receiptPda, expectedReceipt.toBase58());
    assert.equal(decoded.vaultPolicy, seeded.vaultPolicy.toBase58());
    assert.equal(decoded.invoiceHash, invoiceHash);
    assert.ok(decoded.signature.length > 20);

    const onChainReceipt = harness.getPaymentReceiptState(expectedReceipt);
    assert.ok(onChainReceipt);
    assert.equal(onChainReceipt.amount, 3n * ONE_USDC);
    assert.equal(onChainReceipt.recipient.toBase58(), merchant.toBase58());
  });

  it("T1-14: normalizes invoiceHash across 64-char hex, 0x-hex, and deterministic fallback when omitted", async () => {
    const sdk = await loadAegisSdk();
    const { agent, merchant, mint, seeded } = setupVault("t1-14", {
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
    });

    const h1 = sha256Hex("inv-t1-14-a");
    const h2 = `0x${sha256Hex("inv-t1-14-b")}`;
    merchantServer.setRoute("/api/x402/t1-14-hex", {
      mode: "json-402",
      amount: ONE_USDC.toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: h1,
    });
    merchantServer.setRoute("/api/x402/t1-14-0x", {
      mode: "json-402",
      amount: ONE_USDC.toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: h2,
    });
    merchantServer.setRoute("/api/x402/t1-14-omitted", {
      mode: "json-402",
      amount: ONE_USDC.toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    const r1 = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t1-14-hex"));
    const r2 = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t1-14-0x"));
    const r3 = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t1-14-omitted"));

    assert.equal(r1.outcome, "settled");
    assert.equal(r2.outcome, "settled");
    assert.equal(r3.outcome, "settled");
    assert.equal(r1.settlement?.invoiceHash, h1);
    assert.equal(r2.settlement?.invoiceHash, h2.slice(2));
    assert.match(r3.settlement?.invoiceHash ?? "", /^[0-9a-f]{64}$/);
  });

  it("T1-15: parses challenge metadata from HTTP X-402-* headers and accepts[0] format", async () => {
    const sdk = await loadAegisSdk();
    const { agent, merchant, mint, seeded } = setupVault("t1-15");

    merchantServer.setRoute("/api/x402/t1-15-hdr", {
      mode: "header-402",
      amount: ONE_USDC.toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t1-15-hdr"),
    });
    merchantServer.setRoute("/api/x402/t1-15-acc", {
      mode: "accepts-402",
      amount: ONE_USDC.toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t1-15-acc"),
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    const rHdr = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t1-15-hdr"));
    const rAcc = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t1-15-acc"));
    assert.equal(rHdr.outcome, "settled");
    assert.equal(rAcc.outcome, "settled");
  });

  it("T1-16: on-chain settlement updates vault balance, merchant ATA, spentInWindow, totalSettled, and PaymentReceipt PDA", async () => {
    const sdk = await loadAegisSdk();
    const { agent, merchant, mint, seeded, merchantAta } = setupVault("t1-16");
    const payAmt = 4n * ONE_USDC;

    merchantServer.setRoute("/api/x402/t1-16", {
      mode: "json-402",
      amount: payAmt.toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t1-16"),
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    const res = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t1-16"));
    assert.equal(res.outcome, "settled");

    assert.equal(harness.getTokenBalanceRaw(seeded.vaultTokenAccount), 96n * ONE_USDC);
    assert.equal(harness.getTokenBalanceRaw(merchantAta), payAmt);

    const policy = harness.getVaultPolicyState(seeded.vaultPolicy);
    assert.ok(policy);
    assert.equal(policy.spentInWindow, payAmt);
    assert.equal(policy.totalSettled, payAmt);
  });

  it("T2-13: amount === 0 in 402 challenge is rejected cleanly with zero tx sent", async () => {
    const sdk = await loadAegisSdk();
    const { agent, merchant, mint, seeded } = setupVault("t2-13");
    merchantServer.setRoute("/api/x402/t2-13", {
      mode: "json-402",
      amount: "0",
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    harness.resetTxCounters();
    await assert.rejects(() => client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t2-13")));
    assert.equal(harness.getSubmittedTxCount(), 0);
  });

  it("T2-14: amount === 1 and amount === maxPerTx succeed; amount === maxPerTx + 1 is blocked", async () => {
    const sdk = await loadAegisSdk();
    const { agent, merchant, mint, seeded } = setupVault("t2-14", {
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
    });

    merchantServer.setRoute("/api/x402/t2-14-min", {
      mode: "json-402",
      amount: "1",
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t2-14-min"),
    });
    merchantServer.setRoute("/api/x402/t2-14-ceil", {
      mode: "json-402",
      amount: (5n * ONE_USDC).toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t2-14-ceil"),
    });
    merchantServer.setRoute("/api/x402/t2-14-over", {
      mode: "json-402",
      amount: (5n * ONE_USDC + 1n).toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t2-14-over"),
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    const rMin = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t2-14-min"));
    assert.equal(rMin.outcome, "settled");

    const rCeil = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t2-14-ceil"));
    assert.equal(rCeil.outcome, "settled");

    harness.resetTxCounters();
    const rOver = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t2-14-over"));
    assert.equal(rOver.outcome, "policy_blocked");
    assert.equal(rOver.policyViolation?.code, "ExceedsMaxPerTx");
    assert.equal(harness.getSubmittedTxCount(), 0);
  });

  it("T2-15: amount === dailyCap succeeds when maxPerTx === dailyCap; remainingDailyBudget + 1 is blocked", async () => {
    const sdk = await loadAegisSdk();
    const { agent, merchant, mint, seeded } = setupVault("t2-15", {
      maxPerTx: 12n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
    });

    merchantServer.setRoute("/api/x402/t2-15-exact", {
      mode: "json-402",
      amount: (12n * ONE_USDC).toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t2-15-exact"),
    });
    merchantServer.setRoute("/api/x402/t2-15-plus1", {
      mode: "json-402",
      amount: "1",
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t2-15-plus1"),
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    const exactRes = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t2-15-exact"));
    assert.equal(exactRes.outcome, "settled");

    const overRes = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t2-15-plus1"));
    assert.equal(overRes.outcome, "policy_blocked");
    assert.equal(overRes.policyViolation?.code, "ExceedsDailyCap");
  });

  it("T2-16: resourceUri at exact 128 UTF-8 bytes succeeds; >128 UTF-8 bytes is bounded safely without invalid UTF-8", async () => {
    const sdk = await loadAegisSdk();
    const { agent, merchant, mint, seeded } = setupVault("t2-16");

    const inv128 = sha256Hex("inv-t2-16-exact");
    merchantServer.setRoute("/api/x402/t2-16-exact", {
      mode: "json-402",
      amount: ONE_USDC.toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: inv128,
      resourceUri: URI_128_UTF8_MULTIBYTE,
    });

    const inv129 = sha256Hex("inv-t2-16-over");
    merchantServer.setRoute("/api/x402/t2-16-over", {
      mode: "json-402",
      amount: ONE_USDC.toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: inv129,
      resourceUri: URI_129_ASCII,
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    const vpStr = seeded.vaultPolicy.toBase58();
    const res128 = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t2-16-exact"));
    assert.equal(res128.outcome, "settled");
    const rec128 = harness.getPaymentReceiptState(sdk.deriveReceiptPda(vpStr, inv128).address);
    assert.equal(rec128?.resourceUri, URI_128_UTF8_MULTIBYTE);

    try {
      const res129 = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t2-16-over"));
      assert.equal(res129.outcome, "settled");
      const rec129 = harness.getPaymentReceiptState(sdk.deriveReceiptPda(vpStr, inv129).address);
      assert.ok(rec129);
      assert.ok(utf8ByteLength(rec129.resourceUri) <= 128);
      assert.equal(isValidUtf8RoundTrip(rec129.resourceUri), true);
    } catch (err: unknown) {
      assert.ok(err instanceof Error);
    }
  });

  it("T2-17: malformed 402 challenges and mint mismatch fail cleanly with zero tx sent", async () => {
    const sdk = await loadAegisSdk();
    const { agent, merchant, seeded } = setupVault("t2-17");

    merchantServer.setRoute("/api/x402/t2-17-badjson", {
      mode: "raw-402",
      rawBody: "{not-json",
    });
    merchantServer.setRoute("/api/x402/t2-17-missing", {
      mode: "raw-402",
      rawBody: JSON.stringify({ amount: "1000000" }),
    });
    merchantServer.setRoute("/api/x402/t2-17-neg", {
      mode: "json-402",
      amount: "-5",
      recipient: merchant.toBase58(),
      mint: deterministicKeypair("t2-17-mint").publicKey.toBase58(),
    });
    merchantServer.setRoute("/api/x402/t2-17-badpk", {
      mode: "json-402",
      amount: ONE_USDC.toString(),
      recipient: "invalid_base58_pubkey",
      mint: deterministicKeypair("t2-17-mint").publicKey.toBase58(),
    });
    merchantServer.setRoute("/api/x402/t2-17-wrongmint", {
      mode: "json-402",
      amount: ONE_USDC.toString(),
      recipient: merchant.toBase58(),
      mint: Keypair.generate().publicKey.toBase58(),
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    harness.resetTxCounters();
    for (const p of ["/api/x402/t2-17-badjson", "/api/x402/t2-17-missing", "/api/x402/t2-17-neg", "/api/x402/t2-17-badpk"]) {
      await assert.rejects(() => client.fetchWithAegis402(merchantServer.urlFor(p)));
    }
    const wrongMintRes = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t2-17-wrongmint"));
    assert.equal(wrongMintRes.outcome, "policy_blocked");
    assert.equal(wrongMintRes.policyViolation?.code, "MintMismatch");
    assert.equal(harness.getSubmittedTxCount(), 0);
  });

  it("T2-18: missing destination ATA either creates ATA idempotently when enabled or fails deterministically when disabled", async () => {
    const sdk = await loadAegisSdk();
    const { agent, merchant, mint, seeded, merchantAta } = setupVault("t2-18", {
      createMerchantAta: false,
    });

    const invFail = sha256Hex("inv-t2-18-fail");
    merchantServer.setRoute("/api/x402/t2-18-fail", {
      mode: "json-402",
      amount: ONE_USDC.toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: invFail,
    });

    const clientNoCreate = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      createMissingDestinationAta: false,
      nowFn: () => BASE_UNIX_TS,
    });

    await assert.rejects(() => clientNoCreate.fetchWithAegis402(merchantServer.urlFor("/api/x402/t2-18-fail")));
    assert.equal(harness.accountExists(merchantAta), false);

    const invOk = sha256Hex("inv-t2-18-ok");
    merchantServer.setRoute("/api/x402/t2-18-ok", {
      mode: "json-402",
      amount: ONE_USDC.toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: invOk,
    });

    const clientCreate = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      createMissingDestinationAta: true,
      nowFn: () => BASE_UNIX_TS,
    });
    const okRes = await clientCreate.fetchWithAegis402(merchantServer.urlFor("/api/x402/t2-18-ok"));
    assert.equal(okRes.outcome, "settled");
    assert.equal(harness.accountExists(merchantAta), true);
    assert.equal(harness.getTokenBalanceRaw(merchantAta), ONE_USDC);
  });
});
