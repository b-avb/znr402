"use client";

import type { X402PaymentProof } from "@aegis402/mcp/types";
import { useConnection } from "@solana/wallet-adapter-react";
import { PublicKey, Transaction } from "@solana/web3.js";
import { useCallback, useEffect, useState } from "react";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import { useOwnerWallet } from "@/hooks/useOwnerWallet";
import {
  formatBlockchainError,
  useVaultControl,
} from "@/hooks/useVaultControl";
import { getOrCreateAgentSessionKeypair } from "@/lib/browser-signers";
import { formatTokenUnits } from "@/lib/format";
import {
  buildExecuteX402PaymentInstruction,
  deriveAssociatedTokenAddress,
  deriveReceiptPdaBrowser,
  deriveWhitelistEntryPdaBrowser,
} from "@/lib/vault-codec";
import {
  encodeXPaymentHeaderBrowser,
  hexToBytes32,
} from "@/lib/x402-browser";

const AGENT_SOL_MIN_LAMPORTS = 5_000_000; // 0.005 SOL

export type X402PaymentPhase =
  | "idle"
  | "challenging"
  | "bootstrapping_sol"
  | "settling_onchain"
  | "verifying_receipt"
  | "settled"
  | "error";

export interface X402SettlementTrace {
  readonly signature: string;
  readonly receiptPda: string;
  readonly invoiceHash: string;
  readonly vaultPolicy: string;
  readonly amount: string;
  readonly amountFormatted: string;
  readonly recipient: string;
  readonly mint: string;
  readonly resourceUri: string;
  readonly latencyMs: number;
  readonly payload: Record<string, unknown>;
}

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

