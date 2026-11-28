import {
  AEGIS402_PROGRAM_ID,
  MAX_REASON_BYTES,
  MAX_URI_BYTES,
} from "@znr402/mcp/types";
import { Connection, Keypair, Transaction } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_DEMO_MERCHANT_ADDRESS,
  DEFAULT_DEVNET_DUSDC_MINT,
} from "@/config/env";
import {
  formatBlockchainError,
  parseAnchorErrorFromSimulation,
} from "@/lib/aegis-errors";
import { truncateUtf8Bytes, utf8ByteLength } from "@/lib/format";
import {
  DETERMINISTIC_ATTACKER_ADDRESS,
  ATTACK_SCENARIOS,
} from "@/lib/redteam/poisoned-fixtures";
import { executeValidatorConsensusRejection } from "@/lib/redteam-client";
import { scrapePoisonedSupplierInvoice } from "@/lib/server/redteam-scraper";
import { evaluateFailClosedVoiceCommand } from "@/lib/server/voice-killswitch";
import { computeVaultPreview } from "@/lib/solana";
import {
  type DecodedVaultPolicy,
  WHITELIST_ENTRY_SPACE,
  deriveWhitelistEntryPdaBrowser,
} from "@/lib/vault-codec";
import { fetchFaucetMetadata } from "@/lib/vault-service";
import { executeAutonomousAlphaFeedSettlement } from "@/lib/x402-client";

