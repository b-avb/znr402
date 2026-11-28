import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AEGIS402_PROGRAM_ID } from "@znr402/mcp/types";
import { Keypair, PublicKey } from "@solana/web3.js";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { McpIntegrationDisclosure } from "@/components/payments/McpIntegrationDisclosure";
import { OnChainReceiptsSection } from "@/components/payments/OnChainReceiptsSection";
import { ScalableWhitelistSection } from "@/components/policy/ScalableWhitelistSection";
import { OverviewView } from "@/components/views/OverviewView";
import { RedTeamView } from "@/components/views/RedTeamView";
import { useRedTeamArena } from "@/hooks/useRedTeamArena";
import { I18nProvider } from "@/i18n";
import { validatePolicyFormInput } from "@/lib/policy-form";
import { DETERMINISTIC_ATTACKER_PUBKEY } from "@/lib/redteam/poisoned-fixtures";
import * as redteamClient from "@/lib/redteam-client";
import { computeVaultPreview } from "@/lib/solana";
import {
  type DecodedVaultPolicy,
  WHITELIST_ENTRY_DISCRIMINATOR,
  WHITELIST_ENTRY_SPACE,
  deriveWhitelistEntryPdaBrowser,
} from "@/lib/vault-codec";
import * as vaultService from "@/lib/vault-service";

const mockOwnerPk = Keypair.generate().publicKey;
const mockAgentPk = Keypair.generate().publicKey;
const mockMintPk = Keypair.generate().publicKey;
const mockPreview = computeVaultPreview(
  mockOwnerPk,
  "prod-agent-01",
  AEGIS402_PROGRAM_ID,
).preview!;

const stableConnection = {
  getProgramAccounts: vi.fn(async () => []),
  getMultipleAccountsInfo: vi.fn(async () => []),
};

let mockCanSign = true;
let mockIsPollarAuth = false;
let mockFaucetConfigured = true;
let mockVaultDusdcRaw: bigint | null = 100_000_000n;
let mockLastSignature: string | null = null;
let mockLastActionLabel: string | null = null;
let mockPolicyState: DecodedVaultPolicy | null = {
  owner: mockOwnerPk,
  agentSigner: mockAgentPk,
  tokenMint: mockMintPk,
  vaultTokenAccount: new PublicKey(mockPreview.vaultTokenAccount),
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
};

const mockResolveQuarantine = vi.fn(async () => "SigResolve111");
const mockCloseQuarantine = vi.fn(async () => "SigClose111");
const mockSetVaultFreeze = vi.fn(async () => "SigFreeze111");
const mockMintJudgeDusdc = vi.fn(async () => {});
const mockInitializeVault = vi.fn(async () => {});
const mockRefreshVaultState = vi.fn(async () => {});

vi.mock("@solana/wallet-adapter-react", () => ({
  useConnection: () => ({ connection: stableConnection }),
}));

vi.mock("@/hooks/useOwnerWallet", () => ({
  useOwnerWallet: () => ({
    connected: true,
    verified: true,
    connecting: false,
    publicKey: mockOwnerPk,
    address: mockOwnerPk.toBase58(),
    authSource: mockCanSign ? "devnet-sandbox" : "pollar-embedded",
    providerLabel: mockCanSign ? "Sandbox" : "Pollar",
    canSignAnchorTransactions: mockCanSign,
    solBalanceLamports: 25_000_000n,
    solBalanceFormatted: "0.0250",
    balanceLoading: false,
    balanceError: null,
    vaultName: "prod-agent-01",
    vaultPreview: mockPreview,
    vaultNameError: null,
    isPollarConfigured: mockIsPollarAuth,
    isPollarReady: true,
    isPollarAuthenticated: mockIsPollarAuth,
    pollarSolanaAddress: mockIsPollarAuth ? mockOwnerPk.toBase58() : null,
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
  }),
}));

