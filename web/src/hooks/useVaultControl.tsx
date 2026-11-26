"use client";

import { useConnection } from "@solana/wallet-adapter-react";
import { PublicKey, Transaction } from "@solana/web3.js";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import { useOwnerWallet } from "@/hooks/useOwnerWallet";
import { formatBlockchainError } from "@/lib/aegis-errors";
import { getOrCreateAgentSessionKeypair } from "@/lib/browser-signers";
import { formatTokenUnits } from "@/lib/format";
import {
  type DecodedVaultPolicy,
  buildCloseQuarantineInstruction,
  buildCreateAssociatedTokenAccountIdempotentInstruction,
  buildInitializeVaultInstruction,
  buildResolveQuarantineInstruction,
  buildSetFreezeInstruction,
  buildUpdatePolicyInstruction,
  buildWithdrawOwnerInstruction,
  computeRemainingDailyBudget,
  deriveAssociatedTokenAddress,
} from "@/lib/vault-codec";
import {
  type FaucetMetadata,
  fetchFaucetMetadata,
  fetchVaultOnChainSnapshot,
  requestBootstrapSol,
  requestMintJudgeDusdc,
  signAndConfirmOwnerTransaction,
  subscribeVaultOnChainAccounts,
} from "@/lib/vault-service";

export { formatBlockchainError, type FaucetMetadata };

export const DEFAULT_MAX_PER_TX_RAW = 5_000_000n; // 5.00 dUSDC
export const DEFAULT_DAILY_CAP_RAW = 25_000_000n; // 25.00 dUSDC

export type VaultActionKind =
  | "initialize"
  | "faucet"
  | "freeze"
  | "policy"
  | "withdraw"
  | "quarantine";

export interface PolicyDraftInput {
  readonly maxPerTxRaw: bigint;
  readonly dailyCapRaw: bigint;
  readonly agentSigner: PublicKey;
  readonly whitelist: readonly PublicKey[];
}

export interface ResolveQuarantineInput {
  readonly quarantinePda: PublicKey;
  readonly proposedRecipient: PublicKey;
  readonly approve: boolean;
  readonly freezeAgentOnReject: boolean;
}

export interface VaultControlContextValue {
  readonly faucetMeta: FaucetMetadata;
  readonly faucetMetaLoading: boolean;
  readonly sessionAgentAddress: string;
  readonly vaultLoading: boolean;
  readonly isVaultInitialized: boolean;
  readonly onChainPolicy: DecodedVaultPolicy | null;
  readonly vaultDusdcRaw: bigint | null;
  readonly vaultDusdcFormatted: string;
  readonly ownerDusdcRaw: bigint | null;
  readonly ownerDusdcFormatted: string;
  readonly remainingDailyRaw: bigint | null;
  readonly remainingDailyFormatted: string;
  readonly actionPending: VaultActionKind | null;
  readonly actionError: string | null;
  readonly lastSignature: string | null;
  readonly lastActionLabel: string | null;
  readonly clearActionFeedback: () => void;
  readonly refreshVaultState: () => Promise<void>;
  readonly initializeVault: (override?: Partial<PolicyDraftInput>) => Promise<void>;
  readonly mintJudgeDusdc: () => Promise<void>;
  readonly setVaultFreeze: (nextFrozen: boolean) => Promise<void>;
  readonly updateVaultPolicy: (input: PolicyDraftInput) => Promise<void>;
  readonly withdrawToOwner: (amountRaw: bigint) => Promise<void>;
  readonly resolveQuarantine: (input: ResolveQuarantineInput) => Promise<string | null>;
  readonly closeQuarantine: (quarantinePda: PublicKey) => Promise<string | null>;
}

const VaultControlContext = createContext<VaultControlContextValue | null>(
  null,
);

