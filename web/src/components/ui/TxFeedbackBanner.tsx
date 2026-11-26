"use client";

import { ArrowUpRight } from "lucide-react";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import { explorerTxUrl, shortenAddress } from "@/lib/format";

export interface TxFeedbackBannerProps {
  readonly error?: string | null;
  readonly pendingMessage?: string | null;
  readonly statusMessage?: string | null;
  readonly signature?: string | null;
  readonly className?: string;
}

export function TxFeedbackBanner({
  error,
  pendingMessage,
  statusMessage,
  signature,
  className = "mt-5",
}: TxFeedbackBannerProps) {
  if (error) {
    return (
      <div
        role="alert"
        className={`${className} border-t border-white/[0.06] pt-3 text-[12px] text-rose-400`}
      >
        {error}
      </div>
    );
  }

  if (pendingMessage) {
    return (
      <div
        role="status"
        className={`${className} border-t border-white/[0.06] pt-3 text-[12px] text-zinc-400`}
      >
        {pendingMessage}
      </div>
    );
  }

  if (statusMessage) {
    return (
      <div
        role="status"
        className={`${className} flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3 text-[12px] text-zinc-400`}
      >
        <span>{statusMessage}</span>
        {signature ? (
          <a
            href={explorerTxUrl(signature, PUBLIC_APP_CONFIG.solanaCluster)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-mono text-zinc-300 hover:text-white"
          >
            <span>{shortenAddress(signature, 6)}</span>
            <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
          </a>
        ) : null}
      </div>
    );
  }

  return null;
}
