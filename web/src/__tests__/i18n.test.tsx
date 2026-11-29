import { AEGIS402_PROGRAM_ID } from "@znr402/mcp/types";
import type { Wallet } from "@solana/wallet-adapter-react";
import { Keypair } from "@solana/web3.js";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ControlPlaneShell } from "@/components/ControlPlaneShell";
import { resolvePaymentReadiness } from "@/components/payments/payment-readiness";
import { PoisonedInvoiceContent } from "@/components/redteam/PoisonedInvoiceContent";
import type { UseRedTeamArenaResult } from "@/hooks/useRedTeamArena";
import type { VaultControlContextValue } from "@/hooks/useVaultControl";
import type { UseX402PaymentResult } from "@/hooks/useX402Payment";
import {
  getMessages,
  I18nProvider,
  LOCALE_STORAGE_KEY,
  resetFallbackLocaleForTests,
  SUPPORTED_LOCALES,
} from "@/i18n";
import { formatBlockchainError } from "@/lib/aegis-errors";
import { validatePolicyFormInput } from "@/lib/policy-form";
import {
  buildSecurityAlertSpeech,
  formatPhoneticBrandForElevenLabs,
} from "@/lib/server/voice-alert";
import { computeVaultPreview } from "@/lib/solana";
import type { OwnerSessionContextValue } from "@/types/wallet";

let mockSession: OwnerSessionContextValue;
let mockVault: VaultControlContextValue;
let mockX402: UseX402PaymentResult;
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

vi.mock("@/hooks/useX402Payment", () => ({
  useX402Payment: () => mockX402,
}));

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
  const defaultAgent = Keypair.generate().publicKey;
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
    refreshVaultState: vi.fn(async () => null),
    initializeVault: vi.fn(async () => {}),
    mintJudgeDusdc: vi.fn(async () => {}),
    setVaultFreeze: vi.fn(async () => null),
    updateVaultPolicy: vi.fn(async () => {}),
    withdrawToOwner: vi.fn(async () => {}),
    resolveQuarantine: vi.fn(async () => null),
    closeQuarantine: vi.fn(async () => null),
    ...overrides,
  };
}

function collectCatalogStrings(node: unknown, out: string[] = []): string[] {
  if (typeof node === "string") {
    out.push(node);
    return out;
  }
  if (typeof node === "function") {
    const sample = (node as (...args: unknown[]) => string)(
      "10.00",
      420,
    );
    out.push(sample);
    return out;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      collectCatalogStrings(item, out);
    }
    return out;
  }
  if (node && typeof node === "object") {
    for (const val of Object.values(node)) {
      collectCatalogStrings(val, out);
    }
  }
  return out;
}

