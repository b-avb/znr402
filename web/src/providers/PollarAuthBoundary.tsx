"use client";

import type { PollarClient, PollarClientConfig, WalletInfo } from "@pollar/core";
import {
  type PollarConfig,
  PollarProvider,
  addressForChain,
  usePollar,
} from "@pollar/react";
import { solanaWalletStandardAdapters } from "@pollar/solana-wallet-standard-adapter";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { PUBLIC_APP_CONFIG } from "@/config/env";

const FALLBACK_SANDBOX_POLLAR_CONFIG: PollarConfig = {
  application: {
    name: "Aegis402",
    network: "testnet",
    chains: ["SOLANA"],
    walletProvisioning: "AT_LOGIN",
    walletCustodyMode: "INTERNAL",
  },
  styles: {
    theme: "dark",
    accentColor: "#FAFAFA",
    backgroundColor: "#111113",
    textColor: "#FAFAFA",
    buttonColor: "#18181B",
    modalBorderRadius: 16,
    buttonBorderRadius: 10,
    emailEnabled: true,
    embeddedWallets: true,
    providers: {
      google: true,
      github: true,
    },
  },
};

export interface PollarBridgeState {
  readonly ready: boolean;
  readonly isAuthenticated: boolean;
  readonly verified: boolean;
  readonly solanaAddress: string | null;
  readonly solanaWalletInfo: WalletInfo | null;
  readonly storageDegraded: boolean;
  readonly openLoginModal: () => void;
  readonly openRampModal: () => void;
  readonly openWalletBalanceModal: () => void;
  readonly logout: () => void;
  readonly getClient: (() => PollarClient) | null;
}

const DISCONNECTED_POLLAR_BRIDGE: PollarBridgeState = {
  ready: false,
  isAuthenticated: false,
  verified: false,
  solanaAddress: null,
  solanaWalletInfo: null,
  storageDegraded: false,
  openLoginModal: () => {},
  openRampModal: () => {},
  openWalletBalanceModal: () => {},
  logout: () => {},
  getClient: null,
};

const PollarBridgeContext = createContext<PollarBridgeState>(
  DISCONNECTED_POLLAR_BRIDGE,
);

export function usePollarBridge(): PollarBridgeState {
  return useContext(PollarBridgeContext);
}

function ActivePollarConsumer({
  storageDegraded,
  children,
}: {
  readonly storageDegraded: boolean;
  readonly children: ReactNode;
}) {
  const pollar = usePollar();

  const solanaAddress = useMemo(() => {
    const byChain = addressForChain(pollar.wallets, "SOLANA").trim();
    if (byChain.length > 0) {
      return byChain;
    }
    const solanaEntry = pollar.wallets.find(
      (entry) => entry.chain === "SOLANA" && entry.address.trim().length > 0,
    );
    return solanaEntry?.address.trim() ?? null;
  }, [pollar.wallets]);

  const solanaWalletInfo = useMemo(
    () => pollar.wallets.find((entry) => entry.chain === "SOLANA") ?? null,
    [pollar.wallets],
  );

  const bridgeValue = useMemo<PollarBridgeState>(
    () => ({
      ready: true,
      isAuthenticated: pollar.isAuthenticated,
      verified: pollar.verified,
      solanaAddress,
      solanaWalletInfo,
      storageDegraded,
      openLoginModal: pollar.openLoginModal,
      openRampModal: pollar.openRampModal,
      openWalletBalanceModal: pollar.openWalletBalanceModal,
      logout: pollar.logout,
      getClient: pollar.getClient,
    }),
    [
      pollar.isAuthenticated,
      pollar.verified,
      pollar.openLoginModal,
      pollar.openRampModal,
      pollar.openWalletBalanceModal,
      pollar.logout,
      pollar.getClient,
      solanaAddress,
      solanaWalletInfo,
      storageDegraded,
    ],
  );

  return (
    <PollarBridgeContext.Provider value={bridgeValue}>
      {children}
    </PollarBridgeContext.Provider>
  );
}

interface PollarAuthBoundaryProps {
  readonly children: ReactNode;
}

export function PollarAuthBoundary({ children }: PollarAuthBoundaryProps) {
  const [clientMounted, setClientMounted] = useState(false);
  const [storageDegraded, setStorageDegraded] = useState(false);

  useEffect(() => {
    setClientMounted(true);
  }, []);

  const clientConfig = useMemo<PollarClientConfig | null>(() => {
    if (!clientMounted) {
      return null;
    }
    return {
      apiKey: PUBLIC_APP_CONFIG.pollarApiKey,
      stellarNetwork: "testnet",
      walletAdapters: solanaWalletStandardAdapters({
        groupLabel: "Solana Wallet",
      }),
      logLevel: "error",
    };
  }, [clientMounted]);

  if (!clientMounted || !clientConfig) {
    return (
      <PollarBridgeContext.Provider value={DISCONNECTED_POLLAR_BRIDGE}>
        {children}
      </PollarBridgeContext.Provider>
    );
  }

  const appConfigOverride = PUBLIC_APP_CONFIG.isPollarApiKeyConfigured
    ? undefined
    : FALLBACK_SANDBOX_POLLAR_CONFIG;

  return (
    <PollarProvider
      client={clientConfig}
      appConfig={appConfigOverride}
      onStorageDegrade={() => setStorageDegraded(true)}
    >
      <ActivePollarConsumer storageDegraded={storageDegraded}>
        {children}
      </ActivePollarConsumer>
    </PollarProvider>
  );
}
