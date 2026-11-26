"use client";

import { useConnection } from "@solana/wallet-adapter-react";
import { useCallback, useEffect, useState } from "react";
import { useOwnerWallet } from "@/hooks/useOwnerWallet";
import { useVaultControl } from "@/hooks/useVaultControl";
import { formatBlockchainError } from "@/lib/aegis-errors";
import { getOrCreateAgentSessionKeypair } from "@/lib/browser-signers";
import {
  type X402PaymentPhase,
  type X402SettlementTrace,
  executeAutonomousAlphaFeedSettlement,
} from "@/lib/x402-client";

export type { X402PaymentPhase, X402SettlementTrace };

export interface UseX402PaymentResult {
  readonly phase: X402PaymentPhase;
  readonly settling: boolean;
  readonly phaseLabel: string | null;
  readonly paymentError: string | null;
  readonly trace: X402SettlementTrace | null;
  readonly settleAlphaFeed: () => Promise<void>;
  readonly resetPaymentState: () => void;
}

const PHASE_LABELS: Readonly<Record<X402PaymentPhase, string | null>> = {
  idle: null,
  challenging: "Requesting HTTP 402 invoice from /api/x402/alpha-feed…",
  bootstrapping_sol: "Funding ephemeral agent_signer Devnet SOL gas…",
  settling_onchain: "Signing execute_x402_payment on Solana Devnet…",
  verifying_receipt: "Verifying PaymentReceipt PDA against merchant API…",
  settled: null,
  error: null,
};

export function useX402Payment(): UseX402PaymentResult {
  const { connection } = useConnection();
  const { connected, publicKey: ownerPublicKey, vaultPreview } =
    useOwnerWallet();
  const { onChainPolicy, refreshVaultState } = useVaultControl();

  const [phase, setPhase] = useState<X402PaymentPhase>("idle");
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [trace, setTrace] = useState<X402SettlementTrace | null>(null);

  const activeVaultPolicy = vaultPreview?.vaultPolicy ?? null;
  useEffect(() => {
    setPhase("idle");
    setPaymentError(null);
    setTrace(null);
  }, [activeVaultPolicy]);

  const resetPaymentState = useCallback(() => {
    setPhase("idle");
    setPaymentError(null);
    setTrace(null);
  }, []);

  const settleAlphaFeed = useCallback(async () => {
    if (!connected || !ownerPublicKey || !vaultPreview || !onChainPolicy) {
      setPaymentError("Initialize your vault on Solana Devnet first.");
      setPhase("error");
      return;
    }

    if (onChainPolicy.isFrozen) {
      setPaymentError("Vault is frozen. Unfreeze the vault before settling.");
      setPhase("error");
      return;
    }

    const agentKeypair = getOrCreateAgentSessionKeypair();
    if (!onChainPolicy.agentSigner.equals(agentKeypair.publicKey)) {
      setPaymentError(
        "Authorized agent signer in policy does not match this browser session key.",
      );
      setPhase("error");
      return;
    }

    setPaymentError(null);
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
      await refreshVaultState();
    } catch (err: unknown) {
      setPaymentError(formatBlockchainError(err));
      setPhase("error");
    }
  }, [
    connected,
    ownerPublicKey,
    vaultPreview,
    onChainPolicy,
    connection,
    refreshVaultState,
  ]);

  const settling =
    phase === "challenging" ||
    phase === "bootstrapping_sol" ||
    phase === "settling_onchain" ||
    phase === "verifying_receipt";

  return {
    phase,
    settling,
    phaseLabel: PHASE_LABELS[phase],
    paymentError,
    trace,
    settleAlphaFeed,
    resetPaymentState,
  };
}
