import { AEGIS402_PROGRAM_ID } from "@znr402/mcp/types";
import { WalletReadyState, type WalletName } from "@solana/wallet-adapter-base";
import type { Wallet } from "@solana/wallet-adapter-react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ControlPlaneShell } from "@/components/ControlPlaneShell";
import type { VaultControlContextValue } from "@/hooks/useVaultControl";
import { computeVaultPreview } from "@/lib/solana";
import type { OwnerSessionContextValue } from "@/types/wallet";

let mockSession: OwnerSessionContextValue;
let mockVault: VaultControlContextValue;
let mockWallets: Wallet[] = [];
let mockActiveWallet: Wallet | null = null;
let mockSelect = vi.fn();
let mockConnect = vi.fn(async () => {});
let mockConnecting = false;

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

const stableMockConnection = {};

vi.mock("@solana/wallet-adapter-react", () => ({
  useConnection: () => ({ connection: stableMockConnection }),
  useWallet: () => ({
    wallets: mockWallets,
    wallet: mockActiveWallet,
    select: mockSelect,
    connect: mockConnect,
    connecting: mockConnecting,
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

function makeMockWallet(
  name: string,
  readyState: WalletReadyState,
  url = "https://phantom.app",
): Wallet {
  return {
    adapter: {
      name: name as WalletName,
      url,
      icon: "",
      readyState,
      publicKey: null,
      connecting: false,
      connected: false,
      supportedTransactionVersions: null,
      connect: vi.fn(async () => {}),
      disconnect: vi.fn(async () => {}),
      sendTransaction: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
      emit: vi.fn(),
    } as unknown as Wallet["adapter"],
    readyState,
  };
}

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

function assertZeroForbiddenStrings(container: HTMLElement) {
  const text = container.textContent ?? "";
  expect(text).not.toMatch(/Slice 3\./i);
  expect(text).not.toMatch(/\bMVP\b/i);
  expect(text).not.toMatch(/\bRoadmap\b/i);
  expect(text).not.toMatch(/\.env\.local/i);
  expect(text).not.toMatch(/NEXT_PUBLIC_/);
  expect(text).not.toContain("--");
}

describe("ZNR402 Minimal Control Plane & Vault/Faucet Controls", () => {
  beforeEach(() => {
    const phantom = makeMockWallet("Phantom", WalletReadyState.Installed);
    const solflare = makeMockWallet(
      "Solflare",
      WalletReadyState.NotDetected,
      "https://solflare.com",
    );
    mockWallets = [phantom, solflare];
    mockActiveWallet = phantom;
    mockSelect = vi.fn();
    mockConnect = vi.fn(async () => {});
    mockConnecting = false;
    mockSession = buildMockSession();
    mockVault = buildMockVault();
  });

  it("renders minimal left-sidebar shell, Judge Landing with 98.00 vs 0.00 contrast, 3 steps, video slot, Explorer proofs, and working views", () => {
    const { container } = render(<ControlPlaneShell />);

    expect(screen.getAllByText("ZNR402").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Solana Devnet")).toBeInTheDocument();

    expect(
      screen.getByRole("heading", {
        name: "Same hijacked agent: 98.00 lost with a .env key, 0.00 with ZNR402.",
      }),
    ).toBeInTheDocument();

    expect(
      screen.getByText(
        "ZNR402 is an on-chain surge-clamping Rust firewall and MCP adapter that stops prompt-injection wallet drains for x402 AI agents on Solana.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("-98.00 dUSDC")).toBeInTheDocument();
    expect(screen.getByText("0.00 dUSDC")).toBeInTheDocument();
    expect(screen.getByText(/Devnet Sandbox Signer/i)).toBeInTheDocument();
    expect(screen.getByText("Initialize Vault")).toBeInTheDocument();
    expect(screen.getByText("Mint 100 dUSDC")).toBeInTheDocument();
    expect(screen.getByText("Run Red-Team")).toBeInTheDocument();
    const walkthroughIframe = screen.getByTitle("ZNR402 Walkthrough Video");
    expect(walkthroughIframe).toHaveAttribute(
      "src",
      "https://www.youtube.com/embed/oYAqKe9_eqw",
    );
    expect(screen.getByText(/No monthly bill/i)).toBeInTheDocument();
    expect(container.textContent).not.toContain("0.0002");
    expect(container.textContent).toContain('"command": "npx"');
    expect(container.textContent).toContain('"@znr402/mcp"');

    // Verify all 3 Explorer proof links + YouTube link match README.md top links
    const links = Array.from(container.querySelectorAll("a")).map((a) =>
      a.getAttribute("href"),
    );
    expect(links).toContain("https://youtu.be/oYAqKe9_eqw");
    expect(links).toContain(
      "https://explorer.solana.com/tx/2NTrVYFYuYCH7mcNmKXj9s759kPXEo4p7ihSmXT5GgcLWGR6xWMjSuRHuKxo4FbRDZBoZX6b5xzM1VeFQKz3cLUA?cluster=devnet",
    );
    expect(links).toContain(
      "https://explorer.solana.com/tx/77NPm94j8e2V7hudjUD5RRop8QvW9ePtVCq41MDt8PojmmBLiksUgdZ2MpPbhQWd7yGJXvdU89gLTLgEVTRWLVx?cluster=devnet",
    );
    expect(links).toContain(
      "https://explorer.solana.com/tx/4NpY5ZrExYtgkhnUTTTDJU7BMtKgVu3vJE4XFZzi6V5t5W3DNT2cMSma2eyNgNBHTPiR5RxFXKtudHjTer7LgA5M?cluster=devnet",
    );

    fireEvent.click(screen.getByRole("button", { name: "Enter Live Demo" }));
    expect(mockSession.openConnectModal).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Policy" }));
    expect(
      screen.getByRole("heading", { name: "Spend Policy" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Security" }));
    expect(
      screen.getByRole("heading", { name: "Security Model" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Addresses" }));
    expect(
      screen.getByRole("heading", { name: "Vault Addresses" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Overview" }));
    expect(
      screen.getByRole("heading", {
        name: "On-chain firewall for AI agent wallets",
      }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Judge Brief" }));
    expect(
      screen.getByRole("heading", {
        name: "Same hijacked agent: 98.00 lost with a .env key, 0.00 with ZNR402.",
      }),
    ).toBeInTheDocument();

    assertZeroForbiddenStrings(container);
  });

  it("supports Pollar, Phantom, and Devnet Sandbox Signer in ConnectWalletModal and blocks unsafe installUrl schemes (R3-L7)", async () => {
    const rogueWallet = makeMockWallet(
      "RogueWallet",
      WalletReadyState.NotDetected,
      "javascript:alert(1)",
    );
    mockWallets = [...mockWallets, rogueWallet];
    mockSession = buildMockSession({ isConnectModalOpen: true });

    const { container } = render(<ControlPlaneShell />);

    expect(
      screen.getByRole("dialog", { name: "Connect Owner Wallet" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /RogueWallet/i }));
    expect(
      screen.queryByRole("link", { name: /Install browser extension/i }),
    ).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: /Continue with Pollar/i }),
    );
    expect(mockSession.openPollarLogin).toHaveBeenCalledTimes(1);

    fireEvent.click(
      screen.getByRole("button", { name: /Devnet Sandbox Signer/i }),
    );
    expect(mockSession.connectSandboxSigner).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /Phantom/i }));
    expect(mockSelect).toHaveBeenCalledWith("Phantom");
    await waitFor(() => {
      expect(mockConnect).toHaveBeenCalledTimes(1);
      expect(mockSession.closeConnectModal).toHaveBeenCalledTimes(1);
    });

    assertZeroForbiddenStrings(container);
  });

  it("triggers initialize_vault on uninitialized Devnet vaults", () => {
    const ownerPk = Keypair.generate().publicKey;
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
      solBalanceLamports: 25_000_000n,
      solBalanceFormatted: "0.0250",
      vaultPreview: previewOutcome.preview,
    });

    const { container } = render(<ControlPlaneShell />);

    expect(screen.getByText("Not deployed on Devnet")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Initialize Vault" }));
    expect(mockVault.initializeVault).toHaveBeenCalledTimes(1);

    assertZeroForbiddenStrings(container);
  });

  it("executes 1-click Mint 100 dUSDC, Freeze/Unfreeze, Withdraw, and Policy updates on initialized vaults", () => {
    const ownerPk = Keypair.generate().publicKey;
    const agentPk = Keypair.generate().publicKey;
    const mintPk = Keypair.generate().publicKey;
    const merchantPk = Keypair.generate().publicKey;
    const previewOutcome = computeVaultPreview(
      ownerPk,
      "prod-agent-01",
      AEGIS402_PROGRAM_ID,
    );

    expect(
      PublicKey.isOnCurve(
        new PublicKey(previewOutcome.preview!.vaultAuthority).toBytes(),
      ),
    ).toBe(false);

    mockSession = buildMockSession({
      connected: true,
      verified: true,
      publicKey: ownerPk,
      address: ownerPk.toBase58(),
      authSource: "solana-wallet-adapter",
      providerLabel: "Phantom · Browser Signer",
      canSignAnchorTransactions: true,
      solBalanceLamports: 2_450_000_000n,
      solBalanceFormatted: "2.4500",
      vaultPreview: previewOutcome.preview,
    });

    mockVault = buildMockVault({
      isVaultInitialized: true,
      vaultDusdcRaw: 100_000_000n,
      vaultDusdcFormatted: "100.00",
      ownerDusdcRaw: 0n,
      ownerDusdcFormatted: "0.00",
      remainingDailyRaw: 25_000_000n,
      remainingDailyFormatted: "25.00",
      onChainPolicy: {
        owner: ownerPk,
        agentSigner: agentPk,
        tokenMint: mintPk,
        vaultTokenAccount: new PublicKey(
          previewOutcome.preview!.vaultTokenAccount,
        ),
        vaultName: "prod-agent-01",
        maxPerTx: 5_000_000n,
        dailyCap: 25_000_000n,
        spentInWindow: 0n,
        windowStartTs: 1_700_000_000n,
        isFrozen: false,
        whitelist: [merchantPk],
        totalSettled: 0n,
        quarantineCount: 0n,
        policyBump: previewOutcome.preview!.vaultPolicyBump,
        authorityBump: previewOutcome.preview!.vaultAuthorityBump,
      },
    });

    const { container } = render(<ControlPlaneShell />);

    expect(
      screen.getByRole("heading", { name: "100.00 dUSDC" }),
    ).toBeInTheDocument();

    // 1-Click Judge Faucet
    fireEvent.click(screen.getByRole("button", { name: "Mint 100 dUSDC" }));
    expect(mockVault.mintJudgeDusdc).toHaveBeenCalledTimes(1);

    // 1-Click Emergency Freeze
    fireEvent.click(screen.getByRole("button", { name: "Freeze Vault" }));
    expect(mockVault.setVaultFreeze).toHaveBeenCalledWith(true);

    // Non-Custodial Owner Withdrawal
    const withdrawInput = screen.getByLabelText("Withdraw to Owner");
    fireEvent.change(withdrawInput, { target: { value: "12.50" } });
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    expect(mockVault.withdrawToOwner).toHaveBeenCalledWith(12_500_000n);

    // Navigate to Policy view & Save Policy
    fireEvent.click(screen.getByRole("button", { name: "Policy" }));
    const maxInput = screen.getByLabelText("Max Spend per Transaction");
    fireEvent.change(maxInput, { target: { value: "8.00" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Policy" }));
    expect(mockVault.updateVaultPolicy).toHaveBeenCalledWith(
      expect.objectContaining({
        maxPerTxRaw: 8_000_000n,
        dailyCapRaw: 25_000_000n,
      }),
    );

    assertZeroForbiddenStrings(container);
  });

  it("keeps floating JudgeQuickstartDock accessible across tabs with live step progress and collapse/expand", () => {
    const ownerPk = Keypair.generate().publicKey;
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
      solBalanceLamports: 25_000_000n,
      solBalanceFormatted: "0.0250",
      vaultPreview: previewOutcome.preview,
    });

    const { rerender, container } = render(<ControlPlaneShell />);

    // Navigate to Addresses tab — floating dock stays mounted and shows 0/3
    fireEvent.click(screen.getByRole("button", { name: "Addresses" }));
    const dock = screen.getByRole("complementary", { name: "Judge Quickstart" });
    expect(dock).toHaveTextContent("0/3");

    // Trigger Step 01 directly from floating dock without returning to Overview
    fireEvent.click(
      screen.getByRole("button", { name: /01\s*Initialize Vault/i }),
    );
    expect(mockVault.initializeVault).toHaveBeenCalledTimes(1);

    // Simulate vault initialized -> 1/3 and trigger Step 02 directly from dock
    mockVault = buildMockVault({
      isVaultInitialized: true,
      vaultDusdcRaw: 0n,
      vaultDusdcFormatted: "0.00",
    });
    rerender(<ControlPlaneShell />);
    expect(
      screen.getByRole("complementary", { name: "Judge Quickstart" }),
    ).toHaveTextContent("1/3");

    fireEvent.click(
      screen.getByRole("button", { name: /02\s*Mint 100 dUSDC/i }),
    );
    expect(mockVault.mintJudgeDusdc).toHaveBeenCalledTimes(1);

    // Minimize and re-expand floating dock
    fireEvent.click(
      screen.getByRole("button", { name: "Minimize judge quickstart steps" }),
    );
    expect(
      screen.getByRole("button", { name: "Expand judge quickstart steps" }),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Expand judge quickstart steps" }),
    );
    expect(
      screen.getByRole("button", { name: "Minimize judge quickstart steps" }),
    ).toBeInTheDocument();

    assertZeroForbiddenStrings(container);
  });

  it("pairs Policy Co-Signer and triggers initializeVault in 1 click for Pollar Embedded without opening ConnectWalletModal", async () => {
    const pollarOwnerPk = Keypair.generate().publicKey;
    const pollarPreview = computeVaultPreview(
      pollarOwnerPk,
      "prod-agent-01",
      AEGIS402_PROGRAM_ID,
    );
    const connectSandboxSigner = vi.fn();
    const openConnectModal = vi.fn();
    const initializeVault = vi.fn(async () => {});

    mockSession = buildMockSession({
      connected: true,
      verified: true,
      publicKey: pollarOwnerPk,
      address: pollarOwnerPk.toBase58(),
      authSource: "pollar-embedded",
      providerLabel: "Pollar · Email / Passkey Wallet",
      canSignAnchorTransactions: false,
      isPollarConfigured: true,
      isPollarAuthenticated: true,
      pollarSolanaAddress: pollarOwnerPk.toBase58(),
      vaultPreview: pollarPreview.preview,
      connectSandboxSigner,
      openConnectModal,
    });
    mockVault = buildMockVault({
      isVaultInitialized: false,
      initializeVault,
    });

    const { rerender } = render(<ControlPlaneShell />);

    // OverviewView renders primary "Initialize Vault" button for Pollar Embedded
    fireEvent.click(screen.getByRole("button", { name: "Initialize Vault" }));
    expect(connectSandboxSigner).toHaveBeenCalledTimes(1);
    expect(openConnectModal).not.toHaveBeenCalled();
    expect(initializeVault).not.toHaveBeenCalled();

    // Simulate Policy Co-Signer becoming active right after connectSandboxSigner()
    const signerPk = Keypair.generate().publicKey;
    const signerPreview = computeVaultPreview(
      signerPk,
      "prod-agent-01",
      AEGIS402_PROGRAM_ID,
    );
    mockSession = buildMockSession({
      connected: true,
      verified: true,
      publicKey: signerPk,
      address: signerPk.toBase58(),
      authSource: "devnet-sandbox",
      providerLabel: "Pollar · Email / Passkey Wallet + Signer",
      canSignAnchorTransactions: true,
      isPollarConfigured: true,
      isPollarAuthenticated: true,
      pollarSolanaAddress: pollarOwnerPk.toBase58(),
      vaultPreview: signerPreview.preview,
      connectSandboxSigner,
      openConnectModal,
    });

    rerender(<ControlPlaneShell />);

    await waitFor(() => {
      expect(initializeVault).toHaveBeenCalledTimes(1);
    });
  });
});

