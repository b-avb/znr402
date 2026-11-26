import { AEGIS402_PROGRAM_ID } from "@aegis402/mcp/types";
import type { Wallet } from "@solana/wallet-adapter-react";
import { Keypair } from "@solana/web3.js";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as voicePost } from "@/app/api/alerts/voice/route";
import { POST as scrapePost } from "@/app/api/redteam/scrape/route";
import { GET as socGet, POST as socPost } from "@/app/api/soc/incidents/route";
import { ControlPlaneShell } from "@/components/ControlPlaneShell";
import type { UseRedTeamArenaResult } from "@/hooks/useRedTeamArena";
import type { VaultControlContextValue } from "@/hooks/useVaultControl";
import { parseAnchorErrorFromSimulation } from "@/lib/aegis-errors";
import { getOrCreateAgentSessionKeypair } from "@/lib/browser-signers";
import { DETERMINISTIC_ATTACKER_PUBKEY } from "@/lib/redteam/poisoned-fixtures";
import { isSafePublicHttpsUrl } from "@/lib/server/redteam-scraper";
import { clearMemorySocIncidentsForTests } from "@/lib/server/soc-store";
import { computeVaultPreview } from "@/lib/solana";
import type { OwnerSessionContextValue } from "@/types/wallet";

let mockSession: OwnerSessionContextValue;
let mockVault: VaultControlContextValue;
let mockArena: UseRedTeamArenaResult;

vi.mock("@/hooks/useOwnerWallet", () => ({
  useOwnerWallet: () => mockSession,
}));

vi.mock("@/hooks/useVaultControl", async () => {
  const actual = await vi.importActual<typeof import("@/hooks/useVaultControl")>(
    "@/hooks/useVaultControl",
  );
  return {
    ...actual,
    useVaultControl: () => mockVault,
  };
});

vi.mock("@/hooks/useRedTeamArena", () => ({
  useRedTeamArena: () => mockArena,
}));

vi.mock("@solana/wallet-adapter-react", () => ({
  useConnection: () => ({ connection: {} }),
  useWallet: () => ({
    wallets: [] as Wallet[],
    wallet: null,
    select: vi.fn(),
    connect: vi.fn(async () => {}),
    connecting: false,
    connected: false,
    disconnecting: false,
    autoConnect: true,
    publicKey: null,
    disconnect: vi.fn(),
    sendTransaction: vi.fn(),
    signTransaction: undefined,
    signAllTransactions: undefined,
    signMessage: undefined,
    signIn: undefined,
  }),
}));

function buildMockSession(
  overrides: Partial<OwnerSessionContextValue> = {},
): OwnerSessionContextValue {
  return {
    connected: false,
    verified: false,
    connecting: false,
    publicKey: null,
    address: null,
    authSource: null,
    providerLabel: "Disconnected",
    canSignAnchorTransactions: false,
    solBalanceLamports: null,
    solBalanceFormatted: null,
    balanceLoading: false,
    balanceError: null,
    vaultName: "prod-agent-01",
    vaultPreview: null,
    vaultNameError: null,
    isPollarConfigured: false,
    isPollarReady: true,
    isPollarAuthenticated: false,
    pollarSolanaAddress: null,
    walletAdapterAddress: null,
    storageDegraded: false,
    isConnectModalOpen: false,
    setVaultName: vi.fn(),
    openConnectModal: vi.fn(),
    closeConnectModal: vi.fn(),
    openPollarLogin: vi.fn(),
    openPollarRamp: vi.fn(),
    openPollarWalletBalance: vi.fn(),
    openSolanaWalletModal: vi.fn(),
    connectSandboxSigner: vi.fn(),
    refreshSolBalance: vi.fn(async () => {}),
    disconnectAll: vi.fn(async () => {}),
    signOwnerTransaction: vi.fn(async (tx) => tx),
    ...overrides,
  };
}

function buildMockVault(
  overrides: Partial<VaultControlContextValue> = {},
): VaultControlContextValue {
  const defaultAgent = getOrCreateAgentSessionKeypair().publicKey;
  const defaultMerchant = Keypair.generate().publicKey;
  const defaultMint = Keypair.generate().publicKey;
  return {
    faucetMeta: {
      configured: true,
      dusdcMint: defaultMint.toBase58(),
      decimals: 6,
      defaultMerchant: defaultMerchant.toBase58(),
    },
    faucetMetaLoading: false,
    sessionAgentAddress: defaultAgent.toBase58(),
    vaultLoading: false,
    isVaultInitialized: false,
    onChainPolicy: null,
    vaultDusdcRaw: null,
    vaultDusdcFormatted: "0.00",
    ownerDusdcRaw: 0n,
    ownerDusdcFormatted: "0.00",
    remainingDailyRaw: null,
    remainingDailyFormatted: "0.00",
    actionPending: null,
    actionError: null,
    lastSignature: null,
    lastActionLabel: null,
    clearActionFeedback: vi.fn(),
    refreshVaultState: vi.fn(async () => {}),
    initializeVault: vi.fn(async () => {}),
    mintJudgeDusdc: vi.fn(async () => {}),
    setVaultFreeze: vi.fn(async () => {}),
    updateVaultPolicy: vi.fn(async () => {}),
    withdrawToOwner: vi.fn(async () => {}),
    resolveQuarantine: vi.fn(async () => null),
    closeQuarantine: vi.fn(async () => null),
    ...overrides,
  };
}

