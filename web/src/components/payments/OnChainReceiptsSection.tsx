"use client";

import { Connection } from "@solana/web3.js";
import bs58 from "bs58";
import { ArrowUpRight } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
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

const COPY_BY_LOCALE = {
  en: {
    title: "On-Chain PaymentReceipt Ledger",
    meta: "Immutable HTTP 402 proofs queried directly from Solana Devnet",
    viewAria: "View PaymentReceipt PDA on Solana Explorer",
    confirmedLabel: "Confirmed",
    receiptLabel: "Receipt",
    merchantLabel: "Merchant",
  },
  es: {
    title: "Libro On-Chain de PaymentReceipt PDAs",
    meta: "Pruebas HTTP 402 inmutables leídas directo desde Solana Devnet",
    viewAria: "Ver PaymentReceipt PDA en Solana Explorer",
    confirmedLabel: "Confirmado",
    receiptLabel: "Recibo",
    merchantLabel: "Comercio",
  },
  pt: {
    title: "Registro On-Chain de PaymentReceipt PDAs",
    meta: "Provas HTTP 402 imutáveis lidas diretamente da Solana Devnet",
    viewAria: "Ver PaymentReceipt PDA no Solana Explorer",
    confirmedLabel: "Confirmado",
    receiptLabel: "Recibo",
    merchantLabel: "Recebedor",
  },
} as const;

export function OnChainReceiptsSection({
  vaultPolicy,
  refreshTrigger,
}: {
  readonly vaultPolicy: string | null;
  readonly refreshTrigger?: string | null;
}) {
  const connection = useMemo(
    () => new Connection(PUBLIC_APP_CONFIG.solanaRpcUrl, "confirmed"),
    [],
  );
  const { locale } = useI18n();
  const copy = COPY_BY_LOCALE[locale];
  const [receipts, setReceipts] = useState<readonly OnChainReceiptItem[]>([]);

  useEffect(() => {
    if (
      !vaultPolicy ||
      (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent))
    ) {
      setReceipts([]);
      return;
    }

    let cancelled = false;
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
        setReceipts(items.slice(0, 5));
      })
      .catch(() => {
        // Non-fatal on rate-limited public RPCs
      });

    return () => {
      cancelled = true;
    };
  }, [connection, vaultPolicy, refreshTrigger]);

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
          );
        })}
      </div>
    </div>
  );
}
