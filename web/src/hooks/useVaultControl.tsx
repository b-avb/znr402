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
import { getOrCreateAgentSessionKeypair } from "@/lib/browser-signers";
import { formatTokenUnits } from "@/lib/format";
import {
  type DecodedVaultPolicy,
  buildCreateAssociatedTokenAccountIdempotentInstruction,
  buildInitializeVaultInstruction,
  buildSetFreezeInstruction,
  buildUpdatePolicyInstruction,
  buildWithdrawOwnerInstruction,
  computeRemainingDailyBudget,
  decodeSplTokenAccount,
  decodeVaultPolicyAccount,
  deriveAssociatedTokenAddress,
} from "@/lib/vault-codec";

export const DEFAULT_MAX_PER_TX_RAW = 5_000_000n; // 5.00 dUSDC
export const DEFAULT_DAILY_CAP_RAW = 25_000_000n; // 25.00 dUSDC

export type VaultActionKind =
  | "initialize"
  | "faucet"
  | "freeze"
  | "policy"
  | "withdraw";

export interface FaucetMetadata {
  readonly configured: boolean;
  readonly dusdcMint: string | null;
  readonly decimals: number;
  readonly defaultMerchant: string | null;
}

export interface PolicyDraftInput {
  readonly maxPerTxRaw: bigint;
  readonly dailyCapRaw: bigint;
  readonly agentSigner: PublicKey;
  readonly whitelist: readonly PublicKey[];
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
}

const AEGIS_ERROR_MESSAGES: Readonly<Record<number, string>> = {
  6000: "Vault name must be 1–32 UTF-8 bytes.",
  6001: "Daily cap must be greater than or equal to the per-transaction limit.",
  6002: "Allowlist exceeds the maximum of 16 inline addresses.",
  6003: "Vault is currently frozen.",
  6004: "Unauthorized agent signer.",
  6005: "Only the vault owner wallet can authorize this instruction.",
  6006: "Amount must be greater than zero.",
  6007: "Blocked by Aegis402: amount exceeds per-transaction cap.",
  6008: "Blocked by Aegis402: recipient is not in the vault allowlist.",
  6009: "Blocked by Aegis402: transfer exceeds 24-hour rolling spending cap.",
  6010: "Arithmetic overflow in vault accounting.",
  6011: "Vault token account mismatch.",
  6012: "Token mint mismatch.",
  6013: "Destination token account owner does not match recipient.",
  6014: "Resource URI exceeds 128 bytes.",
  6015: "Quarantine reason exceeds 128 bytes.",
  6016: "Quarantine request does not belong to this vault policy.",
  6017: "Quarantine request has already been resolved.",
  6018: "Destination token account cannot be the vault token account.",
  6019: "Invalid agent signer address.",
  6020: "Allowlist cannot contain the default zero address.",
  6021: "Duplicate address in allowlist.",
  6022: "Provided destination account is not an initialized SPL token account.",
  6023: "Destination token account is not owned by the SPL Token program.",
  6024: "Quarantine request ID does not match expected sequence.",
  6025: "Quarantine request must be resolved before it can be closed.",
  6026: "Whitelist entry does not belong to this vault policy.",
};

