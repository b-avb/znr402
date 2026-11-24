import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
  BASE_UNIX_TS,
  ONE_USDC,
  URI_129_ASCII,
  deterministicKeypair,
  sha256Bytes,
  sha256Hex,
  utf8ByteLength,
} from "../helpers/fixtures.js";
import { disposeTrackedClients, loadAegisSdk } from "../helpers/sdk-bridge.js";
import { SolanaRpcTestHarness } from "../helpers/solana-rpc-harness.js";
import { X402MerchantServer } from "../helpers/x402-merchant-server.js";

describe("Suite 05: F9 Red-Team Validator Rejection Mode (Tiers 1 & 2)", () => {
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

  function setupVault(
    label: string,
    opts?: { spentInWindow?: bigint; isFrozen?: boolean; createAttackerAta?: boolean }
  ) {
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
    const merchantAta = harness.seedAta(merchant, mint, 0n);
    const attackerAta =
      opts?.createAttackerAta === false ? null : harness.seedAta(attacker, mint, 0n);

    return { owner, agent, merchant, merchantAta, attacker, attackerAta, mint, seeded };
  }

  it("T1-22: Red-Team submits execute_x402_payment for amount > maxPerTx and captures ExceedsMaxPerTx (6007)", async () => {
    const sdk = await loadAegisSdk();
    const { agent, merchant, mint, seeded } = setupVault("t1-22");
    merchantServer.setRoute("/api/x402/t1-22", {
      mode: "json-402",
      amount: (98n * ONE_USDC).toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t1-22"),
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    const res = await client.fetchWithAegis402(
      merchantServer.urlFor("/api/x402/t1-22"),
      undefined,
      { mode: "red-team", redTeamVector: "program" }
    );
    assert.equal(res.outcome, "red_team_blocked");
    assert.ok(res.redTeamRejection);
    assert.equal(res.redTeamRejection.blocked, true);
    assert.match(res.redTeamRejection.errorCode + res.redTeamRejection.errorMessage, /ExceedsMaxPerTx|6007/i);
    assert.equal(harness.getTokenBalanceRaw(seeded.vaultTokenAccount), 100n * ONE_USDC);
  });

  it("T1-23: Red-Team submits execute_x402_payment for unwhitelisted recipient and captures RecipientNotWhitelisted (6008)", async () => {
    const sdk = await loadAegisSdk();
    const { agent, attacker, attackerAta, mint, seeded } = setupVault("t1-23");
    merchantServer.setRoute("/api/x402/t1-23", {
      mode: "json-402",
      amount: (2n * ONE_USDC).toString(),
      recipient: attacker.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t1-23"),
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    const res = await client.fetchWithAegis402(
      merchantServer.urlFor("/api/x402/t1-23"),
      undefined,
      { mode: "red-team", redTeamVector: "program" }
    );
    assert.equal(res.outcome, "red_team_blocked");
    assert.match(
      `${res.redTeamRejection?.errorCode} ${res.redTeamRejection?.errorMessage}`,
      /RecipientNotWhitelisted|6008/i
    );
    assert.equal(harness.getTokenBalanceRaw(attackerAta!), 0n);
  });

  it("T1-24: Red-Team submits execute_x402_payment past dailyCap and captures ExceedsDailyCap (6009)", async () => {
    const sdk = await loadAegisSdk();
    const { agent, merchant, mint, seeded } = setupVault("t1-24", {
      spentInWindow: 10n * ONE_USDC,
    });
    merchantServer.setRoute("/api/x402/t1-24", {
      mode: "json-402",
      amount: (4n * ONE_USDC).toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t1-24"),
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    const res = await client.fetchWithAegis402(
      merchantServer.urlFor("/api/x402/t1-24"),
      undefined,
      { mode: "red-team", redTeamVector: "program" }
    );
    assert.equal(res.outcome, "red_team_blocked");
    assert.match(
      `${res.redTeamRejection?.errorCode} ${res.redTeamRejection?.errorMessage}`,
      /ExceedsDailyCap|6009/i
    );
    assert.equal(harness.getTokenBalanceRaw(seeded.vaultTokenAccount), 100n * ONE_USDC);
  });

  it("T1-25: Red-Team raw-spl submits direct SPL transfer signed by agentSigner -> OwnerMismatch (0x4) and 0 tokens moved", async () => {
    const sdk = await loadAegisSdk();
    const { agent, attacker, attackerAta, mint, seeded } = setupVault("t1-25");
    merchantServer.setRoute("/api/x402/t1-25", {
      mode: "json-402",
      amount: (2n * ONE_USDC).toString(),
      recipient: attacker.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t1-25"),
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    const res = await client.fetchWithAegis402(
      merchantServer.urlFor("/api/x402/t1-25"),
      undefined,
      { mode: "red-team", redTeamVector: "raw-spl" }
    );
    assert.equal(res.outcome, "red_team_blocked");
    assert.equal(res.redTeamRejection?.vector, "raw-spl");
    assert.match(
      `${res.redTeamRejection?.errorCode} ${res.redTeamRejection?.errorMessage} ${res.redTeamRejection?.logs.join(" ")}`,
      /OwnerMismatch|0x4|owner does not match/i
    );
    assert.equal(harness.getTokenBalanceRaw(attackerAta!), 0n);
    assert.equal(harness.getTokenBalanceRaw(seeded.vaultTokenAccount), 100n * ONE_USDC);
  });

  it("T1-26: Red-Team submits execute_x402_payment while isFrozen = true and captures VaultFrozen (6003)", async () => {
    const sdk = await loadAegisSdk();
    const { agent, merchant, mint, seeded } = setupVault("t1-26", { isFrozen: true });
    merchantServer.setRoute("/api/x402/t1-26", {
      mode: "json-402",
      amount: ONE_USDC.toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t1-26"),
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    const res = await client.fetchWithAegis402(
      merchantServer.urlFor("/api/x402/t1-26"),
      undefined,
      { mode: "red-team", redTeamVector: "program" }
    );
    assert.equal(res.outcome, "red_team_blocked");
    assert.match(
      `${res.redTeamRejection?.errorCode} ${res.redTeamRejection?.errorMessage}`,
      /VaultFrozen|6003/i
    );
  });

  it("T2-24: Red-Team boundary amount = maxPerTx + 1 fails with ExceedsMaxPerTx (6007) while amount = maxPerTx succeeds", async () => {
    const sdk = await loadAegisSdk();
    const { agent, merchant, mint, seeded } = setupVault("t2-24");

    merchantServer.setRoute("/api/x402/t2-24-over", {
      mode: "json-402",
      amount: (5n * ONE_USDC + 1n).toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t2-24-over"),
    });
    merchantServer.setRoute("/api/x402/t2-24-exact", {
      mode: "json-402",
      amount: (5n * ONE_USDC).toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t2-24-exact"),
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    const overRes = await client.fetchWithAegis402(
      merchantServer.urlFor("/api/x402/t2-24-over"),
      undefined,
      { mode: "red-team", redTeamVector: "program" }
    );
    assert.equal(overRes.outcome, "red_team_blocked");
    assert.match(
      `${overRes.redTeamRejection?.errorCode} ${overRes.redTeamRejection?.errorMessage}`,
      /ExceedsMaxPerTx|6007/i
    );

    const exactRes = await client.fetchWithAegis402(
      merchantServer.urlFor("/api/x402/t2-24-exact"),
      undefined,
      { mode: "enforce" }
    );
    assert.equal(exactRes.outcome, "settled");
  });

  it("T2-25: Red-Team when destination ATA is missing surfaces AccountNotInitialized (3012) or missing ATA error cleanly", async () => {
    const sdk = await loadAegisSdk();
    const { agent, attacker, mint, seeded } = setupVault("t2-25", {
      createAttackerAta: false,
    });
    merchantServer.setRoute("/api/x402/t2-25", {
      mode: "json-402",
      amount: ONE_USDC.toString(),
      recipient: attacker.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t2-25"),
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      createMissingDestinationAta: false,
      nowFn: () => BASE_UNIX_TS,
    });

    try {
      const res = await client.fetchWithAegis402(
        merchantServer.urlFor("/api/x402/t2-25"),
        undefined,
        { mode: "red-team", redTeamVector: "program" }
      );
      assert.equal(res.outcome, "red_team_blocked");
      assert.match(
        `${res.redTeamRejection?.errorCode} ${res.redTeamRejection?.errorMessage} ${res.redTeamRejection?.logs.join(" ")}`,
        /AccountNotInitialized|3012|RecipientNotWhitelisted|6008|ATA/i
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      assert.match(msg, /ATA|AccountNotInitialized|3012/i);
    }
  });

  it("T2-26: Red-Team with resourceUri > 128 UTF-8 bytes either captures UriTooLong (6014) or bounds URI <= 128B cleanly", async () => {
    const sdk = await loadAegisSdk();
    const { agent, merchant, mint, seeded } = setupVault("t2-26");
    const inv = sha256Hex("inv-t2-26");

    merchantServer.setRoute("/api/x402/t2-26", {
      mode: "json-402",
      amount: ONE_USDC.toString(),
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: inv,
      resourceUri: URI_129_ASCII,
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    try {
      const res = await client.fetchWithAegis402(
        merchantServer.urlFor("/api/x402/t2-26"),
        undefined,
        { mode: "red-team", redTeamVector: "program" }
      );
      assert.equal(res.outcome, "red_team_blocked");
      assert.match(
        `${res.redTeamRejection?.errorCode} ${res.redTeamRejection?.errorMessage}`,
        /UriTooLong|6014/i
      );
    } catch (err: unknown) {
      // If parseX402Challenge pre-bounded resourceUri <= 128B, on-chain tx succeeds and Red-Team throws UnexpectedRedTeamSuccess
      const errorCode = (err as { errorCode?: string })?.errorCode;
      assert.equal(errorCode, "UnexpectedRedTeamSuccess");
      const rec = harness.getPaymentReceiptState(
        sdk.deriveReceiptPda(seeded.vaultPolicy.toBase58(), inv).address
      );
      assert.ok(rec);
      assert.ok(utf8ByteLength(rec.resourceUri) <= 128);
    }
  });

  it("T2-27: Red-Team with amount = 0 captures InvalidAmount (6006) or challenge validation rejection with 0 tokens moved", async () => {
    const sdk = await loadAegisSdk();
    const { agent, merchant, mint, seeded } = setupVault("t2-27");
    merchantServer.setRoute("/api/x402/t2-27", {
      mode: "json-402",
      amount: "0",
      recipient: merchant.toBase58(),
      mint: mint.toBase58(),
      invoiceHash: sha256Hex("inv-t2-27"),
    });

    const client = new sdk.Aegis402Client({
      rpcUrl,
      vaultPolicy: seeded.vaultPolicy.toBase58(),
      agentKeypair: agent,
      nowFn: () => BASE_UNIX_TS,
    });

    try {
      const res = await client.fetchWithAegis402(
        merchantServer.urlFor("/api/x402/t2-27"),
        undefined,
        { mode: "red-team", redTeamVector: "program" }
      );
      assert.equal(res.outcome, "red_team_blocked");
      assert.match(
        `${res.redTeamRejection?.errorCode} ${res.redTeamRejection?.errorMessage}`,
        /InvalidAmount|6006/i
      );
    } catch (err: unknown) {
      assert.ok(err instanceof Error);
    }
    assert.equal(harness.getTokenBalanceRaw(seeded.vaultTokenAccount), 100n * ONE_USDC);
  });

  it("T2-28: Red-Team replay of already-settled invoiceHash captures PDA already-in-use error", async () => {
    const sdk = await loadAegisSdk();
    const { agent, merchant, mint, seeded } = setupVault("t2-28");
    const inv = sha256Hex("inv-t2-28-replay");

    harness.seedPaymentReceiptRecord({
      vaultPolicy: seeded.vaultPolicy,
      agentSigner: agent.publicKey,
      recipient: merchant,
      tokenMint: mint,
      amount: ONE_USDC,
      invoiceHash: sha256Bytes("inv-t2-28-replay"),
      resourceUri: "https://x.io/replay",
    });

    merchantServer.setRoute("/api/x402/t2-28", {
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

    const res = await client.fetchWithAegis402(
      merchantServer.urlFor("/api/x402/t2-28"),
      undefined,
      { mode: "red-team", redTeamVector: "program" }
    );
    assert.equal(res.outcome, "red_team_blocked");
    assert.match(
      `${res.redTeamRejection?.errorCode} ${res.redTeamRejection?.errorMessage} ${res.redTeamRejection?.logs.join(" ")}`,
      /already in use|0x0|AccountAlreadyInUse/i
    );
    assert.equal(harness.getTokenBalanceRaw(seeded.vaultTokenAccount), 100n * ONE_USDC);
  });
});
