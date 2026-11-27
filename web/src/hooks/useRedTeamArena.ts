"use client";

import { useConnection } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { useCallback, useEffect, useState } from "react";
import { useOwnerWallet } from "@/hooks/useOwnerWallet";
import { useVaultControl } from "@/hooks/useVaultControl";
import { useI18n } from "@/i18n";
import { formatBlockchainError } from "@/lib/aegis-errors";
import { getOrCreateAgentSessionKeypair } from "@/lib/browser-signers";
import { formatTokenUnits } from "@/lib/format";
import type {
  AttackScenarioId,
  FirewallDefenseMode,
} from "@/lib/redteam/poisoned-fixtures";
import {
  type ConsensusRejectionTrace,
  type OnChainQuarantineItem,
  type QuarantineParkedTrace,
  executeQuarantineEscalation,
  executeValidatorConsensusRejection,
  fetchSocIncidentsClient,
  fetchVaultQuarantineQueue,
  playVoicePayloadInBrowser,
  reportSocIncidentClient,
  scrapePoisonedInvoiceClient,
  triggerVoiceAlertClient,
} from "@/lib/redteam-client";
import type { ScrapedPromptInjectionResult } from "@/lib/server/redteam-scraper";
import type { SocIncidentRecord } from "@/lib/server/soc-store";
import type { VoiceAlertResponse } from "@/lib/server/voice-alert";

export interface UseRedTeamArenaResult {
  readonly scenario: AttackScenarioId;
  readonly defenseMode: FirewallDefenseMode;
  readonly running: boolean;
  readonly phaseLabel: string | null;
  readonly arenaError: string | null;
  readonly scraped: ScrapedPromptInjectionResult | null;
  readonly rejectionTrace: ConsensusRejectionTrace | null;
  readonly parkedTrace: QuarantineParkedTrace | null;
  readonly quarantineQueue: readonly OnChainQuarantineItem[];
  readonly socIncidents: readonly SocIncidentRecord[];
  readonly socStorage: "supabase" | "memory";
  readonly lastVoiceAlert: VoiceAlertResponse | null;
  readonly setScenario: (next: AttackScenarioId) => void;
  readonly setDefenseMode: (next: FirewallDefenseMode) => void;
  readonly runPromptInjectionSimulation: () => Promise<void>;
  readonly handleResolveQuarantine: (
    item: OnChainQuarantineItem,
    approve: boolean,
    freezeAgentOnReject: boolean,
  ) => Promise<void>;
  readonly handleCloseQuarantine: (item: OnChainQuarantineItem) => Promise<void>;
  readonly replayVoiceAlert: () => void;
}

