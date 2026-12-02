"use client";

import { useConnection } from "@solana/wallet-adapter-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useOwnerWallet } from "@/hooks/useOwnerWallet";
import { useVaultControl } from "@/hooks/useVaultControl";
import { useI18n } from "@/i18n";
import { formatBlockchainError } from "@/lib/aegis-errors";
import { getOrCreateAgentSessionKeypair } from "@/lib/browser-signers";
import {
  type X402PaymentPhase,
  type X402ReplayRejectionTrace,
  type X402SettlementTrace,
  executeAutonomousAlphaFeedSettlement,
  simulateDuplicateInvoiceReplay,
} from "@/lib/x402-client";

export type { X402PaymentPhase, X402ReplayRejectionTrace, X402SettlementTrace };

export interface UseX402PaymentResult {
  readonly phase: X402PaymentPhase;
  readonly settling: boolean;
  readonly replaying?: boolean;
  readonly phaseLabel: string | null;
  readonly paymentError: string | null;
  readonly trace: X402SettlementTrace | null;
  readonly replayTrace?: X402ReplayRejectionTrace | null;
  readonly settleAlphaFeed: () => Promise<void>;
  readonly simulateReplayAttack?: () => Promise<void>;
  readonly resetPaymentState: () => void;
}

export function useX402Payment(): UseX402PaymentResult {
  const { connection } = useConnection();
  const { locale, m } = useI18n();
  const { connected, publicKey: ownerPublicKey, vaultPreview } =
    useOwnerWallet();
  const { onChainPolicy, refreshVaultState } = useVaultControl();

  const [phase, setPhase] = useState<X402PaymentPhase>("idle");
  const [replaying, setReplaying] = useState(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [trace, setTrace] = useState<X402SettlementTrace | null>(null);
  const [replayTrace, setReplayTrace] =
    useState<X402ReplayRejectionTrace | null>(null);
  const settlingLockRef = useRef<boolean>(false);

  const activeVaultPolicy = vaultPreview?.vaultPolicy ?? null;
  useEffect(() => {
    setPhase("idle");
    setPaymentError(null);
    setTrace(null);
    setReplayTrace(null);
  }, [activeVaultPolicy]);

  const resetPaymentState = useCallback(() => {
    setPhase("idle");
    setPaymentError(null);
    setTrace(null);
    setReplayTrace(null);
  }, []);

  const settleAlphaFeed = useCallback(async () => {
    if (settlingLockRef.current) {
      return;
    }
    if (!connected || !ownerPublicKey || !vaultPreview || !onChainPolicy) {
      setPaymentError(m.payments.errors.initFirst);
      setPhase("error");
      return;
    }

    if (onChainPolicy.isFrozen) {
      setPaymentError(m.payments.errors.vaultFrozen);
      setPhase("error");
      return;
    }

    const agentKeypair = getOrCreateAgentSessionKeypair();
    if (!onChainPolicy.agentSigner.equals(agentKeypair.publicKey)) {
      setPaymentError(m.payments.errors.agentMismatch);
      setPhase("error");
      return;
    }

    settlingLockRef.current = true;
    setPaymentError(null);
    setReplayTrace(null);
    try {
      const result = await executeAutonomousAlphaFeedSettlement({
        connection,
        ownerPublicKey,
        vaultPreview,
        onChainPolicy,
        agentKeypair,
        onPhaseChange: setPhase,
      });
      setTrace(result);
      setPhase("settled");
      await refreshVaultState({ bypassCache: true });
    } catch (err: unknown) {
      setPaymentError(formatBlockchainError(err, locale));
      setPhase("error");
    } finally {
      settlingLockRef.current = false;
    }
  }, [
    connected,
    ownerPublicKey,
    vaultPreview,
    onChainPolicy,
    connection,
    refreshVaultState,
    m.payments.errors,
    locale,
  ]);

  const simulateReplayAttack = useCallback(async () => {
    if (settlingLockRef.current || !trace || !vaultPreview || !onChainPolicy) {
      return;
    }
    settlingLockRef.current = true;
    setReplaying(true);
    setPaymentError(null);
    try {
      const agentKeypair = getOrCreateAgentSessionKeypair();
      const result = await simulateDuplicateInvoiceReplay({
        connection,
        vaultPreview,
        onChainPolicy,
        agentKeypair,
        settledTrace: trace,
      });
      setReplayTrace(result);
    } catch (err: unknown) {
      setPaymentError(formatBlockchainError(err, locale));
    } finally {
      settlingLockRef.current = false;
      setReplaying(false);
    }
  }, [trace, vaultPreview, onChainPolicy, connection, locale]);

  const settling =
    phase === "challenging" ||
    phase === "bootstrapping_sol" ||
    phase === "settling_onchain" ||
    phase === "verifying_receipt";

  const phaseLabels: Readonly<Record<X402PaymentPhase, string | null>> = {
    idle: null,
    challenging: m.payments.phases.challenging,
    bootstrapping_sol: m.payments.phases.bootstrappingSol,
    settling_onchain: m.payments.phases.settlingOnchain,
    verifying_receipt: m.payments.phases.verifyingReceipt,
    settled: null,
    error: null,
  };

  return {
    phase,
    settling,
    replaying,
    phaseLabel: phaseLabels[phase],
    paymentError,
    trace,
    replayTrace,
    settleAlphaFeed,
    simulateReplayAttack,
    resetPaymentState,
  };
}
