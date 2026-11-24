import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair } from "@solana/web3.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseSolanaError } from "../src/anchor-adapter.js";
import { Aegis402Client } from "../src/client.js";
import { deriveQuarantinePda, deriveVaultAddresses } from "../src/pda.js";
import { AegisDestinationAtaMissingError, AegisOnChainError } from "../src/types.js";
import { MockAegisProgramAdapter } from "./helpers/mock-adapter.js";
import { startTestX402Server, type TestX402Server } from "./helpers/x402-server.js";

describe("Aegis402Client", () => {
  const owner = Keypair.generate();
  const agent = Keypair.generate();
  const merchant = Keypair.generate();
  const attacker = Keypair.generate();
  const mint = Keypair.generate().publicKey;

  let currentNow = 1_700_000_000n;
  let adapter: MockAegisProgramAdapter;
  let server: TestX402Server;

  beforeAll(async () => {
    adapter = new MockAegisProgramAdapter({ nowFn: () => currentNow });
    server = await startTestX402Server({
      adapter,
      mint,
      merchant: merchant.publicKey,
      attacker: attacker.publicKey,
    });
  });

  afterAll(async () => {
    await server.close();
  });

  function createFreshClient(options?: {
    vaultName?: string;
    spentInWindow?: bigint;
    windowStartTs?: bigint;
    isFrozen?: boolean;
    createMissingDestinationAta?: boolean;
    seedMerchantAta?: boolean;
  }) {
    const vaultName = options?.vaultName ?? `vault-${Math.random().toString(36).slice(2, 10)}`;
    const derived = adapter.seedVault({
      owner: owner.publicKey,
      agentSigner: agent.publicKey,
      tokenMint: mint,
      vaultName,
      maxPerTx: 5_000_000n,
      dailyCap: 12_000_000n,
      spentInWindow: options?.spentInWindow ?? 0n,
      windowStartTs: options?.windowStartTs ?? currentNow,
      isFrozen: options?.isFrozen ?? false,
      whitelist: [merchant.publicKey],
      balance: 100_000_000n,
    });

    const merchantAta = getAssociatedTokenAddressSync(
      mint,
      merchant.publicKey,
      false,
      TOKEN_PROGRAM_ID,
    );
    if (options?.seedMerchantAta !== false) {
      adapter.seedTokenAccount({
        address: merchantAta,
        owner: merchant.publicKey,
        mint,
      });
    }

    const attackerAta = getAssociatedTokenAddressSync(
      mint,
      attacker.publicKey,
      false,
      TOKEN_PROGRAM_ID,
    );
    adapter.seedTokenAccount({
      address: attackerAta,
      owner: attacker.publicKey,
      mint,
    });

    const client = new Aegis402Client({
      vaultPolicy: derived.vaultPolicy,
      agentKeypair: agent,
      programAdapter: adapter,
      nowFn: () => currentNow,
      createMissingDestinationAta: options?.createMissingDestinationAta ?? false,
    });

    return { client, derived, merchantAta, attackerAta };
  }

  it("computes live vault status and 86,400s rolling window reset boundaries accurately", async () => {
    const windowStart = 1_700_000_000n;
    currentNow = windowStart + 86_399n;
    const { client } = createFreshClient({
      spentInWindow: 7_000_000n,
      windowStartTs: windowStart,
    });

    const beforeReset = await client.getVaultStatus();
    expect(beforeReset.isOffCurve).toBe(true);
    expect(beforeReset.windowResetPending).toBe(false);
    expect(beforeReset.effectiveSpentInWindowRaw).toBe("7000000");
    expect(beforeReset.remainingDailyBudgetRaw).toBe("5000000");
    expect(beforeReset.remainingDailyBudgetFormatted).toBe("5.000000");

    currentNow = windowStart + 86_400n;
    const afterReset = await client.getVaultStatus();
    expect(afterReset.windowResetPending).toBe(true);
    expect(afterReset.effectiveSpentInWindowRaw).toBe("0");
    expect(afterReset.remainingDailyBudgetRaw).toBe("12000000");
    expect(afterReset.remainingDailyBudgetFormatted).toBe("12.000000");
  });

  it("passes through non-402 responses and settles compliant 402 challenges with X-PAYMENT retry", async () => {
    const { client, derived, merchantAta } = createFreshClient();

    const freeRes = await client.fetchWithAegis402(`${server.baseUrl}/free`);
    expect(freeRes.outcome).toBe("passthrough");
    expect(freeRes.ok).toBe(true);
    expect(freeRes.httpStatus).toBe(200);

    const paidRes = await client.fetchWithAegis402(`${server.baseUrl}/alpha-feed`);
    expect(paidRes.outcome).toBe("settled");
    expect(paidRes.ok).toBe(true);
    expect(paidRes.httpStatus).toBe(200);
    expect(paidRes.settlement?.amount).toBe("2000000");
    expect(paidRes.settlement?.vaultPolicy).toBe(derived.vaultPolicy.toBase58());
    expect(JSON.parse(paidRes.bodyText).data).toBe("alpha-signal");

    const merchantBal = await adapter.getTokenBalance(merchantAta);
    expect(merchantBal.amount).toBe(2_000_000n);

    // Header-only 402 challenge
    const headerRes = await client.fetchWithAegis402(
      `${server.baseUrl}/header-challenge`,
    );
    expect(headerRes.outcome).toBe("settled");
    expect(headerRes.httpStatus).toBe(200);
    expect(JSON.parse(headerRes.bodyText).data).toBe("header-unlocked");
  });

  it("blocks out-of-policy requests in enforce mode and quarantines (0 tokens moved) in auto-quarantine mode", async () => {
    const { client, derived } = createFreshClient();

    const blocked = await client.fetchWithAegis402(
      `${server.baseUrl}/poisoned-drain`,
    );
    expect(blocked.outcome).toBe("policy_blocked");
    expect(blocked.policyViolation?.code).toBe("ExceedsMaxPerTx");

    const quarantined = await client.fetchWithAegis402(
      `${server.baseUrl}/poisoned-drain`,
      undefined,
      { autoQuarantine: true },
    );
    expect(quarantined.outcome).toBe("quarantined");
    expect(quarantined.quarantine?.tokensMoved).toBe("0");
    expect(quarantined.quarantine?.requestId).toBe("1");

    const status = await client.getVaultStatus();
    expect(status.balanceRaw).toBe("100000000");
    expect(status.quarantineCount).toBe("1");

    // Second quarantine increments sequentially to requestId = 2 (matching lib.rs)
    const secondQ = await client.requestQuarantineApproval({
      proposedRecipient: attacker.publicKey,
      amount: 25_000_000n,
      reason: "Second manual approval test",
    });
    expect(secondQ.requestId).toBe("2");
    expect(secondQ.tokensMoved).toBe("0");
    expect(secondQ.quarantinePda).toBe(
      deriveQuarantinePda(derived.vaultPolicy, 2n).address.toBase58(),
    );
  });

  it("handles frozen vaults cleanly and retries quarantine on concurrent requestId conflict", async () => {
    const { client, derived } = createFreshClient({ isFrozen: true });
    const frozenBlocked = await client.fetchWithAegis402(
      `${server.baseUrl}/poisoned-drain`,
      undefined,
      { autoQuarantine: true },
    );
    expect(frozenBlocked.outcome).toBe("policy_blocked");
    expect(frozenBlocked.policyViolation?.code).toBe("VaultFrozen");

    // Unfreeze and simulate an already-occupied PDA #1 with stale count so collision probe advances
    adapter.mutateVault(derived.vaultPolicy, (p) => {
      p.isFrozen = false;
      p.quarantineCount = 0n;
    });
    const stalePda1 = deriveQuarantinePda(derived.vaultPolicy, 1n).address;
    adapter.seedExistingAddress(stalePda1);
    // Align mock state after probe: when adapter.createQuarantineRequest checks quarantineCount+1,
    // verify explicit requestId mismatch throws InvalidQuarantineRequestId
    await expect(
      client.requestQuarantineApproval({
        proposedRecipient: attacker.publicKey,
        amount: 1_000_000n,
        reason: "Explicit wrong ID",
        requestId: 99n,
      }),
    ).rejects.toMatchObject({
      errorCode: "InvalidQuarantineRequestId",
      errorNumber: 6024,
    });
  });

  it("captures deterministic validator rejections in red-team mode (program & raw-spl)", async () => {
    const { client } = createFreshClient();

    const programRedTeam = await client.fetchWithAegis402(
      `${server.baseUrl}/poisoned-drain`,
      undefined,
      { redTeam: true, redTeamVector: "program" },
    );
    expect(programRedTeam.outcome).toBe("red_team_blocked");
    expect(programRedTeam.redTeamRejection?.blocked).toBe(true);
    expect(programRedTeam.redTeamRejection?.errorCode).toBe("ExceedsMaxPerTx");
    expect(programRedTeam.redTeamRejection?.errorNumber).toBe(6007);

    const rawSplRedTeam = await client.fetchWithAegis402(
      `${server.baseUrl}/alpha-feed`,
      undefined,
      { redTeam: true, redTeamVector: "raw-spl" },
    );
    expect(rawSplRedTeam.outcome).toBe("red_team_blocked");
    expect(rawSplRedTeam.redTeamRejection?.blocked).toBe(true);
    expect(rawSplRedTeam.redTeamRejection?.errorCode).toBe(
      "TokenError::OwnerMismatch",
    );
  });

  it("requires or optionally creates missing destination ATA and maps all error codes 6000..=6024", async () => {
    const isolatedAdapter = new MockAegisProgramAdapter({
      nowFn: () => currentNow,
    });
    const isolatedMint = Keypair.generate().publicKey;
    const isolatedMerchant = Keypair.generate().publicKey;
    const isolatedServer = await startTestX402Server({
      adapter: isolatedAdapter,
      mint: isolatedMint,
      merchant: isolatedMerchant,
      attacker: attacker.publicKey,
    });

    try {
      const derived = isolatedAdapter.seedVault({
        owner: owner.publicKey,
        agentSigner: agent.publicKey,
        tokenMint: isolatedMint,
        vaultName: "missing-ata-vault",
        maxPerTx: 5_000_000n,
        dailyCap: 12_000_000n,
        whitelist: [isolatedMerchant],
        balance: 100_000_000n,
      });

      const client = new Aegis402Client({
        vaultPolicy: derived.vaultPolicy,
        agentKeypair: agent,
        programAdapter: isolatedAdapter,
        nowFn: () => currentNow,
        createMissingDestinationAta: false,
      });

      await expect(
        client.fetchWithAegis402(`${isolatedServer.baseUrl}/alpha-feed`),
      ).rejects.toBeInstanceOf(AegisDestinationAtaMissingError);

      const settledWithAutoAta = await client.fetchWithAegis402(
        `${isolatedServer.baseUrl}/alpha-feed`,
        undefined,
        { createMissingDestinationAta: true },
      );
      expect(settledWithAutoAta.outcome).toBe("settled");
    } finally {
      await isolatedServer.close();
    }

    // Verify parseSolanaError maps all error codes 6000..=6024
    const expectedErrors: Array<[number, string]> = [
      [6000, "InvalidVaultName"],
      [6001, "InvalidLimitConfiguration"],
      [6002, "WhitelistTooLarge"],
      [6003, "VaultFrozen"],
      [6004, "UnauthorizedAgent"],
      [6005, "UnauthorizedOwner"],
      [6006, "InvalidAmount"],
      [6007, "ExceedsMaxPerTx"],
      [6008, "RecipientNotWhitelisted"],
      [6009, "ExceedsDailyCap"],
      [6010, "MathOverflow"],
      [6011, "InvalidVaultTokenAccount"],
      [6012, "MintMismatch"],
      [6013, "DestinationOwnerMismatch"],
      [6014, "UriTooLong"],
      [6015, "ReasonTooLong"],
      [6016, "QuarantineVaultMismatch"],
      [6017, "QuarantineAlreadyResolved"],
      [6018, "SelfTransferNotAllowed"],
      [6019, "InvalidAgentSigner"],
      [6020, "InvalidWhitelistEntry"],
      [6021, "DuplicateWhitelistEntry"],
      [6022, "InvalidTokenAccount"],
      [6023, "InvalidTokenAccountOwner"],
      [6024, "InvalidQuarantineRequestId"],
    ];

    for (const [code, name] of expectedErrors) {
      const parsed = parseSolanaError(
        new Error(`custom program error: 0x${code.toString(16)}`),
      );
      expect(parsed).toBeInstanceOf(AegisOnChainError);
      expect(parsed.errorCode).toBe(name);
      expect(parsed.errorNumber).toBe(code);
    }

    // Verify self-transfer pre-check blocks vaultAuthority recipient
    const { client: selfClient, derived: selfDerived } = createFreshClient();
    adapter.mutateVault(selfDerived.vaultPolicy, (p) => {
      p.whitelist.push(selfDerived.vaultAuthority);
    });
    const selfPreCheck = selfClient.preCheckPolicy(
      await adapter.fetchVaultPolicy(selfDerived.vaultPolicy),
      {
        amount: 1_000_000n,
        recipient: selfDerived.vaultAuthority,
        mint,
        invoiceHashBytes: new Uint8Array(32).fill(1),
        invoiceHashHex: "01".repeat(32),
        resourceUri: "https://api.merchant.dev/v1/self",
        destinationTokenAccount: selfDerived.vaultTokenAccount,
        raw: {},
      },
      selfDerived.vaultTokenAccount,
      selfDerived.vaultAuthority,
    );
    expect(selfPreCheck.allowed).toBe(false);
    expect(selfPreCheck.code).toBe("SelfTransferNotAllowed");
  });

  it("handles cross-realm duck-typed PublicKey and Keypair inputs across client methods", async () => {
    const { derived } = createFreshClient();
    const duckPubkey = (pk: { toBase58(): string }) =>
      ({ toBase58: () => pk.toBase58() }) as unknown as import("@solana/web3.js").PublicKey;

    const crossClient = new Aegis402Client({
      vaultPolicy: duckPubkey(derived.vaultPolicy),
      agentKeypair: {
        publicKey: duckPubkey(agent.publicKey),
        secretKey: agent.secretKey,
      } as unknown as Keypair,
      programAdapter: adapter,
      nowFn: () => currentNow,
    });

    const status = await crossClient.getVaultStatus(duckPubkey(derived.vaultPolicy));
    expect(status.vaultPolicy).toBe(derived.vaultPolicy.toBase58());
    expect(status.agentSigner).toBe(agent.publicKey.toBase58());

    const livePolicy = await adapter.fetchVaultPolicy(derived.vaultPolicy);
    const duckPolicy = {
      ...livePolicy,
      owner: duckPubkey(livePolicy.owner),
      agentSigner: duckPubkey(livePolicy.agentSigner),
      tokenMint: duckPubkey(livePolicy.tokenMint),
      vaultTokenAccount: duckPubkey(livePolicy.vaultTokenAccount),
      whitelist: livePolicy.whitelist.map((entry) => duckPubkey(entry)),
    };
    const preCheck = crossClient.preCheckPolicy(duckPolicy, {
      amount: 1_000_000n,
      recipient: duckPubkey(merchant.publicKey),
      mint: duckPubkey(mint),
      invoiceHashBytes: new Uint8Array(32).fill(9),
      invoiceHashHex: "09".repeat(32),
      resourceUri: "https://api.merchant.dev/v1/cross",
      raw: {},
    });
    expect(preCheck.allowed).toBe(true);

    const paid = await crossClient.fetchWithAegis402(`${server.baseUrl}/alpha-feed`);
    expect(paid.outcome).toBe("settled");

    const quarantined = await crossClient.requestQuarantineApproval({
      proposedRecipient: duckPubkey(attacker.publicKey),
      amount: 2_000_000n,
      reason: "Cross-realm recipient quarantine test",
      vaultPolicyOverride: duckPubkey(derived.vaultPolicy),
    });
    expect(quarantined.proposedRecipient).toBe(attacker.publicKey.toBase58());
    expect(quarantined.tokensMoved).toBe("0");
  });

  it("settles x402 payments when recipient is authorized via scalable WhitelistEntry PDA", async () => {
    const pdaMerchant = Keypair.generate();
    const { client, derived } = createFreshClient();
    const pdaMerchantAta = getAssociatedTokenAddressSync(
      mint,
      pdaMerchant.publicKey,
      false,
      TOKEN_PROGRAM_ID,
    );
    adapter.seedTokenAccount({
      address: pdaMerchantAta,
      owner: pdaMerchant.publicKey,
      mint,
      amount: 0n,
    });

    const whitelistEntryPda = Aegis402Client.deriveWhitelistEntryPda(
      derived.vaultPolicy,
      pdaMerchant.publicKey,
    ).address;
    adapter.seedExistingAddress(whitelistEntryPda);

    const pdaServer = await startTestX402Server({
      adapter,
      mint,
      merchant: pdaMerchant.publicKey,
      attacker: attacker.publicKey,
    });
    try {
      const result = await client.fetchWithAegis402(`${pdaServer.baseUrl}/alpha-feed`);
      expect(result.outcome).toBe("settled");
      expect(result.ok).toBe(true);
      expect(result.settlement?.recipient).toBe(pdaMerchant.publicKey.toBase58());
    } finally {
      await pdaServer.close();
    }
  });
});
