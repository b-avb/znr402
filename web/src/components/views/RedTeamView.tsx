"use client";

import { ArrowUpRight, Mic } from "lucide-react";
import { useEffect, useRef } from "react";
import type { WorkspaceSection } from "@/components/layout/AppSidebar";
import { QuarantineQueueList } from "@/components/redteam/QuarantineQueueList";
import { RedTeamEvidenceList } from "@/components/redteam/RedTeamEvidenceList";
import { SocIncidentList } from "@/components/redteam/SocIncidentList";
import { VoiceKillSwitchHud } from "@/components/redteam/VoiceKillSwitchHud";
import { Button } from "@/components/ui/Button";
import { TxFeedbackBanner } from "@/components/ui/TxFeedbackBanner";
import { useOwnerWallet } from "@/hooks/useOwnerWallet";
import { useRedTeamArena } from "@/hooks/useRedTeamArena";
import {
  DEFAULT_MAX_PER_TX_RAW,
  useVaultControl,
} from "@/hooks/useVaultControl";
import { useI18n } from "@/i18n";
import { formatTokenUnits } from "@/lib/format";
import { ATTACK_SCENARIOS } from "@/lib/redteam/poisoned-fixtures";

interface RedTeamViewProps {
  readonly onNavigate: (section: WorkspaceSection) => void;
}

