"use client";

import {
  ArrowUpRight,
  BookOpen,
  KeyRound,
  Layers,
  LogOut,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  X,
  Zap,
} from "lucide-react";
import { ZnrLogo } from "@/components/ui/AegisLogo";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import { useOwnerWallet } from "@/hooks/useOwnerWallet";
import { useI18n } from "@/i18n";
import { explorerAddressUrl, shortenAddress } from "@/lib/format";

export type WorkspaceSection =
  | "overview"
  | "payments"
  | "redteam"
  | "policy"
  | "addresses"
  | "security"
  | "briefing";

interface AppSidebarProps {
  readonly activeSection: WorkspaceSection;
  readonly onSelectSection: (section: WorkspaceSection) => void;
  readonly mobileOpen: boolean;
  readonly onCloseMobile: () => void;
}

const NAV_ICONS: ReadonlyArray<{
  readonly id: WorkspaceSection;
  readonly icon: typeof Layers;
}> = [
  { id: "briefing", icon: BookOpen },
  { id: "overview", icon: Layers },
  { id: "payments", icon: Zap },
  { id: "redteam", icon: ShieldAlert },
  { id: "policy", icon: SlidersHorizontal },
  { id: "addresses", icon: KeyRound },
  { id: "security", icon: ShieldCheck },
];

function SidebarContent({
  activeSection,
  onSelectSection,
  onCloseMobile,
  showMobileClose,
}: {
  readonly activeSection: WorkspaceSection;
  readonly onSelectSection: (section: WorkspaceSection) => void;
  readonly onCloseMobile: () => void;
  readonly showMobileClose: boolean;
}) {
  const { connected, address, providerLabel, disconnectAll } =
    useOwnerWallet();
  const { m } = useI18n();

  const shortProvider = providerLabel.split("·")[0]?.trim() ?? providerLabel;

  return (
    <div className="flex h-full flex-col bg-[#08080A] text-zinc-100">
      <div className="flex h-14 items-center justify-between px-4">
        <div className="flex items-center gap-2.5">
          <ZnrLogo className="h-[18px] w-[18px] text-zinc-100" />
          <span className="text-[14px] font-semibold tracking-[-0.015em] text-zinc-100">
            ZNR402
          </span>
        </div>

        {showMobileClose ? (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label={m.shell.closeNavigation}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : null}
      </div>

      <nav
        aria-label={m.shell.primaryNavigation}
        className="flex-1 space-y-0.5 px-2.5 pt-2"
      >
        {NAV_ICONS.map((item) => {
          const Icon = item.icon;
          const isActive = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-current={isActive ? "page" : undefined}
              onClick={() => {
                onSelectSection(item.id);
                onCloseMobile();
              }}
              className={[
                "flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] transition-colors",
                "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/40",
                isActive
                  ? "bg-white/[0.07] font-medium text-zinc-100"
                  : "font-normal text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200",
              ].join(" ")}
            >
              <Icon
                className={[
                  "h-3.5 w-3.5 shrink-0",
                  isActive ? "text-zinc-100" : "text-zinc-500",
                ].join(" ")}
                aria-hidden="true"
              />
              <span>{m.sections[item.id]}</span>
            </button>
          );
        })}
      </nav>

      <div className="space-y-3 border-t border-white/[0.06] px-4 py-3.5">
        <a
          href={explorerAddressUrl(
            PUBLIC_APP_CONFIG.aegisProgramIdBase58,
            PUBLIC_APP_CONFIG.solanaCluster,
          )}
          target="_blank"
          rel="noopener noreferrer"
          className="group flex items-center justify-between text-[12px] text-zinc-500 transition-colors hover:text-zinc-300"
        >
          <span className="flex items-center gap-2">
            <span
              className="h-1.5 w-1.5 rounded-full bg-emerald-400"
              aria-hidden="true"
            />
            <span>{m.shell.solanaDevnet}</span>
          </span>
          <ArrowUpRight
            className="h-3 w-3 opacity-60 transition-opacity group-hover:opacity-100"
            aria-hidden="true"
          />
        </a>

        {connected && address ? (
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <div className="min-w-0">
              <div className="truncate font-mono text-[12px] text-zinc-200">
                {shortenAddress(address, 4)}
              </div>
              <div className="truncate text-[11px] text-zinc-500">
                {shortProvider}
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                void disconnectAll();
              }}
              aria-label={m.shell.disconnectOwnerAria}
              title={m.shell.disconnectWalletTitle}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/40"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        ) : (
          <div className="text-[12px] text-zinc-600">
            {m.shell.ownerNotConnected}
          </div>
        )}
      </div>
    </div>
  );
}

export function AppSidebar({
  activeSection,
  onSelectSection,
  mobileOpen,
  onCloseMobile,
}: AppSidebarProps) {
  return (
    <>
      <aside className="hidden md:sticky md:top-0 md:flex md:h-dvh md:w-[224px] md:shrink-0 md:flex-col md:border-r md:border-white/[0.06]">
        <SidebarContent
          activeSection={activeSection}
          onSelectSection={onSelectSection}
          onCloseMobile={onCloseMobile}
          showMobileClose={false}
        />
      </aside>

      {mobileOpen ? (
        <div
          className="fixed inset-0 z-40 flex bg-black/65 backdrop-blur-sm md:hidden"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              onCloseMobile();
            }
          }}
        >
          <div className="h-full w-[240px] border-r border-white/[0.08]">
            <SidebarContent
              activeSection={activeSection}
              onSelectSection={onSelectSection}
              onCloseMobile={onCloseMobile}
              showMobileClose
            />
          </div>
        </div>
      ) : null}
    </>
  );
}
