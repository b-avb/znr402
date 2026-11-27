"use client";

import { ArrowUpRight } from "lucide-react";
import { AddressRow } from "@/components/ui/AddressRow";
import { CopyButton } from "@/components/ui/CopyButton";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import { useI18n } from "@/i18n";
import { explorerTxUrl, shortenAddress } from "@/lib/format";
import type { X402SettlementTrace } from "@/lib/x402-client";

export interface SettlementTraceListProps {
  readonly trace: X402SettlementTrace;
}

export function SettlementTraceList({ trace }: SettlementTraceListProps) {
  const { m } = useI18n();
  const t = m.payments.trace;

  return (
    <div className="divide-y divide-white/[0.06] border-b border-white/[0.06]">
      <div className="flex flex-col gap-1.5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
        <div>
          <div className="text-[13px] font-medium text-zinc-200">
            {t.handshakeTitle}
          </div>
          <div className="text-[12px] text-zinc-500">{t.handshakeMeta}</div>
        </div>
        <div className="font-mono text-[12px] text-emerald-400">
          {t.handshakeStatus(trace.latencyMs)}
        </div>
      </div>

      <div className="flex flex-col gap-1.5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
        <div>
          <div className="text-[13px] font-medium text-zinc-200">
            {t.settlementTxTitle}
          </div>
          <div className="text-[12px] text-zinc-500">{t.settlementTxMeta}</div>
        </div>
        <div className="flex items-center gap-2">
          <code
            title={trace.signature}
            className="font-mono text-[12px] text-zinc-300"
          >
            {shortenAddress(trace.signature, 6)}
          </code>
          <CopyButton
            value={trace.signature}
            label={m.common.copy}
            ariaLabel={t.copyTxAria}
          />
          <a
            href={explorerTxUrl(
              trace.signature,
              PUBLIC_APP_CONFIG.solanaCluster,
            )}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t.viewTxExplorerAria}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/40"
          >
            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        </div>
      </div>

      <AddressRow
        label={t.receiptPdaLabel}
        meta={t.receiptPdaMeta}
        address={trace.receiptPda}
        showFullOnDesktop
      />

      <div className="flex flex-col gap-1.5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
        <div>
          <div className="text-[13px] font-medium text-zinc-200">
            {t.invoiceHashTitle}
          </div>
          <div className="text-[12px] text-zinc-500">{t.invoiceHashMeta}</div>
        </div>
        <div className="flex items-center gap-2">
          <code
            title={trace.invoiceHash}
            className="font-mono text-[12px] text-zinc-300"
          >
            <span className="hidden lg:inline">{trace.invoiceHash}</span>
            <span className="lg:hidden">
              {shortenAddress(trace.invoiceHash, 8)}
            </span>
          </code>
          <CopyButton
            value={trace.invoiceHash}
            label={m.common.copy}
            ariaLabel={t.copyInvoiceHashAria}
          />
        </div>
      </div>

      <div className="py-4">
        <div className="text-[13px] font-medium text-zinc-200">
          {t.unlockedFeedTitle}
        </div>
        <div className="text-[12px] text-zinc-500">{t.unlockedFeedMeta}</div>
        <pre className="mt-2.5 whitespace-pre-wrap break-words bg-[#08080A] px-3.5 py-3 font-mono text-[12px] leading-relaxed text-zinc-300">
          <code>{JSON.stringify(trace.payload, null, 2)}</code>
        </pre>
      </div>
    </div>
  );
}