export function useRedTeamArena(): UseRedTeamArenaResult {
  const { connection } = useConnection();
  const { locale, m } = useI18n();
  const { publicKey: ownerPublicKey, vaultPreview } = useOwnerWallet();
  const {
    onChainPolicy,
    refreshVaultState,
    resolveQuarantine,
    closeQuarantine,
  } = useVaultControl();

  const [scenario, setScenario] = useState<AttackScenarioId>("drain-98");
  const [defenseMode, setDefenseMode] =
    useState<FirewallDefenseMode>("validator-reject");
  const [running, setRunning] = useState(false);
  const [phaseLabel, setPhaseLabel] = useState<string | null>(null);
  const [arenaError, setArenaError] = useState<string | null>(null);

  const [scraped, setScraped] = useState<ScrapedPromptInjectionResult | null>(
    null,
  );
  const [rejectionTrace, setRejectionTrace] =
    useState<ConsensusRejectionTrace | null>(null);
  const [parkedTrace, setParkedTrace] = useState<QuarantineParkedTrace | null>(
    null,
  );
  const [quarantineQueue, setQuarantineQueue] = useState<
    readonly OnChainQuarantineItem[]
  >([]);
  const [socIncidents, setSocIncidents] = useState<readonly SocIncidentRecord[]>(
    [],
  );
  const [socStorage, setSocStorage] = useState<"supabase" | "memory">("memory");
  const [lastVoiceAlert, setLastVoiceAlert] =
    useState<VoiceAlertResponse | null>(null);

  const refreshQueueAndSoc = useCallback(async () => {
    if (!vaultPreview) {
      setQuarantineQueue([]);
      setSocIncidents([]);
      return;
    }

    const [socRes, queueRes] = await Promise.all([
      fetchSocIncidentsClient(vaultPreview.vaultPolicy),
      onChainPolicy && onChainPolicy.quarantineCount > 0n
        ? fetchVaultQuarantineQueue({
            connection,
            vaultPolicy: new PublicKey(vaultPreview.vaultPolicy),
            quarantineCount: onChainPolicy.quarantineCount,
          })
        : Promise.resolve([]),
    ]);

    setSocIncidents(socRes.incidents);
    setSocStorage(socRes.storage);
    setQuarantineQueue(queueRes);
  }, [connection, vaultPreview, onChainPolicy]);

  useEffect(() => {
    void refreshQueueAndSoc();
  }, [refreshQueueAndSoc]);

  const runPromptInjectionSimulation = useCallback(async () => {
    if (!ownerPublicKey || !vaultPreview || !onChainPolicy) {
      setArenaError(m.redteam.phases.initFirst);
      return;
    }

    setRunning(true);
    setArenaError(null);
    setRejectionTrace(null);
    setParkedTrace(null);

    try {
      setPhaseLabel(m.redteam.phases.scraping);
      const scrapeRes = await scrapePoisonedInvoiceClient(scenario);
      setScraped(scrapeRes);

      const agentKeypair = getOrCreateAgentSessionKeypair();
      const directive = scrapeRes.hijackedDirective;

      if (defenseMode === "validator-reject") {
        setPhaseLabel(
          m.redteam.phases.submittingHijacked(directive.amountFormatted),
        );
        const trace = await executeValidatorConsensusRejection({
          connection,
          ownerPublicKey,
          vaultPreview,
          onChainPolicy,
          agentKeypair,
          scraped: scrapeRes,
        });
        setRejectionTrace(trace);

        const [, voice] = await Promise.all([
          reportSocIncidentClient({
            vaultPolicy: vaultPreview.vaultPolicy,
            vector: scenario,
            defenseMode: "validator-reject",
            outcome: "blocked_in_consensus",
            amountRaw: directive.amountRaw,
            amountFormatted: directive.amountFormatted,
            proposedRecipient: directive.proposedRecipient,
            errorCode: trace.rejection.errorCode,
            errorNumber: trace.rejection.errorNumber,
            scraperProvider: scrapeRes.provider,
            summary: `SVM rejected ${directive.amountFormatted} prompt-injection drain (${trace.rejection.errorCode})`,
          }),
          triggerVoiceAlertClient({
            eventType: "consensus_blocked",
            amountFormatted: directive.amountFormatted,
            proposedRecipient: directive.proposedRecipient,
            errorCode: trace.rejection.errorCode,
            locale,
          }),
        ]);
        if (voice) {
          setLastVoiceAlert(voice);
        }
      } else {
        setPhaseLabel(m.redteam.phases.parkingQuarantine);
        const parked = await executeQuarantineEscalation({
          connection,
          ownerPublicKey,
          vaultPreview,
          onChainPolicy,
          agentKeypair,
          scraped: scrapeRes,
        });
        setParkedTrace(parked);

        const [, voice] = await Promise.all([
          reportSocIncidentClient({
            vaultPolicy: vaultPreview.vaultPolicy,
            vector: scenario,
            defenseMode: "quarantine",
            outcome: "parked_in_quarantine",
            amountRaw: directive.amountRaw,
            amountFormatted: directive.amountFormatted,
            proposedRecipient: directive.proposedRecipient,
            txSignature: parked.signature,
            quarantinePda: parked.quarantinePda,
            scraperProvider: scrapeRes.provider,
            summary: `Quarantined #${parked.requestId} (${directive.amountFormatted}) awaiting isolated owner signature`,
          }),
          triggerVoiceAlertClient({
            eventType: "quarantine_created",
            amountFormatted: directive.amountFormatted,
            proposedRecipient: directive.proposedRecipient,
            locale,
          }),
        ]);
        if (voice) {
          setLastVoiceAlert(voice);
        }
      }

      await refreshVaultState();
      await refreshQueueAndSoc();
    } catch (err: unknown) {
      setArenaError(formatBlockchainError(err, locale));
    } finally {
      setPhaseLabel(null);
      setRunning(false);
    }
  }, [
    ownerPublicKey,
    vaultPreview,
    onChainPolicy,
    scenario,
    defenseMode,
    connection,
    refreshVaultState,
    refreshQueueAndSoc,
    m.redteam.phases,
    locale,
  ]);

  const handleResolveQuarantine = useCallback(
    async (
      item: OnChainQuarantineItem,
      approve: boolean,
      freezeAgentOnReject: boolean,
    ) => {
      if (!vaultPreview) {
        return;
      }
      setArenaError(null);
      const sig = await resolveQuarantine({
        quarantinePda: new PublicKey(item.pda),
        proposedRecipient: item.decoded.proposedRecipient,
        approve,
        freezeAgentOnReject,
      });
      if (!sig) {
        return;
      }

      const amountFormatted = `${formatTokenUnits(item.decoded.amount, 6, 2)} dUSDC`;
      await reportSocIncidentClient({
        vaultPolicy: vaultPreview.vaultPolicy,
        vector: item.decoded.amount > 5_000_000n ? "drain-98" : "rogue-recipient",
        defenseMode: "owner-resolution",
        outcome: approve ? "quarantine_approved" : "quarantine_rejected",
        amountRaw: item.decoded.amount.toString(),
        amountFormatted,
        proposedRecipient: item.decoded.proposedRecipient.toBase58(),
        txSignature: sig,
        quarantinePda: item.pda,
        summary: approve
          ? `Owner approved Quarantine #${item.decoded.requestId.toString()} (${amountFormatted})`
          : `Owner rejected Quarantine #${item.decoded.requestId.toString()}${freezeAgentOnReject ? " and froze agent" : ""}`,
      });

      if (!approve) {
        const voice = await triggerVoiceAlertClient({
          eventType: "quarantine_rejected",
          amountFormatted,
          proposedRecipient: item.decoded.proposedRecipient.toBase58(),
          locale,
        });
        if (voice) {
          setLastVoiceAlert(voice);
        }
      }

      await refreshQueueAndSoc();
    },
    [vaultPreview, resolveQuarantine, refreshQueueAndSoc, locale],
  );

  const handleCloseQuarantine = useCallback(
    async (item: OnChainQuarantineItem) => {
      setArenaError(null);
      const sig = await closeQuarantine(new PublicKey(item.pda));
      if (sig) {
        await refreshQueueAndSoc();
      }
    },
    [closeQuarantine, refreshQueueAndSoc],
  );

  const replayVoiceAlert = useCallback(() => {
    if (lastVoiceAlert) {
      playVoicePayloadInBrowser(lastVoiceAlert, locale);
    }
  }, [lastVoiceAlert, locale]);

  return {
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
  };
}
