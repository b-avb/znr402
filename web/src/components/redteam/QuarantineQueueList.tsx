"use client";

import { ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { CopyButton } from "@/components/ui/CopyButton";
import { PUBLIC_APP_CONFIG } from "@/config/env";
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
  readonly onResolve: (
    item: OnChainQuarantineItem,
    approve: boolean,
    freezeAgentOnReject: boolean,
  ) => void;
  readonly onClose: (item: OnChainQuarantineItem) => void;
}

export function QuarantineQueueList({
  items,
  canSignOwner,
  busy,
  onResolve,
  onClose,
}: QuarantineQueueListProps) {
  if (items.length === 0) {
    return null;
  }

  return (
    <div className="mt-8 border-t border-white/[0.06] pt-5">
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="text-[13px] font-medium text-zinc-200">
          On-Chain Quarantine Queue
        </h2>
        <span className="text-[12px] text-zinc-500">
          Isolated owner signature required
        </span>
      </div>

      <div className="mt-2 divide-y divide-white/[0.06] border-b border-white/[0.06]">
        {items.map((item) => {
          const { decoded } = item;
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
                    #{decoded.requestId.toString()} · {amountText}
                  </span>
                  <span className="text-zinc-500">to</span>
                  <code
                    title={recipientBase58}
                    className="font-mono text-[12px] text-zinc-300"
                  >
                    {shortenAddress(recipientBase58, 4)}
                  </code>
                  <CopyButton
                    value={item.pda}
                    ariaLabel={`Copy Quarantine #${decoded.requestId.toString()} PDA`}
                  />
                  <a
                    href={explorerAddressUrl(
                      item.pda,
                      PUBLIC_APP_CONFIG.solanaCluster,
                    )}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`View Quarantine #${decoded.requestId.toString()} PDA on Solana Explorer`}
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
                        disabled={busy}
                        onClick={() => onResolve(item, false, true)}
                      >
                        Reject &amp; Freeze
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busy}
                        onClick={() => onResolve(item, false, false)}
                      >
                        Reject
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => onResolve(item, true, false)}
                      >
                        Approve Override
                      </Button>
                    </>
                  ) : (
                    <span className="text-[12px] text-zinc-500">
                      Pending owner key
                    </span>
                  )
                ) : (
                  <>
                    <span className="font-mono text-[12px] text-zinc-400">
                      {decoded.status}
                    </span>
                    {canSignOwner ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => onClose(item)}
                      >
                        Reclaim Rent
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
