"use client";

import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Loader2,
} from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { WorkspaceSection } from "@/components/layout/AppSidebar";
import { useOwnerWallet } from "@/hooks/useOwnerWallet";
import { useVaultControl } from "@/hooks/useVaultControl";
import { useI18n } from "@/i18n";
import {
  getVoicePlaybackSnapshot,
  subscribeVoicePlayback,
} from "@/lib/voice-playback-monitor";

export interface JudgeQuickstartDockProps {
  readonly activeSection: WorkspaceSection;
  readonly onNavigate: (section: WorkspaceSection) => void;
}

const VOICE_SERVER_SNAPSHOT = {
  visible: false,
  playing: false,
  hudOpen: false,
  payload: null,
  startedAt: 0,
} as const;

export function JudgeQuickstartDock({
  activeSection,
  onNavigate,
}: JudgeQuickstartDockProps) {
  const { m } = useI18n();
  const jl = m.judgeLanding;

  const {
    connected,
    address,
    authSource,
    canSignAnchorTransactions,
    vaultNameError,
    openConnectModal,
    connectSandboxSigner,
  } = useOwnerWallet();

  const {
    faucetMeta,
    faucetMetaLoading,
    isVaultInitialized,
    onChainPolicy,
    vaultDusdcRaw,
    actionPending,
    initializeVault,
    mintJudgeDusdc,
  } = useVaultControl();

  const voiceSnap = useSyncExternalStore(
    subscribeVoicePlayback,
    getVoicePlaybackSnapshot,
    () => VOICE_SERVER_SNAPSHOT,
  );

  const [collapsed, setCollapsed] = useState(false);
  const [redTeamObserved, setRedTeamObserved] = useState(false);
  const pendingPollarAutoInitRef = useRef(false);

  // Track when Red-Team fires an alert during this session
  useEffect(() => {
    if (voiceSnap.startedAt > 0) {
      setRedTeamObserved(true);
    }
  }, [voiceSnap.startedAt]);

  // Reset Red-Team observed flag if owner switches wallet
  useEffect(() => {
    setRedTeamObserved(false);
  }, [address]);

  // Complete 1-click vault initialization right after pairing Policy Co-Signer on Pollar Embedded
  useEffect(() => {
    if (
      pendingPollarAutoInitRef.current &&
      connected &&
      address &&
      canSignAnchorTransactions &&
      !isVaultInitialized &&
      actionPending === null
    ) {
      pendingPollarAutoInitRef.current = false;
      void initializeVault();
    }
  }, [
    connected,
    address,
    canSignAnchorTransactions,
    isVaultInitialized,
    actionPending,
    initializeVault,
  ]);

  // Hide on disconnected Judge Landing (Overview / Judge Brief) since the 3 steps are already inline on screen
  const isLandingVisibleOnScreen =
    (!connected || !address) &&
    (activeSection === "overview" || activeSection === "briefing");

  // Yield bottom-right corner cleanly while VoiceAlertToast or full-screen Voice HUD is active
  const isVoiceOverlayActive = voiceSnap.visible || voiceSnap.hudOpen;

  if (isLandingVisibleOnScreen || isVoiceOverlayActive) {
    return null;
  }

  const step1Done = Boolean(connected && address && isVaultInitialized);
  const step2Done = Boolean(
    step1Done && vaultDusdcRaw !== null && vaultDusdcRaw > 0n,
  );
  const step3Done = Boolean(
    step1Done &&
      (redTeamObserved ||
        (onChainPolicy &&
          (onChainPolicy.quarantineCount > 0n || onChainPolicy.isFrozen))),
  );

  const completedCount =
    (step1Done ? 1 : 0) + (step2Done ? 1 : 0) + (step3Done ? 1 : 0);

  const faucetUnavailable = !faucetMetaLoading && !faucetMeta.configured;

  const handleStep1 = () => {
    if (!connected || !address) {
      openConnectModal();
      return;
    }
    if (!canSignAnchorTransactions) {
      if (authSource === "pollar-embedded") {
        pendingPollarAutoInitRef.current = true;
        connectSandboxSigner();
        return;
      }
      openConnectModal();
      return;
    }
    if (step1Done) {
      onNavigate("overview");
      return;
    }
    if (vaultNameError) {
      onNavigate("overview");
      return;
    }
    if (actionPending === null) {
      void initializeVault();
    }
  };

  const handleStep2 = () => {
    if (!connected || !address) {
      openConnectModal();
      return;
    }
    if (!step1Done) {
      handleStep1();
      return;
    }
    if (step2Done || faucetUnavailable) {
      onNavigate("overview");
      return;
    }
    if (actionPending === null) {
      void mintJudgeDusdc();
    }
  };

  const handleStep3 = () => {
    if (!connected || !address) {
      openConnectModal();
      return;
    }
    onNavigate("redteam");
    if (typeof window !== "undefined" && window.innerWidth < 640) {
      setCollapsed(true);
    }
  };

  if (collapsed) {
    return (
      <aside
        aria-label={jl.stepsTitle}
        className="fixed bottom-4 right-4 z-30 sm:bottom-5 sm:right-5"
      >
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          aria-label={jl.dockExpandAria}
          className="inline-flex h-9 items-center gap-2.5 rounded-lg border border-white/[0.1] bg-[#0B0B0D]/95 px-3.5 shadow-2xl backdrop-blur-md transition-colors hover:border-white/[0.18] hover:text-zinc-100"
        >
          <span
            className={[
              "h-1.5 w-1.5 rounded-full",
              completedCount === 3 ? "bg-emerald-400" : "bg-zinc-300",
            ].join(" ")}
            aria-hidden="true"
          />
          <span className="font-mono text-[11px] font-medium uppercase tracking-[0.06em] text-zinc-200">
            {jl.stepsTitle}
          </span>
          <span className="font-mono text-[11px] text-zinc-400">
            {completedCount}/3
          </span>
          <ChevronUp className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
        </button>
      </aside>
    );
  }

  return (
    <aside
      aria-label={jl.stepsTitle}
      className="fixed bottom-4 right-4 z-30 w-[calc(100vw-2rem)] max-w-[304px] divide-y divide-white/[0.06] rounded-xl border border-white/[0.1] bg-[#0B0B0D]/95 shadow-2xl backdrop-blur-md sm:bottom-5 sm:right-5"
    >
      <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <span
            className={[
              "h-1.5 w-1.5 rounded-full",
              completedCount === 3 ? "bg-emerald-400" : "bg-zinc-300",
            ].join(" ")}
            aria-hidden="true"
          />
          <span className="font-mono text-[10.5px] font-medium uppercase tracking-[0.07em] text-zinc-300">
            {jl.stepsTitle}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <span className="font-mono text-[11px] text-zinc-500">
            {completedCount}/3
          </span>
          <button
            type="button"
            onClick={() => setCollapsed(true)}
            aria-label={jl.dockCollapseAria}
            className="inline-flex h-5 w-5 items-center justify-center rounded text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200"
          >
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Step 01: Initialize Vault */}
      <button
        type="button"
        disabled={actionPending !== null && actionPending !== "initialize"}
        onClick={handleStep1}
        className="group flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-white/[0.03] disabled:opacity-50"
      >
        <span className="flex min-w-0 items-center gap-2.5">
          {step1Done ? (
            <Check
              className="h-3.5 w-3.5 shrink-0 text-emerald-400"
              aria-hidden="true"
            />
          ) : actionPending === "initialize" ? (
            <Loader2
              className="h-3.5 w-3.5 shrink-0 animate-spin text-zinc-200"
              aria-hidden="true"
            />
          ) : (
            <span className="font-mono text-[11px] text-zinc-500">01</span>
          )}
          <span
            className={[
              "truncate text-[12.5px]",
              step1Done
                ? "text-zinc-400"
                : "font-medium text-zinc-100 group-hover:text-white",
            ].join(" ")}
          >
            {actionPending === "initialize"
              ? m.common.initializing
              : jl.step1Title}
          </span>
        </span>

        <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] text-zinc-500 group-hover:text-zinc-200">
          <span>{step1Done ? jl.dockStatusDone : jl.dockActionRun}</span>
          {!step1Done ? (
            <ArrowRight className="h-3 w-3" aria-hidden="true" />
          ) : null}
        </span>
      </button>

      {/* Step 02: Mint 100 dUSDC */}
      <button
        type="button"
        disabled={actionPending !== null && actionPending !== "faucet"}
        onClick={handleStep2}
        className="group flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-white/[0.03] disabled:opacity-50"
      >
        <span className="flex min-w-0 items-center gap-2.5">
          {step2Done ? (
            <Check
              className="h-3.5 w-3.5 shrink-0 text-emerald-400"
              aria-hidden="true"
            />
          ) : actionPending === "faucet" ? (
            <Loader2
              className="h-3.5 w-3.5 shrink-0 animate-spin text-zinc-200"
              aria-hidden="true"
            />
          ) : (
            <span className="font-mono text-[11px] text-zinc-500">02</span>
          )}
          <span
            className={[
              "truncate text-[12.5px]",
              step2Done
                ? "text-zinc-400"
                : step1Done
                  ? "font-medium text-zinc-100 group-hover:text-white"
                  : "text-zinc-300 group-hover:text-zinc-100",
            ].join(" ")}
          >
            {actionPending === "faucet" ? m.common.minting : jl.step2Title}
          </span>
        </span>

        <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] text-zinc-500 group-hover:text-zinc-200">
          <span>{step2Done ? jl.dockStatusDone : jl.dockActionRun}</span>
          {!step2Done ? (
            <ArrowRight className="h-3 w-3" aria-hidden="true" />
          ) : null}
        </span>
      </button>

      {/* Step 03: Run Red-Team */}
      <button
        type="button"
        onClick={handleStep3}
        className="group flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-white/[0.03]"
      >
        <span className="flex min-w-0 items-center gap-2.5">
          {step3Done ? (
            <Check
              className="h-3.5 w-3.5 shrink-0 text-emerald-400"
              aria-hidden="true"
            />
          ) : (
            <span className="font-mono text-[11px] text-zinc-500">03</span>
          )}
          <span
            className={[
              "truncate text-[12.5px]",
              step3Done
                ? "text-zinc-400"
                : step2Done
                  ? "font-medium text-zinc-100 group-hover:text-white"
                  : "text-zinc-300 group-hover:text-zinc-100",
            ].join(" ")}
          >
            {jl.step3Title}
          </span>
        </span>

        <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] text-zinc-500 group-hover:text-zinc-200">
          <span>
            {step3Done ? jl.dockStatusDone : jl.dockStatusOpen}
          </span>
          {!step3Done ? (
            <ArrowRight className="h-3 w-3" aria-hidden="true" />
          ) : null}
        </span>
      </button>
    </aside>
  );
}
