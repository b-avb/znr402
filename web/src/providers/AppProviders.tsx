"use client";

import type { ReactNode } from "react";
import { OwnerSessionProvider } from "@/hooks/useOwnerWallet";
import { PollarAuthBoundary } from "./PollarAuthBoundary";
import { SolanaWalletProvider } from "./SolanaWalletProvider";

interface AppProvidersProps {
  readonly children: ReactNode;
}

export function AppProviders({ children }: AppProvidersProps) {
  return (
    <SolanaWalletProvider>
      <PollarAuthBoundary>
        <OwnerSessionProvider>{children}</OwnerSessionProvider>
      </PollarAuthBoundary>
    </SolanaWalletProvider>
  );
}
