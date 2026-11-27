"use client";

import { ArrowUpRight } from "lucide-react";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import { useI18n } from "@/i18n";
import { explorerTxUrl, shortenAddress } from "@/lib/format";
import type { SocIncidentRecord } from "@/lib/server/soc-store";

export interface SocIncidentListProps {
  readonly incidents: readonly SocIncidentRecord[];
  readonly storage: "supabase" | "memory";
}

export function SocIncidentList({ incidents, storage }: SocIncidentListProps) {
  const { m } = useI18n();
  const soc = m.redteam.soc;

  if (incidents.length === 0) {
    return null;
  }

  return (
    <div className="mt-8 border-t border-white/[0.06] pt-5">
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="text-[13px] font-medium text-zinc-200">{soc.title}</h2>
        <span className="font-mono text-[12px] text-zinc-500">
          {storage === "supabase" ? soc.supabaseStore : soc.serverAuditLog}
        </span>
      </div>

      <div className="mt-2 divide-y divide-white/[0.06] border-b border-white/[0.06]">
        {incidents.slice(0, 5).map((inc) => (
          <div
            key={inc.id}
            className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
          >
            <div className="min-w-0">
              <div className="truncate text-[13px] text-zinc-200">
                {inc.summary}
              </div>
              <div className="font-mono text-[11px] text-zinc-500">
                {new Date(inc.createdAt).toISOString().slice(11, 19)} UTC ·{" "}
                {shortenAddress(inc.proposedRecipient, 4)}
              </div>
            </div>

            <div className="flex items-center gap-2 font-mono text-[12px] text-zinc-400">
              <span>{inc.errorCode ?? inc.outcome}</span>
              {inc.txSignature ? (
                <a
                  href={explorerTxUrl(
                    inc.txSignature,
                    PUBLIC_APP_CONFIG.solanaCluster,
                  )}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={soc.viewTxAria}
                  className="inline-flex h-6 w-6 items-center justify-center rounded text-zinc-500 hover:text-zinc-200"
                >
                  <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