interface RawChallengeResponse {
  amount?: string;
  amountFormatted?: string;
  recipient?: string;
  mint?: string;
  destinationTokenAccount?: string;
  invoiceHash?: string;
  resourceUri?: string;
  error?: string;
}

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
    const startedAt =
      typeof performance !== "undefined" ? performance.now() : Date.now();

    try {
      // Step 1: Request HTTP 402 Challenge
      setPhase("challenging");
      const challengeRes = await fetch("/api/x402/alpha-feed", {
        method: "GET",
        cache: "no-store",
      });
      const challengeJson = (await challengeRes
        .json()
        .catch(() => ({}))) as RawChallengeResponse;

      if (challengeRes.status !== 402) {
        throw new Error(
          challengeJson.error ??
            `Expected HTTP 402 Payment Required (got ${challengeRes.status}).`,
        );
      }

      if (
        !challengeJson.amount ||
        !challengeJson.recipient ||
        !challengeJson.mint ||
        !challengeJson.invoiceHash ||
        !challengeJson.resourceUri
      ) {
        throw new Error("HTTP 402 challenge response is missing required fields.");
      }

      const amountBigInt = BigInt(challengeJson.amount);
      const recipientPk = new PublicKey(challengeJson.recipient);
      const mintPk = new PublicKey(challengeJson.mint);
      const invoiceHashBytes = hexToBytes32(challengeJson.invoiceHash);
      const resourceUri = challengeJson.resourceUri;
      const destinationAtaPk = challengeJson.destinationTokenAccount
        ? new PublicKey(challengeJson.destinationTokenAccount)
        : deriveAssociatedTokenAddress(recipientPk, mintPk);

      // Step 2: Auto-bootstrap Devnet SOL for ephemeral agent_signer if < 0.005 SOL
      setPhase("bootstrapping_sol");
      const agentBalance = await connection.getBalance(
        agentKeypair.publicKey,
        "confirmed",
      );
      if (agentBalance < AGENT_SOL_MIN_LAMPORTS) {
        const faucetRes = await fetch("/api/faucet", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "bootstrap-sol",
            ownerAddress: ownerPublicKey.toBase58(),
            agentAddress: agentKeypair.publicKey.toBase58(),
          }),
        });
        if (!faucetRes.ok) {
          const faucetErr = (await faucetRes.json().catch(() => ({}))) as {
            error?: string;
          };
          throw new Error(
            faucetErr.error ?? "Unable to fund agent_signer Devnet SOL gas.",
          );
        }
      }

      // Step 3: Resolve WhitelistEntry & settle execute_x402_payment on Solana Devnet
      setPhase("settling_onchain");
      const vaultPolicyPk = new PublicKey(vaultPreview.vaultPolicy);
      const vaultAuthorityPk = new PublicKey(vaultPreview.vaultAuthority);

      const isInlineWhitelisted = onChainPolicy.whitelist.some((pk) =>
        pk.equals(recipientPk),
      );
      let whitelistEntryPk: PublicKey | null = null;
      if (!isInlineWhitelisted) {
        const [candidatePda] = deriveWhitelistEntryPdaBrowser(
          vaultPolicyPk,
          recipientPk,
          PUBLIC_APP_CONFIG.aegisProgramId,
        );
        const wlAccountInfo = await connection.getAccountInfo(
          candidatePda,
          "confirmed",
        );
        if (
          wlAccountInfo &&
          wlAccountInfo.owner.equals(PUBLIC_APP_CONFIG.aegisProgramId)
        ) {
          whitelistEntryPk = candidatePda;
        }
      }

      const [paymentReceiptPda] = deriveReceiptPdaBrowser(
        vaultPolicyPk,
        invoiceHashBytes,
        PUBLIC_APP_CONFIG.aegisProgramId,
      );

      const ix = buildExecuteX402PaymentInstruction({
        agentSigner: agentKeypair.publicKey,
        vaultPolicy: vaultPolicyPk,
        vaultAuthority: vaultAuthorityPk,
        vaultTokenAccount: onChainPolicy.vaultTokenAccount,
        recipient: recipientPk,
        destinationTokenAccount: destinationAtaPk,
        paymentReceipt: paymentReceiptPda,
        amount: amountBigInt,
        invoiceHash: invoiceHashBytes,
        resourceUri,
        whitelistEntry: whitelistEntryPk,
        programId: PUBLIC_APP_CONFIG.aegisProgramId,
      });

      const latestBlockhash =
        await connection.getLatestBlockhash("confirmed");
      const tx = new Transaction({
        feePayer: agentKeypair.publicKey,
        blockhash: latestBlockhash.blockhash,
        lastValidBlockHeight: latestBlockhash.lastValidBlockHeight,
      }).add(ix);
      tx.sign(agentKeypair);

      const signature = await connection.sendRawTransaction(tx.serialize(), {
        preflightCommitment: "confirmed",
      });
      const confirmation = await connection.confirmTransaction(
        {
          signature,
          blockhash: latestBlockhash.blockhash,
          lastValidBlockHeight: latestBlockhash.lastValidBlockHeight,
        },
        "confirmed",
      );
      if (confirmation.value.err) {
        throw new Error(
          `On-chain x402 settlement failed: ${JSON.stringify(confirmation.value.err)}`,
        );
      }

      // Step 4: Submit X-PAYMENT proof & unlock 200 OK payload
      setPhase("verifying_receipt");
      const proof: X402PaymentProof = {
        signature,
        receiptPda: paymentReceiptPda.toBase58(),
        invoiceHash: challengeJson.invoiceHash,
        vaultPolicy: vaultPolicyPk.toBase58(),
        amount: amountBigInt.toString(),
        recipient: recipientPk.toBase58(),
        mint: mintPk.toBase58(),
      };
      const xPaymentHeader = encodeXPaymentHeaderBrowser(proof);

      const unlockedRes = await fetch("/api/x402/alpha-feed", {
        method: "GET",
        cache: "no-store",
        headers: {
          "X-PAYMENT": xPaymentHeader,
        },
      });
      const unlockedJson = (await unlockedRes
        .json()
        .catch(() => ({}))) as Record<string, unknown>;

      if (!unlockedRes.ok) {
        throw new Error(
          typeof unlockedJson.error === "string"
            ? unlockedJson.error
            : `Merchant rejected X-PAYMENT proof (${unlockedRes.status}).`,
        );
      }

      const elapsed =
        (typeof performance !== "undefined" ? performance.now() : Date.now()) -
        startedAt;

      setTrace({
        signature,
        receiptPda: paymentReceiptPda.toBase58(),
        invoiceHash: challengeJson.invoiceHash,
        vaultPolicy: vaultPolicyPk.toBase58(),
        amount: amountBigInt.toString(),
        amountFormatted:
          challengeJson.amountFormatted ??
          `${formatTokenUnits(amountBigInt, 6, 2)} dUSDC`,
        recipient: recipientPk.toBase58(),
        mint: mintPk.toBase58(),
        resourceUri,
        latencyMs: Math.max(1, Math.round(elapsed)),
        payload: unlockedJson,
      });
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