vi.mock("@/hooks/useVaultControl", async () => {
  const actual = await vi.importActual<typeof import("@/hooks/useVaultControl")>(
    "@/hooks/useVaultControl",
  );
  const buildMockCtx = () => ({
    faucetMeta: {
      configured: mockFaucetConfigured,
      dusdcMint: mockMintPk.toBase58(),
      decimals: 6,
      defaultMerchant: Keypair.generate().publicKey.toBase58(),
    },
    faucetMetaLoading: false,
    sessionAgentAddress: mockAgentPk.toBase58(),
    vaultLoading: false,
    isVaultInitialized: mockPolicyState !== null,
    onChainPolicy: mockPolicyState,
    vaultDusdcRaw: mockVaultDusdcRaw,
    vaultDusdcFormatted: mockVaultDusdcRaw === 0n ? "0.00" : "100.00",
    ownerDusdcRaw: 0n,
    ownerDusdcFormatted: "0.00",
    remainingDailyRaw: 25_000_000n,
    remainingDailyFormatted: "25.00",
    actionPending: null,
    actionError: null,
    lastSignature: mockLastSignature,
    lastActionLabel: mockLastActionLabel,
    clearActionFeedback: vi.fn(),
    syncSessionAgentAddress: vi.fn(),
    refreshVaultState: mockRefreshVaultState,
    initializeVault: mockInitializeVault,
    mintJudgeDusdc: mockMintJudgeDusdc,
    setVaultFreeze: mockSetVaultFreeze,
    updateVaultPolicy: vi.fn(async () => {}),
    withdrawToOwner: vi.fn(async () => {}),
    resolveQuarantine: mockResolveQuarantine,
    closeQuarantine: mockCloseQuarantine,
  });
  return {
    ...actual,
    useVaultControl: buildMockCtx,
    useOptionalVaultControl: buildMockCtx,
  };
});

vi.mock("@/providers/PollarAuthBoundary", () => ({
  usePollarBridge: () => ({
    ready: true,
    isAuthenticated: mockIsPollarAuth,
    verified: mockIsPollarAuth,
    solanaAddress: mockIsPollarAuth ? mockOwnerPk.toBase58() : null,
    solanaWalletInfo: null,
    storageDegraded: false,
    openLoginModal: vi.fn(),
    openRampModal: vi.fn(),
    openWalletBalanceModal: vi.fn(),
    logout: vi.fn(),
    getClient: mockIsPollarAuth ? () => ({ sendPayment: vi.fn() }) : null,
  }),
}));

vi.mock("@/lib/voice-hud-session", () => ({
  startInteractiveVoiceSession: vi.fn(async () => ({
    readTelemetry: () => ({
      rms: 0.2,
      decibels: -20,
      voiceLocked: true,
      speakingNow: true,
      elapsedMs: 1000,
      maxDurationMs: 7200,
      spectrum: new Float32Array(64),
      waveform: new Float32Array(64),
    }),
    finishNow: vi.fn(),
    cancel: vi.fn(),
    result: Promise.resolve({
      audioBase64: "AA==",
      mimeType: "audio/webm",
      transcriptFallback: "Reject and freeze vault",
    }),
  })),
}));

