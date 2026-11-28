import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Keypair } from "@solana/web3.js";
import {
  ABOVE_MAX_SAFE_INT,
  BASE_UNIX_TS,
  DEFAULT_VAULT_NAME,
  ONE_USDC,
  SECONDS_PER_DAY,
  deterministicKeypair,
} from "../helpers/fixtures.js";
import { disposeTrackedClients, loadAegisSdk } from "../helpers/sdk-bridge.js";
import { SolanaRpcTestHarness } from "../helpers/solana-rpc-harness.js";

describe("Suite 02: F7 Live Vault Status (Tiers 1 & 2)", () => {
  const harness = new SolanaRpcTestHarness();
  let rpcUrl = "";

  before(async () => {
    rpcUrl = await harness.start();
  });

  after(async () => {
    disposeTrackedClients();
    await harness.stop();
  });

  it("T1-06: getVaultStatus returns live dUSDC balance, caps, signer, mint, freeze state, totalSettled, quarantineCount", async () => {
    const sdk = await loadAegisSdk();
    const owner = deterministicKeypair("t1-06-owner").publicKey;
    const agent = deterministicKeypair("t1-06-agent");
    const merchant = deterministicKeypair("t1-06-merchant").publicKey;
    const mint = deterministicKeypair("t1-06-mint").publicKey;

    const seeded = harness.seedVault({
      owner,
      agentSigner: agent.publicKey,
      mint,
      vaultName: DEFAULT_VAULT_NAME,
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 100n * ONE_USDC,
      whitelist: [merchant],
      totalSettled: 4n * ONE_USDC,
      quarantineCount: 2n,
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      nowFn: () => BASE_UNIX_TS,
    });

    const status = await client.getVaultStatus();
    assert.equal(status.vaultPolicy, seeded.vaultPolicy.toBase58());
    assert.equal(status.vaultAuthority, seeded.vaultAuthority.toBase58());
    assert.equal(status.isOffCurve, true);
    assert.equal(status.balanceRaw, (100n * ONE_USDC).toString());
    assert.equal(status.maxPerTxRaw, (5n * ONE_USDC).toString());
    assert.equal(status.dailyCapRaw, (12n * ONE_USDC).toString());
    assert.equal(status.agentSigner, agent.publicKey.toBase58());
    assert.equal(status.tokenMint, mint.toBase58());
    assert.equal(status.vaultTokenAccount, seeded.vaultTokenAccount.toBase58());
    assert.equal(status.isFrozen, false);
    assert.equal(status.totalSettledRaw, (4n * ONE_USDC).toString());
    assert.equal(status.quarantineCount, "2");
  });

  it("T1-07: getVaultStatus returns full whitelist matching on-chain VaultPolicy", async () => {
    const sdk = await loadAegisSdk();
    const owner = deterministicKeypair("t1-07-owner").publicKey;
    const agent = deterministicKeypair("t1-07-agent").publicKey;
    const mint = deterministicKeypair("t1-07-mint").publicKey;
    const m1 = deterministicKeypair("t1-07-m1").publicKey;
    const m2 = deterministicKeypair("t1-07-m2").publicKey;
    const m3 = deterministicKeypair("t1-07-m3").publicKey;

    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "wl-vault",
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 50n * ONE_USDC,
      whitelist: [m1, m2, m3],
    });

    const client = new sdk.Aegis402Client({ rpcUrl, vaultPolicy: seeded.vaultPolicy.toBase58() });
    const status = await client.getVaultStatus();
    assert.deepEqual(status.whitelist, [m1.toBase58(), m2.toBase58(), m3.toBase58()]);
  });

  it("T1-08: within active 24h window, effectiveSpentInWindow matches spentInWindow and remainingDailyBudget subtracts it", async () => {
    const sdk = await loadAegisSdk();
    const owner = deterministicKeypair("t1-08-owner").publicKey;
    const agent = deterministicKeypair("t1-08-agent").publicKey;
    const mint = deterministicKeypair("t1-08-mint").publicKey;

    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "active-win",
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 50n * ONE_USDC,
      spentInWindow: 7n * ONE_USDC,
      windowStartTs: BASE_UNIX_TS,
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      nowFn: () => BASE_UNIX_TS + 3_600n,
    });
    const status = await client.getVaultStatus();
    assert.equal(status.spentInWindowRaw, (7n * ONE_USDC).toString());
    assert.equal(status.effectiveSpentInWindowRaw, (7n * ONE_USDC).toString());
    assert.equal(status.remainingDailyBudgetRaw, (5n * ONE_USDC).toString());
    assert.equal(status.windowResetPending, false);
  });

  it("T1-09: when now - windowStartTs >= 86400, dynamically resets effectiveSpentInWindow to 0 and restores full dailyCap", async () => {
    const sdk = await loadAegisSdk();
    const owner = deterministicKeypair("t1-09-owner").publicKey;
    const agent = deterministicKeypair("t1-09-agent").publicKey;
    const mint = deterministicKeypair("t1-09-mint").publicKey;

    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "expired-win",
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 50n * ONE_USDC,
      spentInWindow: 11n * ONE_USDC,
      windowStartTs: BASE_UNIX_TS,
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      nowFn: () => BASE_UNIX_TS + SECONDS_PER_DAY + 10n,
    });
    const status = await client.getVaultStatus();
    assert.equal(status.spentInWindowRaw, (11n * ONE_USDC).toString());
    assert.equal(status.effectiveSpentInWindowRaw, "0");
    assert.equal(status.remainingDailyBudgetRaw, (12n * ONE_USDC).toString());
    assert.equal(status.windowResetPending, true);
  });

  it("T1-10: vaultPolicyOverride inspects a second vault distinct from default configured vault", async () => {
    const sdk = await loadAegisSdk();
    const owner = deterministicKeypair("t1-10-owner").publicKey;
    const agent = deterministicKeypair("t1-10-agent").publicKey;
    const mint = deterministicKeypair("t1-10-mint").publicKey;

    const vaultA = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "vault-alpha",
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 20n * ONE_USDC,
    });
    const vaultB = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "vault-beta",
      maxPerTx: 9n * ONE_USDC,
      dailyCap: 30n * ONE_USDC,
      initialBalance: 75n * ONE_USDC,
    });

    const client = new sdk.Aegis402Client({ rpcUrl, vaultPolicy: vaultA.vaultPolicy.toBase58() });
    const statusB = await client.getVaultStatus(vaultB.vaultPolicy.toBase58());
    assert.equal(statusB.vaultPolicy, vaultB.vaultPolicy.toBase58());
    assert.equal(statusB.vaultName, "vault-beta");
    assert.equal(statusB.balanceRaw, (75n * ONE_USDC).toString());
    assert.equal(statusB.dailyCapRaw, (30n * ONE_USDC).toString());
  });

  it("T2-07: nowSec - windowStartTs === 86399 (1s before expiry) keeps window active", async () => {
    const sdk = await loadAegisSdk();
    const owner = deterministicKeypair("t2-07-owner").publicKey;
    const agent = deterministicKeypair("t2-07-agent").publicKey;
    const mint = deterministicKeypair("t2-07-mint").publicKey;

    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "win-86399",
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 50n * ONE_USDC,
      spentInWindow: 10n * ONE_USDC,
      windowStartTs: BASE_UNIX_TS,
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      nowFn: () => BASE_UNIX_TS + 86_399n,
    });
    const status = await client.getVaultStatus();
    assert.equal(status.effectiveSpentInWindowRaw, (10n * ONE_USDC).toString());
    assert.equal(status.remainingDailyBudgetRaw, (2n * ONE_USDC).toString());
    assert.equal(status.windowResetPending, false);
  });

  it("T2-08: nowSec - windowStartTs === 86400 (exact boundary) keeps window active while 86401 triggers reset", async () => {
    const sdk = await loadAegisSdk();
    const owner = deterministicKeypair("t2-08-owner").publicKey;
    const agent = deterministicKeypair("t2-08-agent").publicKey;
    const mint = deterministicKeypair("t2-08-mint").publicKey;

    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "win-86400",
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 50n * ONE_USDC,
      spentInWindow: 10n * ONE_USDC,
      windowStartTs: BASE_UNIX_TS,
    });

    const clientAtBoundary = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      nowFn: () => BASE_UNIX_TS + 86_400n,
    });
    const statusAtBoundary = await clientAtBoundary.getVaultStatus();
    assert.equal(statusAtBoundary.effectiveSpentInWindowRaw, (10n * ONE_USDC).toString());
    assert.equal(statusAtBoundary.remainingDailyBudgetRaw, (2n * ONE_USDC).toString());
    assert.equal(statusAtBoundary.windowResetPending, false);

    const clientAfter = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      nowFn: () => BASE_UNIX_TS + 86_401n,
    });
    const statusAfter = await clientAfter.getVaultStatus();
    assert.equal(statusAfter.effectiveSpentInWindowRaw, "0");
    assert.equal(statusAfter.remainingDailyBudgetRaw, (12n * ONE_USDC).toString());
    assert.equal(statusAfter.windowResetPending, true);
  });

  it("T2-09: u64 values exceeding Number.MAX_SAFE_INTEGER preserve exact decimal precision", async () => {
    const sdk = await loadAegisSdk();
    const owner = deterministicKeypair("t2-09-owner").publicKey;
    const agent = deterministicKeypair("t2-09-agent").publicKey;
    const mint = deterministicKeypair("t2-09-mint").publicKey;
    const largeDailyCap = ABOVE_MAX_SAFE_INT + 1000n;

    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "big-u64",
      maxPerTx: ABOVE_MAX_SAFE_INT,
      dailyCap: largeDailyCap,
      initialBalance: ABOVE_MAX_SAFE_INT,
      totalSettled: ABOVE_MAX_SAFE_INT,
      windowStartTs: BASE_UNIX_TS,
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      nowFn: () => BASE_UNIX_TS,
    });
    const status = await client.getVaultStatus();
    assert.equal(status.balanceRaw, ABOVE_MAX_SAFE_INT.toString());
    assert.equal(status.maxPerTxRaw, ABOVE_MAX_SAFE_INT.toString());
    assert.equal(status.dailyCapRaw, largeDailyCap.toString());
    assert.equal(status.totalSettledRaw, ABOVE_MAX_SAFE_INT.toString());
  });

  it("T2-10: spentInWindow > dailyCap clamps remainingDailyBudget to 0n (never negative)", async () => {
    const sdk = await loadAegisSdk();
    const owner = deterministicKeypair("t2-10-owner").publicKey;
    const agent = deterministicKeypair("t2-10-agent").publicKey;
    const mint = deterministicKeypair("t2-10-mint").publicKey;

    const seeded = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "clamped-cap",
      maxPerTx: 2n * ONE_USDC,
      dailyCap: 5n * ONE_USDC,
      initialBalance: 50n * ONE_USDC,
      spentInWindow: 10n * ONE_USDC,
      windowStartTs: BASE_UNIX_TS,
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      nowFn: () => BASE_UNIX_TS + 10n,
    });
    const status = await client.getVaultStatus();
    assert.equal(status.remainingDailyBudgetRaw, "0");
  });

  it("T2-11: empty whitelist and max-capacity 16-entry whitelist both deserialize accurately", async () => {
    const sdk = await loadAegisSdk();
    const owner = deterministicKeypair("t2-11-owner").publicKey;
    const agent = deterministicKeypair("t2-11-agent").publicKey;
    const mint = deterministicKeypair("t2-11-mint").publicKey;

    const emptyVault = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "wl-empty",
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 10n * ONE_USDC,
      whitelist: [],
    });

    const sixteen = Array.from({ length: 16 }, (_, i) =>
      deterministicKeypair(`t2-11-wl-${i}`).publicKey
    );
    const fullVault = harness.seedVault({
      owner,
      agentSigner: agent,
      mint,
      vaultName: "wl-16",
      maxPerTx: 5n * ONE_USDC,
      dailyCap: 12n * ONE_USDC,
      initialBalance: 10n * ONE_USDC,
      whitelist: sixteen,
    });

    const client = new sdk.Aegis402Client({ rpcUrl, vaultPolicy: emptyVault.vaultPolicy.toBase58() });
    const sEmpty = await client.getVaultStatus();
    assert.deepEqual(sEmpty.whitelist, []);

    const sFull = await client.getVaultStatus(fullVault.vaultPolicy.toBase58());
    assert.equal(sFull.whitelist.length, 16);
    assert.deepEqual(
      sFull.whitelist,
      sixteen.map((pk) => pk.toBase58())
    );
  });

  it("T2-12: non-existent VaultPolicy PDA throws clear error rather than returning null", async () => {
    const sdk = await loadAegisSdk();
    const nonexistent = Keypair.generate().publicKey;
    const client = new sdk.Aegis402Client({ rpcUrl, vaultPolicy: nonexistent.toBase58() });

    await assert.rejects(() => client.getVaultStatus(), (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.ok(err.message.length > 0);
      return true;
    });
  });
});
