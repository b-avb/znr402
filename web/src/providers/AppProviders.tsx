"use client";

import type { ReactNode } from "react";
import { OwnerSessionProvider } from "@/hooks/useOwnerWallet";
import { VaultControlProvider } from "@/hooks/useVaultControl";
import { PollarAuthBoundary } from "./PollarAuthBoundary";
import { SolanaWalletProvider } from "./SolanaWalletProvider";

interface AppProvidersProps {
  readonly children: ReactNode;
}

export function AppProviders({ children }: AppProvidersProps) {
  return (
    <SolanaWalletProvider>
      <PollarAuthBoundary>
        <OwnerSessionProvider>
          <VaultControlProvider>{children}</VaultControlProvider>
        </OwnerSessionProvider>
      </PollarAuthBoundary>
    </SolanaWalletProvider>
  );
}
