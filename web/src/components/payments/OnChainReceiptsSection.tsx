"use client";

import { useConnection } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { ArrowUpRight } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import { useI18n } from "@/i18n";
import {
  explorerAddressUrl,
  formatTokenUnits,
  shortenAddress,
} from "@/lib/format";
import {
  type DecodedPaymentReceipt,
  PAYMENT_RECEIPT_DISCRIMINATOR,
  decodePaymentReceiptAccount,
} from "@/lib/vault-codec";

interface OnChainReceiptItem {
  readonly pda: string;
  readonly decoded: DecodedPaymentReceipt;
}

const RECEIPTS_CACHE_TTL_MS = 10_000;
const MAX_RECEIPTS_CACHE_ENTRIES = 32;

interface CachedReceiptsEntry {
  readonly items: readonly OnChainReceiptItem[];
  readonly cachedAtMs: number;
  readonly lastTrigger: string | null;
}

const receiptsCache = new Map<string, CachedReceiptsEntry>();
let receiptsCacheOverrideForTests: boolean | null = null;

function isReceiptsCacheEnabled(): boolean {
  if (receiptsCacheOverrideForTests !== null) {
    return receiptsCacheOverrideForTests;
  }
  return process.env.NODE_ENV !== "test";
}

export function setReceiptsCacheEnabledForTests(enabled: boolean | null): void {
  receiptsCacheOverrideForTests = enabled;
}

export function resetReceiptsCacheForTests(): void {
  receiptsCache.clear();
}

export function OnChainReceiptsSection({
  vaultPolicy,
  totalSettled,
  refreshTrigger,
  canReclaimRent = false,
  onReclaimReceipt,
}: {
  readonly vaultPolicy: string | null;
  readonly totalSettled?: bigint | null;
  readonly refreshTrigger?: string | null;
  readonly canReclaimRent?: boolean;
  readonly onReclaimReceipt?: (receiptPda: PublicKey) => Promise<string | null>;
}) {
  const { connection } = useConnection();
  const { m } = useI18n();
  const copy = m.payments.receipts;
  const [receipts, setReceipts] = useState<readonly OnChainReceiptItem[]>([]);
  const [closingPda, setClosingPda] = useState<string | null>(null);

  useEffect(() => {
    if (
      !vaultPolicy ||
      totalSettled === null ||
      totalSettled === undefined ||
      totalSettled === 0n ||
      (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)) ||
      typeof connection.getProgramAccounts !== "function"
    ) {
      setReceipts((prev) => (prev.length === 0 ? prev : []));
      return;
    }

    const cacheKey = `${vaultPolicy}:${totalSettled.toString()}`;
    const cacheEnabled = isReceiptsCacheEnabled();
    if (cacheEnabled) {
      const cached = receiptsCache.get(cacheKey);
      const isTriggerFresh =
        !refreshTrigger ||
        (cached !== undefined && refreshTrigger === cached.lastTrigger);
      if (
        cached &&
        Date.now() - cached.cachedAtMs < RECEIPTS_CACHE_TTL_MS &&
        isTriggerFresh
      ) {
        setReceipts(cached.items);
        return;
      }
    }

    let cancelled = false;
    const timer = setTimeout(() => {
      if (cancelled) {
        return;
      }
      connection
        .getProgramAccounts(PUBLIC_APP_CONFIG.aegisProgramId, {
          commitment: "confirmed",
          filters: [
            {
              memcmp: {
                offset: 0,
                bytes: bs58.encode(PAYMENT_RECEIPT_DISCRIMINATOR),
              },
            },
            {
              memcmp: {
                offset: 8,
                bytes: vaultPolicy,
              },
            },
          ],
        })
        .then((accounts) => {
          if (cancelled) {
            return;
          }
          const items: OnChainReceiptItem[] = [];
          for (const acc of accounts) {
            try {
              items.push({
                pda: acc.pubkey.toBase58(),
                decoded: decodePaymentReceiptAccount(acc.account.data),
              });
            } catch {
              // Skip malformed accounts
            }
          }
          items.sort((a, b) => Number(b.decoded.paidAt - a.decoded.paidAt));
          const topItems = items.slice(0, 5);
          if (cacheEnabled) {
            if (receiptsCache.size >= MAX_RECEIPTS_CACHE_ENTRIES) {
              const oldestKey = receiptsCache.keys().next().value;
              if (oldestKey !== undefined) {
                receiptsCache.delete(oldestKey);
              }
            }
            receiptsCache.set(cacheKey, {
              items: topItems,
              cachedAtMs: Date.now(),
              lastTrigger: refreshTrigger ?? null,
            });
          }
          setReceipts(topItems);
        })
        .catch(() => {
          // Non-fatal on rate-limited public RPCs
        });
    }, 150);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [connection, vaultPolicy, totalSettled, refreshTrigger]);

  const handleReclaim = async (pda: string) => {
    if (!onReclaimReceipt || closingPda !== null) {
      return;
    }
    setClosingPda(pda);
    try {
      const sig = await onReclaimReceipt(new PublicKey(pda));
      if (sig) {
        setReceipts((prev) => prev.filter((item) => item.pda !== pda));
        if (vaultPolicy && totalSettled !== null && totalSettled !== undefined) {
          receiptsCache.delete(`${vaultPolicy}:${totalSettled.toString()}`);
        }
      }
    } finally {
      setClosingPda(null);
    }
  };

  if (receipts.length === 0) {
    return null;
  }

  return (
    <div className="mt-8 border-t border-white/[0.06] pt-5">
      <div>
        <h2 className="text-[13px] font-medium text-zinc-200">{copy.title}</h2>
        <p className="text-[12px] text-zinc-500">{copy.meta}</p>
      </div>

      <div className="mt-2 divide-y divide-white/[0.06] border-b border-white/[0.06]">
        {receipts.map((item) => {
          const tsSec = Number(item.decoded.paidAt);
          const timeIso =
            tsSec > 0
              ? `${new Date(tsSec * 1000).toISOString().slice(11, 19)} UTC`
              : copy.confirmedLabel;
          return (
            <div
              key={item.pda}
              className="flex items-center justify-between gap-3 py-3"
            >
              <div className="min-w-0">
                <div className="truncate font-mono text-[12px] text-zinc-200">
                  {formatTokenUnits(item.decoded.amount, 6, 2)} dUSDC ·{" "}
                  {item.decoded.resourceUri || "/api/x402/alpha-feed"}
                </div>
                <div className="font-mono text-[11px] text-zinc-500">
                  {timeIso} · {copy.receiptLabel} {shortenAddress(item.pda, 5)}{" "}
                  · {copy.merchantLabel}{" "}
                  {shortenAddress(item.decoded.recipient.toBase58(), 4)}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {canReclaimRent && onReclaimReceipt ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    loading={closingPda === item.pda}
                    disabled={closingPda !== null}
                    onClick={() => {
                      void handleReclaim(item.pda);
                    }}
                  >
                    {closingPda === item.pda
                      ? copy.reclaimingRent
                      : copy.reclaimRentBtn}
                  </Button>
                ) : null}

                <a
                  href={explorerAddressUrl(
                    item.pda,
                    PUBLIC_APP_CONFIG.solanaCluster,
                  )}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={copy.viewAria}
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-zinc-500 hover:text-zinc-200"
                >
                  <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
