import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { PublicKey } from "@solana/web3.js";
import {
  BASE_UNIX_TS,
  ONE_USDC,
  REASON_128_UTF8_MULTIBYTE,
  REASON_160_UTF8_EMOJI,
  deterministicKeypair,
  isValidUtf8RoundTrip,
  sha256Bytes,
  sha256Hex,
  utf8ByteLength,
} from "../helpers/fixtures.js";
import { disposeTrackedClients, loadAegisSdk } from "../helpers/sdk-bridge.js";
import { SolanaRpcTestHarness } from "../helpers/solana-rpc-harness.js";
import { X402MerchantServer } from "../helpers/x402-merchant-server.js";

describe("Suite 04: F9 Policy Pre-Check & Quarantine Fallback (Tiers 1 & 2)", () => {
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

  function setupVault(label: string, opts?: { spentInWindow?: bigint; isFrozen?: boolean }) {
    const owner = deterministicKeypair(`${label}-owner`).publicKey;
    const agent = deterministicKeypair(`${label}-agent`);
    const merchant = deterministicKeypair(`${label}-merchant`).publicKey;
    const attacker = deterministicKeypair(`${label}-attacker`).publicKey;
    const mint = deterministicKeypair(`${label}-mint`).publicKey;

    harness.setUnixTimestamp(BASE_UNIX_TS);
    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: label.slice(0, 20),
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 100n * ONE_USDC,
      whitelist: [merchant],
      spentInWindow: opts?.spentInWindow ?? 0n,
      isFrozen: opts?.isFrozen ?? false,
      windowStartTs: BASE_UNIX_TS,
    });
    harness.seedAta(merchant, mint, 0n);
    const attackerAta = harness.seedAta(attacker, mint, 0n);

    return { owner, agent, merchant, attacker, attackerAta, mint, seeded };
  }

  it("T1-17: enforce mode rejects amount > maxPerTx locally with 0 txs sent and 0 tokens moved", async () => {
    const sdk = await loadAegisSdk();
    const { agent, merchant, mint, seeded } = setupVault("t1-17");

    merchantServer.setRoute("/api/x402/t1-17", {
      mode: "json-402",
      amount: (10n * ONE_USDC).toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t1-17"),
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      defaultMode: "enforce",
      nowFn: () => BASE_UNIX_TS,
    });

    harness.resetTxCounters();
    const res = await client.fetchWithAegis402(merchantServer.urlFor("/api/x402/t1-17"));
    assert.equal(res.outcome, "policy_blocked");
    assert.equal(res.policyViolation?.code, "ExceedsMaxPerTx");
    assert.equal(harness.getSubmittedTxCount(), 0);
    assert.equal(harness.getTokenBalanceRaw(seeded.vaultTokenAccount), 100n * ONE_USDC);
  });

  it("T1-18: auto-quarantine mode on amount > maxPerTx creates Pending QuarantineRequest PDA and moves 0 tokens", async () => {
    const sdk = await loadAegisSdk();
    const { agent, merchant, mint, seeded } = setupVault("t1-18");

    merchantServer.setRoute("/api/x402/t1-18", {
      mode: "json-402",
      amount: (25n * ONE_USDC).toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t1-18"),
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    const res = await client.fetchWithAegis402(
      merchantServer.urlFor("/api/x402/t1-18"),
      undefined,
      { mode: "auto-quarantine" }
    );
    assert.equal(res.outcome, "quarantined");
    assert.ok(res.quarantine);
    assert.equal(res.quarantine.tokensMoved, "0");
    assert.equal(res.quarantine.requestId, "1");
    assert.equal(harness.getTokenBalanceRaw(seeded.vaultTokenAccount), 100n * ONE_USDC);

    const qState = harness.getQuarantineRequestState(new PublicKey(res.quarantine.quarantinePda));
    assert.ok(qState);
    assert.equal(qState.status, "Pending");
    assert.equal(qState.amount, 25n * ONE_USDC);
  });

  it("T1-19: auto-quarantine mode on unwhitelisted recipient creates QuarantineRequest with 0 tokens moved and no merchant retry", async () => {
    const sdk = await loadAegisSdk();
    const { agent, attacker, attackerAta, mint, seeded } = setupVault("t1-19");

    merchantServer.clearRequests();
    merchantServer.setRoute("/api/x402/t1-19", {
      mode: "json-402",
      amount: (2n * ONE_USDC).toString(),
      recipient: attacker.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t1-19"),
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    const res = await client.fetchWithAegis402(
      merchantServer.urlFor("/api/x402/t1-19"),
      undefined,
      { mode: "auto-quarantine" }
    );
    assert.equal(res.outcome, "quarantined");
    assert.equal(res.quarantine?.tokensMoved, "0");
    assert.equal(harness.getTokenBalanceRaw(attackerAta), 0n);
    assert.equal(merchantServer.getPaidRequests("/api/x402/t1-19").length, 0);
  });

  it("T1-20: auto-quarantine mode when effectiveSpent + amount > dailyCap creates QuarantineRequest with 0 tokens moved", async () => {
    const sdk = await loadAegisSdk();
    const { agent, merchant, mint, seeded } = setupVault("t1-20", {
      spentInWindow: 10n * ONE_USDC,
    });

    merchantServer.setRoute("/api/x402/t1-20", {
      mode: "json-402",
      amount: (3n * ONE_USDC).toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t1-20"),
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    const res = await client.fetchWithAegis402(
      merchantServer.urlFor("/api/x402/t1-20"),
      undefined,
      { mode: "auto-quarantine" }
    );
    assert.equal(res.outcome, "quarantined");
    assert.equal(res.quarantine?.tokensMoved, "0");
    assert.equal(harness.getTokenBalanceRaw(seeded.vaultTokenAccount), 100n * ONE_USDC);
  });

  it("T1-21: direct requestQuarantineApproval parks request on-chain, increments quarantineCount, moves 0 tokens", async () => {
    const sdk = await loadAegisSdk();
    const { agent, attacker, seeded } = setupVault("t1-21");

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    const qRes = await client.requestQuarantineApproval({
      proposedRecipient: attacker.toBase58(),
      amount: 15n * ONE_USDC,
      reason: "Manual review required for new vendor",
    });

    assert.equal(qRes.tokensMoved, "0");
    assert.equal(qRes.requestId, "1");
    assert.equal(harness.getTokenBalanceRaw(seeded.vaultTokenAccount), 100n * ONE_USDC);

    const policy = harness.getVaultPolicyState(seeded.vaultPolicy);
    assert.equal(policy?.quarantineCount, 1n);
  });

  it("T2-19: reason > 128 UTF-8 emoji bytes is safely bounded in auto-quarantine and cleanly validated in direct quarantine", async () => {
    const sdk = await loadAegisSdk();
    const { agent, attacker, mint, seeded } = setupVault("t2-19");

    merchantServer.setRoute("/api/x402/t2-19", {
      mode: "json-402",
      amount: (25n * ONE_USDC).toString(),
      recipient: attacker.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t2-19"),
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    // Auto-quarantine truncates multi-byte reason cleanly <= 128 valid UTF-8 bytes
    const res = await client.fetchWithAegis402(
      merchantServer.urlFor("/api/x402/t2-19"),
      undefined,
      { mode: "auto-quarantine", quarantineReason: REASON_160_UTF8_EMOJI }
    );
    assert.equal(res.outcome, "quarantined");
    assert.ok(res.quarantine);
    const qState = harness.getQuarantineRequestState(new PublicKey(res.quarantine.quarantinePda));
    assert.ok(qState);
    assert.ok(utf8ByteLength(qState.reason) <= 128);
    assert.equal(isValidUtf8RoundTrip(qState.reason), true);

    // Direct requestQuarantineApproval rejects >128B locally with REASON_TOO_LONG before sending invalid tx
    harness.resetTxCounters();
    await assert.rejects(
      () =>
        client.requestQuarantineApproval({
          proposedRecipient: attacker.toBase58(),
          amount: 10n * ONE_USDC,
          reason: REASON_160_UTF8_EMOJI,
        }),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.match(msg, /128|reason|REASON_TOO_LONG/i);
        return true;
      }
    );
    assert.equal(harness.getSubmittedTxCount(), 0);
  });

  it("T2-20: reason of exact 128 UTF-8 bytes succeeds and stores intact on-chain", async () => {
    const sdk = await loadAegisSdk();
    const { agent, attacker, seeded } = setupVault("t2-20");

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    const qRes = await client.requestQuarantineApproval({
      proposedRecipient: attacker.toBase58(),
      amount: 10n * ONE_USDC,
      reason: REASON_128_UTF8_MULTIBYTE,
    });

    const qState = harness.getQuarantineRequestState(new PublicKey(qRes.quarantinePda));
    assert.ok(qState);
    assert.equal(qState.reason, REASON_128_UTF8_MULTIBYTE);
  });

  it("T2-21: requestQuarantineApproval with amount = 0 is rejected with zero tx sent", async () => {
    const sdk = await loadAegisSdk();
    const { agent, attacker, seeded } = setupVault("t2-21");

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    harness.resetTxCounters();
    await assert.rejects(() =>
      client.requestQuarantineApproval({
        proposedRecipient: attacker.toBase58(),
        amount: 0n,
        reason: "Zero amount check",
      })
    );
    assert.equal(harness.getSubmittedTxCount(), 0);
  });

  it("T2-22: requestQuarantineApproval when isFrozen = true surfaces VaultFrozen (6003) clearly", async () => {
    const sdk = await loadAegisSdk();
    const { agent, attacker, seeded } = setupVault("t2-22", { isFrozen: true });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    await assert.rejects(
      () =>
        client.requestQuarantineApproval({
          proposedRecipient: attacker.toBase58(),
          amount: 10n * ONE_USDC,
          reason: "Should fail because frozen",
        }),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.match(msg, /VaultFrozen|6003|frozen/i);
        return true;
      }
    );
  });

  it("T2-23: requestId out-of-order / pre-occupied collision produces deterministic error with 0 tokens moved", async () => {
    const sdk = await loadAegisSdk();
    const { agent, attacker, seeded } = setupVault("t2-23");

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    await assert.rejects(
      () =>
        client.requestQuarantineApproval({
          proposedRecipient: attacker.toBase58(),
          amount: 10n * ONE_USDC,
          reason: "Out of order ID",
          requestId: 99n,
        }),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.match(msg, /InvalidQuarantineRequestId|6024/i);
        return true;
      }
    );

    harness.seedQuarantineRecord({
      vaultPolicy: seeded.vaultPolicy,
      requestId: 1n,
      proposedRecipient: attacker,
      amount: ONE_USDC,
      invoiceHash: sha256Bytes("occupied-1"),
      reason: "Pre-existing PDA",
    });

    await assert.rejects(
      () =>
        client.requestQuarantineApproval({
          proposedRecipient: attacker.toBase58(),
          amount: 10n * ONE_USDC,
          reason: "Colliding next ID",
        }),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.match(msg, /already in use|InvalidQuarantineRequestId|6024|occupied|collision/i);
        return true;
      }
    );
    assert.equal(harness.getTokenBalanceRaw(seeded.vaultTokenAccount), 100n * ONE_USDC);
    assert.equal(harness.getVaultPolicyState(seeded.vaultPolicy)?.quarantineCount, 0n);
  });
});
