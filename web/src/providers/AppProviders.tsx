"use client";

import type { ReactNode } from "react";
import { OwnerSessionProvider } from "@/hooks/useOwnerWallet";
import { VaultControlProvider } from "@/hooks/useVaultControl";
import { I18nProvider } from "@/i18n";
import { PollarAuthBoundary } from "./PollarAuthBoundary";
import { SolanaWalletProvider } from "./SolanaWalletProvider";

interface AppProvidersProps {
  readonly children: ReactNode;
}

export function AppProviders({ children }: AppProvidersProps) {
  return (
    <I18nProvider>
      <SolanaWalletProvider>
        <PollarAuthBoundary>
          <OwnerSessionProvider>
            <VaultControlProvider>{children}</VaultControlProvider>
          </OwnerSessionProvider>
        </PollarAuthBoundary>
      </SolanaWalletProvider>
    </I18nProvider>
  );
}
