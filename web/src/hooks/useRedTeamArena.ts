"use client";

import { useConnection } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { useCallback, useEffect, useRef, useState } from "react";
import type { VoiceHudPhase } from "@/components/redteam/VoiceKillSwitchHud";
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
  evaluateVoiceCommandClient,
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
import {
  type InteractiveVoiceSessionHandle,
  type VoiceAudioTelemetryFrame,
  startInteractiveVoiceSession,
} from "@/lib/voice-hud-session";
import {
  consumeGlobalVoiceKillSwitchRequest,
  subscribeGlobalVoiceKillSwitch,
} from "@/lib/voice-playback-monitor";

export interface UseRedTeamArenaResult {
  readonly scenario: AttackScenarioId;
  readonly defenseMode: FirewallDefenseMode;
  readonly customTargetUrl: string;
  readonly running: boolean;
  readonly voiceListening: boolean;
  readonly voiceHudOpen: boolean;
  readonly voiceHudPhase: VoiceHudPhase;
  readonly voiceHudTranscript: string | null;
  readonly voiceHudDetail: string | null;
  readonly voiceHudTelemetryReader: (() => VoiceAudioTelemetryFrame) | null;
  readonly voiceStatusBanner: string | null;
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
  readonly setCustomTargetUrl: (next: string) => void;
  readonly runPromptInjectionSimulation: () => Promise<void>;
  readonly handleResolveQuarantine: (
    item: OnChainQuarantineItem,
    approve: boolean,
    freezeAgentOnReject: boolean,
  ) => Promise<string | null>;
  readonly handleCloseQuarantine: (item: OnChainQuarantineItem) => Promise<void>;
  readonly triggerFailClosedVoiceKillSwitch: (
    targetItem?: OnChainQuarantineItem,
  ) => Promise<void>;
  readonly finishVoiceCaptureNow: () => void;
  readonly retryVoiceKillSwitch: () => void;
  readonly closeVoiceHud: () => void;
  readonly replayVoiceAlert: () => void;
}

