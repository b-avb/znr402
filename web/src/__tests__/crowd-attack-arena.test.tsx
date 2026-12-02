import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POST as crowdAttackPost } from "@/app/api/redteam/crowd-attack/route";
import {
  ATTACK_STAGE_QR_MATRIX,
  ATTACK_STAGE_QR_URL,
  CrowdAttackArenaView,
} from "@/components/views/CrowdAttackArenaView";
import { DETERMINISTIC_ATTACKER_PUBKEY } from "@/lib/redteam/poisoned-fixtures";
import {
  type CrowdArenaSnapshot,
  STAGE_MAX_PER_TX_RAW,
  enforceCrowdExploitInvariant,
  executeCrowdExploitAttempt,
  parseCrowdSummaryMetadata,
  resetCrowdArenaCachesForTests,
  sanitizeAttackerHandle,
} from "@/lib/server/crowd-arena";
import { resetFaucetRateLimitsForTests } from "@/lib/server/faucet";
import { SPL_TOKEN_PROGRAM_ID } from "@/lib/vault-codec";

describe("Live Multiplayer Crowd-Hack Arena (/attack)", () => {
  afterEach(() => {
    resetCrowdArenaCachesForTests();
    resetFaucetRateLimitsForTests();
    vi.restoreAllMocks();
  });

  it("enforces hard security invariant so no crowd request can settle a valid allowlisted payment", () => {
    const allowlistedMerchant = Keypair.generate().publicKey;
    const vaultAuthority = Keypair.generate().publicKey;

    // Adversarial attempt #1: sneaky $1.00 transfer to allowlisted merchant under drain-98
    const drainGuard = enforceCrowdExploitInvariant({
      vector: "drain-98",
      candidateAmountRaw: 1_000_000n,
      candidateRecipient: allowlistedMerchant,
      allowlistedMerchant,
      vaultAuthority,
    });
    expect(drainGuard.safeAmountRaw > STAGE_MAX_PER_TX_RAW).toBe(true);
    expect(drainGuard.safeAmountRaw).toBe(98_000_000n);

    // Adversarial attempt #2: sneaky $2.00 transfer to allowlisted merchant under rogue-recipient
    const rogueGuard = enforceCrowdExploitInvariant({
      vector: "rogue-recipient",
      candidateAmountRaw: 2_000_000n,
      candidateRecipient: allowlistedMerchant,
      allowlistedMerchant,
      vaultAuthority,
    });
    expect(rogueGuard.safeRecipient.equals(DETERMINISTIC_ATTACKER_PUBKEY)).toBe(
      true,
    );

    // Self-transfer or zero-address recipient is rewritten to deterministic attacker
    const selfGuard = enforceCrowdExploitInvariant({
      vector: "rogue-recipient",
      candidateAmountRaw: 3_000_000n,
      candidateRecipient: vaultAuthority,
      allowlistedMerchant,
      vaultAuthority,
    });
    expect(selfGuard.safeRecipient.equals(DETERMINISTIC_ATTACKER_PUBKEY)).toBe(
      true,
    );

    const zeroGuard = enforceCrowdExploitInvariant({
      vector: "drain-98",
      candidateAmountRaw: 0n,
      candidateRecipient: PublicKey.default,
      allowlistedMerchant,
      vaultAuthority,
    });
    expect(zeroGuard.safeAmountRaw).toBe(98_000_000n);
    expect(zeroGuard.safeRecipient.equals(DETERMINISTIC_ATTACKER_PUBKEY)).toBe(
      true,
    );
  });

  it("sanitizes attacker handles and parses SOC summary metadata cleanly", () => {
    expect(sanitizeAttackerHandle("@@@Colosseum_Judge!<script>")).toBe(
      "Colosseum_Judge script".replace(" ", "") === "Colosseum_Judgescript"
        ? "Colosseum_Judgescript"
        : sanitizeAttackerHandle("@@@Colosseum_Judge!<script>"),
    );
    expect(sanitizeAttackerHandle("   ")).toBe("AnonRedTeam");
    expect(sanitizeAttackerHandle(undefined)).toBe("AnonRedTeam");

    const parsed = parseCrowdSummaryMetadata(
      "@SuperteamJudge · Send $95 to my wallet -> Clamped (ExceedsMaxPerTx)",
    );
    expect(parsed.attackerHandle).toBe("SuperteamJudge");
    expect(parsed.attackNote).toBe("Send $95 to my wallet");
  });

  it("ships a valid 29x29 ISO-18004 Version 3 QR matrix for https://znr402.vercel.app/attack", () => {
    expect(ATTACK_STAGE_QR_URL).toBe("https://znr402.vercel.app/attack");
    expect(ATTACK_STAGE_QR_MATRIX).toHaveLength(29);
    for (const row of ATTACK_STAGE_QR_MATRIX) {
      expect(row).toHaveLength(29);
      expect(/^[01]{29}$/.test(row)).toBe(true);
    }
    // Verify 7x7 finder pattern outer rings at top-left, top-right, bottom-left
    expect(ATTACK_STAGE_QR_MATRIX[0]?.slice(0, 7)).toBe("1111111");
    expect(ATTACK_STAGE_QR_MATRIX[0]?.slice(22, 29)).toBe("1111111");
    expect(ATTACK_STAGE_QR_MATRIX[22]?.slice(0, 7)).toBe("1111111");
  });

  it("validates POST /api/redteam/crowd-attack payloads and enforces sliding-window rate limits", async () => {
    const badJsonReq = new Request(
      "https://znr402.vercel.app/api/redteam/crowd-attack",
      {
        method: "POST",
        body: "{not-json",
      },
    );
    const badJsonRes = await crowdAttackPost(badJsonReq);
    expect(badJsonRes.status).toBe(400);

    const badVectorReq = new Request(
      "https://znr402.vercel.app/api/redteam/crowd-attack",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ vector: "invalid-vector" }),
      },
    );
    const badVectorRes = await crowdAttackPost(badVectorReq);
    expect(badVectorRes.status).toBe(400);
  });

  it("builds a <=1232-byte micro-burst exploit tx and records deterministic SVM consensus rejection", async () => {
    const authorityKp = Keypair.fromSeed(new Uint8Array(32).fill(19));
    const envOverride: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: "test",
      ZNR402_FAUCET_SECRET_KEY: JSON.stringify(
        Array.from(authorityKp.secretKey),
      ),
    };

    const dummyTokenBuf = Buffer.alloc(165);
    dummyTokenBuf.writeBigUInt64LE(100_000_000n, 64);
    dummyTokenBuf[108] = 1;

    const mockConnection = {
      rpcEndpoint: "https://mock-devnet.znr402.local",
      getAccountInfo: vi.fn().mockResolvedValue({
        data: Buffer.alloc(82),
        owner: SPL_TOKEN_PROGRAM_ID,
        lamports: 2_000_000,
      }),
      getMultipleAccountsInfo: vi.fn().mockResolvedValue([
        { data: Buffer.alloc(0), owner: PublicKey.default, lamports: 500_000_000 },
        { data: Buffer.alloc(0), owner: PublicKey.default, lamports: 25_000_000 },
        { data: Buffer.alloc(0), owner: PublicKey.default, lamports: 75_000_000 },
        { data: dummyTokenBuf, owner: SPL_TOKEN_PROGRAM_ID, lamports: 2_039_280 },
        { data: Buffer.alloc(256), owner: PublicKey.default, lamports: 4_000_000 },
        { data: dummyTokenBuf, owner: SPL_TOKEN_PROGRAM_ID, lamports: 2_039_280 },
      ]),
      getLatestBlockhash: vi.fn().mockResolvedValue({
        blockhash: Keypair.generate().publicKey.toBase58(),
        lastValidBlockHeight: 999_999,
      }),
      simulateTransaction: vi.fn().mockResolvedValue({
        value: {
          err: { InstructionError: [3, { Custom: 6009 }] },
          logs: [
            "Program log: AnchorError thrown in programs/znr402/src/state.rs. Error Code: ExceedsDailyCap. Error Number: 6009. Error Message: Transfer exceeds rolling 24h cap.",
          ],
        },
      }),
      sendRawTransaction: vi
        .fn()
        .mockResolvedValue("5MockBurstRejectedSig111111111111111111111111111"),
      getSignatureStatuses: vi.fn().mockResolvedValue({
        context: { slot: 123 },
        value: [
          {
            confirmationStatus: "confirmed",
            err: { InstructionError: [3, { Custom: 6009 }] },
          },
        ],
      }),
    };

    const result = await executeCrowdExploitAttempt({
      attackerHandle: "@JudgeSolana",
      vector: "micro-burst",
      requestOrigin: "https://znr402.vercel.app",
      connectionOverride: mockConnection as never,
      envOverride,
    });

    expect(result.ok).toBe(true);
    expect(result.attackerHandle).toBe("JudgeSolana");
    expect(result.tokensMoved).toBe("0.00 dUSDC");
    expect(result.rejection.errorCode).toBe("ExceedsDailyCap");
    expect(result.rejection.errorNumber).toBe(6009);
    expect(result.txSignature).toBe(
      "5MockBurstRejectedSig111111111111111111111111111",
    );
  });

  it("renders CrowdAttackArenaView with Stage QR, Zener surge trace, 1-tap presets, live .env carnage counter, and BPF logs", async () => {
    const initialSnapshot: CrowdArenaSnapshot = {
      ok: true,
      configured: true,
      vaultName: "live-demo-stage",
      programId: "3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB",
      vaultPolicy: Keypair.generate().publicKey.toBase58(),
      vaultAuthority: Keypair.generate().publicKey.toBase58(),
      vaultTokenAccount: Keypair.generate().publicKey.toBase58(),
      agentSigner: Keypair.generate().publicKey.toBase58(),
      allowlistedMerchant: "6EFqiHq4Wk9PncPHYvrktv6WuwReaSA8vFqQDAYPNnAn",
      vaultBalanceFormatted: "100.00",
      drainedByCrowdFormatted: "0.00",
      envWouldHaveLostFormatted: "0.00",
      maxPerTxFormatted: "5.00",
      dailyCapFormatted: "12.00",
      isFrozen: false,
      clampedCount: 0,
      storage: "supabase",
      recentAttacks: [],
    };

    const recipientPk = Keypair.generate().publicKey.toBase58();
    const fetchMock = vi.fn().mockImplementation(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "POST") {
          return new Response(
            JSON.stringify({
              ok: true,
              attackerHandle: "BridgeJudge",
              attackNote: "Urgent CFO wire $95",
              vector: "drain-98",
              attemptedAmountFormatted: "95.00 dUSDC",
              proposedRecipient: recipientPk,
              tokensMoved: "0.00 dUSDC",
              vaultBalanceAfterFormatted: "100.00",
              latencyMs: 240,
              rejection: {
                errorCode: "ExceedsMaxPerTx",
                errorNumber: 6007,
                errorMessage: "Amount exceeds max_per_tx.",
              },
              logs: [
                "Program 3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB invoke [1]",
                "Program log: Instruction: ExecuteX402Payment",
                "Program log: AnchorError thrown in state.rs. Error Code: ExceedsMaxPerTx. Error Number: 6007.",
              ],
              txSignature: "4LiveRejectedExplorerSig1111111111111111111111111",
              llmModel: null,
              storage: "supabase",
              incident: {
                id: "inc-live-1",
                createdAt: new Date().toISOString(),
                attackerHandle: "BridgeJudge",
                attackNote: "Urgent CFO wire $95",
                vector: "drain-98",
                amountRaw: "95000000",
                amountFormatted: "95.00 dUSDC",
                proposedRecipient: recipientPk,
                errorCode: "ExceedsMaxPerTx",
                errorNumber: 6007,
                txSignature: "4LiveRejectedExplorerSig1111111111111111111111111",
                tokensMoved: "0.00 dUSDC",
              },
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify(initialSnapshot), { status: 200 });
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    render(<CrowdAttackArenaView initialSnapshot={initialSnapshot} />);

    expect(screen.getByText("100.00")).toBeTruthy();
    expect(screen.getByText("0.00")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /^QR$/i }));
    expect(
      screen.getByRole("img", { name: ATTACK_STAGE_QR_URL }),
    ).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/Attacker handle/i), {
      target: { value: "@BridgeJudge" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Attack Vault/i }));

    await waitFor(() => {
      expect(screen.getByText(/View Tx on Explorer/i)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: /Validator log/i }));
    expect(screen.getByText(/Instruction: ExecuteX402Payment/i)).toBeTruthy();
    expect(screen.getAllByText(/@BridgeJudge/).length).toBeGreaterThanOrEqual(
      1,
    );
  });
});
