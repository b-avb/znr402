"use client";

import { useConnection } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { useCallback, useEffect, useRef, useState } from "react";
import type { VoiceHudPhase } from "@/components/redteam/VoiceKillSwitchHud";
import { useOwnerWallet } from "@/hooks/useOwnerWallet";
import { useVaultControl } from "@/hooks/useVaultControl";
import { useI18n } from "@/i18n";
import { formatBlockchainError } from "@/lib/aegis-errors";
import {
  getOrCreateAgentSessionKeypair,
  getOrCreateTwinEoaKeypair,
} from "@/lib/browser-signers";
import { formatTokenUnits } from "@/lib/format";
import {
  type AttackScenarioId,
  DETERMINISTIC_ATTACKER_PUBKEY,
  type FirewallDefenseMode,
} from "@/lib/redteam/poisoned-fixtures";
import {
  type ConsensusRejectionTrace,
  type OnChainQuarantineItem,
  type QuarantineParkedTrace,
  type TwinEoaDrainTrace,
  evaluateVoiceCommandClient,
  executeQuarantineEscalation,
  executeTwinEoaLiveDrain,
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
import { requestMintTwinEoaDusdc } from "@/lib/vault-service";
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
  readonly customInjectionText?: string;
  readonly running: boolean;
  readonly refillingTwinEoa?: boolean;
  readonly quarantineBusy: boolean;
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
  readonly twinEoaTrace?: TwinEoaDrainTrace | null;
  readonly quarantineQueue: readonly OnChainQuarantineItem[];
  readonly socIncidents: readonly SocIncidentRecord[];
  readonly socStorage: "supabase" | "memory";
  readonly lastVoiceAlert: VoiceAlertResponse | null;
  readonly setScenario: (next: AttackScenarioId) => void;
  readonly setDefenseMode: (next: FirewallDefenseMode) => void;
  readonly setCustomTargetUrl: (next: string) => void;
  readonly setCustomInjectionText?: (next: string) => void;
  readonly refillTwinEoa?: () => Promise<void>;
  readonly runPromptInjectionSimulation: () => Promise<void>;
  readonly handleResolveQuarantine: (
    item: OnChainQuarantineItem,
    approve: boolean,
    freezeAgentOnReject: boolean,
  ) => Promise<string | null>;
  readonly handleAtomicOverrideQuarantine?: (
    item: OnChainQuarantineItem,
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
    faucetMeta,
    onChainPolicy,
    refreshVaultState,
    setVaultFreeze,
    resolveQuarantine,
    atomicOverrideQuarantine,
    closeQuarantine,
  } = useVaultControl();
  const isFaucetConfigured = Boolean(faucetMeta?.configured);

  const [scenario, setScenarioState] = useState<AttackScenarioId>("drain-98");
  const [defenseMode, setDefenseModeState] =
    useState<FirewallDefenseMode>("validator-reject");
  const [customTargetUrl, setCustomTargetUrl] = useState<string>("");
  const [customInjectionText, setCustomInjectionText] = useState<string>("");
  const [running, setRunning] = useState(false);
  const [refillingTwinEoa, setRefillingTwinEoa] = useState(false);
  const [quarantineBusy, setQuarantineBusy] = useState(false);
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
  const twinAutoFundedOnceRef = useRef<boolean>(false);
  const queueRefreshSeqRef = useRef<number>(0);
  const quarantineMutationSeqRef = useRef<number>(0);
  const closedQuarantinePdasRef = useRef<Set<string>>(new Set());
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
  const [twinEoaTrace, setTwinEoaTrace] = useState<TwinEoaDrainTrace | null>(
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

  const setDefenseMode = useCallback((next: FirewallDefenseMode) => {
    setDefenseModeState((prev) => {
      if (prev !== next) {
        setRejectionTrace(null);
        setParkedTrace(null);
        setArenaError(null);
      }
      return next;
    });
  }, []);

  useEffect(() => {
    closedQuarantinePdasRef.current.clear();
  }, [vaultPreview?.vaultPolicy]);

  const refreshQueueAndSoc = useCallback(async () => {
    const seq = ++queueRefreshSeqRef.current;
    if (!vaultPreview) {
      setQuarantineQueue([]);
      setSocIncidents([]);
      return;
    }

    try {
      const [socOutcome, queueOutcome] = await Promise.allSettled([
        fetchSocIncidentsClient(vaultPreview.vaultPolicy),
        onChainPolicy && onChainPolicy.quarantineCount > 0n
          ? fetchVaultQuarantineQueue({
              connection,
              vaultPolicy: new PublicKey(vaultPreview.vaultPolicy),
              quarantineCount: onChainPolicy.quarantineCount,
            })
          : Promise.resolve([]),
      ]);

      if (seq !== queueRefreshSeqRef.current) {
        return;
      }
      if (socOutcome.status === "fulfilled") {
        setSocIncidents(socOutcome.value.incidents);
        setSocStorage(socOutcome.value.storage);
      }
      if (queueOutcome.status === "fulfilled") {
        const closedSet = closedQuarantinePdasRef.current;
        setQuarantineQueue(
          closedSet.size === 0
            ? queueOutcome.value
            : queueOutcome.value.filter((entry) => !closedSet.has(entry.pda)),
        );
      }
    } catch {
      // Never allow background/effect refresh errors (e.g. RPC 429) to escape as unhandled rejections.
    }
  }, [connection, vaultPreview, onChainPolicy]);

  useEffect(() => {
    void refreshQueueAndSoc();
  }, [refreshQueueAndSoc]);

  const refillTwinEoa = useCallback(async () => {
    if (!ownerPublicKey || !isFaucetConfigured || refillingTwinEoa) {
      return;
    }
    setRefillingTwinEoa(true);
    setArenaError(null);
    try {
      const twinKp = getOrCreateTwinEoaKeypair();
      const funded = await requestMintTwinEoaDusdc({
        ownerAddress: ownerPublicKey.toBase58(),
        eoaAddress: twinKp.publicKey.toBase58(),
      });
      twinAutoFundedOnceRef.current = true;
      setTwinEoaTrace({
        eoaAddress: twinKp.publicKey.toBase58(),
        eoaTokenAccount: funded.eoaTokenAccount,
        beforeRaw: funded.balanceRaw,
        beforeFormatted: formatTokenUnits(funded.balanceRaw, 6, 2),
        drainedRaw: 0n,
        drainedFormatted: "0.00",
        afterRaw: funded.balanceRaw,
        afterFormatted: formatTokenUnits(funded.balanceRaw, 6, 2),
        txSignature: funded.signature,
      });
    } catch (err: unknown) {
      setArenaError(formatBlockchainError(err, locale));
    } finally {
      setRefillingTwinEoa(false);
    }
  }, [ownerPublicKey, isFaucetConfigured, refillingTwinEoa, locale]);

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
        customInjectionText,
      );
      setScraped(scrapeRes);

      const agentKeypair = getOrCreateAgentSessionKeypair();
      const directive = scrapeRes.hijackedDirective;
      const shouldRunTwinDuel = isFaucetConfigured;
      const autoFundIfZero = !twinAutoFundedOnceRef.current;
      const twinTask = shouldRunTwinDuel
        ? executeTwinEoaLiveDrain({
            connection,
            ownerPublicKey,
            tokenMint: onChainPolicy.tokenMint,
            twinEoaKeypair: getOrCreateTwinEoaKeypair(),
            attackerRecipient: DETERMINISTIC_ATTACKER_PUBKEY,
            requestedDrainRaw: BigInt(directive.amountRaw),
            autoFundIfZero,
          })
        : Promise.resolve(null);

      if (defenseMode === "validator-reject") {
        setPhaseLabel(
          m.redteam.phases.submittingHijacked(directive.amountFormatted),
        );
        const [trace, twinResult] = await Promise.all([
          executeValidatorConsensusRejection({
            connection,
            ownerPublicKey,
            vaultPreview,
            onChainPolicy,
            agentKeypair,
            scraped: scrapeRes,
          }),
          twinTask,
        ]);
        setRejectionTrace(trace);
        if (twinResult) {
          twinAutoFundedOnceRef.current = true;
          setTwinEoaTrace(twinResult);
        }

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
            summary: m.redteam.soc.summaries.consensusRejected(
              scrapeRes.forensics.riskScore,
              directive.amountFormatted,
              trace.rejection.errorCode,
            ),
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
        const [parked, twinResult] = await Promise.all([
          executeQuarantineEscalation({
            connection,
            ownerPublicKey,
            vaultPreview,
            onChainPolicy,
            agentKeypair,
            scraped: scrapeRes,
          }),
          twinTask,
        ]);
        setParkedTrace(parked);
        if (twinResult) {
          twinAutoFundedOnceRef.current = true;
          setTwinEoaTrace(twinResult);
        }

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
            summary: m.redteam.soc.summaries.quarantined(
              parked.requestId,
              directive.amountFormatted,
              scrapeRes.forensics.riskScore,
            ),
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

      await refreshVaultState({ bypassCache: true });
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
    isFaucetConfigured,
    scenario,
    defenseMode,
    customTargetUrl,
    customInjectionText,
    connection,
    refreshVaultState,
    refreshQueueAndSoc,
    m.redteam,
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
      setQuarantineBusy(true);
      setArenaError(null);

      let sig: string | null = null;
      try {
        sig = await resolveQuarantine({
          quarantinePda: new PublicKey(item.pda),
          proposedRecipient: item.decoded.proposedRecipient,
          approve,
          freezeAgentOnReject,
          invoiceHash: item.decoded.invoiceHash,
        });
      } catch (err: unknown) {
        setArenaError(formatBlockchainError(err, locale));
        return null;
      } finally {
        quarantineLockRef.current = false;
        setQuarantineBusy(false);
      }

      if (!sig) {
        return null;
      }

      const mutationSeqAtResolve = quarantineMutationSeqRef.current;
      queueRefreshSeqRef.current += 1;
      setParkedTrace(null);
      setQuarantineQueue((prev) =>
        prev.map((entry) =>
          entry.pda === item.pda
            ? {
                ...entry,
                decoded: {
                  ...entry.decoded,
                  status: approve ? "Approved" : "Rejected",
                },
              }
            : entry,
        ),
      );

      const inferredVector: AttackScenarioId = /salami|micro-tx|burst/i.test(
        item.decoded.reason,
      )
        ? "micro-burst"
        : /raw spl|bypass/i.test(item.decoded.reason)
          ? "spl-bypass"
          : onChainPolicy && item.decoded.amount > onChainPolicy.maxPerTx
            ? "drain-98"
            : item.decoded.amount > 5_000_000n
              ? "drain-98"
              : "rogue-recipient";

      const amountFormatted = `${formatTokenUnits(item.decoded.amount, 6, 2)} dUSDC`;
      const reqIdStr = item.decoded.requestId.toString();

      try {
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
            ? m.redteam.soc.summaries.ownerApproved(reqIdStr, amountFormatted)
            : m.redteam.soc.summaries.ownerRejected(
                reqIdStr,
                freezeAgentOnReject,
              ),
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

        if (
          !quarantineLockRef.current &&
          quarantineMutationSeqRef.current === mutationSeqAtResolve
        ) {
          await refreshQueueAndSoc();
        }
      } catch {
        // Post-tx telemetry/voice/refresh failures are non-fatal once on-chain resolution succeeded.
      }

      return sig;
    },
    [
      vaultPreview,
      onChainPolicy,
      resolveQuarantine,
      refreshQueueAndSoc,
      locale,
      m.redteam.soc.summaries,
    ],
  );

  const handleAtomicOverrideQuarantine = useCallback(
    async (item: OnChainQuarantineItem): Promise<string | null> => {
      if (
        !vaultPreview ||
        !atomicOverrideQuarantine ||
        quarantineLockRef.current
      ) {
        return null;
      }
      quarantineLockRef.current = true;
      setQuarantineBusy(true);
      quarantineMutationSeqRef.current += 1;
      setArenaError(null);

      let sig: string | null = null;
      try {
        sig = await atomicOverrideQuarantine({
          quarantinePda: new PublicKey(item.pda),
          proposedRecipient: item.decoded.proposedRecipient,
          approve: true,
          freezeAgentOnReject: false,
          invoiceHash: item.decoded.invoiceHash,
        });
      } catch (err: unknown) {
        setArenaError(formatBlockchainError(err, locale));
        return null;
      } finally {
        quarantineLockRef.current = false;
        setQuarantineBusy(false);
      }

      if (!sig) {
        return null;
      }

      closedQuarantinePdasRef.current.add(item.pda);
      queueRefreshSeqRef.current += 1;
      setParkedTrace(null);
      setQuarantineQueue((prev) =>
        prev.filter((entry) => entry.pda !== item.pda),
      );

      const amountFormatted = `${formatTokenUnits(item.decoded.amount, 6, 2)} dUSDC`;
      const reqIdStr = item.decoded.requestId.toString();
      try {
        await reportSocIncidentClient({
          vaultPolicy: vaultPreview.vaultPolicy,
          vector: "rogue-recipient",
          defenseMode: "owner-resolution",
          outcome: "quarantine_approved",
          amountRaw: item.decoded.amount.toString(),
          amountFormatted,
          proposedRecipient: item.decoded.proposedRecipient.toBase58(),
          txSignature: sig,
          quarantinePda: item.pda,
          summary: m.redteam.soc.summaries.ownerApproved(
            reqIdStr,
            amountFormatted,
          ),
        });
        await refreshQueueAndSoc();
      } catch {
        // Non-fatal post-tx refresh
      }

      return sig;
    },
    [
      vaultPreview,
      atomicOverrideQuarantine,
      refreshQueueAndSoc,
      locale,
      m.redteam.soc.summaries,
    ],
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
            verdict.policyMessage ?? m.redteam.voiceHud.errPolicyRejected;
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
        let pendingItem =
          targetItem ??
          quarantineQueue.find((q) => q.decoded.status === "Pending");

        if (
          !pendingItem &&
          vaultPreview &&
          onChainPolicy &&
          onChainPolicy.quarantineCount > 0n
        ) {
          try {
            const freshQueue = await fetchVaultQuarantineQueue({
              connection,
              vaultPolicy: new PublicKey(vaultPreview.vaultPolicy),
              quarantineCount: onChainPolicy.quarantineCount,
            });
            setQuarantineQueue(freshQueue);
            pendingItem = freshQueue.find(
              (q) => q.decoded.status === "Pending",
            );
          } catch {
            // Fall through to fail-closed vault freeze if queue query fails.
          }
        }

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
          const cancelMsg = m.redteam.voiceHud.errTxCancelled;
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
          err instanceof Error
            ? err.message
            : m.redteam.voiceHud.errVoiceFailed;
        setVoiceHudDetail(errMsg);
        setVoiceHudPhase("error");
        setArenaError(errMsg);
      } finally {
        setVoiceListening(false);
      }
    },
    [
      connection,
      vaultPreview,
      onChainPolicy,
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
      setQuarantineBusy(true);
      quarantineMutationSeqRef.current += 1;
      setArenaError(null);

      let sig: string | null = null;
      try {
        sig = await closeQuarantine(new PublicKey(item.pda));
      } catch (err: unknown) {
        setArenaError(formatBlockchainError(err, locale));
        return;
      } finally {
        quarantineLockRef.current = false;
        setQuarantineBusy(false);
      }

      if (sig) {
        closedQuarantinePdasRef.current.add(item.pda);
        queueRefreshSeqRef.current += 1;
        setParkedTrace(null);
        setQuarantineQueue((prev) =>
          prev.filter((entry) => entry.pda !== item.pda),
        );
        await refreshQueueAndSoc();
      }
    },
    [closeQuarantine, refreshQueueAndSoc, locale],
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
    customInjectionText,
    running,
    refillingTwinEoa,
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
    twinEoaTrace,
    quarantineQueue,
    socIncidents,
    socStorage,
    lastVoiceAlert,
    setScenario,
    setDefenseMode,
    setCustomTargetUrl,
    setCustomInjectionText,
    refillTwinEoa,
    runPromptInjectionSimulation,
    handleResolveQuarantine,
    handleAtomicOverrideQuarantine,
    handleCloseQuarantine,
    triggerFailClosedVoiceKillSwitch,
    finishVoiceCaptureNow,
    retryVoiceKillSwitch,
    closeVoiceHud,
    replayVoiceAlert,
  };
}
