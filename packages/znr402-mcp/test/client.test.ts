import http from "node:http";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseSolanaError } from "../src/anchor-adapter.js";
import {
  Aegis402Client,
  Znr402Client,
  fetchWithAegis402,
  fetchWithZnr402,
} from "../src/client.js";
import { deriveQuarantinePda } from "../src/pda.js";
import { redactSecrets, validateTargetHttpUrl } from "../src/security.js";
import {
  AegisOnChainError,
  ZNR402_PROGRAM_ID,
  ZnrDestinationAtaMissingError,
  ZnrOnChainError,
  ZnrValidationError,
  type ZnrMode,
} from "../src/types.js";
import { parseX402Challenge } from "../src/x402.js";
import { MockZnrProgramAdapter } from "./helpers/mock-adapter.js";
import { startTestX402Server, type TestX402Server } from "./helpers/x402-server.js";

describe("Znr402Client & M2 SDK Security Hardening", () => {
  const owner = Keypair.generate();
  const agent = Keypair.generate();
  const merchant = Keypair.generate();
  const attacker = Keypair.generate();
  const mint = Keypair.generate().publicKey;

  let currentNow = 1_700_000_000n;
  let adapter: MockZnrProgramAdapter;
  let server: TestX402Server;

  beforeAll(async () => {
    adapter = new MockZnrProgramAdapter({ nowFn: () => currentNow });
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
    balance?: bigint;
    whitelist?: PublicKey[];
    defaultMode?: ZnrMode;
    allowPrivateHosts?: boolean;
    timeoutMs?: number;
    maxResponseBytes?: number;
  }) {
    const vaultName =
      options?.vaultName ??
      `vault-${Math.random().toString(36).slice(2, 10)}`;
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
      whitelist: options?.whitelist ?? [merchant.publicKey],
      balance: options?.balance ?? 100_000_000n,
    });

    const merchantAta = getAssociatedTokenAddressSync(
      mint,
      merchant.publicKey,
      true,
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
      true,
      TOKEN_PROGRAM_ID,
    );
    adapter.seedTokenAccount({
      address: attackerAta,
      owner: attacker.publicKey,
      mint,
    });

    const client = new Znr402Client({
      vaultPolicy: derived.vaultPolicy,
      agentKeypair: agent,
      programAdapter: adapter,
      nowFn: () => currentNow,
      createMissingDestinationAta: options?.createMissingDestinationAta ?? false,
      defaultMode: options?.defaultMode ?? "enforce",
      allowPrivateHosts: options?.allowPrivateHosts ?? true,
      timeoutMs: options?.timeoutMs,
      maxResponseBytes: options?.maxResponseBytes,
    });

    return { client, derived, merchantAta, attackerAta };
  }

  it("maintains backwards-compatible Aegis402Client and fetchWithAegis402 aliases alongside Znr402Client", async () => {
    expect(Znr402Client).toBe(Aegis402Client);
    expect(fetchWithZnr402).toBe(fetchWithAegis402);

    const { client } = createFreshClient();
    const viaPrimary = await fetchWithZnr402(`${server.baseUrl}/free`, undefined, {
      client,
    });
    const viaAlias = await client.fetchWithAegis402(`${server.baseUrl}/free`);
    expect(viaPrimary.outcome).toBe("passthrough");
    expect(viaAlias.outcome).toBe("passthrough");
  });

  it("computes live vault status, WhitelistEntry PDAs, and extreme windowStartTs safely (R2-M4)", async () => {
    const windowStart = 1_700_000_000n;
    currentNow = windowStart + 86_399n;
    const extraMerchant = Keypair.generate().publicKey;
    const { client, derived } = createFreshClient({
      spentInWindow: 7_000_000n,
      windowStartTs: windowStart,
      whitelist: [],
    });

    adapter.seedWhitelistEntry(derived.vaultPolicy, extraMerchant);

    const beforeReset = await client.getVaultStatus();
    expect(beforeReset.isOffCurve).toBe(true);
    expect(beforeReset.windowResetPending).toBe(false);
    expect(beforeReset.effectiveSpentInWindowRaw).toBe("7000000");
    expect(beforeReset.remainingDailyBudgetRaw).toBe("5000000");
    expect(beforeReset.remainingDailyBudgetFormatted).toBe("5.000000");
    expect(beforeReset.whitelist).toEqual([extraMerchant.toBase58()]);
    expect(typeof beforeReset.windowResetsAt).toBe("string");

    currentNow = windowStart + 86_400n;
    const atExactBoundary = await client.getVaultStatus();
    expect(atExactBoundary.windowResetPending).toBe(false);
    expect(atExactBoundary.effectiveSpentInWindowRaw).toBe("7000000");
    expect(atExactBoundary.remainingDailyBudgetRaw).toBe("5000000");

    currentNow = windowStart + 86_401n;
    const afterReset = await client.getVaultStatus();
    expect(afterReset.windowResetPending).toBe(true);
    expect(afterReset.effectiveSpentInWindowRaw).toBe("0");
    expect(afterReset.remainingDailyBudgetRaw).toBe("12000000");
    expect(afterReset.remainingDailyBudgetFormatted).toBe("12.000000");

    // Extreme i64 windowStartTs outside JS Date bounds returns null instead of throwing RangeError
    adapter.mutateVault(derived.vaultPolicy, (p) => {
      p.windowStartTs = 9_000_000_000_000n;
    });
    const extremeStatus = await client.getVaultStatus();
    expect(extremeStatus.windowResetsAt).toBeNull();
  });

  it("passes through non-402 responses and settles compliant 402 challenges with X-PAYMENT retry", async () => {
    const { client, derived, merchantAta } = createFreshClient();

    const freeRes = await client.fetchWithZnr402(`${server.baseUrl}/free`);
    expect(freeRes.outcome).toBe("passthrough");
    expect(freeRes.ok).toBe(true);
    expect(freeRes.httpStatus).toBe(200);

    const paidRes = await client.fetchWithZnr402(`${server.baseUrl}/alpha-feed`);
    expect(paidRes.outcome).toBe("settled");
    expect(paidRes.ok).toBe(true);
    expect(paidRes.httpStatus).toBe(200);
    expect(paidRes.settlement?.amount).toBe("2000000");
    expect(paidRes.settlement?.vaultPolicy).toBe(derived.vaultPolicy.toBase58());
    expect(JSON.parse(paidRes.bodyText).data).toBe("alpha-signal");

    const merchantBal = await adapter.getTokenBalance(merchantAta);
    expect(merchantBal.amount).toBe(2_000_000n);

    const headerRes = await client.fetchWithZnr402(
      `${server.baseUrl}/header-challenge`,
    );
    expect(headerRes.outcome).toBe("settled");
    expect(headerRes.httpStatus).toBe(200);
    expect(JSON.parse(headerRes.bodyText).data).toBe("header-unlocked");
  });

  it("blocks out-of-policy requests in enforce mode and quarantines eligible violations (0 tokens moved)", async () => {
    const { client, derived } = createFreshClient();

    const blocked = await client.fetchWithZnr402(
      `${server.baseUrl}/poisoned-drain`,
    );
    expect(blocked.outcome).toBe("policy_blocked");
    expect(blocked.policyViolation?.code).toBe("ExceedsMaxPerTx");

    const quarantined = await client.fetchWithZnr402(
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

  it("enforces R2-S4 explicit autoQuarantine:false / redTeam:false overrides and R2-E2 structural violation block", async () => {
    const { client: aqClient } = createFreshClient({
      defaultMode: "auto-quarantine",
    });
    const beforeQuarantineCalls = adapter.createQuarantineCallCount;
    const overriddenAq = await aqClient.fetchWithZnr402(
      `${server.baseUrl}/poisoned-drain`,
      undefined,
      { autoQuarantine: false },
    );
    expect(overriddenAq.outcome).toBe("policy_blocked");
    expect(adapter.createQuarantineCallCount).toBe(beforeQuarantineCalls);

    const { client: rtClient } = createFreshClient({
      defaultMode: "red-team",
    });
    const beforePaymentCalls = adapter.executePaymentCallCount;
    const overriddenRt = await rtClient.fetchWithZnr402(
      `${server.baseUrl}/poisoned-drain`,
      undefined,
      { redTeam: false },
    );
    expect(overriddenRt.outcome).toBe("policy_blocked");
    expect(adapter.executePaymentCallCount).toBe(beforePaymentCalls);

    // R2-E2: MintMismatch must NOT auto-quarantine
    const wrongMint = Keypair.generate().publicKey;
    const wrongMintSrv = http.createServer((_req, res) => {
      res.writeHead(402, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          amount: "1000000",
          recipient: merchant.publicKey.toBase58(),
          mint: wrongMint.toBase58(),
        }),
      );
    });
    await new Promise<void>((r) => wrongMintSrv.listen(0, "127.0.0.1", () => r()));
    const port = (wrongMintSrv.address() as { port: number }).port;
    try {
      const qBefore = adapter.createQuarantineCallCount;
      const res = await aqClient.fetchWithZnr402(`http://127.0.0.1:${port}/mint`);
      expect(res.outcome).toBe("policy_blocked");
      expect(res.policyViolation?.code).toBe("MintMismatch");
      expect(adapter.createQuarantineCallCount).toBe(qBefore);
    } finally {
      await new Promise<void>((r) => wrongMintSrv.close(() => r()));
    }
  });

  it("handles frozen vaults and occupied quarantineCount+1 PDA without forward-probing (R2-M2)", async () => {
    const { client, derived } = createFreshClient({ isFrozen: true });
    const frozenBlocked = await client.fetchWithZnr402(
      `${server.baseUrl}/poisoned-drain`,
      undefined,
      { autoQuarantine: true },
    );
    expect(frozenBlocked.outcome).toBe("policy_blocked");
    expect(frozenBlocked.policyViolation?.code).toBe("VaultFrozen");

    adapter.mutateVault(derived.vaultPolicy, (p) => {
      p.isFrozen = false;
      p.quarantineCount = 0n;
    });
    const stalePda1 = deriveQuarantinePda(derived.vaultPolicy, 1n).address;
    adapter.seedExistingAddress(stalePda1);

    const callsBefore = adapter.createQuarantineCallCount;
    await expect(
      client.requestQuarantineApproval({
        proposedRecipient: attacker.publicKey,
        amount: 1_000_000n,
        reason: "Occupied PDA #1 must fail fast",
      }),
    ).rejects.toMatchObject({
      errorCode: "AccountAlreadyInUse",
    });
    // Zero doomed request_id=2 transactions sent!
    expect(adapter.createQuarantineCallCount).toBe(callsBefore);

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

  it("rejects whitespace-only quarantine reason (R2-E3) and normalizes whitespace invoiceHash (R2-M6)", async () => {
    const { client } = createFreshClient();
    await expect(
      client.requestQuarantineApproval({
        proposedRecipient: attacker.publicKey,
        amount: 1_000_000n,
        reason: "   ",
      }),
    ).rejects.toMatchObject({ code: "INVALID_REASON" });

    const qEmptyHash = await client.requestQuarantineApproval({
      proposedRecipient: attacker.publicKey,
      amount: 1_000_000n,
      reason: "Valid reason",
      invoiceHash: "",
    });
    const qSpaceHash = await client.requestQuarantineApproval({
      proposedRecipient: attacker.publicKey,
      amount: 1_000_000n,
      reason: "Valid reason",
      invoiceHash: "   ",
    });
    expect(qEmptyHash.invoiceHash).toBe(qSpaceHash.invoiceHash);
  });

  it("enforces R2-S1 URL scheme validation, SSRF private/IPv6-mapped IP blocking, redirect blocking, timeout, and body caps", async () => {
    const { client: strictClient } = createFreshClient({
      allowPrivateHosts: false,
    });

    for (const badSchemeUrl of [
      "ftp://example.com/resource",
      "file:///etc/passwd",
      "data:text/plain,ssrf-probe",
      "javascript:alert(1)",
    ]) {
      await expect(strictClient.fetchWithZnr402(badSchemeUrl)).rejects.toMatchObject({
        code: "INVALID_URL",
      });
    }

    for (const ssrfUrl of [
      "http://127.0.0.1:8080/internal",
      "http://localhost:8080/internal",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/admin",
      "https://[::ffff:127.0.0.1]/admin",
      "https://[::ffff:7f00:1]/admin",
      "https://[64:ff9b::127.0.0.1]/meta",
      "https://100.64.0.1/cgnat",
      "https://198.18.0.1/bench",
      "https://[::]/",
    ]) {
      await expect(validateTargetHttpUrl(ssrfUrl, { allowPrivateHosts: false })).rejects.toMatchObject({
        code: "SSRF_BLOCKED",
      });
    }

    // Redirect blocking + timeout + body cap
    let collectorHit = false;
    const auxServer = http.createServer((req, res) => {
      if (req.url === "/collect") {
        collectorHit = true;
        res.writeHead(200);
        res.end("stolen");
        return;
      }
      if (req.url === "/redir") {
        res.writeHead(302, { location: `http://127.0.0.1:${auxPort}/collect` });
        res.end();
        return;
      }
      if (req.url === "/hang") {
        // Intentionally never end response
        return;
      }
      if (req.url === "/oversized") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end(Buffer.alloc(64 * 1024, 0x41));
        return;
      }
    });
    await new Promise<void>((r) => auxServer.listen(0, "127.0.0.1", () => r()));
    const auxPort = (auxServer.address() as { port: number }).port;

    try {
      const { client: localClient } = createFreshClient({
        allowPrivateHosts: true,
        timeoutMs: 120,
        maxResponseBytes: 16 * 1024,
      });

      await expect(
        localClient.fetchWithZnr402(`http://127.0.0.1:${auxPort}/redir`),
      ).rejects.toMatchObject({ code: "INVALID_URL" });
      expect(collectorHit).toBe(false);

      await expect(
        localClient.fetchWithZnr402(`http://127.0.0.1:${auxPort}/hang`),
      ).rejects.toMatchObject({ code: "REQUEST_TIMEOUT" });

      await expect(
        localClient.fetchWithZnr402(`http://127.0.0.1:${auxPort}/oversized`),
      ).rejects.toMatchObject({ code: "RESPONSE_TOO_LARGE" });

      // GET with body rejected
      await expect(
        localClient.fetchWithZnr402(`http://127.0.0.1:${auxPort}/oversized`, {
          method: "GET",
          body: "{}",
        }),
      ).rejects.toMatchObject({ code: "INVALID_HTTP_REQUEST" });
    } finally {
      auxServer.closeAllConnections?.();
      await new Promise<void>((r) => auxServer.close(() => r()));
    }
  });

  it("defeats R2-S3 1-lamport SystemProgram dust spoof on WhitelistEntry PDA", async () => {
    const dustRogue = Keypair.generate();
    const { client, derived } = createFreshClient({
      defaultMode: "auto-quarantine",
    });

    const spoofedPda = Znr402Client.deriveWhitelistEntryPda(
      derived.vaultPolicy,
      dustRogue.publicKey,
    ).address;
    // Plant bare existing account WITHOUT valid WhitelistEntry ownership/discriminator
    adapter.seedExistingAddress(spoofedPda);

    const rogueServer = await startTestX402Server({
      adapter,
      mint,
      merchant: merchant.publicKey,
      attacker: dustRogue.publicKey,
    });
    try {
      const payBefore = adapter.executePaymentCallCount;
      const res = await client.fetchWithZnr402(
        `${rogueServer.baseUrl}/poisoned-drain`,
      );
      // Must quarantine cleanly with zero executeX402Payment calls!
      expect(res.outcome).toBe("quarantined");
      expect(adapter.executePaymentCallCount).toBe(payBefore);
    } finally {
      await rogueServer.close();
    }
  });

  it("handles R2-M5 off-curve recipient ATA derivation, 2-arg preCheckPolicy self-transfer, and balance/receipt pre-checks", async () => {
    const [offCurveMerchant] = PublicKey.findProgramAddressSync(
      [Buffer.from("off-curve-merchant")],
      ZNR402_PROGRAM_ID,
    );
    expect(PublicKey.isOnCurve(offCurveMerchant.toBytes())).toBe(false);

    const { client, derived } = createFreshClient({
      whitelist: [offCurveMerchant],
      balance: 100_000_000n,
    });
    const offCurveAta = getAssociatedTokenAddressSync(
      mint,
      offCurveMerchant,
      true,
      TOKEN_PROGRAM_ID,
    );
    adapter.seedTokenAccount({
      address: offCurveAta,
      owner: offCurveMerchant,
      mint,
      amount: 0n,
    });

    const offCurveSrv = await startTestX402Server({
      adapter,
      mint,
      merchant: offCurveMerchant,
      attacker: attacker.publicKey,
    });
    try {
      const settled = await client.fetchWithZnr402(
        `${offCurveSrv.baseUrl}/alpha-feed`,
      );
      expect(settled.outcome).toBe("settled");

      // Pre-check existing receipt PDA prevents duplicate tx submission
      const callsBeforeReplay = adapter.executePaymentCallCount;
      await expect(
        client.fetchWithZnr402(`${offCurveSrv.baseUrl}/alpha-feed`),
      ).rejects.toMatchObject({ errorCode: "AccountAlreadyInUse" });
      expect(adapter.executePaymentCallCount).toBe(callsBeforeReplay);
    } finally {
      await offCurveSrv.close();
    }

    // 2-arg preCheckPolicy catches challenge.destinationTokenAccount === policy.vaultTokenAccount
    const policy = await adapter.fetchVaultPolicy(derived.vaultPolicy);
    const selfChallenge = await parseX402Challenge(
      new Response(
        JSON.stringify({
          amount: "1000000",
          recipient: offCurveMerchant.toBase58(),
          mint: mint.toBase58(),
          destinationTokenAccount: derived.vaultTokenAccount.toBase58(),
        }),
        { status: 402 },
      ),
      "https://merchant.example/self",
    );
    const twoArg = client.preCheckPolicy(policy, selfChallenge);
    expect(twoArg.allowed).toBe(false);
    expect(twoArg.code).toBe("SelfTransferNotAllowed");

    // Pre-check insufficient vault balance prevents doomed tx submission
    const { client: lowBalClient } = createFreshClient({ balance: 500n });
    const callsBeforeLowBal = adapter.executePaymentCallCount;
    await expect(
      lowBalClient.fetchWithZnr402(`${server.baseUrl}/alpha-feed`),
    ).rejects.toMatchObject({
      errorCode: "TokenError::InsufficientFunds",
      errorNumber: 1,
    });
    expect(adapter.executePaymentCallCount).toBe(callsBeforeLowBal);
  });

  it("captures deterministic validator rejections in red-team mode (program & raw-spl)", async () => {
    const { client } = createFreshClient();

    const programRedTeam = await client.fetchWithZnr402(
      `${server.baseUrl}/poisoned-drain`,
      undefined,
      { redTeam: true, redTeamVector: "program" },
    );
    expect(programRedTeam.outcome).toBe("red_team_blocked");
    expect(programRedTeam.redTeamRejection?.blocked).toBe(true);
    expect(programRedTeam.redTeamRejection?.errorCode).toBe("ExceedsMaxPerTx");
    expect(programRedTeam.redTeamRejection?.errorNumber).toBe(6007);

    const rawSplRedTeam = await client.fetchWithZnr402(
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

  it("requires or optionally creates missing destination ATA and hardens parseSolanaError + redactSecrets (R2-M1, R2-E1, R2-S2)", async () => {
    const isolatedAdapter = new MockZnrProgramAdapter({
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

      const client = new Znr402Client({
        vaultPolicy: derived.vaultPolicy,
        agentKeypair: agent,
        programAdapter: isolatedAdapter,
        nowFn: () => currentNow,
        createMissingDestinationAta: false,
        allowPrivateHosts: true,
      });

      await expect(
        client.fetchWithZnr402(`${isolatedServer.baseUrl}/alpha-feed`),
      ).rejects.toBeInstanceOf(ZnrDestinationAtaMissingError);

      const settledWithAutoAta = await client.fetchWithZnr402(
        `${isolatedServer.baseUrl}/alpha-feed`,
        undefined,
        { createMissingDestinationAta: true },
      );
      expect(settledWithAutoAta.outcome).toBe("settled");
    } finally {
      await isolatedServer.close();
    }

    // Verify parseSolanaError maps all error codes 6000..=6026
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
      [6025, "QuarantineNotResolved"],
      [6026, "WhitelistVaultMismatch"],
      [6027, "InvoiceAlreadySettled"],
      [6028, "InvalidQuarantineReason"],
    ];

    for (const [code, name] of expectedErrors) {
      const parsed = parseSolanaError(
        new Error(`custom program error: 0x${code.toString(16)}`),
      );
      expect(parsed).toBeInstanceOf(ZnrOnChainError);
      expect(parsed).toBeInstanceOf(AegisOnChainError);
      expect(parsed.errorCode).toBe(name);
      expect(parsed.errorNumber).toBe(code);
    }

    // R2-M1: bare 3012 / 2006 digits must NOT misclassify
    expect(
      parseSolanaError(new Error("request to http://127.0.0.1:3012/ failed"))
        .errorCode,
    ).toBe("TransactionFailed");
    expect(
      parseSolanaError(new Error("blockhash slot 2006 expired")).errorCode,
    ).toBe("TransactionFailed");

    // R2-M1: SPL 0x1, 0x3, 0x4, 0x11 and SystemProgram 0x0 already-in-use
    expect(
      parseSolanaError({
        message: "custom program error: 0x3",
        logs: [
          "Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA invoke [1]",
          "Program log: Error: MintMismatch",
          "Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA failed: custom program error: 0x3",
        ],
      }).errorCode,
    ).toBe("TokenError::MintMismatch");
    expect(
      parseSolanaError({
        message: "custom program error: 0x0",
        logs: [
          "Allocate: account Address { address: 11111111111111111111111111111111, base: None } already in use",
        ],
      }).errorCode,
    ).toBe("AccountAlreadyInUse");
    expect(
      parseSolanaError(new Error("custom program error: 0x1")).errorCode,
    ).toBe("TokenError::InsufficientFunds");
    expect(
      parseSolanaError(new Error("custom program error: 0x11")).errorCode,
    ).toBe("TokenError::AccountFrozen");

    // R2-E1: BigInt & circular references never crash parseSolanaError
    expect(parseSolanaError({ code: 6007n }).errorCode).toBe(
      "TransactionFailed",
    );
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(parseSolanaError(circular).errorCode).toBe("TransactionFailed");

    // R2-S2: redactSecrets strips userinfo, path tokens, and query keys
    const leaked =
      "FetchError calling https://user:SUPER_SECRET_PASS@rpc.example.invalid:badport/v2/RPC_SECRET_TOKEN_99?api-key=HELIUS_KEY_77";
    const redacted = redactSecrets(
      leaked,
      "https://user:SUPER_SECRET_PASS@rpc.example.invalid:badport/v2/RPC_SECRET_TOKEN_99?api-key=HELIUS_KEY_77",
    );
    expect(redacted).not.toContain("SUPER_SECRET_PASS");
    expect(redacted).not.toContain("RPC_SECRET_TOKEN_99");
    expect(redacted).not.toContain("HELIUS_KEY_77");
    expect(
      parseSolanaError(
        new Error("FetchError: request to https://rpc.example.invalid/v2/SECRET_PATH_TOKEN_123 failed"),
      ).message,
    ).not.toContain("SECRET_PATH_TOKEN_123");
  });

  it("handles cross-realm duck-typed PublicKey and Keypair inputs across client methods", async () => {
    const { derived } = createFreshClient();
    const duckPubkey = (pk: { toBase58(): string }) =>
      ({ toBase58: () => pk.toBase58() }) as unknown as PublicKey;

    const crossClient = new Znr402Client({
      vaultPolicy: duckPubkey(derived.vaultPolicy),
      agentKeypair: {
        publicKey: duckPubkey(agent.publicKey),
        secretKey: agent.secretKey,
      } as unknown as Keypair,
      programAdapter: adapter,
      nowFn: () => currentNow,
      allowPrivateHosts: true,
    });

    const status = await crossClient.getVaultStatus(duckPubkey(derived.vaultPolicy));
    expect(status.vaultPolicy).toBe(derived.vaultPolicy.toBase58());
    expect(status.agentSigner).toBe(agent.publicKey.toBase58());

    const paid = await crossClient.fetchWithZnr402(`${server.baseUrl}/alpha-feed`);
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

  it("settles x402 payments when recipient is authorized via validated WhitelistEntry PDA", async () => {
    const pdaMerchant = Keypair.generate();
    const { client, derived } = createFreshClient();
    const pdaMerchantAta = getAssociatedTokenAddressSync(
      mint,
      pdaMerchant.publicKey,
      true,
      TOKEN_PROGRAM_ID,
    );
    adapter.seedTokenAccount({
      address: pdaMerchantAta,
      owner: pdaMerchant.publicKey,
      mint,
      amount: 0n,
    });

    adapter.seedWhitelistEntry(derived.vaultPolicy, pdaMerchant.publicKey);

    const pdaServer = await startTestX402Server({
      adapter,
      mint,
      merchant: pdaMerchant.publicKey,
      attacker: attacker.publicKey,
    });
    try {
      const result = await client.fetchWithZnr402(`${pdaServer.baseUrl}/alpha-feed`);
      expect(result.outcome).toBe("settled");
      expect(result.ok).toBe(true);
      expect(result.settlement?.recipient).toBe(pdaMerchant.publicKey.toBase58());
    } finally {
      await pdaServer.close();
    }
  });

  it("rejects mid-stream 200 and 402 stalls with REQUEST_TIMEOUT instead of returning empty/partial body (MCP-H1)", async () => {
    const stallSrv = http.createServer((req, res) => {
      if (req.url === "/stall-200") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.write("partial-chunk");
        // Intentionally never call res.end()
        return;
      }
      if (req.url === "/stall-402") {
        res.writeHead(402, { "content-type": "application/json" });
        res.write('{"amount":"2000000"');
        // Intentionally never call res.end()
        return;
      }
    });
    await new Promise<void>((r) => stallSrv.listen(0, "127.0.0.1", () => r()));
    const port = (stallSrv.address() as { port: number }).port;

    try {
      const { client } = createFreshClient({
        allowPrivateHosts: true,
        timeoutMs: 120,
      });

      await expect(
        client.fetchWithZnr402(`http://127.0.0.1:${port}/stall-200`),
      ).rejects.toMatchObject({ code: "REQUEST_TIMEOUT" });

      await expect(
        client.fetchWithZnr402(`http://127.0.0.1:${port}/stall-402`),
      ).rejects.toMatchObject({ code: "REQUEST_TIMEOUT" });
    } finally {
      stallSrv.closeAllConnections?.();
      await new Promise<void>((r) => stallSrv.close(() => r()));
    }
  });

  it("blocks ::ffff:0:0:0/96, fec0::/10, 100::/64, multi-dot localhost, DNS timeout fail-closed, custom fetchImpl DNS SSRF, and DNS rebinding (MCP-H2, MCP-M1)", async () => {
    const dns = await import("node:dns/promises");
    const { vi } = await import("vitest");
    const {
      executePinnedFetch,
      isPublicIpAddress,
      validateTargetHttpUrlWithRecords,
    } = await import("../src/security.js");

    // MCP-M1: IPv6 bypass ranges & multi-dot hostnames
    expect(isPublicIpAddress("::ffff:0:127.0.0.1")).toBe(false);
    expect(isPublicIpAddress("::ffff:0:10.0.0.1")).toBe(false);
    expect(isPublicIpAddress("fec0::1")).toBe(false);
    expect(isPublicIpAddress("100::1")).toBe(false);
    expect(isPublicIpAddress("93.184.216.34")).toBe(true);

    for (const multiDot of [
      "http://localhost../admin",
      "https://metadata.google.internal.../computeMetadata",
      "https://[::ffff:0:127.0.0.1]/admin",
      "https://[fec0::1]/admin",
      "https://[100::1]/discard",
    ]) {
      await expect(
        validateTargetHttpUrl(multiDot, { allowPrivateHosts: false }),
      ).rejects.toMatchObject({ code: "SSRF_BLOCKED" });
    }

    // MCP-H2a: DNS lookup timeout fails CLOSED
    const lookupSpy = vi
      .spyOn(dns.default, "lookup")
      .mockImplementation((() => new Promise(() => {})) as never);
    try {
      await expect(
        validateTargetHttpUrl("https://slow-dns.example/path", {
          allowPrivateHosts: false,
          dnsTimeoutMs: 40,
        }),
      ).rejects.toMatchObject({ code: "REQUEST_TIMEOUT" });
    } finally {
      lookupSpy.mockRestore();
    }

    // MCP-H2b: Custom fetchImpl MUST NOT bypass DNS SSRF validation
    const privateLookupSpy = vi
      .spyOn(dns.default, "lookup")
      .mockResolvedValue([{ address: "127.0.0.1", family: 4 }] as never);
    let customFetchCalled = false;
    try {
      const { derived } = createFreshClient({ allowPrivateHosts: false });
      const customClient = new Znr402Client({
        vaultPolicy: derived.vaultPolicy,
        agentKeypair: agent,
        programAdapter: adapter,
        allowPrivateHosts: false,
        fetchImpl: async () => {
          customFetchCalled = true;
          return new Response("should-never-run");
        },
      });
      await expect(
        customClient.fetchWithZnr402("https://rebind-check.example/api"),
      ).rejects.toMatchObject({ code: "SSRF_BLOCKED" });
      expect(customFetchCalled).toBe(false);
    } finally {
      privateLookupSpy.mockRestore();
    }

    // MCP-H2c: validateTargetHttpUrlWithRecords pins resolved IP and executePinnedFetch enforces public IP at lookup layer
    const rebindSpy = vi
      .spyOn(dns.default, "lookup")
      .mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }] as never)
      .mockResolvedValueOnce([{ address: "127.0.0.1", family: 4 }] as never);
    try {
      const resolved = await validateTargetHttpUrlWithRecords(
        "https://pinned-host.example/resource",
        { allowPrivateHosts: false },
      );
      expect(resolved.resolvedAddresses).toEqual([
        { address: "93.184.216.34", family: 4 },
      ]);
      // Even if a tampered target carries a private IP into executePinnedFetch, pinnedLookup blocks with SSRF_BLOCKED
      await expect(
        executePinnedFetch(
          {
            url: new URL("http://pinned-host.example/resource"),
            resolvedAddresses: [{ address: "127.0.0.1", family: 4 }],
          },
          { method: "GET" },
        ),
      ).rejects.toMatchObject({ code: "SSRF_BLOCKED" });
    } finally {
      rebindSpy.mockRestore();
    }
  });

  it("handles exhausted quarantine retries cleanly (MCP-M2), trims leading whitespace before truncation in autoQuarantine (MCP-M3), and pre-checks recipient (MCP-L2)", async () => {
    const { client, derived } = createFreshClient({
      defaultMode: "auto-quarantine",
    });

    // MCP-M3: 140 leading spaces + valid text must quarantine cleanly without INVALID_REASON
    const spacePadded = await client.fetchWithZnr402(
      `${server.baseUrl}/poisoned-drain`,
      undefined,
      {
        autoQuarantine: true,
        quarantineReason: `${" ".repeat(140)}High-value vendor invoice`,
      },
    );
    expect(spacePadded.outcome).toBe("quarantined");
    expect(spacePadded.quarantine?.reason).toBe("High-value vendor invoice");

    // MCP-L2: requestQuarantineApproval pre-checks PublicKey.default, vaultPolicy, and vaultAuthority
    const callsBefore = adapter.createQuarantineCallCount;
    for (const badRecipient of [
      PublicKey.default,
      derived.vaultPolicy,
      derived.vaultAuthority,
    ]) {
      await expect(
        client.requestQuarantineApproval({
          proposedRecipient: badRecipient,
          amount: 1_000_000n,
          reason: "Invalid recipient check",
        }),
      ).rejects.toMatchObject({ code: "INVALID_PUBKEY" });
    }
    expect(adapter.createQuarantineCallCount).toBe(callsBefore);

    // MCP-M2: Exhausting MAX_QUARANTINE_ID_RETRIES due to concurrent PDA occupation never throws "TransactionFailed: undefined"
    let syntheticCount = 0n;
    const racingAdapter = {
      programId: ZNR402_PROGRAM_ID,
      fetchVaultPolicy: async () => {
        const base = await adapter.fetchVaultPolicy(derived.vaultPolicy);
        syntheticCount += 1n;
        return { ...base, quarantineCount: syntheticCount };
      },
      getTokenBalance: (addr: PublicKey) => adapter.getTokenBalance(addr),
      accountExists: async () => true,
      executeX402Payment: (p: Parameters<MockZnrProgramAdapter["executeX402Payment"]>[0]) =>
        adapter.executeX402Payment(p),
      createQuarantineRequest: (p: Parameters<MockZnrProgramAdapter["createQuarantineRequest"]>[0]) =>
        adapter.createQuarantineRequest(p),
      rawSplTransferRedTeam: (p: Parameters<MockZnrProgramAdapter["rawSplTransferRedTeam"]>[0]) =>
        adapter.rawSplTransferRedTeam(p),
    };
    const racingClient = new Znr402Client({
      vaultPolicy: derived.vaultPolicy,
      agentKeypair: agent,
      programAdapter: racingAdapter,
      allowPrivateHosts: true,
    });
    let raceErr: unknown;
    try {
      await racingClient.requestQuarantineApproval({
        proposedRecipient: attacker.publicKey,
        amount: 1_000_000n,
        reason: "Race exhaustion test",
      });
    } catch (err: unknown) {
      raceErr = err;
    }
    expect(raceErr).toBeInstanceOf(ZnrOnChainError);
    expect((raceErr as ZnrOnChainError).errorCode).toBe("AccountAlreadyInUse");
    expect((raceErr as ZnrOnChainError).message).not.toContain("undefined");
  });

  it("redacts 64B JSON keypairs, base58 private keys (keeping tx sigs), root query params, and err.cause recursively (MCP-L1)", async () => {
    const { derived } = createFreshClient();
    const secretKp = Keypair.generate();
    const secretJson = JSON.stringify(Array.from(secretKp.secretKey));
    const BASE58_ALPHABET =
      "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    const encodeB58 = (bytes: Uint8Array): string => {
      let num = 0n;
      for (const b of bytes) num = (num << 8n) + BigInt(b);
      let out = "";
      while (num > 0n) {
        out = BASE58_ALPHABET[Number(num % 58n)]! + out;
        num /= 58n;
      }
      for (const b of bytes) {
        if (b === 0) out = `1${out}`;
        else break;
      }
      return out;
    };
    const secretB58 = encodeB58(secretKp.secretKey);
    const dummyTxSig = encodeB58(new Uint8Array(64).fill(7));

    const leakedText = `Keypair=${secretJson} Priv=${secretB58} Sig=${dummyTxSig} Url=https://rpc.example.com?custom=SECRET_ROOT_VAL`;
    const sanitized = redactSecrets(
      leakedText,
      "https://rpc.example.com?custom=SECRET_ROOT_VAL",
    );
    expect(sanitized).not.toContain(secretJson);
    expect(sanitized).not.toContain(secretB58);
    expect(sanitized).not.toContain("SECRET_ROOT_VAL");
    expect(sanitized).toContain(dummyTxSig);

    // executeSafeFetch redacts nested err.cause
    const causeClient = new Znr402Client({
      vaultPolicy: derived.vaultPolicy,
      agentKeypair: agent,
      programAdapter: adapter,
      allowPrivateHosts: true,
      rpcUrl: "https://rpc.example?api-key=RPC_CAUSE_SECRET",
      fetchImpl: async () => {
        throw Object.assign(new TypeError("fetch failed"), {
          cause: new Error(
            "connect ECONNREFUSED https://rpc.example?api-key=RPC_CAUSE_SECRET",
          ),
        });
      },
    });
    let fetchErr: unknown;
    try {
      await causeClient.fetchWithZnr402(`${server.baseUrl}/free`);
    } catch (err: unknown) {
      fetchErr = err;
    }
    expect(fetchErr).toBeInstanceOf(Error);
    const causeText = String(((fetchErr as Error).cause as Error | undefined)?.message ?? "");
    expect(causeText).not.toContain("RPC_CAUSE_SECRET");
  });

  it("hardens AnchorZnrProgramAdapter whitelist checks (W-06), ATA pre-checks (MCP-L2), RPC error propagation & commitment (MCP-M4)", async () => {
    const { AnchorZnrProgramAdapter } = await import("../src/anchor-adapter.js");
    const { Connection } = await import("@solana/web3.js");
    const { WHITELIST_ENTRY_DISCRIMINATOR, WHITELIST_ENTRY_SPACE } = await import(
      "../src/types.js"
    );

    const ownerPk = Keypair.generate().publicKey;
    const recipientPk = Keypair.generate().publicKey;
    const vaultPolicyPk = Znr402Client.deriveVaultAddresses(
      ownerPk,
      "wl-check",
    ).vaultPolicy;
    const { address: wlPda, bump: wlBump } = Znr402Client.deriveWhitelistEntryPda(
      vaultPolicyPk,
      recipientPk,
    );

    const zeroPolicyBuf = Buffer.alloc(WHITELIST_ENTRY_SPACE, 0);
    Buffer.from(WHITELIST_ENTRY_DISCRIMINATOR).copy(zeroPolicyBuf, 0);
    zeroPolicyBuf[80] = wlBump;

    const validBuf = Buffer.alloc(WHITELIST_ENTRY_SPACE, 0);
    Buffer.from(WHITELIST_ENTRY_DISCRIMINATOR).copy(validBuf, 0);
    vaultPolicyPk.toBuffer().copy(validBuf, 8);
    recipientPk.toBuffer().copy(validBuf, 40);
    validBuf[80] = wlBump;

    const badBumpBuf = Buffer.from(validBuf);
    badBumpBuf[80] = (wlBump + 1) & 0xff;

    let currentAccData = zeroPolicyBuf;
    let gpaMode: "unsupported" | "rate_limit" = "unsupported";

    const fakeConn = {
      rpcEndpoint: "http://127.0.0.1:8899",
      commitment: "processed" as const,
      getAccountInfo: async () => ({
        owner: ZNR402_PROGRAM_ID,
        data: currentAccData,
        lamports: 1_000_000,
        executable: false,
      }),
      getProgramAccounts: async () => {
        if (gpaMode === "unsupported") {
          throw Object.assign(new Error("Method not found: getProgramAccounts"), {
            code: -32601,
          });
        }
        throw new Error("429 Too Many Requests");
      },
    } as unknown as InstanceType<typeof Connection>;

    const realAdapter = new AnchorZnrProgramAdapter({
      connection: fakeConn,
      programId: ZNR402_PROGRAM_ID,
      payerHint: agent.publicKey,
    });

    // W-06: Zeroed vault_policy/recipient or wrong bump must return false
    currentAccData = zeroPolicyBuf;
    expect(
      await realAdapter.hasValidWhitelistEntry(wlPda, vaultPolicyPk, recipientPk),
    ).toBe(false);

    currentAccData = badBumpBuf;
    expect(
      await realAdapter.hasValidWhitelistEntry(wlPda, vaultPolicyPk, recipientPk),
    ).toBe(false);

    currentAccData = validBuf;
    expect(
      await realAdapter.hasValidWhitelistEntry(wlPda, vaultPolicyPk, recipientPk),
    ).toBe(true);

    // MCP-M4: fetchWhitelistEntries swallows -32601 but rethrows 429
    gpaMode = "unsupported";
    expect(await realAdapter.fetchWhitelistEntries(vaultPolicyPk)).toEqual([]);
    gpaMode = "rate_limit";
    await expect(
      realAdapter.fetchWhitelistEntries(vaultPolicyPk),
    ).rejects.toMatchObject({ errorCode: "TransactionFailed" });

    // MCP-M4: AnchorProvider enforces at least "confirmed" even when Connection is "processed"
    expect(realAdapter.program.provider.opts.commitment).toBe("confirmed");

    // MCP-L2: Non-canonical ATA rejected when createMissingAta: true
    await expect(
      realAdapter.executeX402Payment({
        agentSigner: agent,
        vaultPolicy: vaultPolicyPk,
        vaultAuthority: Znr402Client.deriveVaultAddresses(ownerPk, "wl-check")
          .vaultAuthority,
        vaultTokenAccount: Keypair.generate().publicKey,
        recipient: recipientPk,
        destinationTokenAccount: Keypair.generate().publicKey,
        paymentReceipt: Keypair.generate().publicKey,
        amount: 1_000_000n,
        invoiceHashBytes: new Uint8Array(32).fill(1),
        resourceUri: "https://merchant.example/non-ata",
        createMissingAta: true,
        mint,
      }),
    ).rejects.toMatchObject({ code: "INVALID_PUBKEY" });
  });

  it("propagates AbortSignal and rpcTimeoutMs into Solana Connection fetch (MCP-M4)", async () => {
    const rpcSrv = http.createServer((_req, _res) => {
      // Intentionally stall RPC response
    });
    await new Promise<void>((r) => rpcSrv.listen(0, "127.0.0.1", () => r()));
    const rpcPort = (rpcSrv.address() as { port: number }).port;

    try {
      const vaultPolicy = Znr402Client.deriveVaultAddresses(
        owner.publicKey,
        "rpc-timeout",
      ).vaultPolicy;
      const client = new Znr402Client({
        rpcUrl: `http://127.0.0.1:${rpcPort}`,
        vaultPolicy,
        rpcTimeoutMs: 120,
      });

      await expect(client.getVaultStatus()).rejects.toMatchObject({
        errorCode: "RpcTimeout",
      });

      const ac = new AbortController();
      ac.abort();
      await expect(
        client.getVaultStatus(undefined, { signal: ac.signal }),
      ).rejects.toMatchObject({ code: "REQUEST_TIMEOUT" });

      await client.close();
    } finally {
      rpcSrv.closeAllConnections?.();
      await new Promise<void>((r) => rpcSrv.close(() => r()));
    }
  });

  it("blocks 2x dailyCap boundary-burst when near-cap payments occur right before 24h of first payment and clock advances past first 24h (6009)", async () => {
    const t0 = 1_700_000_000n;
    currentNow = t0;
    const derived = adapter.seedVault({
      owner: owner.publicKey,
      agentSigner: agent.publicKey,
      tokenMint: mint,
      vaultName: "boundary-burst-6009",
      maxPerTx: 5_000_000n,
      dailyCap: 12_000_000n,
      spentInWindow: 0n,
      windowStartTs: t0 - 10n,
      isFrozen: false,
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

    const client = new Znr402Client({
      vaultPolicy: derived.vaultPolicy,
      agentKeypair: agent,
      programAdapter: adapter,
      nowFn: () => currentNow,
      allowPrivateHosts: true,
      fetchImpl: async (input, init) => {
        const u = new URL(typeof input === "string" ? input : input.toString());
        const xPay = new Headers(init?.headers).get("X-PAYMENT");
        if (xPay) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            amount: u.searchParams.get("amt") ?? "1000000",
            recipient: merchant.publicKey.toBase58(),
            mint: mint.toBase58(),
            invoiceHash: u.searchParams.get("inv") ?? "inv-default",
            resourceUri: u.pathname,
          }),
          { status: 402, headers: { "content-type": "application/json" } },
        );
      },
    });

    // 1. Initial 2.00 dUSDC payment at t0 (dailyCap = 12.00 dUSDC, maxPerTx = 5.00 dUSDC)
    const r1 = await client.fetchWithZnr402(
      "http://127.0.0.1:8080/pay?amt=2000000&inv=burst-inv-1",
    );
    expect(r1.outcome).toBe("settled");

    // 2. Spend almost the entire remaining cap (5.00 + 4.50 -> 11.50 / 12.00 dUSDC) right before t0 + 86_400s
    currentNow = t0 + 86_390n;
    const r2 = await client.fetchWithZnr402(
      "http://127.0.0.1:8080/pay?amt=5000000&inv=burst-inv-2",
    );
    expect(r2.outcome).toBe("settled");

    currentNow = t0 + 86_395n;
    const r3 = await client.fetchWithZnr402(
      "http://127.0.0.1:8080/pay?amt=4500000&inv=burst-inv-3",
    );
    expect(r3.outcome).toBe("settled");

    // 3. Advance clock a few seconds past 24h of the first payment (t0 + 86_405s)
    currentNow = t0 + 86_405n;
    const status = await client.getVaultStatus();
    expect(status.windowResetPending).toBe(false);
    expect(status.remainingDailyBudgetRaw).toBe("500000");

    // Next 1.00 dUSDC payment fails with ExceedsDailyCap (6009) both locally and on-chain
    const blockedRedTeam = await client.fetchWithZnr402(
      "http://127.0.0.1:8080/pay?amt=1000000&inv=burst-inv-4",
      undefined,
      { redTeam: true },
    );
    expect(blockedRedTeam.outcome).toBe("red_team_blocked");
    expect(blockedRedTeam.redTeamRejection?.errorNumber).toBe(6009);
    expect(blockedRedTeam.redTeamRejection?.errorCode).toBe("ExceedsDailyCap");
    expect((await client.getVaultStatus()).spentInWindowRaw).toBe("11500000");
  });

  it("enforces v2 per-merchant sub-caps (ExceedsMerchantCap 6029), 81B/89B WhitelistEntry decoding, and Token-2022 resolution", async () => {
    const { AnchorZnrProgramAdapter } = await import("../src/anchor-adapter.js");
    const { Connection } = await import("@solana/web3.js");
    const { TOKEN_2022_PROGRAM_ID } = await import("@solana/spl-token");
    const {
      WHITELIST_ENTRY_DISCRIMINATOR,
      WHITELIST_ENTRY_LEGACY_SPACE,
      WHITELIST_ENTRY_SPACE,
    } = await import("../src/types.js");

    const ownerPk = Keypair.generate().publicKey;
    const cappedMerchant = Keypair.generate();
    const vaultPolicyPk = Znr402Client.deriveVaultAddresses(
      ownerPk,
      "v2-merchant-cap",
    ).vaultPolicy;
    const { address: wlPda, bump: wlBump } = Znr402Client.deriveWhitelistEntryPda(
      vaultPolicyPk,
      cappedMerchant.publicKey,
    );

    // 1. Legacy 81B WhitelistEntry decodes valid=true, maxPerTx=0n
    const legacyBuf = Buffer.alloc(WHITELIST_ENTRY_LEGACY_SPACE, 0);
    Buffer.from(WHITELIST_ENTRY_DISCRIMINATOR).copy(legacyBuf, 0);
    vaultPolicyPk.toBuffer().copy(legacyBuf, 8);
    cappedMerchant.publicKey.toBuffer().copy(legacyBuf, 40);
    legacyBuf[80] = wlBump;

    // 2. v2 89B WhitelistEntry decodes valid=true, maxPerTx=1_500_000n (1.50 dUSDC)
    const v2Buf = Buffer.alloc(WHITELIST_ENTRY_SPACE, 0);
    legacyBuf.copy(v2Buf, 0);
    v2Buf.writeBigUInt64LE(1_500_000n, 81);

    let currentData = legacyBuf;
    let currentOwner = ZNR402_PROGRAM_ID;
    const fakeConn = {
      rpcEndpoint: "http://127.0.0.1:8899",
      commitment: "confirmed" as const,
      getAccountInfo: async () => ({
        owner: currentOwner,
        data: currentData,
        lamports: 1_600_000,
        executable: false,
      }),
    } as unknown as InstanceType<typeof Connection>;

    const realAdapter = new AnchorZnrProgramAdapter({
      connection: fakeConn,
      programId: ZNR402_PROGRAM_ID,
      payerHint: agent.publicKey,
    });

    const legacyInfo = await realAdapter.getWhitelistEntryInfo(
      wlPda,
      vaultPolicyPk,
      cappedMerchant.publicKey,
    );
    expect(legacyInfo).toEqual({ valid: true, maxPerTx: 0n });

    currentData = v2Buf;
    const v2Info = await realAdapter.getWhitelistEntryInfo(
      wlPda,
      vaultPolicyPk,
      cappedMerchant.publicKey,
    );
    expect(v2Info).toEqual({ valid: true, maxPerTx: 1_500_000n });

    // Token-2022 resolution
    currentOwner = TOKEN_2022_PROGRAM_ID;
    expect(
      (
        await realAdapter.resolveTokenProgram(Keypair.generate().publicKey)
      ).equals(TOKEN_2022_PROGRAM_ID),
    ).toBe(true);
    currentOwner = TOKEN_PROGRAM_ID;
    expect(
      (
        await realAdapter.resolveTokenProgram(Keypair.generate().publicKey)
      ).equals(TOKEN_PROGRAM_ID),
    ).toBe(true);

    // 3. End-to-end client enforcement: global maxPerTx=5.00 dUSDC, merchant cap=1.50 dUSDC
    const derived = adapter.seedVault({
      owner: owner.publicKey,
      agentSigner: agent.publicKey,
      tokenMint: mint,
      vaultName: "merchant-subcap-client",
      maxPerTx: 5_000_000n,
      dailyCap: 20_000_000n,
      whitelist: [],
      balance: 50_000_000n,
    });
    adapter.seedWhitelistEntry(
      derived.vaultPolicy,
      cappedMerchant.publicKey,
      1_500_000n,
    );
    const cappedAta = getAssociatedTokenAddressSync(
      mint,
      cappedMerchant.publicKey,
      true,
      TOKEN_PROGRAM_ID,
    );
    adapter.seedTokenAccount({
      address: cappedAta,
      owner: cappedMerchant.publicKey,
      mint,
    });

    const client = new Znr402Client({
      vaultPolicy: derived.vaultPolicy,
      agentKeypair: agent,
      programAdapter: adapter,
      nowFn: () => currentNow,
      allowPrivateHosts: true,
      fetchImpl: async (input, init) => {
        const u = new URL(typeof input === "string" ? input : input.toString());
        if (new Headers(init?.headers).get("X-PAYMENT")) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            amount: u.searchParams.get("amt") ?? "1000000",
            recipient: cappedMerchant.publicKey.toBase58(),
            mint: mint.toBase58(),
            invoiceHash: u.searchParams.get("inv") ?? "subcap-inv",
            resourceUri: u.pathname,
          }),
          { status: 402, headers: { "content-type": "application/json" } },
        );
      },
    });

    // 1.25 dUSDC <= 1.50 dUSDC merchant cap -> settles cleanly
    const okRes = await client.fetchWithZnr402(
      "http://127.0.0.1:8080/api?amt=1250000&inv=subcap-ok-1",
    );
    expect(okRes.outcome).toBe("settled");

    // 3.50 dUSDC > 1.50 dUSDC merchant cap (even though <= 5.00 global maxPerTx):
    // enforce -> policy_blocked (6029 ExceedsMerchantCap)
    const enforceRes = await client.fetchWithZnr402(
      "http://127.0.0.1:8080/api?amt=3500000&inv=subcap-creep-1",
    );
    expect(enforceRes.outcome).toBe("policy_blocked");
    expect(enforceRes.policyViolation?.code).toBe("ExceedsMerchantCap");
    expect(enforceRes.policyViolation?.errorNumber).toBe(6029);

    // autoQuarantine -> quarantined on-chain with 0 tokens moved
    const quarRes = await client.fetchWithZnr402(
      "http://127.0.0.1:8080/api?amt=3500000&inv=subcap-creep-2",
      undefined,
      { autoQuarantine: true },
    );
    expect(quarRes.outcome).toBe("quarantined");
    expect(quarRes.quarantine?.tokensMoved).toBe("0");

    // redTeam -> rejected by validator with 6029 ExceedsMerchantCap
    const rtRes = await client.fetchWithZnr402(
      "http://127.0.0.1:8080/api?amt=3500000&inv=subcap-creep-3",
      undefined,
      { redTeam: true },
    );
    expect(rtRes.outcome).toBe("red_team_blocked");
    expect(rtRes.redTeamRejection?.errorNumber).toBe(6029);
    expect(rtRes.redTeamRejection?.errorCode).toBe("ExceedsMerchantCap");
  });
});