export function formatBlockchainError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const customCodeMatch = /custom program error:\s*0x([0-9a-fA-F]+)/i.exec(raw);
  if (customCodeMatch?.[1]) {
    const code = Number.parseInt(customCodeMatch[1], 16);
    const mapped = AEGIS_ERROR_MESSAGES[code];
    if (mapped) {
      return mapped;
    }
  }
  return raw;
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
    const kp = getOrCreateAgentSessionKeypair();
    setSessionAgentAddress(kp.publicKey.toBase58());
  }, []);

  useEffect(() => {
    let cancelled = false;
    setFaucetMetaLoading(true);
    fetch("/api/faucet", { method: "GET" })
      .then(async (res) => {
        const json = (await res.json()) as Partial<FaucetMetadata>;
        if (!cancelled) {
          setFaucetMeta({
            configured: Boolean(json.configured),
            dusdcMint:
              typeof json.dusdcMint === "string" ? json.dusdcMint : null,
            decimals: typeof json.decimals === "number" ? json.decimals : 6,
            defaultMerchant:
              typeof json.defaultMerchant === "string"
                ? json.defaultMerchant
                : null,
          });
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

    const policyPk = new PublicKey(vaultPreview.vaultPolicy);
    const vaultTokenPk = new PublicKey(vaultPreview.vaultTokenAccount);

    const fetchState = async () => {
      try {
        const [policyInfo, vaultTokenInfo] =
          await connection.getMultipleAccountsInfo(
            [policyPk, vaultTokenPk],
            "confirmed",
          );

        if (cancelled) {
          return;
        }

        const decodedPolicy = policyInfo
          ? decodeVaultPolicyAccount(policyInfo.data)
          : null;
        const decodedVaultToken = vaultTokenInfo
          ? decodeSplTokenAccount(vaultTokenInfo.data)
          : null;

        setOnChainPolicy(decodedPolicy);
        setVaultDusdcRaw(decodedVaultToken ? decodedVaultToken.amount : null);

        const activeMintStr =
          decodedPolicy?.tokenMint.toBase58() ?? faucetMeta.dusdcMint;
        if (activeMintStr) {
          const ownerAta = deriveAssociatedTokenAddress(
            ownerPublicKey,
            new PublicKey(activeMintStr),
          );
          const ownerAtaInfo = await connection.getAccountInfo(
            ownerAta,
            "confirmed",
          );
          if (!cancelled) {
            setOwnerDusdcRaw(
              ownerAtaInfo ? decodeSplTokenAccount(ownerAtaInfo.data).amount : 0n,
            );
          }
        } else {
          setOwnerDusdcRaw(null);
        }
      } catch {
        if (!cancelled) {
          setOnChainPolicy(null);
          setVaultDusdcRaw(null);
        }
      } finally {
        if (!cancelled) {
          setVaultLoading(false);
        }
      }
    };

    void fetchState();

    const subIds: number[] = [];
    try {
      subIds.push(
        connection.onAccountChange(
          policyPk,
          (info) => {
            if (!cancelled) {
              try {
                setOnChainPolicy(decodeVaultPolicyAccount(info.data));
              } catch {
                // Ignore malformed intermediate updates.
              }
            }
          },
          "confirmed",
        ),
      );
      subIds.push(
        connection.onAccountChange(
          vaultTokenPk,
          (info) => {
            if (!cancelled) {
              try {
                setVaultDusdcRaw(decodeSplTokenAccount(info.data).amount);
              } catch {
                // Ignore malformed intermediate updates.
              }
            }
          },
          "confirmed",
        ),
      );
    } catch {
      // WebSocket subscriptions are best-effort.
    }

    return () => {
      cancelled = true;
      for (const id of subIds) {
        connection.removeAccountChangeListener(id).catch(() => {});
      }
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

  const signAndConfirm = useCallback(
    async (tx: Transaction): Promise<string> => {
      if (!ownerPublicKey) {
        throw new Error("Connect an owner wallet first.");
      }
      const latestBlockhash =
        await connection.getLatestBlockhash("confirmed");
      tx.feePayer = ownerPublicKey;
      tx.recentBlockhash = latestBlockhash.blockhash;

      const signed = await signOwnerTransaction(tx);
      const rawBytes = signed.serialize();
      const signature = await connection.sendRawTransaction(rawBytes, {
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
          `Transaction failed on-chain: ${JSON.stringify(confirmation.value.err)}`,
        );
      }
      return signature;
    },
    [connection, ownerPublicKey, signOwnerTransaction],
  );

  const ensureOwnerGasIfNeeded = useCallback(async () => {
    if (!ownerPublicKey || !faucetMeta.configured) {
      return;
    }
    if (solBalanceLamports !== null && solBalanceLamports >= 15_000_000n) {
      return;
    }
    const res = await fetch("/api/faucet", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "bootstrap-sol",
        ownerAddress: ownerPublicKey.toBase58(),
        agentAddress: sessionAgentAddress || undefined,
      }),
    });
    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as {
        error?: string;
      };
      throw new Error(
        errBody.error ?? "Unable to bootstrap Devnet SOL for vault creation.",
      );
    }
  }, [
    ownerPublicKey,
    faucetMeta.configured,
    solBalanceLamports,
    sessionAgentAddress,
  ]);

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

      setActionPending("initialize");
      setActionError(null);

      try {
        await ensureOwnerGasIfNeeded();

        const agentSigner =
          override?.agentSigner ??
          (sessionAgentAddress
            ? new PublicKey(sessionAgentAddress)
            : getOrCreateAgentSessionKeypair().publicKey);

        const defaultAllowlist = faucetMeta.defaultMerchant
          ? [new PublicKey(faucetMeta.defaultMerchant)]
          : [];
        const initialWhitelist = override?.whitelist ?? defaultAllowlist;

        const ix = buildInitializeVaultInstruction({
          owner: ownerPublicKey,
          tokenMint: new PublicKey(faucetMeta.dusdcMint),
          vaultName: vaultPreview.vaultName,
          agentSigner,
          maxPerTx: override?.maxPerTxRaw ?? DEFAULT_MAX_PER_TX_RAW,
          dailyCap: override?.dailyCapRaw ?? DEFAULT_DAILY_CAP_RAW,
          initialWhitelist,
          programId: PUBLIC_APP_CONFIG.aegisProgramId,
        });

        const sig = await signAndConfirm(new Transaction().add(ix));
        setLastSignature(sig);
        setLastActionLabel("Vault initialized on Devnet");
        await refreshVaultState();
      } catch (err: unknown) {
        setActionError(formatBlockchainError(err));
      } finally {
        setActionPending(null);
      }
    },
    [
      ownerPublicKey,
      vaultPreview,
      faucetMeta.dusdcMint,
      faucetMeta.defaultMerchant,
      ensureOwnerGasIfNeeded,
      sessionAgentAddress,
      signAndConfirm,
      refreshVaultState,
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
      const res = await fetch("/api/faucet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "mint-dusdc",
          ownerAddress: ownerPublicKey.toBase58(),
          vaultName: vaultPreview.vaultName,
          agentAddress: sessionAgentAddress || undefined,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        signature?: string;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        throw new Error(json.error ?? "Failed to mint 100 dUSDC.");
      }
      setLastSignature(json.signature ?? null);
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

      setActionPending("freeze");
      setActionError(null);

      try {
        await ensureOwnerGasIfNeeded();
        const ix = buildSetFreezeInstruction({
          owner: ownerPublicKey,
          vaultPolicy: new PublicKey(vaultPreview.vaultPolicy),
          isFrozen: nextFrozen,
          programId: PUBLIC_APP_CONFIG.aegisProgramId,
        });
        const sig = await signAndConfirm(new Transaction().add(ix));
        setLastSignature(sig);
        setLastActionLabel(
          nextFrozen ? "Vault frozen on Devnet" : "Vault unfrozen on Devnet",
        );
        await refreshVaultState();
      } catch (err: unknown) {
        setActionError(formatBlockchainError(err));
      } finally {
        setActionPending(null);
      }
    },
    [
      ownerPublicKey,
      vaultPreview,
      ensureOwnerGasIfNeeded,
      signAndConfirm,
      refreshVaultState,
    ],
  );

  const updateVaultPolicy = useCallback(
    async (input: PolicyDraftInput) => {
      if (!ownerPublicKey || !vaultPreview) {
        return;
      }

      setActionPending("policy");
      setActionError(null);

      try {
        await ensureOwnerGasIfNeeded();
        const ix = buildUpdatePolicyInstruction({
          owner: ownerPublicKey,
          vaultPolicy: new PublicKey(vaultPreview.vaultPolicy),
          newAgentSigner: input.agentSigner,
          newMaxPerTx: input.maxPerTxRaw,
          newDailyCap: input.dailyCapRaw,
          newWhitelist: input.whitelist,
          programId: PUBLIC_APP_CONFIG.aegisProgramId,
        });
        const sig = await signAndConfirm(new Transaction().add(ix));
        setLastSignature(sig);
        setLastActionLabel("Spend policy updated on Devnet");
        await refreshVaultState();
      } catch (err: unknown) {
        setActionError(formatBlockchainError(err));
      } finally {
        setActionPending(null);
      }
    },
    [
      ownerPublicKey,
      vaultPreview,
      ensureOwnerGasIfNeeded,
      signAndConfirm,
      refreshVaultState,
    ],
  );

  const withdrawToOwner = useCallback(
    async (amountRaw: bigint) => {
      if (!ownerPublicKey || !vaultPreview || !onChainPolicy) {
        return;
      }

      setActionPending("withdraw");
      setActionError(null);

      try {
        await ensureOwnerGasIfNeeded();
        const ownerAta = deriveAssociatedTokenAddress(
          ownerPublicKey,
          onChainPolicy.tokenMint,
        );
        const createAtaIx =
          buildCreateAssociatedTokenAccountIdempotentInstruction({
            payer: ownerPublicKey,
            associatedToken: ownerAta,
            owner: ownerPublicKey,
            mint: onChainPolicy.tokenMint,
          });
        const withdrawIx = buildWithdrawOwnerInstruction({
          owner: ownerPublicKey,
          vaultPolicy: new PublicKey(vaultPreview.vaultPolicy),
          vaultAuthority: new PublicKey(vaultPreview.vaultAuthority),
          vaultTokenAccount: onChainPolicy.vaultTokenAccount,
          ownerTokenAccount: ownerAta,
          amount: amountRaw,
          programId: PUBLIC_APP_CONFIG.aegisProgramId,
        });

        const sig = await signAndConfirm(
          new Transaction().add(createAtaIx, withdrawIx),
        );
        setLastSignature(sig);
        setLastActionLabel(
          `Withdrew ${formatTokenUnits(amountRaw, 6, 2)} dUSDC to owner wallet`,
        );
        await refreshVaultState();
      } catch (err: unknown) {
        setActionError(formatBlockchainError(err));
      } finally {
        setActionPending(null);
      }
    },
    [
      ownerPublicKey,
      vaultPreview,
      onChainPolicy,
      ensureOwnerGasIfNeeded,
      signAndConfirm,
      refreshVaultState,
    ],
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
