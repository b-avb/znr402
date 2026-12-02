"use client";

import { ArrowUpRight, Mic } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { CopyButton } from "@/components/ui/CopyButton";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import { useI18n } from "@/i18n";
import {
  explorerAddressUrl,
  formatTokenUnits,
  shortenAddress,
} from "@/lib/format";
import type { OnChainQuarantineItem } from "@/lib/redteam-client";

export interface QuarantineQueueListProps {
  readonly items: readonly OnChainQuarantineItem[];
  readonly canSignOwner: boolean;
  readonly busy: boolean;
  readonly voiceListening?: boolean;
  readonly isFrozen?: boolean;
  readonly onResolve: (
    item: OnChainQuarantineItem,
    approve: boolean,
    freezeAgentOnReject: boolean,
  ) => void;
  readonly onAtomicOverride?: (item: OnChainQuarantineItem) => void;
  readonly onVoiceKillSwitch?: (item: OnChainQuarantineItem) => void;
  readonly onClose: (item: OnChainQuarantineItem) => void;
}

export function QuarantineQueueList({
  items,
  canSignOwner,
  busy,
  voiceListening = false,
  isFrozen = false,
  onResolve,
  onAtomicOverride,
  onVoiceKillSwitch,
  onClose,
}: QuarantineQueueListProps) {
  const { m } = useI18n();
  const q = m.redteam.queue;

  if (items.length === 0) {
    return null;
  }

  return (
    <div className="mt-8 border-t border-white/[0.06] pt-5">
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="text-[13px] font-medium text-zinc-200">{q.title}</h2>
        <span className="text-[12px] text-zinc-500">{q.subtitle}</span>
      </div>

      <div className="mt-2 divide-y divide-white/[0.06] border-b border-white/[0.06]">
        {items.map((item) => {
          const { decoded } = item;
          const reqId = decoded.requestId.toString();
          const amountText = `${formatTokenUnits(decoded.amount, 6, 2)} dUSDC`;
          const recipientBase58 = decoded.proposedRecipient.toBase58();
          const statusDot =
            decoded.status === "Pending"
              ? "bg-amber-400"
              : decoded.status === "Approved"
                ? "bg-emerald-400"
                : "bg-rose-400";

          return (
            <div
              key={item.pda}
              className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-[13px]">
                  <span
                    className={["h-1.5 w-1.5 rounded-full", statusDot].join(" ")}
                    aria-hidden="true"
                  />
                  <span className="font-mono font-medium text-zinc-100">
                    #{reqId} · {amountText}
                  </span>
                  <span className="text-zinc-500">{q.to}</span>
                  <code
                    title={recipientBase58}
                    className="font-mono text-[12px] text-zinc-300"
                  >
                    {shortenAddress(recipientBase58, 4)}
                  </code>
                  <CopyButton
                    value={item.pda}
                    ariaLabel={q.copyPdaAria(reqId)}
                  />
                  <a
                    href={explorerAddressUrl(
                      item.pda,
                      PUBLIC_APP_CONFIG.solanaCluster,
                    )}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={q.viewPdaAria(reqId)}
                    className="inline-flex h-6 w-6 items-center justify-center rounded text-zinc-500 hover:text-zinc-200"
                  >
                    <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </a>
                </div>

                <div className="text-[12px] text-zinc-500">{decoded.reason}</div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {decoded.status === "Pending" ? (
                  canSignOwner ? (
                    <>
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={busy || voiceListening}
                        onClick={() => onResolve(item, false, true)}
                      >
                        {q.rejectAndFreeze}
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busy || voiceListening}
                        onClick={() => onResolve(item, false, false)}
                      >
                        {q.reject}
                      </Button>
                      {onVoiceKillSwitch && !isFrozen ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          loading={voiceListening}
                          disabled={busy || voiceListening}
                          leftIcon={<Mic className="h-3.5 w-3.5" />}
                          onClick={() => onVoiceKillSwitch(item)}
                        >
                          {voiceListening
                            ? m.redteam.voiceListening
                            : q.voiceKillSwitch}
                        </Button>
                      ) : null}
                      {onAtomicOverride ? (
                        <Button
                          variant={isFrozen ? "secondary" : "ghost"}
                          size="sm"
                          disabled={busy || voiceListening}
                          onClick={() => onAtomicOverride(item)}
                        >
                          {q.atomicZeroSlotOverride}
                        </Button>
                      ) : null}
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy || voiceListening || isFrozen}
                        onClick={() => onResolve(item, true, false)}
                      >
                        {q.approveOverride}
                      </Button>
                    </>
                  ) : (
                    <span className="text-[12px] text-zinc-500">
                      {q.pendingOwnerKey}
                    </span>
                  )
                ) : (
                  <>
                    <span className="font-mono text-[12px] text-zinc-400">
                      {q.status[decoded.status]}
                    </span>
                    {canSignOwner ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => onClose(item)}
                      >
                        {q.reclaimRent}
                      </Button>
                    ) : null}
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
