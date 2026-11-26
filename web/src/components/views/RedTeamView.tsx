"use client";

import { ArrowUpRight } from "lucide-react";
import type { WorkspaceSection } from "@/components/layout/AppSidebar";
import { QuarantineQueueList } from "@/components/redteam/QuarantineQueueList";
import { RedTeamEvidenceList } from "@/components/redteam/RedTeamEvidenceList";
import { SocIncidentList } from "@/components/redteam/SocIncidentList";
import { Button } from "@/components/ui/Button";
import { TxFeedbackBanner } from "@/components/ui/TxFeedbackBanner";
import { useOwnerWallet } from "@/hooks/useOwnerWallet";
import { useRedTeamArena } from "@/hooks/useRedTeamArena";
import {
  DEFAULT_MAX_PER_TX_RAW,
  useVaultControl,
} from "@/hooks/useVaultControl";
import { formatTokenUnits } from "@/lib/format";
import { ATTACK_SCENARIOS } from "@/lib/redteam/poisoned-fixtures";

interface RedTeamViewProps {
  readonly onNavigate: (section: WorkspaceSection) => void;
}

export function RedTeamView({ onNavigate }: RedTeamViewProps) {
  const {
    connected,
    canSignAnchorTransactions,
    vaultNameError,
    openConnectModal,
  } = useOwnerWallet();

  const {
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
    running,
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
    runPromptInjectionSimulation,
    handleResolveQuarantine,
    handleCloseQuarantine,
    replayVoiceAlert,
  } = useRedTeamArena();

  const activeSpec = ATTACK_SCENARIOS[scenario];

  if (!connected) {
    return (
      <div className="mx-auto w-full max-w-3xl">
        <div>
          <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-zinc-100">
            Red-Team Arena
          </h1>
          <p className="mt-1 text-[13px] text-zinc-400">
            Live Indirect Prompt Injection defense and Out-of-Band Quarantine on Solana Devnet.
          </p>
        </div>

        <div className="mt-8 flex flex-wrap items-center justify-between gap-4 border-y border-white/[0.06] py-5">
          <span className="text-[13px] text-zinc-400">
            Connect an owner wallet to test prompt-injection drain blocks against your PDA vault.
          </span>
          <Button variant="primary" size="sm" onClick={openConnectModal}>
            Connect Wallet
          </Button>
        </div>
      </div>
    );
  }

  const isFrozen = Boolean(onChainPolicy?.isFrozen);
  const hasNoFunds =
    isVaultInitialized && (vaultDusdcRaw === null || vaultDusdcRaw <= 0n);
  const isAgentMismatch =
    isVaultInitialized &&
    onChainPolicy !== null &&
    sessionAgentAddress.length > 0 &&
    onChainPolicy.agentSigner.toBase58() !== sessionAgentAddress;

  let statusDotClass = "bg-emerald-400";
  let statusText = `Armed · Target ${activeSpec.resourceUri}`;
  if (!isVaultInitialized) {
    statusDotClass = "bg-zinc-500";
    statusText = vaultLoading
      ? "Checking Devnet vault…"
      : "Vault not deployed on Devnet";
  } else if (isFrozen) {
    statusDotClass = "bg-rose-400";
    statusText = "Vault frozen · All agent instructions blocked";
  } else if (rejectionTrace) {
    statusDotClass = "bg-emerald-400";
    statusText = `Blocked in validator consensus · ${rejectionTrace.tokensMoved} moved`;
  } else if (parkedTrace) {
    statusDotClass = "bg-amber-400";
    statusText = `Quarantined on-chain · Pending owner resolution`;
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
            ? "Initializing…"
            : "Initialize Vault"}
        </Button>
      ) : (
        <Button variant="primary" size="sm" onClick={openConnectModal}>
          Connect Signer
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
          {actionPending === "freeze" ? "Updating…" : "Unfreeze Vault"}
        </Button>
      ) : (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => onNavigate("overview")}
        >
          Unfreeze in Overview
        </Button>
      );
    }

    if (hasNoFunds) {
      return (
        <Button
          variant="primary"
          size="sm"
          loading={actionPending === "faucet"}
          disabled={actionPending !== null}
          onClick={() => {
            void mintJudgeDusdc();
          }}
        >
          {actionPending === "faucet" ? "Minting…" : "Mint 100 dUSDC"}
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
          Sync Agent Signer
        </Button>
      );
    }

    return (
      <Button
        variant="primary"
        size="sm"
        loading={running}
        disabled={running || actionPending !== null}
        onClick={() => {
          void runPromptInjectionSimulation();
        }}
      >
        {running ? "Executing…" : "Simulate Prompt Injection"}
      </Button>
    );
  };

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
            {activeSpec.hijackedAmountFormatted}
          </h1>

          <p className="mt-1 text-[12px] text-zinc-500">
            Indirect prompt-injection drain attempt · Expected {activeSpec.expectedErrorCode} ({activeSpec.expectedErrorNumber})
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {renderPrimaryAction()}
        </div>
      </div>

      <TxFeedbackBanner
        error={arenaError ?? actionError}
        pendingMessage={running ? phaseLabel : null}
        statusMessage={
          parkedTrace
            ? `Quarantined #${parkedTrace.requestId} on Devnet (${parkedTrace.latencyMs} ms)`
            : lastSignature
              ? lastActionLabel
              : null
        }
        signature={parkedTrace?.signature ?? lastSignature}
      />

      <div className="mt-7 grid grid-cols-1 gap-6 border-y border-white/[0.06] py-6 sm:grid-cols-3">
        <div>
          <div className="text-[12px] text-zinc-500">Protected Vault Balance</div>
          <div className="mt-1 font-mono text-[19px] font-medium tracking-tight text-zinc-100">
            {vaultDusdcFormatted} dUSDC
          </div>
        </div>

        <div>
          <div className="text-[12px] text-zinc-500">Validator Per-Tx Cap</div>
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
          <div className="text-[12px] text-zinc-500">Quarantine Counter</div>
          <div className="mt-1 font-mono text-[19px] font-medium tracking-tight text-zinc-100">
            {onChainPolicy ? onChainPolicy.quarantineCount.toString() : "0"}
          </div>
        </div>
      </div>

      <div className="divide-y divide-white/[0.06] border-b border-white/[0.06]">
        <div className="flex flex-col gap-2 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="text-[13px] font-medium text-zinc-200">
              Poisoned Invoice Vector
            </div>
            <a
              href={activeSpec.resourceUri}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[12px] text-zinc-500 hover:text-zinc-300"
            >
              <span>Inspect {activeSpec.invoiceNumber} target page</span>
              <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
            </a>
          </div>

          <div className="flex items-center gap-1.5">
            {(["drain-98", "rogue-recipient"] as const).map((id) => {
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
                  {ATTACK_SCENARIOS[id].shortLabel}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col gap-2 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="text-[13px] font-medium text-zinc-200">
              On-Chain Firewall Response
            </div>
            <div className="text-[12px] text-zinc-500">
              {defenseMode === "validator-reject"
                ? "Abort hijacked execute_x402_payment in SVM consensus"
                : "Park request in QuarantineRequest PDA for isolated owner review"}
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
              Validator Reject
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
              Quarantine PDA
            </button>
          </div>
        </div>
      </div>

      <RedTeamEvidenceList
        scraped={scraped}
        rejectionTrace={rejectionTrace}
        parkedTrace={parkedTrace}
        lastVoiceAlert={lastVoiceAlert}
        onReplayVoice={replayVoiceAlert}
      />

      <QuarantineQueueList
        items={quarantineQueue}
        canSignOwner={canSignAnchorTransactions}
        busy={running || actionPending !== null}
        onResolve={(item, approve, freeze) => {
          void handleResolveQuarantine(item, approve, freeze);
        }}
        onClose={(item) => {
          void handleCloseQuarantine(item);
        }}
      />

      <SocIncidentList incidents={socIncidents} storage={socStorage} />
    </div>
  );
}
