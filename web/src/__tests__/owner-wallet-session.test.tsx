import { Keypair } from "@solana/web3.js";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OwnerSessionProvider, useOwnerWallet } from "@/hooks/useOwnerWallet";

const adapterOwner = Keypair.generate().publicKey;
const pollarOwner = Keypair.generate().publicKey;

let mockWalletAdapterState: {
  connected: boolean;
  connecting: boolean;
  publicKey: typeof adapterOwner | null;
  wallet: { adapter: { name: string } } | null;
  signTransaction: ReturnType<typeof vi.fn> | undefined;
  disconnect: ReturnType<typeof vi.fn>;
};

let mockPollarBridgeState: {
  ready: boolean;
  isAuthenticated: boolean;
  verified: boolean;
  solanaAddress: string | null;
  solanaWalletInfo: { custody: "internal" | "external" } | null;
  storageDegraded: boolean;
  openLoginModal: ReturnType<typeof vi.fn>;
  openRampModal: ReturnType<typeof vi.fn>;
  openWalletBalanceModal: ReturnType<typeof vi.fn>;
  logout: ReturnType<typeof vi.fn>;
  getClient: (() => { signSolanaTransaction: ReturnType<typeof vi.fn> }) | null;
};

const mockConnection = {
  getBalance: vi.fn(async () => 1_000_000_000),
  onAccountChange: vi.fn(() => 1),
  removeAccountChangeListener: vi.fn(async () => {}),
};

vi.mock("@solana/wallet-adapter-react", () => ({
  useConnection: () => ({
    connection: mockConnection,
  }),
  useWallet: () => mockWalletAdapterState,
}));

vi.mock("@/providers/PollarAuthBoundary", () => ({
  usePollarBridge: () => mockPollarBridgeState,
}));

function wrapper({ children }: { readonly children: ReactNode }) {
  return <OwnerSessionProvider>{children}</OwnerSessionProvider>;
}

describe("OwnerSessionProvider wallet switching", () => {
  beforeEach(() => {
    mockWalletAdapterState = {
      connected: true,
      connecting: false,
      publicKey: adapterOwner,
      wallet: { adapter: { name: "Phantom" } },
      signTransaction: vi.fn(async (tx) => tx),
      disconnect: vi.fn(async () => {
        mockWalletAdapterState = {
          ...mockWalletAdapterState,
          connected: false,
          publicKey: null,
          wallet: null,
        };
      }),
    };

    mockPollarBridgeState = {
      ready: true,
      isAuthenticated: true,
      verified: true,
      solanaAddress: pollarOwner.toBase58(),
      solanaWalletInfo: { custody: "internal" },
      storageDegraded: false,
      openLoginModal: vi.fn(),
      openRampModal: vi.fn(),
      openWalletBalanceModal: vi.fn(),
      logout: vi.fn(),
      getClient: null,
    };
  });

  it("disconnects an active browser wallet adapter when switching to Pollar via openPollarLogin", async () => {
    const { result, rerender } = renderHook(() => useOwnerWallet(), {
      wrapper,
    });

    expect(result.current.authSource).toBe("solana-wallet-adapter");
    expect(result.current.address).toBe(adapterOwner.toBase58());

    await act(async () => {
      result.current.openPollarLogin();
    });

    expect(mockWalletAdapterState.disconnect).toHaveBeenCalledTimes(1);
    expect(mockPollarBridgeState.openLoginModal).toHaveBeenCalledTimes(1);

    rerender();

    expect(result.current.authSource).toBe("pollar-embedded");
    expect(result.current.address).toBe(pollarOwner.toBase58());
  });

  it("logs out external Pollar session and switches to Sandbox Signer on connectSandboxSigner while keeping embedded Pollar co-signing intact (R3-M5)", async () => {
    mockWalletAdapterState = {
      ...mockWalletAdapterState,
      connected: false,
      publicKey: null,
      wallet: null,
    };
    mockPollarBridgeState = {
      ...mockPollarBridgeState,
      isAuthenticated: true,
      verified: true,
      solanaAddress: pollarOwner.toBase58(),
      solanaWalletInfo: { custody: "external" },
      getClient: () => ({
        signSolanaTransaction: vi.fn(),
      }),
    };

    const { result, unmount } = renderHook(() => useOwnerWallet(), {
      wrapper,
    });
    expect(result.current.authSource).toBe("pollar-external");
    expect(result.current.address).toBe(pollarOwner.toBase58());

    await act(async () => {
      result.current.connectSandboxSigner();
    });

    expect(mockPollarBridgeState.logout).toHaveBeenCalledTimes(1);
    expect(result.current.authSource).toBe("devnet-sandbox");
    expect(result.current.address).not.toBe(pollarOwner.toBase58());
    unmount();

    // Embedded Pollar co-signing stays authenticated (logout NOT called)
    const embeddedLogout = vi.fn();
    mockPollarBridgeState = {
      ...mockPollarBridgeState,
      solanaWalletInfo: { custody: "internal" },
      logout: embeddedLogout,
      getClient: null,
    };
    const { result: embeddedRes } = renderHook(() => useOwnerWallet(), {
      wrapper,
    });
    await act(async () => {
      embeddedRes.current.connectSandboxSigner();
    });
    expect(embeddedLogout).not.toHaveBeenCalled();
    expect(embeddedRes.current.authSource).toBe("devnet-sandbox");
  });

  it("R3-I3: refreshSolBalance updates balance via direct getBalance without tearing down onAccountChange subscription", async () => {
    mockConnection.getBalance.mockClear();
    mockConnection.onAccountChange.mockClear();
    mockConnection.removeAccountChangeListener.mockClear();
    mockConnection.getBalance
      .mockResolvedValueOnce(1_000_000_000)
      .mockResolvedValueOnce(2_500_000_000);

    const { result, unmount } = renderHook(() => useOwnerWallet(), { wrapper });
    await act(async () => {
      await Promise.resolve();
    });

    expect(mockConnection.onAccountChange).toHaveBeenCalledTimes(1);
    expect(result.current.solBalanceLamports).toBe(1_000_000_000n);

    await act(async () => {
      await result.current.refreshSolBalance();
    });

    expect(result.current.solBalanceLamports).toBe(2_500_000_000n);
    expect(mockConnection.onAccountChange).toHaveBeenCalledTimes(1);
    expect(mockConnection.removeAccountChangeListener).not.toHaveBeenCalled();
    unmount();
  });
});