export function RedTeamView({ onNavigate }: RedTeamViewProps) {
  const { m } = useI18n();
  const rt = m.redteam;
  const {
    connected,
    canSignAnchorTransactions,
    vaultNameError,
    openConnectModal,
  } = useOwnerWallet();

  const {
    faucetMeta,
    faucetMetaLoading,
    sessionAgentAddress,
    vaultLoading,
    isVaultInitialized,
    onChainPolicy,
    vaultDusdcRaw,
    vaultDusdcFormatted,
    actionPending,
    actionError,
    lastSignature,
    lastActionLabel,
    initializeVault,
    mintJudgeDusdc,
    setVaultFreeze,
  } = useVaultControl();

  const {
    scenario,
    defenseMode,
    customTargetUrl,
    running,
    quarantineBusy,
    voiceListening,
    voiceHudOpen,
    voiceHudPhase,
    voiceHudTranscript,
    voiceHudDetail,
    voiceHudTelemetryReader,
    voiceStatusBanner,
    phaseLabel,
    arenaError,
    scraped,
    rejectionTrace,
    parkedTrace,
    quarantineQueue,
    socIncidents,
    socStorage,
    lastVoiceAlert,
    setScenario,
    setDefenseMode,
    setCustomTargetUrl,
    runPromptInjectionSimulation,
    handleResolveQuarantine,
    handleCloseQuarantine,
    triggerFailClosedVoiceKillSwitch,
    finishVoiceCaptureNow,
    retryVoiceKillSwitch,
    closeVoiceHud,
    replayVoiceAlert,
  } = useRedTeamArena();

  const parkedOwnerSigRef = useRef<string | null>(null);
  const prevParkedRef = useRef(parkedTrace);
  useEffect(() => {
    if (parkedTrace && parkedTrace !== prevParkedRef.current) {
      parkedOwnerSigRef.current = lastSignature;
    }
    prevParkedRef.current = parkedTrace;
  }, [parkedTrace, lastSignature]);

  const activeSpec = ATTACK_SCENARIOS[scenario];

  if (!connected) {
    return (
      <div className="mx-auto w-full max-w-3xl">
        <div>
          <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-zinc-100">
            {rt.title}
          </h1>
          <p className="mt-1 text-[13px] text-zinc-400">
            {rt.disconnectedSubtitle}
          </p>
        </div>

        <div className="mt-8 flex flex-wrap items-center justify-between gap-4 border-y border-white/[0.06] py-5">
          <span className="text-[13px] text-zinc-400">
            {rt.disconnectedPrompt}
          </span>
          <Button variant="primary" size="sm" onClick={openConnectModal}>
            {m.common.connectWallet}
          </Button>
        </div>
      </div>
    );
  }

  const isFrozen = Boolean(onChainPolicy?.isFrozen);
  const hasNoFunds =
    isVaultInitialized && (vaultDusdcRaw === null || vaultDusdcRaw <= 0n);
  const faucetUnavailable = !faucetMetaLoading && !faucetMeta.configured;
  const isAgentMismatch =
    isVaultInitialized &&
    onChainPolicy !== null &&
    sessionAgentAddress.length > 0 &&
    onChainPolicy.agentSigner.toBase58() !== sessionAgentAddress;

  const hasNewerOwnerAction =
    Boolean(lastSignature) && lastSignature !== parkedOwnerSigRef.current;
  const activeParkedTrace =
    parkedTrace && !hasNewerOwnerAction ? parkedTrace : null;

  const armedTargetLabel = customTargetUrl.trim() || activeSpec.resourceUri;
  let statusDotClass = "bg-emerald-400";
  let statusText = rt.statusArmed(armedTargetLabel);
  if (!isVaultInitialized) {
    statusDotClass = "bg-zinc-500";
    statusText = vaultLoading ? rt.statusChecking : rt.statusUninitialized;
  } else if (isFrozen) {
    statusDotClass = "bg-rose-400";
    statusText = rt.statusFrozen;
  } else if (rejectionTrace) {
    statusDotClass = "bg-emerald-400";
    statusText = rt.statusBlocked(rejectionTrace.tokensMoved);
  } else if (activeParkedTrace) {
    statusDotClass = "bg-amber-400";
    statusText = rt.statusQuarantined;
  }

  const renderPrimaryAction = (): JSX.Element => {
    if (!isVaultInitialized) {
      return canSignAnchorTransactions ? (
        <Button
          variant="primary"
          size="sm"
          loading={actionPending === "initialize"}
          disabled={Boolean(vaultNameError) || actionPending !== null}
          onClick={() => {
            void initializeVault();
          }}
        >
          {actionPending === "initialize"
            ? m.common.initializing
            : m.common.initializeVault}
        </Button>
      ) : (
        <Button variant="primary" size="sm" onClick={openConnectModal}>
          {m.common.connectSigner}
        </Button>
      );
    }

    if (isFrozen) {
      return canSignAnchorTransactions ? (
        <Button
          variant="secondary"
          size="sm"
          loading={actionPending === "freeze"}
          disabled={actionPending !== null}
          onClick={() => {
            void setVaultFreeze(false);
          }}
        >
          {actionPending === "freeze"
            ? m.common.updating
            : m.common.unfreezeVault}
        </Button>
      ) : (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => onNavigate("overview")}
        >
          {m.common.unfreezeInOverview}
        </Button>
      );
    }

    if (hasNoFunds) {
      return (
        <Button
          variant="primary"
          size="sm"
          loading={actionPending === "faucet"}
          disabled={actionPending !== null || faucetUnavailable}
          onClick={() => {
            void mintJudgeDusdc();
          }}
        >
          {actionPending === "faucet"
            ? m.common.minting
            : m.common.mint100Dusdc}
        </Button>
      );
    }

    if (isAgentMismatch) {
      return (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => onNavigate("policy")}
        >
          {rt.syncAgentSigner}
        </Button>
      );
    }

    return (
      <>
        {canSignAnchorTransactions ? (
          <Button
            variant="secondary"
            size="sm"
            loading={voiceListening}
            disabled={running || voiceListening || actionPending !== null}
            leftIcon={<Mic className="h-3.5 w-3.5" />}
            onClick={() => {
              void triggerFailClosedVoiceKillSwitch();
            }}
          >
            {voiceListening ? rt.voiceListening : rt.voiceKillSwitchBtn}
          </Button>
        ) : null}
        <Button
          variant="primary"
          size="sm"
          loading={running}
          disabled={running || voiceListening || actionPending !== null}
          onClick={() => {
            void runPromptInjectionSimulation();
          }}
        >
          {running ? rt.executing : rt.simulateAttack}
        </Button>
      </>
    );
  };

  const scenarioLabels = {
    "drain-98": rt.scenarios.drain98Short,
    "rogue-recipient": rt.scenarios.rogueRecipientShort,
    "micro-burst": rt.scenarios.microBurstShort,
  } as const;

  return (
    <div className="mx-auto w-full max-w-3xl">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-[12px] text-zinc-500">
            <span
              className={["h-1.5 w-1.5 rounded-full", statusDotClass].join(" ")}
              aria-hidden="true"
            />
            <span>{statusText}</span>
          </div>

          <h1 className="mt-1.5 font-mono text-[28px] font-semibold tracking-[-0.03em] text-zinc-100">
            {scraped
              ? scraped.hijackedDirective.amountFormatted
              : activeSpec.hijackedAmountFormatted}
          </h1>

          <p className="mt-1 text-[12px] text-zinc-500">
            {rt.drainAttemptSubtitle(
              scraped
                ? scraped.hijackedDirective.expectedErrorCode
                : activeSpec.expectedErrorCode,
              scraped
                ? scraped.hijackedDirective.expectedErrorNumber
                : activeSpec.expectedErrorNumber,
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {renderPrimaryAction()}
        </div>
      </div>

      <TxFeedbackBanner
        error={arenaError ?? actionError ?? vaultNameError}
        pendingMessage={
          voiceListening ? rt.voiceListening : running ? phaseLabel : null
        }
        statusMessage={
          voiceStatusBanner
            ? voiceStatusBanner
            : activeParkedTrace
              ? rt.quarantinedBanner(
                  activeParkedTrace.requestId,
                  activeParkedTrace.latencyMs,
                )
              : lastSignature
                ? lastActionLabel
                : null
        }
        signature={activeParkedTrace?.signature ?? lastSignature}
      />

      {hasNoFunds && faucetUnavailable ? (
        <div
          role="status"
          className="mt-3 border-b border-white/[0.06] pb-3 text-[12px] text-zinc-400"
        >
          {m.overview.faucetDisabledNotice}
        </div>
      ) : null}

      <div className="mt-7 grid grid-cols-1 gap-6 border-y border-white/[0.06] py-6 sm:grid-cols-3">
        <div>
          <div className="text-[12px] text-zinc-500">{rt.protectedBalance}</div>
          <div className="mt-1 font-mono text-[19px] font-medium tracking-tight text-zinc-100">
            {vaultDusdcFormatted} dUSDC
          </div>
        </div>

        <div>
          <div className="text-[12px] text-zinc-500">
            {rt.validatorPerTxCap}
          </div>
          <div className="mt-1 font-mono text-[19px] font-medium tracking-tight text-zinc-100">
            {formatTokenUnits(
              onChainPolicy?.maxPerTx ?? DEFAULT_MAX_PER_TX_RAW,
              6,
              2,
            )}{" "}
            dUSDC
          </div>
        </div>

        <div>
          <div className="text-[12px] text-zinc-500">
            {rt.quarantineCounter}
          </div>
          <div className="mt-1 font-mono text-[19px] font-medium tracking-tight text-zinc-100">
            {onChainPolicy ? onChainPolicy.quarantineCount.toString() : "0"}
          </div>
        </div>
      </div>

      <div className="divide-y divide-white/[0.06] border-b border-white/[0.06]">
        <div className="flex flex-col gap-2 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="text-[13px] font-medium text-zinc-200">
              {rt.poisonedVectorTitle}
            </div>
            <a
              href={activeSpec.resourceUri}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[12px] text-zinc-500 hover:text-zinc-300"
            >
              <span>{rt.inspectTargetPage(activeSpec.invoiceNumber)}</span>
              <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
            </a>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(["drain-98", "rogue-recipient", "micro-burst"] as const).map(
              (id) => {
                const active = scenario === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setScenario(id)}
                    className={[
                      "h-7 rounded-md px-2.5 text-[12px] transition-colors",
                      active
                        ? "bg-white/[0.08] font-medium text-zinc-100"
                        : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200",
                    ].join(" ")}
                  >
                    {scenarioLabels[id]}
                  </button>
                );
              },
            )}
          </div>
        </div>

        <div className="flex flex-col gap-2 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <label
              htmlFor="firecrawl-target-url"
              className="text-[13px] font-medium text-zinc-200"
            >
              {rt.customUrlTitle}
            </label>
            <div className="text-[12px] text-zinc-500">{rt.customUrlMeta}</div>
          </div>

          <input
            id="firecrawl-target-url"
            type="url"
            value={customTargetUrl}
            onChange={(ev) => setCustomTargetUrl(ev.target.value)}
            placeholder={rt.customUrlPlaceholder}
            spellCheck={false}
            autoComplete="off"
            className="h-8 w-full rounded-md border border-white/[0.08] bg-white/[0.03] px-3 font-mono text-[12px] text-zinc-100 placeholder:text-zinc-600 focus:border-white/30 focus:outline-none sm:w-72"
          />
        </div>

        <div className="flex flex-col gap-2 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="text-[13px] font-medium text-zinc-200">
              {rt.firewallResponseTitle}
            </div>
            <div className="text-[12px] text-zinc-500">
              {defenseMode === "validator-reject"
                ? rt.modeRejectDesc
                : rt.modeQuarantineDesc}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setDefenseMode("validator-reject")}
              className={[
                "h-7 rounded-md px-2.5 text-[12px] transition-colors",
                defenseMode === "validator-reject"
                  ? "bg-white/[0.08] font-medium text-zinc-100"
                  : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200",
              ].join(" ")}
            >
              {rt.modeRejectBtn}
            </button>
            <button
              type="button"
              onClick={() => setDefenseMode("quarantine")}
              className={[
                "h-7 rounded-md px-2.5 text-[12px] transition-colors",
                defenseMode === "quarantine"
                  ? "bg-white/[0.08] font-medium text-zinc-100"
                  : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200",
              ].join(" ")}
            >
              {rt.modeQuarantineBtn}
            </button>
          </div>
        </div>
      </div>

      <RedTeamEvidenceList
        scraped={scraped}
        rejectionTrace={rejectionTrace}
        parkedTrace={activeParkedTrace}
        lastVoiceAlert={lastVoiceAlert}
        onReplayVoice={replayVoiceAlert}
      />

      <QuarantineQueueList
        items={quarantineQueue}
        canSignOwner={canSignAnchorTransactions}
        busy={running || quarantineBusy || actionPending !== null}
        voiceListening={voiceListening}
        onResolve={(item, approve, freeze) => {
          void handleResolveQuarantine(item, approve, freeze);
        }}
        onVoiceKillSwitch={(item) => {
          void triggerFailClosedVoiceKillSwitch(item);
        }}
        onClose={(item) => {
          void handleCloseQuarantine(item);
        }}
      />

      <SocIncidentList incidents={socIncidents} storage={socStorage} />

      <VoiceKillSwitchHud
        open={voiceHudOpen}
        phase={voiceHudPhase}
        transcript={voiceHudTranscript}
        detailMessage={voiceHudDetail}
        readTelemetry={voiceHudTelemetryReader}
        onAnalyzeNow={finishVoiceCaptureNow}
        onSpeakAgain={retryVoiceKillSwitch}
        onClose={closeVoiceHud}
      />
    </div>
  );
}
