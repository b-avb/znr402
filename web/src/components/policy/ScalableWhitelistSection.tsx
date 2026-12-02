"use client";

import { useConnection } from "@solana/wallet-adapter-react";
import { PublicKey, Transaction } from "@solana/web3.js";
import bs58 from "bs58";
import { ArrowUpRight } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { TxFeedbackBanner } from "@/components/ui/TxFeedbackBanner";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import { useOwnerWallet } from "@/hooks/useOwnerWallet";
import { useOptionalVaultControl } from "@/hooks/useVaultControl";
import { useI18n } from "@/i18n";
import { formatBlockchainError } from "@/lib/aegis-errors";
import {
  explorerAddressUrl,
  formatTokenUnits,
  parseTokenUnits,
  shortenAddress,
} from "@/lib/format";
import { runWithRpcCacheBypass, sleepWithAbort } from "@/lib/rpc-resilience";
import {
  type DecodedWhitelistEntry,
  WHITELIST_ENTRY_DISCRIMINATOR,
  buildAddWhitelistEntryInstruction,
  buildRemoveWhitelistEntryInstruction,
  buildUpsertWhitelistCapInstruction,
  decodeWhitelistEntryAccount,
  deriveWhitelistEntryPdaBrowser,
} from "@/lib/vault-codec";
import {
  requestBootstrapSol,
  signAndConfirmOwnerTransaction,
} from "@/lib/vault-service";

interface OnChainWhitelistItem {
  readonly pda: string;
  readonly decoded: DecodedWhitelistEntry;
}

const WHITELIST_CACHE_TTL_MS = 10_000;
const MAX_WHITELIST_CACHE_ENTRIES = 32;
const OPTIMISTIC_ADD_GRACE_MS = 30_000;
const POST_ADD_RETRY_DELAYS_MS: readonly number[] = [300, 600];

interface CachedWhitelistEntry {
  readonly entries: readonly OnChainWhitelistItem[];
  readonly cachedAtMs: number;
}

interface OptimisticWhitelistRecord {
  readonly item: OnChainWhitelistItem;
  readonly expiresAtMs: number;
}

const whitelistCache = new Map<string, CachedWhitelistEntry>();
const optimisticAddsByPolicy = new Map<
  string,
  Map<string, OptimisticWhitelistRecord>
>();
let whitelistCacheOverrideForTests: boolean | null = null;

function isWhitelistCacheEnabled(): boolean {
  if (whitelistCacheOverrideForTests !== null) {
    return whitelistCacheOverrideForTests;
  }
  return process.env.NODE_ENV !== "test";
}

export function setWhitelistCacheEnabledForTests(enabled: boolean | null): void {
  whitelistCacheOverrideForTests = enabled;
}

export function resetWhitelistCacheForTests(): void {
  whitelistCache.clear();
  optimisticAddsByPolicy.clear();
}

function mergeAndSortWhitelistEntries(
  base: readonly OnChainWhitelistItem[],
  extras: readonly OnChainWhitelistItem[],
): OnChainWhitelistItem[] {
  const byPda = new Map<string, OnChainWhitelistItem>();
  for (const item of extras) {
    byPda.set(item.pda, item);
  }
  for (const item of base) {
    byPda.set(item.pda, item);
  }
  return Array.from(byPda.values()).sort((a, b) => {
    if (b.decoded.addedAt !== a.decoded.addedAt) {
      return b.decoded.addedAt > a.decoded.addedAt ? 1 : -1;
    }
    return a.pda.localeCompare(b.pda);
  });
}

function getActiveOptimisticAdds(
  vaultPolicy: string,
  nowMs = Date.now(),
): OnChainWhitelistItem[] {
  const policyMap = optimisticAddsByPolicy.get(vaultPolicy);
  if (!policyMap || policyMap.size === 0) {
    return [];
  }
  const active: OnChainWhitelistItem[] = [];
  for (const [pda, record] of policyMap.entries()) {
    if (record.expiresAtMs <= nowMs) {
      policyMap.delete(pda);
    } else {
      active.push(record.item);
    }
  }
  if (policyMap.size === 0) {
    optimisticAddsByPolicy.delete(vaultPolicy);
  }
  return active;
}

function recordOptimisticAdd(
  vaultPolicy: string,
  item: OnChainWhitelistItem,
  nowMs = Date.now(),
): void {
  let policyMap = optimisticAddsByPolicy.get(vaultPolicy);
  if (!policyMap) {
    policyMap = new Map<string, OptimisticWhitelistRecord>();
    optimisticAddsByPolicy.set(vaultPolicy, policyMap);
  }
  policyMap.set(item.pda, {
    item,
    expiresAtMs: nowMs + OPTIMISTIC_ADD_GRACE_MS,
  });
}