export function VaultControlProvider({
  children,
}: {
  readonly children: ReactNode;
}) {
  const { connection } = useConnection();
  const {
    connected,
    publicKey: ownerPublicKey,
    solBalanceLamports,
    vaultPreview,
    refreshSolBalance,
    signOwnerTransaction,
  } = useOwnerWallet();

  const [sessionAgentAddress, setSessionAgentAddress] = useState<string>("");
  const [faucetMeta, setFaucetMeta] = useState<FaucetMetadata>({
    configured: false,
    dusdcMint: null,
    decimals: 6,
    defaultMerchant: null,
  });
  const [faucetMetaLoading, setFaucetMetaLoading] = useState<boolean>(true);

  const [vaultLoading, setVaultLoading] = useState<boolean>(false);
  const [onChainPolicy, setOnChainPolicy] = useState<DecodedVaultPolicy | null>(
    null,
  );
  const [vaultDusdcRaw, setVaultDusdcRaw] = useState<bigint | null>(null);
  const [ownerDusdcRaw, setOwnerDusdcRaw] = useState<bigint | null>(null);
  const [reloadNonce, setReloadNonce] = useState<number>(0);

  const [actionPending, setActionPending] = useState<VaultActionKind | null>(
    null,
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [lastSignature, setLastSignature] = useState<string | null>(null);
  const [lastActionLabel, setLastActionLabel] = useState<string | null>(null);

  useEffect(() => {
    setSessionAgentAddress(
      getOrCreateAgentSessionKeypair().publicKey.toBase58(),
    );
  }, []);

  useEffect(() => {
    let cancelled = false;
    setFaucetMetaLoading(true);
    fetchFaucetMetadata()
      .then((meta) => {
        if (!cancelled) {
          setFaucetMeta(meta);
          setFaucetMetaLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFaucetMetaLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!connected || !ownerPublicKey || !vaultPreview) {
      setOnChainPolicy(null);
      setVaultDusdcRaw(null);
      setOwnerDusdcRaw(null);
      setVaultLoading(false);
      return;
    }

    let cancelled = false;
    setVaultLoading(true);

    fetchVaultOnChainSnapshot({
      connection,
      ownerPublicKey,
      vaultPreview,
      fallbackMint: faucetMeta.dusdcMint,
    })
      .then((snapshot) => {
        if (!cancelled) {
          setOnChainPolicy(snapshot.onChainPolicy);
          setVaultDusdcRaw(snapshot.vaultDusdcRaw);
          setOwnerDusdcRaw(snapshot.ownerDusdcRaw);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setOnChainPolicy(null);
          setVaultDusdcRaw(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setVaultLoading(false);
        }
      });

    const unsubscribe = subscribeVaultOnChainAccounts({
      connection,
      vaultPreview,
      onPolicyChange: (policy) => {
        if (!cancelled) {
          setOnChainPolicy(policy);
        }
      },
      onVaultBalanceChange: (amount) => {
        if (!cancelled) {
          setVaultDusdcRaw(amount);
        }
      },
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [
    connected,
    ownerPublicKey,
    vaultPreview,
    connection,
    faucetMeta.dusdcMint,
    reloadNonce,
  ]);

  const refreshVaultState = useCallback(async () => {
    setReloadNonce((prev) => prev + 1);
    await refreshSolBalance();
  }, [refreshSolBalance]);

  const clearActionFeedback = useCallback(() => {
    setActionError(null);
  }, []);

  const ensureOwnerGasIfNeeded = useCallback(async () => {
    if (!ownerPublicKey || !faucetMeta.configured) {
      return;
    }
    if (solBalanceLamports !== null && solBalanceLamports >= 15_000_000n) {
      return;
    }
    await requestBootstrapSol({
      ownerAddress: ownerPublicKey.toBase58(),
      agentAddress: sessionAgentAddress || undefined,
    });
  }, [
    ownerPublicKey,
    faucetMeta.configured,
    solBalanceLamports,
    sessionAgentAddress,
  ]);

  const runOwnerTxAction = useCallback(
    async (
      kind: VaultActionKind,
      label: string,
      buildTx: () => Transaction,
    ): Promise<string | null> => {
      if (!ownerPublicKey) {
        return null;
      }
      setActionPending(kind);
      setActionError(null);
      try {
        await ensureOwnerGasIfNeeded();
        const sig = await signAndConfirmOwnerTransaction({
          connection,
          ownerPublicKey,
          tx: buildTx(),
          signOwnerTransaction,
        });
        setLastSignature(sig);
        setLastActionLabel(label);
        await refreshVaultState();
        return sig;
      } catch (err: unknown) {
        setActionError(formatBlockchainError(err));
        return null;
      } finally {
        setActionPending(null);
      }
    },
    [
      ownerPublicKey,
      ensureOwnerGasIfNeeded,
      connection,
      signOwnerTransaction,
      refreshVaultState,
    ],
  );

  const initializeVault = useCallback(
    async (override?: Partial<PolicyDraftInput>) => {
      if (!ownerPublicKey || !vaultPreview) {
        setActionError("Connect an owner wallet and enter a valid vault ID.");
        return;
      }
      if (!faucetMeta.dusdcMint) {
        setActionError(
          "Devnet dUSDC mint is unavailable. Verify RPC connectivity and try again.",
        );
        return;
      }

      const agentSigner =
        override?.agentSigner ??
        (sessionAgentAddress
          ? new PublicKey(sessionAgentAddress)
          : getOrCreateAgentSessionKeypair().publicKey);
      const initialWhitelist =
        override?.whitelist ??
        (faucetMeta.defaultMerchant
          ? [new PublicKey(faucetMeta.defaultMerchant)]
          : []);

      await runOwnerTxAction(
        "initialize",
        "Vault initialized on Devnet",
        () =>
          new Transaction().add(
            buildInitializeVaultInstruction({
              owner: ownerPublicKey,
              tokenMint: new PublicKey(faucetMeta.dusdcMint!),
              vaultName: vaultPreview.vaultName,
              agentSigner,
              maxPerTx: override?.maxPerTxRaw ?? DEFAULT_MAX_PER_TX_RAW,
              dailyCap: override?.dailyCapRaw ?? DEFAULT_DAILY_CAP_RAW,
              initialWhitelist,
              programId: PUBLIC_APP_CONFIG.aegisProgramId,
            }),
          ),
      );
    },
    [
      ownerPublicKey,
      vaultPreview,
      faucetMeta.dusdcMint,
      faucetMeta.defaultMerchant,
      sessionAgentAddress,
      runOwnerTxAction,
    ],
  );

  const mintJudgeDusdc = useCallback(async () => {
    if (!ownerPublicKey || !vaultPreview) {
      setActionError("Connect an owner wallet first.");
      return;
    }
    setActionPending("faucet");
    setActionError(null);
    try {
      const sig = await requestMintJudgeDusdc({
        ownerAddress: ownerPublicKey.toBase58(),
        vaultName: vaultPreview.vaultName,
        agentAddress: sessionAgentAddress || undefined,
      });
      setLastSignature(sig);
      setLastActionLabel("Minted 100.00 dUSDC into vault");
      await refreshVaultState();
    } catch (err: unknown) {
      setActionError(formatBlockchainError(err));
    } finally {
      setActionPending(null);
    }
  }, [ownerPublicKey, vaultPreview, sessionAgentAddress, refreshVaultState]);

  const setVaultFreeze = useCallback(
    async (nextFrozen: boolean) => {
      if (!ownerPublicKey || !vaultPreview) {
        return;
      }
      await runOwnerTxAction(
        "freeze",
        nextFrozen ? "Vault frozen on Devnet" : "Vault unfrozen on Devnet",
        () =>
          new Transaction().add(
            buildSetFreezeInstruction({
              owner: ownerPublicKey,
              vaultPolicy: new PublicKey(vaultPreview.vaultPolicy),
              isFrozen: nextFrozen,
              programId: PUBLIC_APP_CONFIG.aegisProgramId,
            }),
          ),
      );
    },
    [ownerPublicKey, vaultPreview, runOwnerTxAction],
  );

  const updateVaultPolicy = useCallback(
    async (input: PolicyDraftInput) => {
      if (!ownerPublicKey || !vaultPreview) {
        return;
      }
      await runOwnerTxAction(
        "policy",
        "Spend policy updated on Devnet",
        () =>
          new Transaction().add(
            buildUpdatePolicyInstruction({
              owner: ownerPublicKey,
              vaultPolicy: new PublicKey(vaultPreview.vaultPolicy),
              newAgentSigner: input.agentSigner,
              newMaxPerTx: input.maxPerTxRaw,
              newDailyCap: input.dailyCapRaw,
              newWhitelist: input.whitelist,
              programId: PUBLIC_APP_CONFIG.aegisProgramId,
            }),
          ),
      );
    },
    [ownerPublicKey, vaultPreview, runOwnerTxAction],
  );

  const withdrawToOwner = useCallback(
    async (amountRaw: bigint) => {
      if (!ownerPublicKey || !vaultPreview || !onChainPolicy) {
        return;
      }
      await runOwnerTxAction(
        "withdraw",
        `Withdrew ${formatTokenUnits(amountRaw, 6, 2)} dUSDC to owner wallet`,
        () => {
          const ownerAta = deriveAssociatedTokenAddress(
            ownerPublicKey,
            onChainPolicy.tokenMint,
          );
          return new Transaction().add(
            buildCreateAssociatedTokenAccountIdempotentInstruction({
              payer: ownerPublicKey,
              associatedToken: ownerAta,
              owner: ownerPublicKey,
              mint: onChainPolicy.tokenMint,
            }),
            buildWithdrawOwnerInstruction({
              owner: ownerPublicKey,
              vaultPolicy: new PublicKey(vaultPreview.vaultPolicy),
              vaultAuthority: new PublicKey(vaultPreview.vaultAuthority),
              vaultTokenAccount: onChainPolicy.vaultTokenAccount,
              ownerTokenAccount: ownerAta,
              amount: amountRaw,
              programId: PUBLIC_APP_CONFIG.aegisProgramId,
            }),
          );
        },
      );
    },
    [ownerPublicKey, vaultPreview, onChainPolicy, runOwnerTxAction],
  );

  const resolveQuarantine = useCallback(
    async (input: ResolveQuarantineInput): Promise<string | null> => {
      if (!ownerPublicKey || !vaultPreview || !onChainPolicy) {
        return null;
      }
      const label = input.approve
        ? "Quarantine override approved by owner"
        : input.freezeAgentOnReject
          ? "Quarantine rejected and agent frozen"
          : "Quarantine request rejected by owner";

      return runOwnerTxAction("quarantine", label, () => {
        const destinationAta = deriveAssociatedTokenAddress(
          input.proposedRecipient,
          onChainPolicy.tokenMint,
        );
        const tx = new Transaction();
        if (input.approve) {
          tx.add(
            buildCreateAssociatedTokenAccountIdempotentInstruction({
              payer: ownerPublicKey,
              associatedToken: destinationAta,
              owner: input.proposedRecipient,
              mint: onChainPolicy.tokenMint,
            }),
          );
        }
        tx.add(
          buildResolveQuarantineInstruction({
            owner: ownerPublicKey,
            vaultPolicy: new PublicKey(vaultPreview.vaultPolicy),
            vaultAuthority: new PublicKey(vaultPreview.vaultAuthority),
            vaultTokenAccount: onChainPolicy.vaultTokenAccount,
            quarantineRequest: input.quarantinePda,
            destinationTokenAccount: destinationAta,
            approve: input.approve,
            freezeAgentOnReject: input.freezeAgentOnReject,
            programId: PUBLIC_APP_CONFIG.aegisProgramId,
          }),
        );
        return tx;
      });
    },
    [ownerPublicKey, vaultPreview, onChainPolicy, runOwnerTxAction],
  );

  const closeQuarantine = useCallback(
    async (quarantinePda: PublicKey): Promise<string | null> => {
      if (!ownerPublicKey || !vaultPreview) {
        return null;
      }
      return runOwnerTxAction(
        "quarantine",
        "Quarantine PDA closed and rent SOL reclaimed",
        () =>
          new Transaction().add(
            buildCloseQuarantineInstruction({
              owner: ownerPublicKey,
              vaultPolicy: new PublicKey(vaultPreview.vaultPolicy),
              quarantineRequest: quarantinePda,
              programId: PUBLIC_APP_CONFIG.aegisProgramId,
            }),
          ),
      );
    },
    [ownerPublicKey, vaultPreview, runOwnerTxAction],
  );

  const remainingDailyRaw = useMemo(
    () => (onChainPolicy ? computeRemainingDailyBudget(onChainPolicy) : null),
    [onChainPolicy],
  );

  const value = useMemo<VaultControlContextValue>(
    () => ({
      faucetMeta,
      faucetMetaLoading,
      sessionAgentAddress,
      vaultLoading,
      isVaultInitialized: onChainPolicy !== null,
      onChainPolicy,
      vaultDusdcRaw,
      vaultDusdcFormatted: formatTokenUnits(
        vaultDusdcRaw,
        faucetMeta.decimals,
        2,
      ),
      ownerDusdcRaw,
      ownerDusdcFormatted: formatTokenUnits(
        ownerDusdcRaw,
        faucetMeta.decimals,
        2,
      ),
      remainingDailyRaw,
      remainingDailyFormatted: formatTokenUnits(
        remainingDailyRaw,
        faucetMeta.decimals,
        2,
      ),
      actionPending,
      actionError,
      lastSignature,
      lastActionLabel,
      clearActionFeedback,
      refreshVaultState,
      initializeVault,
      mintJudgeDusdc,
      setVaultFreeze,
      updateVaultPolicy,
      withdrawToOwner,
      resolveQuarantine,
      closeQuarantine,
    }),
    [
      faucetMeta,
      faucetMetaLoading,
      sessionAgentAddress,
      vaultLoading,
      onChainPolicy,
      vaultDusdcRaw,
      ownerDusdcRaw,
      remainingDailyRaw,
      actionPending,
      actionError,
      lastSignature,
      lastActionLabel,
      clearActionFeedback,
      refreshVaultState,
      initializeVault,
      mintJudgeDusdc,
      setVaultFreeze,
      updateVaultPolicy,
      withdrawToOwner,
      resolveQuarantine,
      closeQuarantine,
    ],
  );

  return (
    <VaultControlContext.Provider value={value}>
      {children}
    </VaultControlContext.Provider>
  );
}

export function useVaultControl(): VaultControlContextValue {
  const ctx = useContext(VaultControlContext);
  if (!ctx) {
    throw new Error(
      "useVaultControl must be used inside <VaultControlProvider>.",
    );
  }
  return ctx;
}