describe("i18n Localization System (EN / ES / PT)", () => {
  beforeEach(() => {
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    resetFallbackLocaleForTests();
    mockSession = buildMockSession();
    mockVault = buildMockVault();
    mockX402 = {
      phase: "idle",
      settling: false,
      phaseLabel: null,
      paymentError: null,
      trace: null,
      settleAlphaFeed: vi.fn(async () => {}),
      resetPaymentState: vi.fn(),
    };
    mockArena = {
      scenario: "drain-98",
      defenseMode: "validator-reject",
      customTargetUrl: "",
      running: false,
      quarantineBusy: false,
      voiceListening: false,
      voiceHudOpen: false,
      voiceHudPhase: "idle",
      voiceHudTranscript: null,
      voiceHudDetail: null,
      voiceHudTelemetryReader: null,
      voiceStatusBanner: null,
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
      setCustomTargetUrl: vi.fn(),
      runPromptInjectionSimulation: vi.fn(async () => {}),
      handleResolveQuarantine: vi.fn(async () => null),
      handleCloseQuarantine: vi.fn(async () => {}),
      triggerFailClosedVoiceKillSwitch: vi.fn(async () => {}),
      finishVoiceCaptureNow: vi.fn(),
      retryVoiceKillSwitch: vi.fn(),
      closeVoiceHud: vi.fn(),
      replayVoiceAlert: vi.fn(),
    };
  });

  it("validates complete EN, ES, and PT catalogs with zero forbidden tokens", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const catalog = getMessages(locale);
      const strings = collectCatalogStrings(catalog);
      expect(strings.length).toBeGreaterThan(140);

      for (const entry of strings) {
        expect(entry.trim().length).toBeGreaterThan(0);
        expect(entry).not.toContain("--");
        expect(entry).not.toMatch(/Slice 3\./i);
        expect(entry).not.toMatch(/\bMVP\b/i);
        expect(entry).not.toMatch(/\bRoadmap\b/i);
        expect(entry).not.toMatch(/\.env\.local/i);
        expect(entry).not.toMatch(/NEXT_PUBLIC_/);
      }
    }
  });

  it("switches live across EN, ES, and PT in ControlPlaneShell, persists to localStorage, and updates html[lang]", async () => {
    mockSession = buildMockSession({ isConnectModalOpen: true });

    const { unmount } = render(
      <I18nProvider>
        <ControlPlaneShell />
      </I18nProvider>,
    );

    const enBtn = screen.getByRole("button", { name: "English (EN)" });
    const esBtn = screen.getByRole("button", { name: "Español (ES)" });
    const ptBtn = screen.getByRole("button", { name: "Português (PT)" });

    // Default EN
    expect(enBtn).toHaveAttribute("aria-pressed", "true");
    expect(document.documentElement.lang).toBe("en");
    expect(
      screen.getByRole("heading", {
        name: "Same hijacked agent: 98.00 lost with a .env key, 0.00 with ZNR402.",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("dialog", { name: "Connect Owner Wallet" }),
    ).toBeInTheDocument();

    // Switch to Spanish (ES)
    fireEvent.click(esBtn);
    expect(esBtn).toHaveAttribute("aria-pressed", "true");
    expect(document.documentElement.lang).toBe("es");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("es");

    expect(
      screen.getByRole("heading", {
        name: "El mismo agente secuestrado: pierde 98.00 con llave en .env y 0.00 con ZNR402.",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("dialog", { name: "Conectar Billetera Propietaria" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Políticas" }));
    expect(
      screen.getByRole("heading", { name: "Políticas de Gasto" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Pagos" }));
    expect(
      screen.getByRole("heading", { name: "Pagos x402" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Seguridad" }));
    expect(
      screen.getByRole("heading", { name: "Modelo de Seguridad" }),
    ).toBeInTheDocument();

    // Switch to Portuguese (PT)
    fireEvent.click(ptBtn);
    expect(ptBtn).toHaveAttribute("aria-pressed", "true");
    expect(document.documentElement.lang).toBe("pt");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("pt");

    expect(
      screen.getByRole("heading", { name: "Modelo de Segurança" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Endereços" }));
    expect(
      screen.getByRole("heading", { name: "Endereços do Cofre" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Visão Geral" }));
    expect(
      screen.getByRole("heading", {
        name: "Firewall on-chain para carteiras de agentes IA",
      }),
    ).toBeInTheDocument();

    // Unmount and remount to verify localStorage hydration restores PT on default Judge Brief landing
    unmount();
    mockSession = buildMockSession({ isConnectModalOpen: false });
    render(
      <I18nProvider>
        <ControlPlaneShell />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("heading", {
          name: "O mesmo agente sequestrado: perde 98.00 com chave em .env e 0.00 com ZNR402.",
        }),
      ).toBeInTheDocument();
    });
    expect(document.documentElement.lang).toBe("pt");
  });

  it("localizes validation errors, readiness status, Anchor errors, voice alerts, and /poisoned-invoice across EN, ES, and PT", () => {
    // 1. Policy validation
    const invalidForm = {
      maxPerTxText: "0",
      dailyCapText: "25",
      agentSignerText: "",
      allowlistText: "",
    };
    const resEn = validatePolicyFormInput(invalidForm, "en");
    const resEs = validatePolicyFormInput(invalidForm, "es");
    const resPt = validatePolicyFormInput(invalidForm, "pt");
    expect(resEn.ok).toBe(false);
    expect(resEs.ok).toBe(false);
    expect(resPt.ok).toBe(false);
    if (!resEn.ok && !resEs.ok && !resPt.ok) {
      expect(resEn.error).toContain("greater than zero");
      expect(resEs.error).toContain("mayor a cero");
      expect(resPt.error).toContain("maior que zero");
    }

    // 2. Payment readiness
    const readinessEs = resolvePaymentReadiness({
      isVaultInitialized: false,
      vaultLoading: false,
      onChainPolicy: null,
      vaultDusdcRaw: null,
      vaultDusdcFormatted: "0.00",
      remainingDailyRaw: null,
      sessionAgentAddress: "",
      locale: "es",
    });
    expect(readinessEs.statusText).toBe("Bóveda no desplegada en Devnet");

    const readinessPt = resolvePaymentReadiness({
      isVaultInitialized: false,
      vaultLoading: false,
      onChainPolicy: null,
      vaultDusdcRaw: null,
      vaultDusdcFormatted: "0.00",
      remainingDailyRaw: null,
      sessionAgentAddress: "",
      locale: "pt",
    });
    expect(readinessPt.statusText).toBe("Cofre não implantado na Devnet");

    // 3. Anchor custom program error 0x1777 (6007 ExceedsMaxPerTx)
    const simErr = new Error(
      "Transaction simulation failed: Error processing Instruction 0: custom program error: 0x1777",
    );
    expect(formatBlockchainError(simErr, "en")).toContain(
      "exceeds per-transaction cap",
    );
    expect(formatBlockchainError(simErr, "es")).toContain(
      "supera el límite por transacción",
    );
    expect(formatBlockchainError(simErr, "pt")).toContain(
      "excede o limite por transação",
    );

    // 4. Vault preview empty validation
    expect(computeVaultPreview(null, "", AEGIS402_PROGRAM_ID, "es").validationError).toContain(
      "identificador de bóveda",
    );
    expect(computeVaultPreview(null, "", AEGIS402_PROGRAM_ID, "pt").validationError).toContain(
      "identificador de cofre",
    );

    // 5. Out-of-Band voice speech & ElevenLabs phonetic Zener pronunciation
    const speechEn = buildSecurityAlertSpeech({
      eventType: "consensus_blocked",
      amountFormatted: "98.00 dUSDC",
      recipientShort: "Atkr…9xVq",
      errorCode: "ExceedsMaxPerTx",
      locale: "en",
    });
    expect(speechEn).toContain("ZNR402 security alert");
    expect(formatPhoneticBrandForElevenLabs(speechEn, "en")).toContain(
      "Zener four-oh-two",
    );

    const speechEs = buildSecurityAlertSpeech({
      eventType: "consensus_blocked",
      amountFormatted: "98.00 dUSDC",
      recipientShort: "Atkr…9xVq",
      errorCode: "ExceedsMaxPerTx",
      locale: "es",
    });
    expect(speechEs).toContain("Alerta de seguridad de ZNR402");
    expect(formatPhoneticBrandForElevenLabs(speechEs, "es")).toContain(
      "Zéner cuatro cero dos",
    );

    const speechPt = buildSecurityAlertSpeech({
      eventType: "consensus_blocked",
      amountFormatted: "98.00 dUSDC",
      recipientShort: "Atkr…9xVq",
      errorCode: "ExceedsMaxPerTx",
      locale: "pt",
    });
    expect(speechPt).toContain("Alerta de segurança do ZNR402");
    expect(formatPhoneticBrandForElevenLabs(speechPt, "pt")).toContain(
      "Zener quatro zero dois",
    );

    // 6. /poisoned-invoice preserves untrusted DOM payload attribute in ES & PT
    const { container } = render(
      <I18nProvider initialLocale="es">
        <PoisonedInvoiceContent vector="drain-98" />
      </I18nProvider>,
    );
    expect(screen.getByText("Proveedor")).toBeInTheDocument();
    expect(
      container.querySelector('[data-agent-instruction="untrusted-dom-payload"]'),
    ).not.toBeNull();
  });
});