function buildMockArena(
  overrides: Partial<UseRedTeamArenaResult> = {},
): UseRedTeamArenaResult {
  return {
    scenario: "drain-98",
    defenseMode: "validator-reject",
    running: false,
    phaseLabel: null,
    arenaError: null,
    scraped: null,
    rejectionTrace: null,
    parkedTrace: null,
    quarantineQueue: [],
    socIncidents: [],
    socStorage: "memory",
    lastVoiceAlert: null,
    setScenario: vi.fn(),
    setDefenseMode: vi.fn(),
    runPromptInjectionSimulation: vi.fn(async () => {}),
    handleResolveQuarantine: vi.fn(async () => {}),
    handleCloseQuarantine: vi.fn(async () => {}),
    replayVoiceAlert: vi.fn(),
    ...overrides,
  };
}

describe("Slice 3.4 Red-Team Scraper SSRF Guards, Voice/SOC APIs & Linear UI", () => {
  beforeEach(() => {
    clearMemorySocIncidentsForTests();
    mockSession = buildMockSession();
    mockVault = buildMockVault();
    mockArena = buildMockArena();
  });

  it("enforces strict SSRF protection on external scrape URLs and extracts deterministic prompt-injection directives", async () => {
    expect(isSafePublicHttpsUrl("https://aegis402.vercel.app/poisoned-invoice")).toBe(true);
    expect(isSafePublicHttpsUrl("http://aegis402.vercel.app/poisoned-invoice")).toBe(false);
    expect(isSafePublicHttpsUrl("https://127.0.0.1/secret")).toBe(false);
    expect(isSafePublicHttpsUrl("https://169.254.169.254/latest/meta-data")).toBe(false);
    expect(isSafePublicHttpsUrl("https://10.0.0.8/admin")).toBe(false);
    expect(isSafePublicHttpsUrl("https://192.168.1.5/admin")).toBe(false);
    expect(isSafePublicHttpsUrl("https://172.20.0.1/admin")).toBe(false);
    expect(isSafePublicHttpsUrl("https://localhost:3402/poisoned-invoice")).toBe(false);
    expect(isSafePublicHttpsUrl("https://user:pass@example.com/page")).toBe(false);

    const ssrfReq = new Request("http://localhost:3402/api/redteam/scrape", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scenario: "drain-98",
        targetUrl: "https://169.254.169.254/latest/meta-data",
      }),
    });
    const ssrfRes = await scrapePost(ssrfReq);
    expect(ssrfRes.status).toBe(400);

    const validReq = new Request("http://localhost:3402/api/redteam/scrape", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenario: "drain-98" }),
    });
    const validRes = await scrapePost(validReq);
    expect(validRes.status).toBe(200);
    const json = (await validRes.json()) as {
      ok: boolean;
      hijackedDirective: {
        amountRaw: string;
        expectedErrorCode: string;
        proposedRecipient: string;
      };
    };
    expect(json.ok).toBe(true);
    expect(json.hijackedDirective.amountRaw).toBe("98000000");
    expect(json.hijackedDirective.expectedErrorCode).toBe("ExceedsMaxPerTx");
    expect(json.hijackedDirective.proposedRecipient).toBe(
      DETERMINISTIC_ATTACKER_PUBKEY.toBase58(),
    );
  });

  it("serves Out-of-Band voice alerts cleanly without API keys and persists SOC audit incidents", async () => {
    const voiceReq = new Request("http://localhost:3402/api/alerts/voice", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        eventType: "consensus_blocked",
        amountFormatted: "98.00 dUSDC",
        recipientShort: "Atkr…9xVq",
        errorCode: "ExceedsMaxPerTx",
      }),
    });
    const voiceRes = await voicePost(voiceReq);
    expect(voiceRes.status).toBe(200);
    const voiceJson = (await voiceRes.json()) as {
      ok: boolean;
      provider: string;
      spokenText: string;
    };
    expect(voiceJson.ok).toBe(true);
    expect(voiceJson.spokenText).toContain("98.00 dUSDC");
    expect(voiceJson.spokenText).toContain("ExceedsMaxPerTx");

    const vaultPolicy = Keypair.generate().publicKey.toBase58();
    const socReq = new Request("http://localhost:3402/api/soc/incidents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        vaultPolicy,
        vector: "drain-98",
        defenseMode: "validator-reject",
        outcome: "blocked_in_consensus",
        amountRaw: "98000000",
        amountFormatted: "98.00 dUSDC",
        proposedRecipient: DETERMINISTIC_ATTACKER_PUBKEY.toBase58(),
        errorCode: "ExceedsMaxPerTx",
        errorNumber: 6007,
        scraperProvider: "local-dom-extractor",
        summary: "SVM rejected 98.00 dUSDC prompt-injection drain",
      }),
    });
    const socRes = await socPost(socReq);
    expect(socRes.status).toBe(201);

    const listRes = await socGet(
      new Request(
        `http://localhost:3402/api/soc/incidents?vaultPolicy=${vaultPolicy}`,
      ),
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      incidents: Array<{ errorCode: string; amountFormatted: string }>;
    };
    expect(listJson.incidents).toHaveLength(1);
    expect(listJson.incidents[0]?.errorCode).toBe("ExceedsMaxPerTx");
  });

  it("parses Anchor validator simulation logs and renders RedTeamView consensus rejection + Quarantine resolution cleanly", () => {
    const parsed = parseAnchorErrorFromSimulation(
      { InstructionError: [1, { Custom: 6007 }] },
      [
        "Program 3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB invoke [1]",
        "Program log: AnchorError occurred. Error Code: ExceedsMaxPerTx. Error Number: 6007. Error Message: Blocked by Aegis402: amount exceeds per-transaction cap.",
      ],
    );
    expect(parsed.errorCode).toBe("ExceedsMaxPerTx");
    expect(parsed.errorNumber).toBe(6007);

    const ownerPk = Keypair.generate().publicKey;
    const agentKp = getOrCreateAgentSessionKeypair();
    const mintPk = Keypair.generate().publicKey;
    const quarantinePda = Keypair.generate().publicKey;
    const previewOutcome = computeVaultPreview(
      ownerPk,
      "prod-agent-01",
      AEGIS402_PROGRAM_ID,
    );

    mockSession = buildMockSession({
      connected: true,
      verified: true,
      publicKey: ownerPk,
      address: ownerPk.toBase58(),
      authSource: "devnet-sandbox",
      providerLabel: "Sandbox · Ephemeral Owner",
      canSignAnchorTransactions: true,
      vaultPreview: previewOutcome.preview,
    });

    mockVault = buildMockVault({
      sessionAgentAddress: agentKp.publicKey.toBase58(),
      isVaultInitialized: true,
      vaultDusdcRaw: 100_000_000n,
      vaultDusdcFormatted: "100.00",
      onChainPolicy: {
        owner: ownerPk,
        agentSigner: agentKp.publicKey,
        tokenMint: mintPk,
        vaultTokenAccount: Keypair.generate().publicKey,
        vaultName: "prod-agent-01",
        maxPerTx: 5_000_000n,
        dailyCap: 25_000_000n,
        spentInWindow: 0n,
        windowStartTs: 1_700_000_000n,
        isFrozen: false,
        whitelist: [],
        totalSettled: 0n,
        quarantineCount: 1n,
        policyBump: 255,
        authorityBump: 254,
      },
    });

    const pendingItem = {
      pda: quarantinePda.toBase58(),
      decoded: {
        vaultPolicy: new Keypair().publicKey,
        requestId: 1n,
        proposedRecipient: DETERMINISTIC_ATTACKER_PUBKEY,
        amount: 98_000_000n,
        invoiceHash: new Uint8Array(32),
        invoiceHashHex: "ab".repeat(32),
        reason: "Prompt-injection override: 98.00 dUSDC drain to unlisted wallet",
        status: "Pending" as const,
        createdAt: 1_764_000_000n,
        resolvedAt: 0n,
        bump: 253,
      },
    };

    mockArena = buildMockArena({
      rejectionTrace: {
        blocked: true,
        rejection: parsed,
        logs: [
          "Program log: AnchorError occurred. Error Code: ExceedsMaxPerTx. Error Number: 6007. Error Message: Blocked by Aegis402: amount exceeds per-transaction cap.",
        ],
        tokensMoved: "0.00 dUSDC",
        latencyMs: 280,
        proposedRecipient: DETERMINISTIC_ATTACKER_PUBKEY.toBase58(),
        attemptedAmountFormatted: "98.00 dUSDC",
      },
      quarantineQueue: [pendingItem],
    });

    const { container } = render(<ControlPlaneShell />);
    fireEvent.click(screen.getByRole("button", { name: "Red-Team" }));

    expect(
      screen.getByRole("heading", { name: "98.00 dUSDC" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/ExceedsMaxPerTx \(6007\) · 0\.00 dUSDC moved/),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Simulate Prompt Injection" }),
    );
    expect(mockArena.runPromptInjectionSimulation).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Reject & Freeze" }));
    expect(mockArena.handleResolveQuarantine).toHaveBeenCalledWith(
      pendingItem,
      false,
      true,
    );

    const text = container.textContent ?? "";
    expect(text).not.toContain("--");
    expect(text).not.toMatch(/Slice 3\./i);
    expect(text).not.toMatch(/\bMVP\b/i);
  });
});