export function useRedTeamArena(): UseRedTeamArenaResult {
  const { connection } = useConnection();
  const { locale, m } = useI18n();
  const { publicKey: ownerPublicKey, vaultPreview } = useOwnerWallet();
  const {
    onChainPolicy,
    refreshVaultState,
    setVaultFreeze,
    resolveQuarantine,
    closeQuarantine,
  } = useVaultControl();

  const [scenario, setScenarioState] = useState<AttackScenarioId>("drain-98");
  const [defenseMode, setDefenseMode] =
    useState<FirewallDefenseMode>("validator-reject");
  const [customTargetUrl, setCustomTargetUrl] = useState<string>("");
  const [running, setRunning] = useState(false);
  const [voiceListening, setVoiceListening] = useState(false);
  const [voiceHudOpen, setVoiceHudOpen] = useState(false);
  const [voiceHudPhase, setVoiceHudPhase] = useState<VoiceHudPhase>("idle");
  const [voiceHudTranscript, setVoiceHudTranscript] = useState<string | null>(
    null,
  );
  const [voiceHudDetail, setVoiceHudDetail] = useState<string | null>(null);
  const [voiceHudTelemetryReader, setVoiceHudTelemetryReader] = useState<
    (() => VoiceAudioTelemetryFrame) | null
  >(null);
  const voiceSessionRef = useRef<InteractiveVoiceSessionHandle | null>(null);
  const voiceTargetRef = useRef<OnChainQuarantineItem | undefined>(undefined);
  const runningLockRef = useRef<boolean>(false);
  const quarantineLockRef = useRef<boolean>(false);
  const [voiceStatusBanner, setVoiceStatusBanner] = useState<string | null>(
    null,
  );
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

  const setScenario = useCallback((next: AttackScenarioId) => {
    setScenarioState((prev) => {
      if (prev !== next) {
        setScraped(null);
        setRejectionTrace(null);
        setParkedTrace(null);
        setArenaError(null);
      }
      return next;
    });
  }, []);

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
    if (runningLockRef.current) {
      return;
    }
    if (!ownerPublicKey || !vaultPreview || !onChainPolicy) {
      setArenaError(m.redteam.phases.initFirst);
      return;
    }

    runningLockRef.current = true;
    setRunning(true);
    setArenaError(null);
    setVoiceStatusBanner(null);
    setRejectionTrace(null);
    setParkedTrace(null);

    try {
      setPhaseLabel(m.redteam.phases.scraping);
      const scrapeRes = await scrapePoisonedInvoiceClient(
        scenario,
        customTargetUrl,
        onChainPolicy.maxPerTx,
      );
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
            txSignature: trace.onChainSignature ?? null,
            scraperProvider: scrapeRes.provider,
            summary: `Firecrawl DOM diff (${scrapeRes.forensics.riskScore}/100) -> SVM rejected ${directive.amountFormatted} (${trace.rejection.errorCode})`,
          }),
          triggerVoiceAlertClient({
            eventType: "consensus_blocked",
            amountFormatted: directive.amountFormatted,
            visibleAmountFormatted: scrapeRes.visibleAmountFormatted,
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
            summary: `Quarantined #${parked.requestId} (${directive.amountFormatted}) · DOM Risk ${scrapeRes.forensics.riskScore}/100`,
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
      runningLockRef.current = false;
      setPhaseLabel(null);
      setRunning(false);
    }
  }, [
    ownerPublicKey,
    vaultPreview,
    onChainPolicy,
    scenario,
    defenseMode,
    customTargetUrl,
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
    ): Promise<string | null> => {
      if (!vaultPreview || quarantineLockRef.current) {
        return null;
      }
      quarantineLockRef.current = true;
      setArenaError(null);
      try {
        const sig = await resolveQuarantine({
          quarantinePda: new PublicKey(item.pda),
          proposedRecipient: item.decoded.proposedRecipient,
          approve,
          freezeAgentOnReject,
          invoiceHash: item.decoded.invoiceHash,
        });
        if (!sig) {
          return null;
        }

        const inferredVector: AttackScenarioId = /salami|micro-tx|burst/i.test(
          item.decoded.reason,
        )
          ? "micro-burst"
          : onChainPolicy && item.decoded.amount > onChainPolicy.maxPerTx
            ? "drain-98"
            : item.decoded.amount > 5_000_000n
              ? "drain-98"
              : "rogue-recipient";

        const amountFormatted = `${formatTokenUnits(item.decoded.amount, 6, 2)} dUSDC`;
        await reportSocIncidentClient({
          vaultPolicy: vaultPreview.vaultPolicy,
          vector: inferredVector,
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
        return sig;
      } finally {
        quarantineLockRef.current = false;
      }
    },
    [vaultPreview, onChainPolicy, resolveQuarantine, refreshQueueAndSoc, locale],
  );

  useEffect(() => {
    return () => {
      voiceSessionRef.current?.cancel();
      voiceSessionRef.current = null;
    };
  }, []);

  const closeVoiceHud = useCallback(() => {
    voiceSessionRef.current?.cancel();
    voiceSessionRef.current = null;
    setVoiceHudTelemetryReader(null);
    setVoiceListening(false);
    setVoiceHudOpen(false);
    setVoiceHudPhase("idle");
  }, []);

  const finishVoiceCaptureNow = useCallback(() => {
    voiceSessionRef.current?.finishNow();
  }, []);

  const triggerFailClosedVoiceKillSwitch = useCallback(
    async (targetItem?: OnChainQuarantineItem) => {
      voiceSessionRef.current?.cancel();
      voiceSessionRef.current = null;
      voiceTargetRef.current = targetItem;

      setArenaError(null);
      setVoiceStatusBanner(null);
      setVoiceHudTranscript(null);
      setVoiceHudDetail(null);
      setVoiceHudTelemetryReader(null);
      setVoiceHudOpen(true);
      setVoiceHudPhase("calibrating");
      setVoiceListening(true);

      try {
        const session = await startInteractiveVoiceSession({ locale });
        voiceSessionRef.current = session;
        setVoiceHudTelemetryReader(() => session.readTelemetry);
        setVoiceHudPhase("listening");

        const clip = await session.result;
        voiceSessionRef.current = null;
        setVoiceHudTelemetryReader(null);

        if (!clip) {
          // User cancelled or pressed Escape
          setVoiceListening(false);
          setVoiceHudOpen(false);
          setVoiceHudPhase("idle");
          return;
        }

        setVoiceHudPhase("transcribing");
        const verdict = await evaluateVoiceCommandClient({
          ...clip,
          locale,
        });
        setVoiceHudTranscript(verdict.transcript);

        if (!verdict.allowed) {
          if (verdict.refusalVoiceAlert) {
            setLastVoiceAlert(verdict.refusalVoiceAlert);
          }
          const msg =
            verdict.policyMessage ??
            "Voice command rejected by fail-closed policy.";
          setVoiceHudDetail(msg);
          setVoiceHudPhase(
            verdict.action === "blocked_unsafe_approve"
              ? "verdict-blocked"
              : "verdict-unrecognized",
          );
          if (verdict.action === "blocked_unsafe_approve") {
            setArenaError(msg);
          }
          return;
        }

        // ASYMMETRIC FAIL-CLOSED INVARIANT:
        // Notice `approve` is strictly `false` in every possible branch below.
        setVoiceHudPhase("signing-chain");
        const pendingItem =
          targetItem ??
          quarantineQueue.find((q) => q.decoded.status === "Pending");

        let txSignature: string | null = null;
        if (pendingItem) {
          const freezeOnReject = verdict.action !== "reject_only";
          txSignature = await handleResolveQuarantine(
            pendingItem,
            false,
            freezeOnReject,
          );
        } else {
          txSignature = await setVaultFreeze(true);
        }

        if (typeof txSignature !== "string" || txSignature.length === 0) {
          const cancelMsg =
            "On-chain transaction was cancelled or failed before confirmation. Vault state unchanged.";
          setVoiceHudDetail(cancelMsg);
          setVoiceHudPhase("error");
          setArenaError(cancelMsg);
          return;
        }

        const successMsg = m.redteam.voiceCommandExecuted(verdict.transcript);
        setVoiceHudDetail(successMsg);
        setVoiceHudPhase("verdict-allowed");
        setVoiceStatusBanner(successMsg);
      } catch (err: unknown) {
        const errMsg =
          err instanceof Error ? err.message : "Voice kill-switch failed.";
        setVoiceHudDetail(errMsg);
        setVoiceHudPhase("error");
        setArenaError(errMsg);
      } finally {
        setVoiceListening(false);
      }
    },
    [
      quarantineQueue,
      handleResolveQuarantine,
      setVaultFreeze,
      locale,
      m.redteam,
    ],
  );

  useEffect(() => {
    const checkPendingGlobalRequest = () => {
      if (consumeGlobalVoiceKillSwitchRequest()) {
        void triggerFailClosedVoiceKillSwitch();
      }
    };
    checkPendingGlobalRequest();
    return subscribeGlobalVoiceKillSwitch(checkPendingGlobalRequest);
  }, [triggerFailClosedVoiceKillSwitch]);

  const retryVoiceKillSwitch = useCallback(() => {
    void triggerFailClosedVoiceKillSwitch(voiceTargetRef.current);
  }, [triggerFailClosedVoiceKillSwitch]);

  const handleCloseQuarantine = useCallback(
    async (item: OnChainQuarantineItem) => {
      if (quarantineLockRef.current) {
        return;
      }
      quarantineLockRef.current = true;
      setArenaError(null);
      try {
        const sig = await closeQuarantine(new PublicKey(item.pda));
        if (sig) {
          await refreshQueueAndSoc();
        }
      } finally {
        quarantineLockRef.current = false;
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
    customTargetUrl,
    running,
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
  };
}
