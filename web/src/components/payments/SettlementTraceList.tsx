"use client";

import { ArrowUpRight } from "lucide-react";
import { AddressRow } from "@/components/ui/AddressRow";
import { CopyButton } from "@/components/ui/CopyButton";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import { explorerTxUrl, shortenAddress } from "@/lib/format";
import type { X402SettlementTrace } from "@/lib/x402-client";

export interface SettlementTraceListProps {
  readonly trace: X402SettlementTrace;
}

export function SettlementTraceList({ trace }: SettlementTraceListProps) {
  return (
    <div className="divide-y divide-white/[0.06] border-b border-white/[0.06]">
      <div className="flex flex-col gap-1.5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
        <div>
          <div className="text-[13px] font-medium text-zinc-200">
            HTTP 402 Handshake
          </div>
          <div className="text-[12px] text-zinc-500">
            Challenge to on-chain receipt to verified retry
          </div>
        </div>
        <div className="font-mono text-[12px] text-emerald-400">
          402 to 200 OK · {trace.latencyMs} ms
        </div>
      </div>

      <div className="flex flex-col gap-1.5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
        <div>
          <div className="text-[13px] font-medium text-zinc-200">
            Solana Settlement Tx
          </div>
          <div className="text-[12px] text-zinc-500">
            Confirmed execute_x402_payment on Solana Devnet
          </div>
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
            label="Copy"
            ariaLabel="Copy Solana transaction signature"
          />
          <a
            href={explorerTxUrl(
              trace.signature,
              PUBLIC_APP_CONFIG.solanaCluster,
            )}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="View Solana settlement transaction on Explorer"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/40"
          >
            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        </div>
      </div>

      <AddressRow
        label="PaymentReceipt PDA"
        meta="Immutable on-chain x402 proof"
        address={trace.receiptPda}
        showFullOnDesktop
      />

      <div className="flex flex-col gap-1.5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
        <div>
          <div className="text-[13px] font-medium text-zinc-200">
            Invoice Hash
          </div>
          <div className="text-[12px] text-zinc-500">
            Server-issued 32-byte cryptographic challenge
          </div>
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
            label="Copy"
            ariaLabel="Copy invoice hash"
          />
        </div>
      </div>

      <div className="py-4">
        <div className="text-[13px] font-medium text-zinc-200">
          Unlocked Intelligence Feed
        </div>
        <div className="text-[12px] text-zinc-500">
          Verified against PaymentReceipt PDA on Solana Devnet
        </div>
        <pre className="mt-2.5 whitespace-pre-wrap break-words bg-[#08080A] px-3.5 py-3 font-mono text-[12px] leading-relaxed text-zinc-300">
          <code>{JSON.stringify(trace.payload, null, 2)}</code>
        </pre>
      </div>
    </div>
  );
}
