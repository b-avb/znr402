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
  useRef,
  useState,
} from "react";
import {
  DEFAULT_DEMO_MERCHANT_ADDRESS,
  DEFAULT_DEVNET_DUSDC_MINT,
  PUBLIC_APP_CONFIG,
} from "@/config/env";
import { useOwnerWallet } from "@/hooks/useOwnerWallet";
import { useI18n } from "@/i18n";
import { formatBlockchainError } from "@/lib/aegis-errors";
import { getOrCreateAgentSessionKeypair } from "@/lib/browser-signers";
import { formatTokenUnits } from "@/lib/format";
import {
  runWithRpcCacheBypass,
  sleepWithAbort,
} from "@/lib/rpc-resilience";
import {
  type DecodedVaultPolicy,
  buildClosePaymentReceiptInstruction,
  buildCloseQuarantineInstruction,
  buildCreateAssociatedTokenAccountIdempotentInstruction,
  buildInitializeVaultInstruction,
  buildResetDailyWindowInstruction,
  buildResolveQuarantineInstruction,
  buildSetFreezeInstruction,
  buildUpdatePolicyInstruction,
  buildWithdrawOwnerInstruction,
  computeRemainingDailyBudget,
  deriveAssociatedTokenAddress,
} from "@/lib/vault-codec";
import {
  type FaucetMetadata,
  type VaultOnChainSnapshot,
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
const FAUCET_MINT_EXPECTED_RAW = 100_000_000n;
const POST_MINT_RETRY_DELAYS_MS: readonly number[] = [250, 500, 800];

export type VaultActionKind =
  | "initialize"
  | "faucet"
  | "freeze"
  | "reset-window"
  | "reclaim-receipt"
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
  readonly invoiceHash?: Uint8Array;
  readonly paymentReceipt?: PublicKey;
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
  readonly syncSessionAgentAddress?: (nextPubkeyBase58: string) => void;
  readonly refreshVaultState: (options?: {
    readonly bypassCache?: boolean;
  }) => Promise<VaultOnChainSnapshot | null>;
  readonly initializeVault: (override?: Partial<PolicyDraftInput>) => Promise<void>;
  readonly mintJudgeDusdc: () => Promise<void>;
  readonly setVaultFreeze: (nextFrozen: boolean) => Promise<string | null>;
  readonly resetDailyWindow?: () => Promise<string | null>;
  readonly closePaymentReceipt?: (receiptPda: PublicKey) => Promise<string | null>;
  readonly updateVaultPolicy: (input: PolicyDraftInput) => Promise<void>;
  readonly withdrawToOwner: (amountRaw: bigint) => Promise<void>;
  readonly resolveQuarantine: (input: ResolveQuarantineInput) => Promise<string | null>;
  readonly atomicOverrideQuarantine?: (
    input: ResolveQuarantineInput,
  ) => Promise<string | null>;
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
  const { locale, m } = useI18n();
  const va = m.vaultActions;
  const {
    connected,
    canSignAnchorTransactions,
    publicKey: ownerPublicKey,
    solBalanceLamports,
    vaultPreview,
    refreshSolBalance,
    signOwnerTransaction,
  } = useOwnerWallet();

  const [sessionAgentAddress, setSessionAgentAddress] = useState<string>("");
  const [faucetMeta, setFaucetMeta] = useState<FaucetMetadata>({
    configured: false,
    dusdcMint: DEFAULT_DEVNET_DUSDC_MINT,
    decimals: 6,
    defaultMerchant: DEFAULT_DEMO_MERCHANT_ADDRESS,
  });
  const [faucetMetaLoading, setFaucetMetaLoading] = useState<boolean>(true);

  const [vaultLoading, setVaultLoading] = useState<boolean>(false);
  const [onChainPolicy, setOnChainPolicy] = useState<DecodedVaultPolicy | null>(
    null,
  );
  const [vaultDusdcRaw, setVaultDusdcRaw] = useState<bigint | null>(null);
  const [ownerDusdcRaw, setOwnerDusdcRaw] = useState<bigint | null>(null);

  const [actionPending, setActionPending] = useState<VaultActionKind | null>(
    null,
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [lastSignature, setLastSignature] = useState<string | null>(null);
  const [lastActionLabel, setLastActionLabel] = useState<string | null>(null);

  const actionLockRef = useRef<boolean>(false);
  const prevOwnerReloadKeyRef = useRef<string | null>(null);

  useEffect(() => {
    setSessionAgentAddress(
      getOrCreateAgentSessionKeypair().publicKey.toBase58(),
    );
  }, []);

  const syncSessionAgentAddress = useCallback((nextPubkeyBase58: string) => {
    setSessionAgentAddress(nextPubkeyBase58);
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
      prevOwnerReloadKeyRef.current = null;
      setOnChainPolicy(null);
      setVaultDusdcRaw(null);
      setOwnerDusdcRaw(null);
      setVaultLoading(false);
      return;
    }

    let cancelled = false;
    let unsubscribe: (() => void) | null = null;
    const ownerReloadKey = ownerPublicKey.toBase58();
    const shouldLoadImmediately =
      prevOwnerReloadKeyRef.current !== ownerReloadKey;
    prevOwnerReloadKeyRef.current = ownerReloadKey;

    const executeLoadAndSubscribe = () => {
      if (cancelled) {
        return;
      }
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

      unsubscribe = subscribeVaultOnChainAccounts({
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
    };

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    if (shouldLoadImmediately) {
      executeLoadAndSubscribe();
    } else {
      debounceTimer = setTimeout(executeLoadAndSubscribe, 220);
    }

    return () => {
      cancelled = true;
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
      }
      unsubscribe?.();
    };
  }, [
    connected,
    ownerPublicKey,
    vaultPreview,
    connection,
    faucetMeta.dusdcMint,
  ]);

  const refreshVaultState = useCallback(
    async (options?: {
      readonly bypassCache?: boolean;
    }): Promise<VaultOnChainSnapshot | null> => {
      const execute = async (): Promise<VaultOnChainSnapshot | null> => {
        let latestSnapshot: VaultOnChainSnapshot | null = null;
        const snapshotTask =
          connected && ownerPublicKey && vaultPreview
            ? fetchVaultOnChainSnapshot({
                connection,
                ownerPublicKey,
                vaultPreview,
                fallbackMint: faucetMeta.dusdcMint,
              })
                .then((snapshot) => {
                  latestSnapshot = snapshot;
                  setOnChainPolicy(snapshot.onChainPolicy);
                  setVaultDusdcRaw(snapshot.vaultDusdcRaw);
                  setOwnerDusdcRaw(snapshot.ownerDusdcRaw);
                })
                .catch(() => {
                  // Keep existing state if transient refresh fails.
                })
            : Promise.resolve();
        await Promise.allSettled([refreshSolBalance(), snapshotTask]);
        return latestSnapshot;
      };

      if (options?.bypassCache) {
        return runWithRpcCacheBypass(execute);
      }
      return execute();
    },
    [
      connected,
      ownerPublicKey,
      vaultPreview,
      connection,
      faucetMeta.dusdcMint,
      refreshSolBalance,
    ],
  );

  const clearActionFeedback = useCallback(() => {
    setActionError(null);
  }, []);

  const bootstrappedOwnersRef = useRef<Set<string>>(new Set());

  // Proactively fund Devnet SOL gas as soon as Phantom/Brave/Solflare/Pollar/Sandbox connects with < 0.015 SOL,
  // so browser wallet extension popups simulate against an already-funded account without warning banners.
  useEffect(() => {
    if (
      !connected ||
      !canSignAnchorTransactions ||
      !ownerPublicKey ||
      !faucetMeta.configured ||
      solBalanceLamports === null ||
      solBalanceLamports >= 15_000_000n
    ) {
      return;
    }
    const ownerBase58 = ownerPublicKey.toBase58();
    if (bootstrappedOwnersRef.current.has(ownerBase58)) {
      return;
    }
    bootstrappedOwnersRef.current.add(ownerBase58);
    requestBootstrapSol({
      ownerAddress: ownerBase58,
      agentAddress: sessionAgentAddress || undefined,
    })
      .then(() => refreshSolBalance())
      .catch(() => {
        bootstrappedOwnersRef.current.delete(ownerBase58);
      });
  }, [
    connected,
    canSignAnchorTransactions,
    ownerPublicKey,
    faucetMeta.configured,
    solBalanceLamports,
    sessionAgentAddress,
    refreshSolBalance,
  ]);

  const ensureOwnerGasIfNeeded = useCallback(async () => {
    if (!ownerPublicKey || (!faucetMetaLoading && !faucetMeta.configured)) {
      return;
    }
    if (solBalanceLamports !== null && solBalanceLamports >= 15_000_000n) {
      return;
    }
    try {
      await requestBootstrapSol({
        ownerAddress: ownerPublicKey.toBase58(),
        agentAddress: sessionAgentAddress || undefined,
      });
    } catch (err: unknown) {
      if (!faucetMetaLoading) {
        throw err;
      }
    }
  }, [
    ownerPublicKey,
    faucetMetaLoading,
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
      if (!ownerPublicKey || actionLockRef.current) {
        return null;
      }
      actionLockRef.current = true;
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
        await refreshVaultState({ bypassCache: true });
        return sig;
      } catch (err: unknown) {
        setActionError(formatBlockchainError(err, locale));
        return null;
      } finally {
        actionLockRef.current = false;
        setActionPending(null);
      }
    },
    [
      ownerPublicKey,
      ensureOwnerGasIfNeeded,
      connection,
      signOwnerTransaction,
      refreshVaultState,
      locale,
    ],
  );

  const initializeVault = useCallback(
    async (override?: Partial<PolicyDraftInput>) => {
      if (!ownerPublicKey || !vaultPreview) {
        setActionError(va.errConnectAndValidId);
        return;
      }
      if (!faucetMeta.dusdcMint) {
        setActionError(va.errDusdcUnavailable);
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
        va.vaultInitialized,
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
      va,
    ],
  );

  const mintJudgeDusdc = useCallback(async () => {
    if (!ownerPublicKey || !vaultPreview) {
      setActionError(va.errConnectFirst);
      return;
    }
    if (actionLockRef.current) {
      return;
    }
    actionLockRef.current = true;
    setActionPending("faucet");
    setActionError(null);
    const previousDusdcRaw = vaultDusdcRaw;
    try {
      const sig = await requestMintJudgeDusdc({
        ownerAddress: ownerPublicKey.toBase58(),
        vaultName: vaultPreview.vaultName,
        agentAddress: sessionAgentAddress || undefined,
      });
      setLastSignature(sig);
      setLastActionLabel(va.minted100Dusdc);

      const mintedRaw = FAUCET_MINT_EXPECTED_RAW;
      const firstSnap = await refreshVaultState({ bypassCache: true });
      let observedDusdcRaw = firstSnap?.vaultDusdcRaw ?? null;
      if (
        mintedRaw > 0n &&
        (observedDusdcRaw ?? 0n) <= (previousDusdcRaw ?? 0n)
      ) {
        for (const delayMs of POST_MINT_RETRY_DELAYS_MS) {
          await sleepWithAbort(delayMs);
          const retrySnap = await refreshVaultState({ bypassCache: true });
          observedDusdcRaw = retrySnap?.vaultDusdcRaw ?? observedDusdcRaw;
          if ((observedDusdcRaw ?? 0n) > (previousDusdcRaw ?? 0n)) {
            break;
          }
        }
      }
    } catch (err: unknown) {
      setActionError(formatBlockchainError(err, locale));
    } finally {
      actionLockRef.current = false;
      setActionPending(null);
    }
  }, [
    ownerPublicKey,
    vaultPreview,
    vaultDusdcRaw,
    sessionAgentAddress,
    refreshVaultState,
    va,
    locale,
  ]);

  const setVaultFreeze = useCallback(
    async (nextFrozen: boolean): Promise<string | null> => {
      if (!ownerPublicKey || !vaultPreview) {
        return null;
      }
      return runOwnerTxAction(
        "freeze",
        nextFrozen ? va.vaultFrozen : va.vaultUnfrozen,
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
    [ownerPublicKey, vaultPreview, runOwnerTxAction, va],
  );

  const resetDailyWindow = useCallback(async (): Promise<string | null> => {
    if (!ownerPublicKey || !vaultPreview) {
      return null;
    }
    return runOwnerTxAction(
      "reset-window",
      va.dailyWindowReset,
      () =>
        new Transaction().add(
          buildResetDailyWindowInstruction({
            owner: ownerPublicKey,
            vaultPolicy: new PublicKey(vaultPreview.vaultPolicy),
            programId: PUBLIC_APP_CONFIG.aegisProgramId,
          }),
        ),
    );
  }, [ownerPublicKey, vaultPreview, runOwnerTxAction, va]);

  const closePaymentReceipt = useCallback(
    async (receiptPda: PublicKey): Promise<string | null> => {
      if (!ownerPublicKey || !vaultPreview) {
        return null;
      }
      return runOwnerTxAction(
        "reclaim-receipt",
        va.receiptClosed,
        () =>
          new Transaction().add(
            buildClosePaymentReceiptInstruction({
              owner: ownerPublicKey,
              vaultPolicy: new PublicKey(vaultPreview.vaultPolicy),
              paymentReceipt: receiptPda,
              programId: PUBLIC_APP_CONFIG.aegisProgramId,
            }),
          ),
      );
    },
    [ownerPublicKey, vaultPreview, runOwnerTxAction, va],
  );

  const updateVaultPolicy = useCallback(
    async (input: PolicyDraftInput) => {
      if (!ownerPublicKey || !vaultPreview) {
        return;
      }
      await runOwnerTxAction(
        "policy",
        va.policyUpdated,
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
    [ownerPublicKey, vaultPreview, runOwnerTxAction, va],
  );

  const withdrawToOwner = useCallback(
    async (amountRaw: bigint) => {
      if (!ownerPublicKey || !vaultPreview || !onChainPolicy) {
        return;
      }
      await runOwnerTxAction(
        "withdraw",
        va.withdrewToOwner(formatTokenUnits(amountRaw, 6, 2)),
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
    [ownerPublicKey, vaultPreview, onChainPolicy, runOwnerTxAction, va],
  );

  const resolveQuarantine = useCallback(
    async (input: ResolveQuarantineInput): Promise<string | null> => {
      if (!ownerPublicKey || !vaultPreview || !onChainPolicy) {
        return null;
      }
      const label = input.approve
        ? va.quarantineApproved
        : input.freezeAgentOnReject
          ? va.quarantineRejectedAndFrozen
          : va.quarantineRejected;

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
            paymentReceipt: input.paymentReceipt,
            invoiceHash: input.invoiceHash,
            programId: PUBLIC_APP_CONFIG.aegisProgramId,
          }),
        );
        return tx;
      });
    },
    [ownerPublicKey, vaultPreview, onChainPolicy, runOwnerTxAction, va],
  );

  const atomicOverrideQuarantine = useCallback(
    async (input: ResolveQuarantineInput): Promise<string | null> => {
      if (!ownerPublicKey || !vaultPreview || !onChainPolicy) {
        return null;
      }
      const vaultPolicyPk = new PublicKey(vaultPreview.vaultPolicy);
      const vaultAuthorityPk = new PublicKey(vaultPreview.vaultAuthority);
      const wasFrozen = onChainPolicy.isFrozen;

      return runOwnerTxAction(
        "quarantine",
        va.atomicZeroSlotOverride,
        () => {
          const destinationAta = deriveAssociatedTokenAddress(
            input.proposedRecipient,
            onChainPolicy.tokenMint,
          );
          const tx = new Transaction();
          if (wasFrozen) {
            tx.add(
              buildSetFreezeInstruction({
                owner: ownerPublicKey,
                vaultPolicy: vaultPolicyPk,
                isFrozen: false,
                programId: PUBLIC_APP_CONFIG.aegisProgramId,
              }),
            );
          }
          tx.add(
            buildCreateAssociatedTokenAccountIdempotentInstruction({
              payer: ownerPublicKey,
              associatedToken: destinationAta,
              owner: input.proposedRecipient,
              mint: onChainPolicy.tokenMint,
            }),
            buildResolveQuarantineInstruction({
              owner: ownerPublicKey,
              vaultPolicy: vaultPolicyPk,
              vaultAuthority: vaultAuthorityPk,
              vaultTokenAccount: onChainPolicy.vaultTokenAccount,
              quarantineRequest: input.quarantinePda,
              destinationTokenAccount: destinationAta,
              approve: true,
              freezeAgentOnReject: false,
              paymentReceipt: input.paymentReceipt,
              invoiceHash: input.invoiceHash,
              programId: PUBLIC_APP_CONFIG.aegisProgramId,
            }),
            buildCloseQuarantineInstruction({
              owner: ownerPublicKey,
              vaultPolicy: vaultPolicyPk,
              quarantineRequest: input.quarantinePda,
              programId: PUBLIC_APP_CONFIG.aegisProgramId,
            }),
          );
          if (wasFrozen) {
            tx.add(
              buildSetFreezeInstruction({
                owner: ownerPublicKey,
                vaultPolicy: vaultPolicyPk,
                isFrozen: true,
                programId: PUBLIC_APP_CONFIG.aegisProgramId,
              }),
            );
          }
          return tx;
        },
      );
    },
    [ownerPublicKey, vaultPreview, onChainPolicy, runOwnerTxAction, va],
  );

  const closeQuarantine = useCallback(
    async (quarantinePda: PublicKey): Promise<string | null> => {
      if (!ownerPublicKey || !vaultPreview) {
        return null;
      }
      return runOwnerTxAction(
        "quarantine",
        va.quarantineClosed,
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
    [ownerPublicKey, vaultPreview, runOwnerTxAction, va],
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
      syncSessionAgentAddress,
      refreshVaultState,
      initializeVault,
      mintJudgeDusdc,
      setVaultFreeze,
      resetDailyWindow,
      closePaymentReceipt,
      updateVaultPolicy,
      withdrawToOwner,
      resolveQuarantine,
      atomicOverrideQuarantine,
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
      syncSessionAgentAddress,
      refreshVaultState,
      initializeVault,
      mintJudgeDusdc,
      setVaultFreeze,
      resetDailyWindow,
      closePaymentReceipt,
      updateVaultPolicy,
      withdrawToOwner,
      resolveQuarantine,
      atomicOverrideQuarantine,
      closeQuarantine,
    ],
  );

  return (
    <VaultControlContext.Provider value={value}>
      {children}
    </VaultControlContext.Provider>
  );
}

export function useOptionalVaultControl(): VaultControlContextValue | null {
  return useContext(VaultControlContext);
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