function removeOptimisticAdd(vaultPolicy: string, pda: string): void {
  const policyMap = optimisticAddsByPolicy.get(vaultPolicy);
  if (!policyMap) {
    return;
  }
  policyMap.delete(pda);
  if (policyMap.size === 0) {
    optimisticAddsByPolicy.delete(vaultPolicy);
  }
}

export function ScalableWhitelistSection() {
  const { connection } = useConnection();
  const { locale, m } = useI18n();
  const copy = m.policy.scalableWhitelist;
  const {
    publicKey: ownerPublicKey,
    canSignAnchorTransactions,
    solBalanceLamports,
    vaultPreview,
    refreshSolBalance,
    signOwnerTransaction,
  } = useOwnerWallet();
  const vaultControl = useOptionalVaultControl();

  const [recipientInput, setRecipientInput] = useState("");
  const [capInput, setCapInput] = useState("");
  const [entries, setEntries] = useState<readonly OnChainWhitelistItem[]>([]);
  const [loadingEntries, setLoadingEntries] = useState(false);
  const [rpcQueryError, setRpcQueryError] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastSig, setLastSig] = useState<string | null>(null);
  const [statusLabel, setStatusLabel] = useState<string | null>(null);
  const busyLockRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(true);
  const activeVaultPolicyRef = useRef<string | null>(
    vaultPreview?.vaultPolicy ?? null,
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    activeVaultPolicyRef.current = vaultPreview?.vaultPolicy ?? null;
  }, [vaultPreview?.vaultPolicy]);

  const loadEntries = useCallback(
    async (
      forceRefresh = false,
    ): Promise<{ readonly rawPdas: Set<string>; readonly entries: readonly OnChainWhitelistItem[] } | null> => {
      if (
        !vaultPreview ||
        (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)) ||
        typeof connection.getProgramAccounts !== "function"
      ) {
        const preserved = vaultPreview
          ? mergeAndSortWhitelistEntries([], getActiveOptimisticAdds(vaultPreview.vaultPolicy))
          : [];
        setEntries((prev) =>
          prev.length === 0 && preserved.length === 0 ? prev : preserved,
        );
        setLoadingEntries(false);
        setRpcQueryError(false);
        return null;
      }

      const cacheEnabled = isWhitelistCacheEnabled();
      if (cacheEnabled && !forceRefresh) {
        const cached = whitelistCache.get(vaultPreview.vaultPolicy);
        if (cached && Date.now() - cached.cachedAtMs < WHITELIST_CACHE_TTL_MS) {
          const mergedCached = mergeAndSortWhitelistEntries(
            cached.entries,
            getActiveOptimisticAdds(vaultPreview.vaultPolicy),
          );
          setEntries(mergedCached);
          setLoadingEntries(false);
          setRpcQueryError(false);
          return {
            rawPdas: new Set(cached.entries.map((entry) => entry.pda)),
            entries: mergedCached,
          };
        }
      }

      setLoadingEntries(true);
      setRpcQueryError(false);
      try {
        const accounts = await connection.getProgramAccounts(
          PUBLIC_APP_CONFIG.aegisProgramId,
          {
            commitment: "confirmed",
            filters: [
              {
                memcmp: {
                  offset: 0,
                  bytes: bs58.encode(WHITELIST_ENTRY_DISCRIMINATOR),
                },
              },
              {
                memcmp: {
                  offset: 8,
                  bytes: vaultPreview.vaultPolicy,
                },
              },
            ],
          },
        );
        const parsed: OnChainWhitelistItem[] = [];
        const rawPdas = new Set<string>();
        for (const acc of accounts) {
          try {
            const pda = acc.pubkey.toBase58();
            rawPdas.add(pda);
            removeOptimisticAdd(vaultPreview.vaultPolicy, pda);
            parsed.push({
              pda,
              decoded: decodeWhitelistEntryAccount(acc.account.data),
            });
          } catch {
            // Ignore malformed accounts
          }
        }
        const merged = mergeAndSortWhitelistEntries(
          parsed,
          getActiveOptimisticAdds(vaultPreview.vaultPolicy),
        );
        if (cacheEnabled) {
          if (whitelistCache.size >= MAX_WHITELIST_CACHE_ENTRIES) {
            const oldestKey = whitelistCache.keys().next().value;
            if (oldestKey !== undefined) {
              whitelistCache.delete(oldestKey);
            }
          }
          whitelistCache.set(vaultPreview.vaultPolicy, {
            entries: merged,
            cachedAtMs: Date.now(),
          });
        }
        setEntries(merged);
        return { rawPdas, entries: merged };
      } catch {
        setRpcQueryError(true);
        return null;
      } finally {
        setLoadingEntries(false);
      }
    },
    [connection, vaultPreview],
  );

  useEffect(() => {
    void loadEntries(false);
  }, [loadEntries]);

  if (!vaultPreview) {
    return null;
  }

  const handleAdd = async () => {
    if (!ownerPublicKey || !canSignAnchorTransactions || busyLockRef.current) {
      return;
    }
    setError(null);
    setLastSig(null);
    let recipientPk: PublicKey;
    try {
      recipientPk = new PublicKey(recipientInput.trim());
      if (recipientPk.equals(PublicKey.default)) {
        setError(copy.invalidKey);
        return;
      }
      const canonical = recipientPk.toBase58();
      if (
        canonical === vaultPreview.vaultPolicy ||
        canonical === vaultPreview.vaultAuthority
      ) {
        setError(m.policy.validation.allowlistSelfVaultAddress);
        return;
      }
    } catch {
      setError(copy.invalidKey);
      return;
    }

    const trimmedCap = capInput.trim();
    let parsedCapRaw: bigint | null = null;
    if (trimmedCap.length > 0) {
      parsedCapRaw = parseTokenUnits(trimmedCap, 6);
      if (parsedCapRaw === null || parsedCapRaw < 0n) {
        setError(copy.invalidCap);
        return;
      }
    }

    busyLockRef.current = true;
    setBusyKey("add");
    try {
      if (solBalanceLamports === null || solBalanceLamports < 5_000_000n) {
        await requestBootstrapSol({ ownerAddress: ownerPublicKey.toBase58() });
        await refreshSolBalance();
      }
      const vaultPolicyPk = new PublicKey(vaultPreview.vaultPolicy);
      const [entryPda, entryBump] = deriveWhitelistEntryPdaBrowser(
        vaultPolicyPk,
        recipientPk,
        PUBLIC_APP_CONFIG.aegisProgramId,
      );
      const ix =
        parsedCapRaw !== null
          ? buildUpsertWhitelistCapInstruction({
              owner: ownerPublicKey,
              vaultPolicy: vaultPolicyPk,
              whitelistEntry: entryPda,
              recipient: recipientPk,
              maxPerTx: parsedCapRaw,
              programId: PUBLIC_APP_CONFIG.aegisProgramId,
            })
          : buildAddWhitelistEntryInstruction({
              owner: ownerPublicKey,
              vaultPolicy: vaultPolicyPk,
              whitelistEntry: entryPda,
              recipient: recipientPk,
              programId: PUBLIC_APP_CONFIG.aegisProgramId,
            });
      const sig = await signAndConfirmOwnerTransaction({
        connection,
        ownerPublicKey,
        tx: new Transaction().add(ix),
        signOwnerTransaction,
      });
      const entryPdaStr = entryPda.toBase58();
      const optimisticItem: OnChainWhitelistItem = {
        pda: entryPdaStr,
        decoded: {
          vaultPolicy: vaultPolicyPk,
          recipient: recipientPk,
          bump: entryBump,
          addedAt: BigInt(Math.floor(Date.now() / 1000)),
          maxPerTx: parsedCapRaw ?? 0n,
        },
      };

      setRecipientInput("");
      setCapInput("");
      setLastSig(sig);
      setStatusLabel(
        parsedCapRaw !== null ? copy.capUpdatedStatus : copy.addedStatus,
      );
      recordOptimisticAdd(vaultPreview.vaultPolicy, optimisticItem);
      setEntries((prev) => mergeAndSortWhitelistEntries(prev, [optimisticItem]));
      whitelistCache.delete(vaultPreview.vaultPolicy);

      await runWithRpcCacheBypass(async () => {
        let result = await loadEntries(true);
        if (!result?.rawPdas.has(entryPdaStr)) {
          for (const delayMs of POST_ADD_RETRY_DELAYS_MS) {
            await sleepWithAbort(delayMs);
            if (
              !mountedRef.current ||
              activeVaultPolicyRef.current !== vaultPreview.vaultPolicy
            ) {
              return;
            }
            whitelistCache.delete(vaultPreview.vaultPolicy);
            result = await loadEntries(true);
            if (result?.rawPdas.has(entryPdaStr)) {
              break;
            }
          }
        }
        await Promise.all([
          refreshSolBalance(),
          parsedCapRaw !== null && vaultControl
            ? vaultControl.refreshVaultState({ bypassCache: true })
            : Promise.resolve(),
        ]);
      });
    } catch (err: unknown) {
      setError(formatBlockchainError(err, locale));
    } finally {
      busyLockRef.current = false;
      setBusyKey(null);
    }
  };

  const handleRemove = async (item: OnChainWhitelistItem) => {
    if (!ownerPublicKey || !canSignAnchorTransactions || busyLockRef.current) {
      return;
    }
    busyLockRef.current = true;
    setError(null);
    setLastSig(null);
    setBusyKey(item.pda);
    try {
      const ix = buildRemoveWhitelistEntryInstruction({
        owner: ownerPublicKey,
        vaultPolicy: new PublicKey(vaultPreview.vaultPolicy),
        whitelistEntry: new PublicKey(item.pda),
        programId: PUBLIC_APP_CONFIG.aegisProgramId,
      });
      const sig = await signAndConfirmOwnerTransaction({
        connection,
        ownerPublicKey,
        tx: new Transaction().add(ix),
        signOwnerTransaction,
      });
      setLastSig(sig);
      setStatusLabel(copy.removedStatus);
      removeOptimisticAdd(vaultPreview.vaultPolicy, item.pda);
      setEntries((prev) => prev.filter((entry) => entry.pda !== item.pda));
      whitelistCache.delete(vaultPreview.vaultPolicy);
      await runWithRpcCacheBypass(async () => {
        await Promise.all([
          loadEntries(true),
          vaultControl ? vaultControl.refreshVaultState() : Promise.resolve(),
        ]);
      });
    } catch (err: unknown) {
      setError(formatBlockchainError(err, locale));
    } finally {
      busyLockRef.current = false;
      setBusyKey(null);
    }
  };

  return (
    <div className="mt-8 border-t border-white/[0.06] pt-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-[13px] font-medium text-zinc-200">{copy.title}</h2>
          <p className="text-[12px] text-zinc-500">{copy.meta}</p>
        </div>

        {canSignAnchorTransactions ? (
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:flex-nowrap">
            <input
              type="text"
              value={recipientInput}
              onChange={(e) => setRecipientInput(e.target.value)}
              placeholder={copy.placeholder}
              spellCheck={false}
              className="h-8 w-full rounded-md border border-white/[0.08] bg-white/[0.03] px-3 font-mono text-[12px] text-zinc-100 placeholder:text-zinc-600 focus:border-white/30 focus:outline-none sm:w-52"
            />
            <input
              type="text"
              inputMode="decimal"
              value={capInput}
              onChange={(e) => setCapInput(e.target.value)}
              placeholder={copy.capPlaceholder}
              spellCheck={false}
              className="h-8 w-36 rounded-md border border-white/[0.08] bg-white/[0.03] px-2.5 font-mono text-[12px] text-zinc-100 placeholder:text-zinc-600 focus:border-white/30 focus:outline-none"
            />
            <Button
              variant="secondary"
              size="sm"
              loading={busyKey === "add"}
              disabled={busyKey !== null || recipientInput.trim().length === 0}
              onClick={() => {
                void handleAdd();
              }}
            >
              {busyKey === "add" ? copy.addingBtn : copy.addBtn}
            </Button>
          </div>
        ) : null}
      </div>

      <TxFeedbackBanner
        className="mt-3"
        error={error}
        statusMessage={lastSig ? statusLabel : null}
        signature={lastSig}
      />

      {rpcQueryError && entries.length > 0 ? (
        <div
          role="status"
          className="mt-3 border-t border-white/[0.06] pt-3 font-mono text-[12px] text-zinc-500"
        >
          {copy.rpcErrorState}
        </div>
      ) : null}

      {entries.length > 0 ? (
        <div className="mt-3 divide-y divide-white/[0.06] border-y border-white/[0.06]">
          {entries.map((entry) => (
            <div
              key={entry.pda}
              className="flex items-center justify-between gap-3 py-2.5"
            >
              <div className="min-w-0">
                <div className="truncate font-mono text-[12px] text-zinc-200">
                  {entry.decoded.recipient.toBase58()}
                </div>
                <div className="font-mono text-[11px] text-zinc-500">
                  PDA {shortenAddress(entry.pda, 6)} ·{" "}
                  <span
                    className={
                      entry.decoded.maxPerTx > 0n
                        ? "text-emerald-400"
                        : "text-zinc-500"
                    }
                  >
                    {entry.decoded.maxPerTx > 0n
                      ? copy.capBadge(
                          formatTokenUnits(entry.decoded.maxPerTx, 6, 2),
                        )
                      : copy.capGlobalFallback}
                  </span>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <a
                  href={explorerAddressUrl(
                    entry.pda,
                    PUBLIC_APP_CONFIG.solanaCluster,
                  )}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={copy.viewPdaAria}
                  className="inline-flex h-7 w-7 items-center justify-center rounded text-zinc-500 hover:text-zinc-200"
                >
                  <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                </a>

                {canSignAnchorTransactions ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    loading={busyKey === entry.pda}
                    disabled={busyKey !== null}
                    onClick={() => {
                      void handleRemove(entry);
                    }}
                  >
                    {busyKey === entry.pda ? copy.removingBtn : copy.reclaimBtn}
                  </Button>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="mt-3 border-y border-white/[0.06] py-3 font-mono text-[12px] text-zinc-500">
          {rpcQueryError
            ? copy.rpcErrorState
            : loadingEntries
              ? copy.loadingState
              : copy.emptyState}
        </div>
      )}
    </div>
  );
}
