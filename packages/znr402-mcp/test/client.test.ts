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
});