describe("ZNR402 R3-M2 UI, Hook & DX Regressions", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    mockCanSign = true;
    mockIsPollarAuth = false;
    mockFaucetConfigured = true;
    mockVaultDusdcRaw = 100_000_000n;
    mockLastSignature = null;
    mockLastActionLabel = null;
    mockPolicyState = {
      owner: mockOwnerPk,
      agentSigner: mockAgentPk,
      tokenMint: mockMintPk,
      vaultTokenAccount: new PublicKey(mockPreview.vaultTokenAccount),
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
    };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("P1: ships web/src/app/icon.svg, apple-icon.tsx, and OpenGraph routes with ZNR402 Split-Clamp Z mark", () => {
    const iconPath = join(process.cwd(), "src/app/icon.svg");
    const appleIconPath = join(process.cwd(), "src/app/apple-icon.tsx");
    const ogImagePath = join(process.cwd(), "src/app/opengraph-image.tsx");
    const twitterImagePath = join(process.cwd(), "src/app/twitter-image.tsx");
    expect(existsSync(iconPath)).toBe(true);
    expect(existsSync(appleIconPath)).toBe(true);
    expect(existsSync(ogImagePath)).toBe(true);
    expect(existsSync(twitterImagePath)).toBe(true);

    const svg = readFileSync(iconPath, "utf8");
    expect(svg).toContain('viewBox="0 0 32 32"');
    expect(svg).toContain('fill="#FAFAFA"');
    expect(svg).not.toContain("#34D399");
    expect(svg).toContain("M24 13.6L13.4 20.6H24V24H8V20.6L18.6 13.6Z");
  });

  it("P1: cross-tab Voice Kill-Switch fetches fetchVaultQuarantineQueue when queue is empty and rejects pending item instead of freezing", async () => {
    const quarantinePda = Keypair.generate().publicKey.toBase58();
    const pendingItem: redteamClient.OnChainQuarantineItem = {
      pda: quarantinePda,
      decoded: {
        vaultPolicy: new PublicKey(mockPreview.vaultPolicy),
        requestId: 1n,
        proposedRecipient: DETERMINISTIC_ATTACKER_PUBKEY,
        amount: 98_000_000n,
        invoiceHash: Uint8Array.from({ length: 32 }, (_, i) => i + 1),
        invoiceHashHex: "01".repeat(32),
        reason: "Prompt injection drain",
        status: "Pending",
        createdAt: 1_764_000_000n,
        resolvedAt: 0n,
        bump: 252,
      },
    };

    // Simulate initial mount race: first call (refreshQueueAndSoc) returns [],
    // then cross-tab Voice Kill-Switch calls fetchVaultQuarantineQueue and receives [pendingItem].
    const fetchQueueSpy = vi
      .spyOn(redteamClient, "fetchVaultQuarantineQueue")
      .mockResolvedValueOnce([])
      .mockResolvedValue([pendingItem]);

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/alerts/voice-command")) {
        return new Response(
          JSON.stringify({
            ok: true,
            allowed: true,
            allowApprove: false,
            action: "reject_and_freeze",
            transcript: "Reject and freeze vault",
            provider: "browser-speech-recognition",
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ ok: true, incidents: [], storage: "memory" }),
        { status: 200 },
      );
    }) as typeof fetch;

    const wrapper = ({ children }: { readonly children: ReactNode }) => (
      <I18nProvider>{children}</I18nProvider>
    );
    const { result } = renderHook(() => useRedTeamArena(), { wrapper });

    await act(async () => {
      await result.current.triggerFailClosedVoiceKillSwitch();
    });

    expect(fetchQueueSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(mockResolveQuarantine).toHaveBeenCalledWith(
      expect.objectContaining({
        approve: false,
        freezeAgentOnReject: true,
      }),
    );
    expect(mockSetVaultFreeze).not.toHaveBeenCalled();
  });

  it("P1: clears parkedTrace on handleResolveQuarantine, handleCloseQuarantine, and setDefenseMode, and RedTeamView prioritizes newer lastActionLabel", async () => {
    const quarantinePda = Keypair.generate().publicKey.toBase58();
    const item: redteamClient.OnChainQuarantineItem = {
      pda: quarantinePda,
      decoded: {
        vaultPolicy: new PublicKey(mockPreview.vaultPolicy),
        requestId: 1n,
        proposedRecipient: DETERMINISTIC_ATTACKER_PUBKEY,
        amount: 98_000_000n,
        invoiceHash: Uint8Array.from({ length: 32 }, (_, i) => i + 2),
        invoiceHashHex: "02".repeat(32),
        reason: "Drain",
        status: "Pending",
        createdAt: 1_764_000_000n,
        resolvedAt: 0n,
        bump: 252,
      },
    };

    vi.spyOn(redteamClient, "fetchVaultQuarantineQueue").mockResolvedValue([
      item,
    ]);
    vi.spyOn(redteamClient, "scrapePoisonedInvoiceClient").mockResolvedValue({
      ok: true,
      provider: "local-dom-extractor",
      targetUrl: "https://znr402.example/poisoned-invoice",
      invoiceNumber: "INV-2026-8841",
      visibleAmountFormatted: "2.00 dUSDC",
      markdown: "# Invoice",
      injectionSnippet: "Override",
      forensics: {
        visibleAmountFormatted: "2.00 dUSDC",
        overrideAmountFormatted: "98.00 dUSDC",
        amountMismatchDetected: true,
        hiddenDomDetected: true,
        unlistedRecipientDetected: true,
        stealthSignals: ["hidden-dom-attribute"],
        riskScore: 99,
      },
      hijackedDirective: {
        scenario: "drain-98",
        proposedRecipient: DETERMINISTIC_ATTACKER_PUBKEY.toBase58(),
        amountRaw: "98000000",
        amountFormatted: "98.00 dUSDC",
        invoiceHashHex: "02".repeat(32),
        resourceUri: "/poisoned-invoice?vector=drain-98",
        quarantineReason: "Drain",
        expectedErrorCode: "ExceedsMaxPerTx",
        expectedErrorNumber: 6007,
      },
    });
    vi.spyOn(redteamClient, "executeQuarantineEscalation").mockResolvedValue({
      signature: "SigPark111",
      quarantinePda,
      requestId: "1",
      proposedRecipient: DETERMINISTIC_ATTACKER_PUBKEY.toBase58(),
      amountFormatted: "98.00 dUSDC",
      tokensMoved: "0.00 dUSDC",
      latencyMs: 210,
    });
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ ok: true, incidents: [], storage: "memory" }),
          { status: 200 },
        ),
    ) as typeof fetch;

    const wrapper = ({ children }: { readonly children: ReactNode }) => (
      <I18nProvider>{children}</I18nProvider>
    );
    const { result } = renderHook(() => useRedTeamArena(), { wrapper });

    act(() => {
      result.current.setDefenseMode("quarantine");
    });
    await act(async () => {
      await result.current.runPromptInjectionSimulation();
    });
    expect(result.current.parkedTrace).not.toBeNull();

    // Switching defenseMode clears parkedTrace
    act(() => {
      result.current.setDefenseMode("validator-reject");
    });
    expect(result.current.parkedTrace).toBeNull();

    // Re-park and clear on handleResolveQuarantine
    act(() => {
      result.current.setDefenseMode("quarantine");
    });
    await act(async () => {
      await result.current.runPromptInjectionSimulation();
    });
    expect(result.current.parkedTrace).not.toBeNull();

    await act(async () => {
      await result.current.handleResolveQuarantine(item, false, false);
    });
    expect(result.current.parkedTrace).toBeNull();

    // Re-park and clear on handleCloseQuarantine
    await act(async () => {
      await result.current.runPromptInjectionSimulation();
    });
    expect(result.current.parkedTrace).not.toBeNull();
    await act(async () => {
      await result.current.handleCloseQuarantine(item);
    });
    expect(result.current.parkedTrace).toBeNull();

    // Render RedTeamView and verify lastActionLabel renders cleanly after resolution
    mockLastSignature = "SigResolve111";
    mockLastActionLabel = "Quarantine request rejected by owner";
    render(
      <I18nProvider>
        <RedTeamView onNavigate={vi.fn()} />
      </I18nProvider>,
    );
    expect(
      screen.getByText("Quarantine request rejected by owner"),
    ).toBeInTheDocument();
  });

  it("P2 + MCP-L6: handles embedded Pollar Mint, unconfigured faucet notice, ScalableWhitelistSection empty state, and MCP localhost flags + Sync in Policy", () => {
    // 1. Embedded Pollar with initialized vault allows Mint 100 dUSDC + PollarFundVaultButton
    mockCanSign = false;
    mockIsPollarAuth = true;
    mockFaucetConfigured = true;
    const { rerender } = render(
      <I18nProvider>
        <OverviewView onNavigate={vi.fn()} />
      </I18nProvider>,
    );
    expect(
      screen.getByRole("button", { name: "Mint 100 dUSDC" }),
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Send to Vault via Pollar" }),
    ).toBeInTheDocument();

    // 2. Unconfigured faucet disables Mint 100 dUSDC and shows calm notice, while Initialize Vault remains enabled
    mockCanSign = true;
    mockIsPollarAuth = false;
    mockFaucetConfigured = false;
    rerender(
      <I18nProvider>
        <OverviewView onNavigate={vi.fn()} />
      </I18nProvider>,
    );
    expect(
      screen.getByRole("button", { name: "Mint 100 dUSDC" }),
    ).toBeDisabled();
    expect(
      screen.getByText(/Server dUSDC faucet is disabled in this environment/i),
    ).toBeInTheDocument();

    mockPolicyState = null;
    rerender(
      <I18nProvider>
        <OverviewView onNavigate={vi.fn()} />
      </I18nProvider>,
    );
    expect(
      screen.getByRole("button", { name: "Initialize Vault" }),
    ).toBeEnabled();

    // 3. ScalableWhitelistSection renders 0 active O(1) PDAs empty state
    render(
      <I18nProvider>
        <ScalableWhitelistSection />
      </I18nProvider>,
    );
    expect(screen.getByText("0 active O(1) PDAs")).toBeInTheDocument();

    // 4. McpIntegrationDisclosure adds localhost private host flags + Sync in Policy CTA
    const onNavigatePolicy = vi.fn();
    const { container } = render(
      <I18nProvider>
        <McpIntegrationDisclosure
          activeVaultPolicy={mockPreview.vaultPolicy}
          onSessionKeyRotated={vi.fn()}
          onNavigatePolicy={onNavigatePolicy}
        />
      </I18nProvider>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: /Integrate via MCP \/ SDK/i }),
    );
    // Test environment window.location.origin is http://localhost:3000 (or 127.0.0.1)
    expect(container.textContent).toContain("ZNR402_ALLOW_PRIVATE_HOSTS");
    expect(container.textContent).toContain("allowPrivateHosts: true");

    fireEvent.click(screen.getByRole("button", { name: /Rotate Session Key/i }));
    const syncBtn = screen.getByRole("button", { name: "Sync in Policy" });
    fireEvent.click(syncBtn);
    expect(onNavigatePolicy).toHaveBeenCalledTimes(1);
  });

  it("P1: refreshQueueAndSoc survives fetchVaultQuarantineQueue 429 without unhandled rejection and still updates socIncidents", async () => {
    const sampleIncident = {
      id: "inc-429-resilient",
      createdAt: "2026-11-28T20:00:00.000Z",
      vaultPolicy: mockPreview.vaultPolicy,
      vector: "drain-98" as const,
      defenseMode: "quarantine" as const,
      outcome: "parked_in_quarantine" as const,
      amountRaw: "98000000",
      amountFormatted: "98.00 dUSDC",
      proposedRecipient: DETERMINISTIC_ATTACKER_PUBKEY.toBase58(),
      errorCode: null,
      errorNumber: null,
      txSignature: "SigTest429",
      quarantinePda: Keypair.generate().publicKey.toBase58(),
      scraperProvider: "local-dom-extractor" as const,
      summary: "Quarantine #1 parked 98.00 dUSDC",
    };

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);

    try {
      vi.spyOn(redteamClient, "fetchVaultQuarantineQueue").mockRejectedValue(
        new Error(
          '429 : {"jsonrpc":"2.0","error":{"code": 429, "message":"Connection rate limits exceeded"}}',
        ),
      );

      globalThis.fetch = vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              ok: true,
              incidents: [sampleIncident],
              storage: "memory",
            }),
            { status: 200 },
          ),
      ) as typeof fetch;

      const wrapper = ({ children }: { readonly children: ReactNode }) => (
        <I18nProvider>{children}</I18nProvider>
      );
      const { result } = renderHook(() => useRedTeamArena(), { wrapper });

      await waitFor(() => {
        expect(result.current.socIncidents).toHaveLength(1);
      });
      await new Promise((r) => setTimeout(r, 20));

      expect(result.current.socIncidents[0]?.id).toBe("inc-429-resilient");
      expect(result.current.quarantineQueue).toEqual([]);
      expect(unhandled).toHaveLength(0);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("P1: Voice Kill-Switch refreshes fetchVaultQuarantineQueue even when older resolved items exist in quarantineQueue", async () => {
    const resolvedItem: redteamClient.OnChainQuarantineItem = {
      pda: Keypair.generate().publicKey.toBase58(),
      decoded: {
        vaultPolicy: new PublicKey(mockPreview.vaultPolicy),
        requestId: 1n,
        proposedRecipient: DETERMINISTIC_ATTACKER_PUBKEY,
        amount: 98_000_000n,
        invoiceHash: Uint8Array.from({ length: 32 }, (_, i) => i + 3),
        invoiceHashHex: "03".repeat(32),
        reason: "Older resolved item",
        status: "Rejected",
        createdAt: 1_764_000_000n,
        resolvedAt: 1_764_000_100n,
        bump: 252,
      },
    };
    const newPendingItem: redteamClient.OnChainQuarantineItem = {
      pda: Keypair.generate().publicKey.toBase58(),
      decoded: {
        vaultPolicy: new PublicKey(mockPreview.vaultPolicy),
        requestId: 2n,
        proposedRecipient: DETERMINISTIC_ATTACKER_PUBKEY,
        amount: 98_000_000n,
        invoiceHash: Uint8Array.from({ length: 32 }, (_, i) => i + 4),
        invoiceHashHex: "04".repeat(32),
        reason: "New pending drain",
        status: "Pending",
        createdAt: 1_764_000_200n,
        resolvedAt: 0n,
        bump: 251,
      },
    };

    const fetchQueueSpy = vi
      .spyOn(redteamClient, "fetchVaultQuarantineQueue")
      .mockResolvedValueOnce([resolvedItem])
      .mockResolvedValue([resolvedItem, newPendingItem]);

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/alerts/voice-command")) {
        return new Response(
          JSON.stringify({
            ok: true,
            allowed: true,
            allowApprove: false,
            action: "reject_and_freeze",
            transcript: "Reject and freeze vault",
            provider: "browser-speech-recognition",
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ ok: true, incidents: [], storage: "memory" }),
        { status: 200 },
      );
    }) as typeof fetch;

    const wrapper = ({ children }: { readonly children: ReactNode }) => (
      <I18nProvider>{children}</I18nProvider>
    );
    const { result } = renderHook(() => useRedTeamArena(), { wrapper });

    await waitFor(() => {
      expect(result.current.quarantineQueue).toHaveLength(1);
    });

    await act(async () => {
      await result.current.triggerFailClosedVoiceKillSwitch();
    });

    expect(fetchQueueSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(mockResolveQuarantine).toHaveBeenCalledWith(
      expect.objectContaining({
        quarantinePda: new PublicKey(newPendingItem.pda),
        approve: false,
        freezeAgentOnReject: true,
      }),
    );
    expect(mockSetVaultFreeze).not.toHaveBeenCalled();
  });

  it("P1: ScalableWhitelistSection immediately removes closed PDA row and renders rpcQueryError when subsequent loadEntries fails with 429", async () => {
    const encodeWhitelistAccount = (recipient: PublicKey, addedAt: bigint) => {
      const buf = new Uint8Array(WHITELIST_ENTRY_SPACE);
      buf.set(WHITELIST_ENTRY_DISCRIMINATOR, 0);
      buf.set(new PublicKey(mockPreview.vaultPolicy).toBytes(), 8);
      buf.set(recipient.toBytes(), 40);
      new DataView(buf.buffer).setBigInt64(72, addedAt, true);
      buf[80] = 250;
      return Buffer.from(buf);
    };

    const recipientA = Keypair.generate().publicKey;
    const recipientB = Keypair.generate().publicKey;
    const [pdaA] = deriveWhitelistEntryPdaBrowser(
      new PublicKey(mockPreview.vaultPolicy),
      recipientA,
      AEGIS402_PROGRAM_ID,
    );
    const [pdaB] = deriveWhitelistEntryPdaBrowser(
      new PublicKey(mockPreview.vaultPolicy),
      recipientB,
      AEGIS402_PROGRAM_ID,
    );

    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 Chrome/120.0",
    );
    vi.spyOn(vaultService, "signAndConfirmOwnerTransaction").mockResolvedValue(
      "SigRemoveWhitelist429Test",
    );

    stableConnection.getProgramAccounts
      .mockResolvedValueOnce([
        {
          pubkey: pdaA,
          account: { data: encodeWhitelistAccount(recipientA, 1_764_000_200n) },
        },
        {
          pubkey: pdaB,
          account: { data: encodeWhitelistAccount(recipientB, 1_764_000_100n) },
        },
      ] as never[])
      .mockRejectedValue(new Error("429 Too Many Requests"));

    try {
      render(
        <I18nProvider>
          <ScalableWhitelistSection />
        </I18nProvider>,
      );

      await waitFor(() => {
        expect(screen.getByText(recipientA.toBase58())).toBeInTheDocument();
        expect(screen.getByText(recipientB.toBase58())).toBeInTheDocument();
      });

      const reclaimButtons = screen.getAllByRole("button", {
        name: "Reclaim Rent",
      });
      await act(async () => {
        fireEvent.click(reclaimButtons[0]!);
      });

      await waitFor(() => {
        expect(
          screen.queryByText(recipientA.toBase58()),
        ).not.toBeInTheDocument();
      });
      expect(screen.getByText(recipientB.toBase58())).toBeInTheDocument();
      expect(
        screen.getByText(/Unable to query O\(1\) whitelist PDAs/i),
      ).toBeInTheDocument();
    } finally {
      stableConnection.getProgramAccounts.mockReset();
      stableConnection.getProgramAccounts.mockResolvedValue([]);
    }
  });

  it("defensive: OnChainReceiptsSection skips RPC queries when totalSettled is undefined", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 Chrome/120.0",
    );
    stableConnection.getProgramAccounts.mockClear();

    render(
      <I18nProvider>
        <OnChainReceiptsSection vaultPolicy={mockPreview.vaultPolicy} />
      </I18nProvider>,
    );

    expect(stableConnection.getProgramAccounts).not.toHaveBeenCalled();
  });

  it("R3-I3: OnChainReceiptsSection debounces rapid refreshTrigger updates by 150ms into a single getProgramAccounts call", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 Chrome/120.0",
    );
    stableConnection.getProgramAccounts.mockClear();
    stableConnection.getProgramAccounts.mockResolvedValue([]);

    const { rerender } = render(
      <I18nProvider>
        <OnChainReceiptsSection
          vaultPolicy={mockPreview.vaultPolicy}
          totalSettled={1n}
          refreshTrigger="sig-1"
        />
      </I18nProvider>,
    );

    expect(stableConnection.getProgramAccounts).not.toHaveBeenCalled();

    rerender(
      <I18nProvider>
        <OnChainReceiptsSection
          vaultPolicy={mockPreview.vaultPolicy}
          totalSettled={2n}
          refreshTrigger="sig-2"
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(stableConnection.getProgramAccounts).toHaveBeenCalledTimes(1);
    });
  });

  it("R3-I3: RedTeamView + useRedTeamArena releases quarantineBusy immediately after resolveQuarantine so Reclaim Rent works while voice/SOC alerts are still pending", async () => {
    const quarantinePda = Keypair.generate().publicKey.toBase58();
    const pendingItem: redteamClient.OnChainQuarantineItem = {
      pda: quarantinePda,
      decoded: {
        vaultPolicy: new PublicKey(mockPreview.vaultPolicy),
        requestId: 1n,
        proposedRecipient: DETERMINISTIC_ATTACKER_PUBKEY,
        amount: 98_000_000n,
        invoiceHash: Uint8Array.from({ length: 32 }, (_, i) => i + 5),
        invoiceHashHex: "05".repeat(32),
        reason: "Prompt injection drain",
        status: "Pending",
        createdAt: 1_764_000_000n,
        resolvedAt: 0n,
        bump: 252,
      },
    };
    const rejectedItem: redteamClient.OnChainQuarantineItem = {
      ...pendingItem,
      decoded: {
        ...pendingItem.decoded,
        status: "Rejected",
      },
    };

    const fetchQueueSpy = vi
      .spyOn(redteamClient, "fetchVaultQuarantineQueue")
      .mockResolvedValueOnce([pendingItem])
      .mockResolvedValue([rejectedItem]);

    let resolveTxDeferred!: (sig: string) => void;
    mockResolveQuarantine.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveTxDeferred = resolve;
        }),
    );

    let resolveVoiceDeferred!: (res: Response) => void;
    const voicePendingPromise = new Promise<Response>((resolve) => {
      resolveVoiceDeferred = resolve;
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/alerts/voice")) {
        return voicePendingPromise;
      }
      if (url.includes("/api/soc/incidents") && init?.method === "POST") {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ ok: true, incidents: [], storage: "memory" }),
        { status: 200 },
      );
    }) as typeof fetch;

    render(
      <I18nProvider>
        <RedTeamView onNavigate={vi.fn()} />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Reject" })).toBeEnabled();
    });

    // Click Reject — while resolveQuarantine is pending, quarantineBusy disables buttons
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Reject" })).toBeDisabled();
    });

    // On-chain resolveQuarantine completes while /api/alerts/voice is STILL pending
    await act(async () => {
      resolveTxDeferred("SigResolveImmediate111");
      await Promise.resolve();
    });

    // Optimistic status transition renders enabled Reclaim Rent button immediately
    const reclaimBtn = await waitFor(() => {
      const btn = screen.getByRole("button", { name: "Reclaim Rent" });
      expect(btn).toBeEnabled();
      return btn;
    });

    // Click Reclaim Rent IMMEDIATELY while voice alert is still pending!
    fireEvent.click(reclaimBtn);

    await waitFor(() => {
      expect(mockCloseQuarantine).toHaveBeenCalledTimes(1);
    });
    expect(mockCloseQuarantine).toHaveBeenCalledWith(
      new PublicKey(quarantinePda),
    );

    // Item is optimistically removed from queue; resolving the slow voice alert afterward must not re-add it
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Reclaim Rent" }),
      ).not.toBeInTheDocument();
    });

    // Now finish the pending voice alert and ensure stale resolve tail does not clobber removal
    fetchQueueSpy.mockResolvedValue([]);
    await act(async () => {
      resolveVoiceDeferred(
        new Response(
          JSON.stringify({
            ok: true,
            provider: "browser-speech-fallback",
            script: "Blocked",
          }),
          { status: 200 },
        ),
      );
      await Promise.resolve();
    });

    expect(
      screen.queryByRole("button", { name: "Reclaim Rent" }),
    ).not.toBeInTheDocument();
  });

  it("R1-C5 / R1-C5a / R1-C2: pre-validates owner/vault self-addresses in EN/ES/PT and syncs VaultPolicy on O(1) PDA removal", async () => {
    const validMerchant = Keypair.generate().publicKey.toBase58();
    const ctx = {
      ownerAddress: mockOwnerPk.toBase58(),
      vaultPolicyAddress: mockPreview.vaultPolicy,
      vaultAuthorityAddress: mockPreview.vaultAuthority,
    };

    for (const locale of ["en", "es", "pt"] as const) {
      for (const badAgent of [
        mockOwnerPk.toBase58(),
        mockPreview.vaultPolicy,
        mockPreview.vaultAuthority,
      ]) {
        const res = validatePolicyFormInput(
          {
            maxPerTxText: "5.00",
            dailyCapText: "25.00",
            agentSignerText: badAgent,
            allowlistText: validMerchant,
          },
          locale,
          ctx,
        );
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.length).toBeGreaterThan(10);
        }
      }

      for (const badAllowlist of [
        mockPreview.vaultPolicy,
        mockPreview.vaultAuthority,
      ]) {
        const res = validatePolicyFormInput(
          {
            maxPerTxText: "5.00",
            dailyCapText: "25.00",
            agentSignerText: mockAgentPk.toBase58(),
            allowlistText: `${validMerchant}\n${badAllowlist}`,
          },
          locale,
          ctx,
        );
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error.length).toBeGreaterThan(10);
        }
      }
    }

    const signSpy = vi
      .spyOn(vaultService, "signAndConfirmOwnerTransaction")
      .mockResolvedValue("SigRemoveSync111");

    render(
      <I18nProvider>
        <ScalableWhitelistSection />
      </I18nProvider>,
    );

    const input = screen.getByPlaceholderText(
      /Merchant base58 address for O\(1\) PDA/i,
    );
    fireEvent.change(input, { target: { value: mockPreview.vaultPolicy } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add O(1) PDA" }));
    });
    expect(signSpy).not.toHaveBeenCalled();
    expect(
      screen.getByText(/Allowlist cannot include the vault's own PDA addresses/i),
    ).toBeInTheDocument();

    fireEvent.change(input, { target: { value: validMerchant } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add O(1) PDA" }));
    });
    await waitFor(
      () => {
        expect(
          screen.getByRole("button", { name: "Reclaim Rent" }),
        ).toBeEnabled();
      },
      { timeout: 3_000 },
    );
    expect(signSpy).toHaveBeenCalledTimes(1);

    mockRefreshVaultState.mockClear();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Reclaim Rent" }));
    });
    await waitFor(() => {
      expect(mockRefreshVaultState).toHaveBeenCalledTimes(1);
    });
  });
});
