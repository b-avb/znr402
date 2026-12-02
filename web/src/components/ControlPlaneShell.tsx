"use client";

import { Menu } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  AppSidebar,
  type WorkspaceSection,
} from "@/components/layout/AppSidebar";
import { VoiceAlertToast } from "@/components/redteam/VoiceAlertToast";
import { Button } from "@/components/ui/Button";
import { LanguageSwitcher } from "@/components/ui/LanguageSwitcher";
import { JudgeQuickstartDock } from "@/components/vault/JudgeQuickstartDock";
import { AddressesView } from "@/components/views/AddressesView";
import { JudgeLandingView } from "@/components/views/JudgeLandingView";
import { OverviewView } from "@/components/views/OverviewView";
import { PaymentsView } from "@/components/views/PaymentsView";
import { PolicyView } from "@/components/views/PolicyView";
import { RedTeamView } from "@/components/views/RedTeamView";
import { SecurityView } from "@/components/views/SecurityView";
import { ConnectWalletModal } from "@/components/wallet/ConnectWalletModal";
import { useOwnerWallet } from "@/hooks/useOwnerWallet";
import { useVaultControl } from "@/hooks/useVaultControl";
import { useI18n } from "@/i18n";
import { shortenAddress } from "@/lib/format";
import { requestGlobalVoiceKillSwitch } from "@/lib/voice-playback-monitor";

export function ControlPlaneShell() {
  const {
    connected,
    connecting,
    address,
    canSignAnchorTransactions,
    storageDegraded,
    openConnectModal,
  } = useOwnerWallet();
  const { isVaultInitialized, onChainPolicy } = useVaultControl();
  const { m } = useI18n();

  const isWalletActive = Boolean(connected && address);
  const [activeSection, setActiveSection] = useState<WorkspaceSection>(() =>
    isWalletActive ? "overview" : "briefing",
  );
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const wasConnectedRef = useRef(isWalletActive);
  const explicitTabRef = useRef(false);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const rawTab = new URLSearchParams(window.location.search)
      .get("tab")
      ?.trim()
      .toLowerCase();
    const validTabs: readonly WorkspaceSection[] = [
      "overview",
      "payments",
      "redteam",
      "policy",
      "addresses",
      "security",
      "briefing",
    ];
    if (rawTab && (validTabs as readonly string[]).includes(rawTab)) {
      explicitTabRef.current = true;
      setActiveSection(rawTab as WorkspaceSection);
    }
  }, []);

  useEffect(() => {
    if (
      !explicitTabRef.current &&
      !wasConnectedRef.current &&
      isWalletActive &&
      activeSection === "briefing"
    ) {
      setActiveSection("overview");
    }
    wasConnectedRef.current = isWalletActive;
  }, [isWalletActive, activeSection]);

  return (
    <div className="flex min-h-dvh bg-aegis-canvas text-aegis-primary">
      <AppSidebar
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center justify-between gap-2 border-b border-white/[0.06] px-3 sm:gap-3 sm:px-8 lg:px-10">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px] sm:gap-2.5">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label={m.shell.openNavigation}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100 md:hidden"
            >
              <Menu className="h-4 w-4" aria-hidden="true" />
            </button>

            <span className="hidden text-zinc-500 sm:inline">ZNR402</span>
            <span
              className="hidden text-zinc-700 sm:inline"
              aria-hidden="true"
            >
              /
            </span>
            <span className="min-w-0 truncate font-medium text-zinc-200">
              {m.sections[activeSection]}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-3">
            <LanguageSwitcher />
            <span
              className="hidden h-3.5 w-px bg-white/[0.08] sm:inline-block"
              aria-hidden="true"
            />
            {connected && address ? (
              <span className="font-mono text-[11px] text-zinc-400 sm:text-[12px]">
                {shortenAddress(address, 4)}
              </span>
            ) : activeSection !== "overview" && activeSection !== "briefing" ? (
              <Button
                variant="secondary"
                size="sm"
                className="px-2 text-[11px] sm:px-2.5 sm:text-[12px]"
                onClick={openConnectModal}
              >
                {m.shell.connect}
              </Button>
            ) : (
              <span className="font-mono text-[11px] text-zinc-600 sm:text-[12px]">
                {m.shell.devnet}
              </span>
            )}
          </div>
        </header>

        <main className="flex-1 px-4 py-8 sm:px-8 sm:py-10 lg:px-12 lg:py-12">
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
          ) : activeSection === "briefing" ? (
            <JudgeLandingView
              connected={Boolean(connected && address)}
              connecting={connecting}
              storageDegraded={storageDegraded}
              onEnterDemo={openConnectModal}
              onNavigate={setActiveSection}
            />
          ) : (
            <SecurityView />
          )}
        </main>
      </div>

      <JudgeQuickstartDock
        activeSection={activeSection}
        onNavigate={setActiveSection}
      />

      <VoiceAlertToast
        canTriggerKillSwitch={
          connected &&
          isVaultInitialized &&
          !Boolean(onChainPolicy?.isFrozen) &&
          canSignAnchorTransactions
        }
        onOpenKillSwitch={() => {
          requestGlobalVoiceKillSwitch();
          setActiveSection("redteam");
        }}
      />

      <ConnectWalletModal />
    </div>
  );
}