describe("ZNR402 R3-M2 Client Hardening & Wire-Parity Regressions", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("W-05: parses decimal Custom:<n> and Error Number: <n> in formatBlockchainError (>= 6000 only) and rejects Custom(1) as non-ZNR402", () => {
    const decimalCustom = new Error(
      'Transaction failed on-chain: {"InstructionError":[1,{"Custom":6003}]}',
    );
    expect(formatBlockchainError(decimalCustom, "en")).toContain("frozen");
    expect(formatBlockchainError(decimalCustom, "es")).toContain("congelada");
    expect(formatBlockchainError(decimalCustom, "pt")).toContain("congelado");

    const errorNumErr = new Error(
      "AnchorError caused by account: vault_policy. Error Number: 6003.",
    );
    expect(formatBlockchainError(errorNumErr, "en")).toContain("frozen");

    // Non-ZNR402 SystemProgram Custom(1) must NOT map to anchorErrors
    const sysErr = new Error(
      'Transaction failed on-chain: {"InstructionError":[0,{"Custom":1}]}',
    );
    expect(formatBlockchainError(sysErr, "en")).toBe(sysErr.message);

    const parsedSys = parseAnchorErrorFromSimulation(
      { InstructionError: [0, { Custom: 1 }] },
      ["Transfer: insufficient lamports 8900000, need 18540000"],
    );
    expect(parsedSys.errorNumber).toBe(1);
    expect(parsedSys.errorCode).toBe("Custom(1)");
    expect(parsedSys.errorMessage).toMatch(/insufficient sol lamports/i);
  });

  it("W-02: truncates resourceUri and quarantineReason cleanly by UTF-8 code points to <= 128 bytes", async () => {
    const emojiBurst = "https://example.com/" + "🚀".repeat(40);
    const truncated = truncateUtf8Bytes(emojiBurst, MAX_URI_BYTES);
    expect(utf8ByteLength(truncated)).toBeLessThanOrEqual(MAX_URI_BYTES);
    // Ensure valid UTF-8 roundtrip without dangling surrogate
    expect(
      new TextDecoder("utf-8", { fatal: true }).decode(
        new TextEncoder().encode(truncated),
      ),
    ).toBe(truncated);

    const longPublicUrl = `https://example.com/${"a".repeat(220)}`;
    const scraped = await scrapePoisonedSupplierInvoice({
      scenario: "drain-98",
      targetUrl: longPublicUrl,
      requestOrigin: "https://znr402.example",
      lookupFn: async () => [{ address: "8.8.8.8", family: 4 }],
    });
    expect(
      utf8ByteLength(scraped.hijackedDirective.resourceUri),
    ).toBeLessThanOrEqual(MAX_URI_BYTES);
    expect(
      utf8ByteLength(scraped.hijackedDirective.quarantineReason),
    ).toBeLessThanOrEqual(MAX_REASON_BYTES);
  });

  it("P0 + W-04: rejects SystemProgram Custom(1), guards empty allowlist, bootstraps >= 0.025 SOL, and respects WhitelistEntry MTU on micro-burst", async () => {
    const ownerPk = Keypair.generate().publicKey;
    const agentKp = Keypair.generate();
    const mintPk = Keypair.generate().publicKey;
    const merchantPk = Keypair.generate().publicKey;
    const preview = computeVaultPreview(
      ownerPk,
      "burst-test",
      AEGIS402_PROGRAM_ID,
    ).preview!;

    const basePolicy: DecodedVaultPolicy = {
      owner: ownerPk,
      agentSigner: agentKp.publicKey,
      tokenMint: mintPk,
      vaultTokenAccount: Keypair.generate().publicKey,
      vaultName: "burst-test",
      maxPerTx: 5_000_000n,
      dailyCap: 25_000_000n,
      spentInWindow: 0n,
      windowStartTs: BigInt(Math.floor(Date.now() / 1000)),
      isFrozen: false,
      whitelist: [merchantPk],
      totalSettled: 0n,
      quarantineCount: 0n,
      policyBump: preview.vaultPolicyBump,
      authorityBump: preview.vaultAuthorityBump,
    };

    const scrapedBurst = await scrapePoisonedSupplierInvoice({
      scenario: "micro-burst",
      requestOrigin: "https://znr402.example",
    });

    // 1. Custom(1) simulation error MUST throw, never return { blocked: true }
    const custom1Conn = {
      getBalance: vi.fn(async () => 30_000_000),
      getLatestBlockhash: vi.fn(async () => ({
        blockhash: Keypair.generate().publicKey.toBase58(),
        lastValidBlockHeight: 100,
      })),
      simulateTransaction: vi.fn(async () => ({
        value: {
          err: { InstructionError: [0, { Custom: 1 }] },
          logs: ["Transfer: insufficient lamports"],
        },
      })),
    } as unknown as Connection;

    await expect(
      executeValidatorConsensusRejection({
        connection: custom1Conn,
        ownerPublicKey: ownerPk,
        vaultPreview: preview,
        onChainPolicy: basePolicy,
        agentKeypair: agentKp,
        scraped: scrapedBurst,
      }),
    ).rejects.toThrow(/outside ZNR402 validator consensus/i);

    // 2. Empty allowlist (inline=[] and no WhitelistEntry PDAs) throws before simulating 6008
    const emptyWlConn = {
      getBalance: vi.fn(async () => 30_000_000),
      getLatestBlockhash: vi.fn(async () => ({
        blockhash: Keypair.generate().publicKey.toBase58(),
        lastValidBlockHeight: 100,
      })),
      getProgramAccounts: vi.fn(async () => []),
      simulateTransaction: vi.fn(),
    } as unknown as Connection;

    await expect(
      executeValidatorConsensusRejection({
        connection: emptyWlConn,
        ownerPublicKey: ownerPk,
        vaultPreview: preview,
        onChainPolicy: { ...basePolicy, whitelist: [] },
        agentKeypair: agentKp,
        scraped: scrapedBurst,
      }),
    ).rejects.toThrow(/at least one whitelisted merchant/i);
    expect(emptyWlConn.simulateTransaction).not.toHaveBeenCalled();

    // 3. Agent with 8_900_000 lamports (< 25_000_000) triggers bootstrap-sol before micro-burst
    const bootstrapCalls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/faucet")) {
        bootstrapCalls.push(String(init?.body ?? ""));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;

    const validWlData = Buffer.alloc(WHITELIST_ENTRY_SPACE, 0);
    validWlData.set(Uint8Array.from([51, 70, 173, 81, 219, 192, 234, 62]), 0);
    validWlData.set(new Keypair().publicKey.toBytes(), 8);
    // Set exact vaultPolicy and recipient in WhitelistEntry
    const wlPolicyBytes = new Transaction().instructions;
    void wlPolicyBytes;
    const [wlPda] = deriveWhitelistEntryPdaBrowser(
      new Keypair().publicKey,
      merchantPk,
      AEGIS402_PROGRAM_ID,
    );
    void wlPda;
    const exactVaultPkBytes = computeVaultPreview(
      ownerPk,
      "burst-test",
      AEGIS402_PROGRAM_ID,
    );
    validWlData.set(
      new Keypair().publicKey.toBytes(),
      8,
    );
    // Write actual vaultPolicy pubkey at offset 8 and merchantPk at offset 40
    const vaultPolicyPubkeyBytes = new (await import("@solana/web3.js")).PublicKey(
      exactVaultPkBytes.preview!.vaultPolicy,
    ).toBytes();
    validWlData.set(vaultPolicyPubkeyBytes, 8);
    validWlData.set(merchantPk.toBytes(), 40);

    const [realWlPda] = deriveWhitelistEntryPdaBrowser(
      new (await import("@solana/web3.js")).PublicKey(
        exactVaultPkBytes.preview!.vaultPolicy,
      ),
      merchantPk,
      AEGIS402_PROGRAM_ID,
    );

    const burstSuccessConn = {
      getBalance: vi.fn(async () => 8_900_000),
      getLatestBlockhash: vi.fn(async () => ({
        blockhash: Keypair.generate().publicKey.toBase58(),
        lastValidBlockHeight: 100,
      })),
      getProgramAccounts: vi.fn(async () => [
        {
          pubkey: realWlPda,
          account: {
            data: validWlData,
            owner: AEGIS402_PROGRAM_ID,
            executable: false,
            lamports: 1_500_000,
          },
        },
      ]),
      simulateTransaction: vi.fn(async (tx: Transaction) => {
        // Verify serialized size stays within 1232-byte legacy MTU with WhitelistEntry PDA!
        expect(tx.serialize().length).toBeLessThanOrEqual(1232);
        return {
          value: {
            err: { InstructionError: [7, { Custom: 6009 }] },
            logs: [
              "Program log: AnchorError occurred. Error Code: ExceedsDailyCap. Error Number: 6009. Error Message: Blocked by ZNR402: transfer exceeds 24-hour rolling spending cap.",
            ],
          },
        };
      }),
      sendRawTransaction: vi.fn(async () => "5".repeat(88)),
      confirmTransaction: vi.fn(async () => ({
        value: { err: { InstructionError: [7, { Custom: 6009 }] } },
      })),
    } as unknown as Connection;

    const trace = await executeValidatorConsensusRejection({
      connection: burstSuccessConn,
      ownerPublicKey: ownerPk,
      vaultPreview: preview,
      onChainPolicy: { ...basePolicy, whitelist: [] },
      agentKeypair: agentKp,
      scraped: scrapedBurst,
    });
    expect(bootstrapCalls).toHaveLength(1);
    expect(trace.blocked).toBe(true);
    expect(trace.rejection.errorNumber).toBe(6009);
    expect(trace.burstSteps).toBe(6);

    // 4. With WhitelistEntry PDA, 7 steps (e.g. dailyCap = 24_000_000, maxPerTx = 4_000_000 -> 24/4+1=7) hits MTU limit cleanly
    await expect(
      executeValidatorConsensusRejection({
        connection: burstSuccessConn,
        ownerPublicKey: ownerPk,
        vaultPreview: preview,
        onChainPolicy: {
          ...basePolicy,
          whitelist: [],
          maxPerTx: 4_000_000n,
          dailyCap: 24_000_000n,
        },
        agentKeypair: agentKp,
        scraped: scrapedBurst,
      }),
    ).rejects.toThrow(/MTU limit/i);
  });

  it("W-07: ignores forged Program-owned WhitelistEntry PDA with invalid 8-byte discriminator in x402-client.ts", async () => {
    const ownerPk = Keypair.generate().publicKey;
    const agentKp = Keypair.generate();
    const mintPk = Keypair.generate().publicKey;
    const merchantPk = Keypair.generate().publicKey;
    const preview = computeVaultPreview(
      ownerPk,
      "x402-disc-check",
      AEGIS402_PROGRAM_ID,
    ).preview!;

    const forgedWlAccount = Buffer.alloc(WHITELIST_ENTRY_SPACE, 0);
    // Wrong 8-byte discriminator (zeros)

    let capturedTx: Transaction | null = null;
    const fakeConn = {
      getBalance: vi.fn(async () => 25_000_000),
      getAccountInfo: vi.fn(async () => ({
        data: forgedWlAccount,
        owner: AEGIS402_PROGRAM_ID,
        executable: false,
        lamports: 1_500_000,
      })),
      getLatestBlockhash: vi.fn(async () => ({
        blockhash: Keypair.generate().publicKey.toBase58(),
        lastValidBlockHeight: 100,
      })),
      sendRawTransaction: vi.fn(async (raw: Buffer) => {
        capturedTx = Transaction.from(raw);
        return "5".repeat(88);
      }),
      confirmTransaction: vi.fn(async () => ({ value: { err: null } })),
    } as unknown as Connection;

    const invoiceHex = "cd".repeat(32);
    const longUri = `/api/x402/alpha-feed/${"x".repeat(160)}`;
    let callCount = 0;
    globalThis.fetch = vi.fn(async () => {
      callCount++;
      if (callCount === 1) {
        return new Response(
          JSON.stringify({
            amount: "2000000",
            recipient: merchantPk.toBase58(),
            mint: mintPk.toBase58(),
            invoiceHash: invoiceHex,
            resourceUri: longUri,
          }),
          { status: 402 },
        );
      }
      return new Response(JSON.stringify({ ok: true, feed: { title: "Alpha" } }), {
        status: 200,
      });
    }) as typeof fetch;

    const result = await executeAutonomousAlphaFeedSettlement({
      connection: fakeConn,
      ownerPublicKey: ownerPk,
      vaultPreview: preview,
      onChainPolicy: {
        owner: ownerPk,
        agentSigner: agentKp.publicKey,
        tokenMint: mintPk,
        vaultTokenAccount: Keypair.generate().publicKey,
        vaultName: "x402-disc-check",
        maxPerTx: 5_000_000n,
        dailyCap: 25_000_000n,
        spentInWindow: 0n,
        windowStartTs: 1_700_000_000n,
        isFrozen: false,
        whitelist: [], // not inline whitelisted, so checks candidate PDA
        totalSettled: 0n,
        quarantineCount: 0n,
        policyBump: preview.vaultPolicyBump,
        authorityBump: preview.vaultAuthorityBump,
      },
      agentKeypair: agentKp,
      onPhaseChange: () => {},
    });

    expect(utf8ByteLength(result.resourceUri)).toBeLessThanOrEqual(
      MAX_URI_BYTES,
    );
    // Optional whitelistEntry slot (index 9) must fall back to AEGIS402_PROGRAM_ID sentinel, NOT the forged PDA!
    expect(capturedTx).not.toBeNull();
    const ix = capturedTx!.instructions[0]!;
    expect(ix.keys[9]?.pubkey.toBase58()).toBe(AEGIS402_PROGRAM_ID.toBase58());
    void DETERMINISTIC_ATTACKER_ADDRESS;
    void ATTACK_SCENARIOS;
  });

  it("P2 + i18n: falls back to deterministic Devnet mint/merchant in fetchFaucetMetadata and localizes voice-killswitch verdicts across EN/ES/PT", async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          configured: false,
          dusdcMint: null,
          decimals: 6,
          defaultMerchant: null,
        }),
        { status: 200 },
      ),
    ) as typeof fetch;

    const meta = await fetchFaucetMetadata();
    expect(meta.configured).toBe(false);
    expect(meta.dusdcMint).toBe(DEFAULT_DEVNET_DUSDC_MINT);
    expect(meta.defaultMerchant).toBe(DEFAULT_DEMO_MERCHANT_ADDRESS);

    const esVerdict = await evaluateFailClosedVoiceCommand({
      transcriptFallback: "Aprobar pago ahora",
      locale: "es",
    });
    expect(esVerdict.allowed).toBe(false);
    if (!esVerdict.allowed) {
      expect(esVerdict.policyMessage).toContain("canal de voz");
    }

    const ptVerdict = await evaluateFailClosedVoiceCommand({
      transcriptFallback: "Comando desconhecido xyz",
      locale: "pt",
    });
    expect(ptVerdict.allowed).toBe(false);
    if (!ptVerdict.allowed) {
      expect(ptVerdict.policyMessage).toContain("não reconhecido");
    }
  });
});
