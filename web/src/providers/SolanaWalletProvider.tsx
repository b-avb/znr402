"use client";

import { type ConnectionConfig } from "@solana/web3.js";
import { PhantomWalletAdapter } from "@solana/wallet-adapter-phantom";
import {
  ConnectionProvider,
  WalletProvider,
} from "@solana/wallet-adapter-react";
import { SolflareWalletAdapter } from "@solana/wallet-adapter-solflare";
import { type ReactNode, useMemo } from "react";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import { createRateLimitedRpcFetch } from "@/lib/rpc-resilience";

interface SolanaWalletProviderProps {
  readonly children: ReactNode;
}

export function SolanaWalletProvider({ children }: SolanaWalletProviderProps) {
  const wallets = useMemo(
    () => [new PhantomWalletAdapter(), new SolflareWalletAdapter()],
    [],
  );
  const connectionConfig = useMemo<ConnectionConfig>(
    () => ({
      commitment: "confirmed",
      fetch: createRateLimitedRpcFetch({ proxyPath: "/api/solana-rpc" }),
      disableRetryOnRateLimit: true,
    }),
    [],
  );

  return (
    <ConnectionProvider
      endpoint={PUBLIC_APP_CONFIG.solanaRpcUrl}
      config={connectionConfig}
    >
      <WalletProvider wallets={wallets} autoConnect>
        {children}
      </WalletProvider>
    </ConnectionProvider>
  );
}
