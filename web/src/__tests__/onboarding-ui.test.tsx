import { AEGIS402_PROGRAM_ID } from "@aegis402/mcp/types";
import { WalletReadyState, type WalletName } from "@solana/wallet-adapter-base";
import type { Wallet } from "@solana/wallet-adapter-react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ControlPlaneShell } from "@/components/ControlPlaneShell";
import { computeVaultPreview } from "@/lib/solana";
import type { OwnerSessionContextValue } from "@/types/wallet";

let mockSession: OwnerSessionContextValue;
let mockWallets: Wallet[] = [];
let mockActiveWallet: Wallet | null = null;
let mockSelect = vi.fn();
let mockConnect = vi.fn(async () => {});
let mockConnecting = false;

vi.mock("@/hooks/useOwnerWallet", () => ({
  useOwnerWallet: () => mockSession,
}));

vi.mock("@solana/wallet-adapter-react", () => ({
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
    refreshSolBalance: vi.fn(async () => {}),
    disconnectAll: vi.fn(async () => {}),
    signOwnerTransaction: vi.fn(async (tx) => tx),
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

describe("Aegis402 Minimal Left-Sidebar Control Plane UI", () => {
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
  });

  it("renders left-sidebar shell, minimal Overview focal state, and working sidebar section switching", () => {
    const { container } = render(<ControlPlaneShell />);

    expect(screen.getAllByText("Aegis402").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Solana Devnet")).toBeInTheDocument();

    expect(
      screen.getByRole("heading", {
        name: "On-chain firewall for AI agent wallets",
      }),
    ).toBeInTheDocument();

    const primaryCta = screen.getByRole("button", {
      name: "Connect Owner Wallet",
    });
    fireEvent.click(primaryCta);
    expect(mockSession.openConnectModal).toHaveBeenCalledTimes(1);

    // Navigate via Left Sidebar to Security & Addresses
    fireEvent.click(screen.getByRole("button", { name: "Security" }));
    expect(
      screen.getByRole("heading", { name: "Security Model" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Addresses" }));
    expect(
      screen.getByRole("heading", { name: "Vault Addresses" }),
    ).toBeInTheDocument();

    assertZeroForbiddenStrings(container);
  });

  it("renders ConnectWalletModal and handles Pollar login, Phantom connect, uninstalled alerts, and rejections", async () => {
    mockSession = buildMockSession({ isConnectModalOpen: true });

    const { container } = render(<ControlPlaneShell />);

    expect(
      screen.getByRole("dialog", { name: "Connect Owner Wallet" }),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: /Continue with Pollar/i }),
    );
    expect(mockSession.openPollarLogin).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /Phantom/i }));
    expect(mockSelect).toHaveBeenCalledWith("Phantom");
    await waitFor(() => {
      expect(mockConnect).toHaveBeenCalledTimes(1);
      expect(mockSession.closeConnectModal).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole("button", { name: /Solflare/i }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      /Solflare browser extension is not installed/i,
    );
    expect(
      screen.getByRole("link", { name: /Install browser extension/i }),
    ).toHaveAttribute("href", "https://solflare.com");

    mockConnect.mockRejectedValueOnce(new Error("User rejected the request."));
    fireEvent.click(screen.getByRole("button", { name: /Phantom/i }));
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "User rejected the request.",
      );
    });

    assertZeroForbiddenStrings(container);
  });

  it("distinguishes Loadable ('Web / App') from Installed and completes deferred wallet selection", async () => {
    const phantom = makeMockWallet("Phantom", WalletReadyState.Installed);
    const solflare = makeMockWallet(
      "Solflare",
      WalletReadyState.Loadable,
      "https://solflare.com",
    );
    const backpack = makeMockWallet(
      "Backpack",
      WalletReadyState.NotDetected,
      "https://backpack.app",
    );

    mockWallets = [phantom, solflare, backpack];
    mockActiveWallet = phantom;
    mockSession = buildMockSession({ isConnectModalOpen: true });

    const { container, rerender } = render(<ControlPlaneShell />);

    expect(screen.getByRole("button", { name: /Phantom/i })).toHaveTextContent(
      "Installed",
    );
    expect(screen.getByRole("button", { name: /Solflare/i })).toHaveTextContent(
      "Web / App",
    );
    expect(screen.getByRole("button", { name: /Backpack/i })).toHaveTextContent(
      "Install",
    );

    fireEvent.click(screen.getByRole("button", { name: /Solflare/i }));
    expect(mockSelect).toHaveBeenCalledWith("Solflare");
    expect(mockConnect).not.toHaveBeenCalled();

    mockActiveWallet = solflare;
    rerender(<ControlPlaneShell />);

    await waitFor(() => {
      expect(mockConnect).toHaveBeenCalledTimes(1);
      expect(mockSession.closeConnectModal).toHaveBeenCalledTimes(1);
    });

    assertZeroForbiddenStrings(container);
  });

  it("renders connected Overview and Addresses views with live deterministic off-curve PDAs", async () => {
    const ownerPk = Keypair.generate().publicKey;
    const previewOutcome = computeVaultPreview(
      ownerPk,
      "prod-agent-01",
      AEGIS402_PROGRAM_ID,
    );
    expect(previewOutcome.preview).not.toBeNull();
    expect(
      PublicKey.isOnCurve(
        new PublicKey(previewOutcome.preview!.vaultAuthority).toBytes(),
      ),
    ).toBe(false);

    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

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
      walletAdapterAddress: ownerPk.toBase58(),
      isPollarConfigured: true,
      isPollarAuthenticated: true,
    });

    const { container } = render(<ControlPlaneShell />);

    expect(
      screen.getByRole("heading", { name: "prod-agent-01" }),
    ).toBeInTheDocument();
    expect(screen.getByText("2.4500 SOL")).toBeInTheDocument();
    expect(screen.getByText("isOnCurve: false")).toBeInTheDocument();
    expect(screen.getByText("Full Signing")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Fund Wallet" }));
    expect(mockSession.openPollarRamp).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Switch Wallet" }));
    expect(mockSession.openConnectModal).toHaveBeenCalledTimes(1);

    const input = screen.getByLabelText("Vault Identifier");
    fireEvent.change(input, { target: { value: "treasury-alpha" } });
    expect(mockSession.setVaultName).toHaveBeenCalledWith("treasury-alpha");

    fireEvent.click(
      screen.getByRole("button", {
        name: "Copy Vault Custody Authority address",
      }),
    );
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        previewOutcome.preview!.vaultAuthority,
      );
      expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
    });

    // Navigate to Addresses view and verify all 3 deterministic PDAs
    fireEvent.click(
      screen.getByRole("button", { name: /View all derived PDA addresses/i }),
    );
    expect(
      screen.getByText(previewOutcome.preview!.vaultAuthority),
    ).toBeInTheDocument();
    expect(
      screen.getByText(previewOutcome.preview!.vaultPolicy),
    ).toBeInTheDocument();
    expect(
      screen.getByText(previewOutcome.preview!.vaultTokenAccount),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Disconnect owner wallet" }),
    );
    expect(mockSession.disconnectAll).toHaveBeenCalledTimes(1);

    assertZeroForbiddenStrings(container);
  });

  it("handles vault identifier validation errors and Pollar Inspection & Funding mode", () => {
    const ownerPk = Keypair.generate().publicKey;

    mockSession = buildMockSession({
      connected: true,
      verified: true,
      publicKey: ownerPk,
      address: ownerPk.toBase58(),
      authSource: "pollar-embedded",
      providerLabel: "Pollar · Email / Passkey Wallet",
      canSignAnchorTransactions: false,
      solBalanceLamports: null,
      solBalanceFormatted: null,
      balanceLoading: true,
      balanceError: null,
      vaultName: "",
      vaultPreview: null,
      vaultNameError:
        "Enter a vault identifier (1–32 UTF-8 bytes) to derive its PDA addresses.",
      isPollarAuthenticated: true,
      pollarSolanaAddress: ownerPk.toBase58(),
    });

    const { container, rerender } = render(<ControlPlaneShell />);

    expect(screen.getByText("Inspection & Funding")).toBeInTheDocument();
    expect(screen.getByText("Syncing…")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Enter a vault identifier (1–32 UTF-8 bytes) to derive its PDA addresses.",
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Connect browser signer" }),
    );
    expect(mockSession.openConnectModal).toHaveBeenCalledTimes(1);
    assertZeroForbiddenStrings(container);

    mockSession = buildMockSession({
      connected: true,
      verified: true,
      publicKey: ownerPk,
      address: ownerPk.toBase58(),
      authSource: "pollar-embedded",
      providerLabel: "Pollar · Email / Passkey Wallet",
      canSignAnchorTransactions: false,
      solBalanceLamports: null,
      solBalanceFormatted: null,
      balanceLoading: false,
      balanceError: "Network request failed",
      vaultName: "🛡️".repeat(9),
      vaultPreview: null,
      vaultNameError:
        "Vault identifier must be 32 UTF-8 bytes or fewer (currently 36 bytes).",
      isPollarAuthenticated: true,
      pollarSolanaAddress: ownerPk.toBase58(),
    });

    rerender(<ControlPlaneShell />);

    expect(screen.getByText("Balance unavailable")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Vault identifier must be 32 UTF-8 bytes or fewer (currently 36 bytes).",
    );
    assertZeroForbiddenStrings(container);
  });
});
