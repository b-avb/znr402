"use client";

import { Menu } from "lucide-react";
import { useState } from "react";
import {
  AppSidebar,
  type WorkspaceSection,
} from "@/components/layout/AppSidebar";
import { Button } from "@/components/ui/Button";
import { AddressesView } from "@/components/views/AddressesView";
import { OverviewView } from "@/components/views/OverviewView";
import { PaymentsView } from "@/components/views/PaymentsView";
import { PolicyView } from "@/components/views/PolicyView";
import { RedTeamView } from "@/components/views/RedTeamView";
import { SecurityView } from "@/components/views/SecurityView";
import { ConnectWalletModal } from "@/components/wallet/ConnectWalletModal";
import { useOwnerWallet } from "@/hooks/useOwnerWallet";
import { shortenAddress } from "@/lib/format";

const SECTION_LABELS: Record<WorkspaceSection, string> = {
  overview: "Overview",
  payments: "Payments",
  redteam: "Red-Team",
  policy: "Policy",
  addresses: "Addresses",
  security: "Security",
};

export function ControlPlaneShell() {
  const [activeSection, setActiveSection] =
    useState<WorkspaceSection>("overview");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const { connected, address, openConnectModal } = useOwnerWallet();

  return (
    <div className="flex min-h-dvh bg-aegis-canvas text-aegis-primary">
      <AppSidebar
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center justify-between border-b border-white/[0.06] px-5 sm:px-8 lg:px-10">
          <div className="flex items-center gap-2.5 text-[13px]">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100 md:hidden"
            >
              <Menu className="h-4 w-4" aria-hidden="true" />
            </button>

            <span className="text-zinc-500">Aegis402</span>
            <span className="text-zinc-700" aria-hidden="true">
              /
            </span>
            <span className="font-medium text-zinc-200">
              {SECTION_LABELS[activeSection]}
            </span>
          </div>

          <div className="flex items-center gap-3">
            {connected && address ? (
              <span className="font-mono text-[12px] text-zinc-400">
                {shortenAddress(address, 4)}
              </span>
            ) : activeSection !== "overview" ? (
              <Button variant="secondary" size="sm" onClick={openConnectModal}>
                Connect
              </Button>
            ) : (
              <span className="font-mono text-[12px] text-zinc-600">
                Devnet
              </span>
            )}
          </div>
        </header>

        <main className="flex-1 px-5 py-8 sm:px-8 sm:py-10 lg:px-12 lg:py-12">
          {activeSection === "overview" ? (
            <OverviewView onNavigate={setActiveSection} />
          ) : activeSection === "payments" ? (
            <PaymentsView onNavigate={setActiveSection} />
          ) : activeSection === "redteam" ? (
            <RedTeamView onNavigate={setActiveSection} />
          ) : activeSection === "policy" ? (
            <PolicyView />
          ) : activeSection === "addresses" ? (
            <AddressesView />
          ) : (
            <SecurityView />
          )}
        </main>
      </div>

      <ConnectWalletModal />
    </div>
  );
}
