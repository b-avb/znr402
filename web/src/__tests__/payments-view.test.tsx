import { AEGIS402_PROGRAM_ID } from "@znr402/mcp/types";
import type { Wallet } from "@solana/wallet-adapter-react";
import { Keypair } from "@solana/web3.js";
import { fireEvent, render, screen } from "@testing-library/react";
import bs58 from "bs58";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ControlPlaneShell } from "@/components/ControlPlaneShell";
import type { VaultControlContextValue } from "@/hooks/useVaultControl";
import type { UseX402PaymentResult } from "@/hooks/useX402Payment";
import { getOrCreateAgentSessionKeypair } from "@/lib/browser-signers";
import { computeVaultPreview } from "@/lib/solana";
import type { OwnerSessionContextValue } from "@/types/wallet";

let mockSession: OwnerSessionContextValue;
let mockVault: VaultControlContextValue;
let mockX402: UseX402PaymentResult;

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

const stableMockConnection = {};

vi.mock("@solana/wallet-adapter-react", () => ({
  useConnection: () => ({ connection: stableMockConnection }),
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
    syncSessionAgentAddress: vi.fn(),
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

function buildMockX402(
  overrides: Partial<UseX402PaymentResult> = {},
): UseX402PaymentResult {
  return {
    phase: "idle",
    settling: false,
    phaseLabel: null,
    paymentError: null,
    trace: null,
    settleAlphaFeed: vi.fn(async () => {}),
    resetPaymentState: vi.fn(),
    ...overrides,
  };
}

function assertZeroForbiddenAndZeroSecrets(container: HTMLElement) {
  const text = container.textContent ?? "";
  expect(text).not.toMatch(/Slice 3\./i);
  expect(text).not.toMatch(/\bMVP\b/i);
  expect(text).not.toMatch(/\bRoadmap\b/i);
  expect(text).not.toMatch(/\.env\.local/i);
  expect(text).not.toMatch(/NEXT_PUBLIC_/);
  expect(text).not.toContain("--");
  // Zero 64-byte secret arrays or session agent base58 secret key in DOM/HTML
  expect(container.innerHTML).not.toMatch(/\[\s*\d+(?:\s*,\s*\d+){63}\s*\]/);
  const agentSecret = bs58.encode(getOrCreateAgentSessionKeypair().secretKey);
  expect(container.innerHTML).not.toContain(agentSecret);
}

describe("ZNR402 PaymentsView Linear UI & State Guidance", () => {
  beforeEach(() => {
    mockSession = buildMockSession();
    mockVault = buildMockVault();
    mockX402 = buildMockX402();
  });

  it("navigates to Payments when disconnected, expands @znr402/mcp disclosure, and syncs rotated session key (R3-M4)", () => {
    const { container } = render(<ControlPlaneShell />);

    fireEvent.click(screen.getByRole("button", { name: "Payments" }));
    expect(
      screen.getByRole("heading", { name: "x402 Payments" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Connect Wallet" }));
    expect(mockSession.openConnectModal).toHaveBeenCalledTimes(1);

    const disclosureBtn = screen.getByRole("button", {
      name: /Integrate via MCP \/ SDK/i,
    });
    expect(disclosureBtn).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(disclosureBtn);
    expect(disclosureBtn).toHaveAttribute("aria-expanded", "true");
    expect(container.textContent).toContain("@znr402/mcp");
    expect(container.textContent).toContain("Znr402Client");
    expect(
      screen.getAllByText(/<YOUR_AGENT_KEYPAIR_JSON>/).length,
    ).toBeGreaterThanOrEqual(2);
    expect(
      screen.getAllByText(/\/api\/x402\/alpha-feed/).length,
    ).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getByRole("button", { name: /Rotate Session Key/i }));
    expect(mockVault.syncSessionAgentAddress).toHaveBeenCalledTimes(1);

    assertZeroForbiddenAndZeroSecrets(container);
  });

  it("guides uninitialized, frozen, unfunded, and agent-mismatched vaults with one calm action", () => {
    const ownerPk = Keypair.generate().publicKey;
    const agentKp = getOrCreateAgentSessionKeypair();
    const mintPk = Keypair.generate().publicKey;
    const merchantPk = Keypair.generate().publicKey;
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

    // 1. Uninitialized
    mockVault = buildMockVault({
      sessionAgentAddress: agentKp.publicKey.toBase58(),
      isVaultInitialized: false,
    });
    const { container, rerender } = render(<ControlPlaneShell />);
    fireEvent.click(screen.getByRole("button", { name: "Payments" }));
    fireEvent.click(screen.getByRole("button", { name: "Initialize Vault" }));
    expect(mockVault.initializeVault).toHaveBeenCalledTimes(1);
    assertZeroForbiddenAndZeroSecrets(container);

    // 2. Frozen
    mockVault = buildMockVault({
      sessionAgentAddress: agentKp.publicKey.toBase58(),
      isVaultInitialized: true,
      vaultDusdcRaw: 100_000_000n,
      vaultDusdcFormatted: "100.00",
      remainingDailyRaw: 25_000_000n,
      remainingDailyFormatted: "25.00",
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
        isFrozen: true,
        whitelist: [merchantPk],
        totalSettled: 0n,
        quarantineCount: 0n,
        policyBump: 255,
        authorityBump: 254,
      },
    });
    rerender(<ControlPlaneShell />);
    fireEvent.click(screen.getByRole("button", { name: "Unfreeze Vault" }));
    expect(mockVault.setVaultFreeze).toHaveBeenCalledWith(false);
    assertZeroForbiddenAndZeroSecrets(container);

    // 3. Insufficient balance (< 2 dUSDC)
    mockVault = buildMockVault({
      sessionAgentAddress: agentKp.publicKey.toBase58(),
      isVaultInitialized: true,
      vaultDusdcRaw: 1_000_000n,
      vaultDusdcFormatted: "1.00",
      remainingDailyRaw: 25_000_000n,
      remainingDailyFormatted: "25.00",
      onChainPolicy: {
        ...mockVault.onChainPolicy!,
        isFrozen: false,
      },
    });
    rerender(<ControlPlaneShell />);
    fireEvent.click(screen.getByRole("button", { name: "Mint 100 dUSDC" }));
    expect(mockVault.mintJudgeDusdc).toHaveBeenCalledTimes(1);
    assertZeroForbiddenAndZeroSecrets(container);

    // 4. Agent signer mismatch
    mockVault = buildMockVault({
      sessionAgentAddress: agentKp.publicKey.toBase58(),
      isVaultInitialized: true,
      vaultDusdcRaw: 100_000_000n,
      vaultDusdcFormatted: "100.00",
      remainingDailyRaw: 25_000_000n,
      remainingDailyFormatted: "25.00",
      onChainPolicy: {
        ...mockVault.onChainPolicy!,
        agentSigner: Keypair.generate().publicKey,
        isFrozen: false,
      },
    });
    rerender(<ControlPlaneShell />);
    expect(
      screen.getByRole("button", { name: "Configure Policy" }),
    ).toBeInTheDocument();
    assertZeroForbiddenAndZeroSecrets(container);
  });

  it("triggers autonomous Pay 2.00 dUSDC settlement, renders settled 200 OK trace, and populates active vaultPolicy in MCP snippet", () => {
    const ownerPk = Keypair.generate().publicKey;
    const agentKp = getOrCreateAgentSessionKeypair();
    const mintPk = Keypair.generate().publicKey;
    const merchantPk = Keypair.generate().publicKey;
    const receiptPda = Keypair.generate().publicKey;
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
      remainingDailyRaw: 25_000_000n,
      remainingDailyFormatted: "25.00",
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
        whitelist: [merchantPk],
        totalSettled: 0n,
        quarantineCount: 0n,
        policyBump: 255,
        authorityBump: 254,
      },
    });

    const { container, rerender } = render(<ControlPlaneShell />);
    fireEvent.click(screen.getByRole("button", { name: "Payments" }));

    fireEvent.click(screen.getByRole("button", { name: "Pay 2.00 dUSDC" }));
    expect(mockX402.settleAlphaFeed).toHaveBeenCalledTimes(1);

    // Simulate settled state
    mockVault = buildMockVault({
      ...mockVault,
      vaultDusdcRaw: 98_000_000n,
      vaultDusdcFormatted: "98.00",
      remainingDailyRaw: 23_000_000n,
      remainingDailyFormatted: "23.00",
    });
    mockX402 = buildMockX402({
      phase: "settled",
      trace: {
        signature: bs58.encode(Buffer.alloc(64, 9)),
        receiptPda: receiptPda.toBase58(),
        invoiceHash: "ab".repeat(32),
        vaultPolicy: previewOutcome.preview!.vaultPolicy,
        amount: "2000000",
        amountFormatted: "2.00 dUSDC",
        recipient: merchantPk.toBase58(),
        mint: mintPk.toBase58(),
        resourceUri: "/api/x402/alpha-feed",
        latencyMs: 412,
        payload: {
          ok: true,
          verifiedOnChain: true,
          feed: { title: "Solana Institutional Security & Liquidity Alpha" },
        },
      },
    });

    rerender(<ControlPlaneShell />);
    expect(screen.getByText(/402 to 200 OK · 412 ms/)).toBeInTheDocument();
    expect(
      screen.getByText(/Solana Institutional Security & Liquidity Alpha/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Pay New 402 Invoice" }),
    ).toBeInTheDocument();

    // Expand MCP disclosure and verify active vaultPolicy PDA is injected cleanly
    fireEvent.click(
      screen.getByRole("button", { name: /Integrate via MCP \/ SDK/i }),
    );
    expect(container.textContent).toContain(previewOutcome.preview!.vaultPolicy);
    expect(container.textContent).toContain("<YOUR_AGENT_KEYPAIR_JSON>");
    assertZeroForbiddenAndZeroSecrets(container);
  });
});
