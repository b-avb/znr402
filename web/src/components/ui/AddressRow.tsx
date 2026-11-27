"use client";

import { ArrowUpRight } from "lucide-react";
import { CopyButton } from "@/components/ui/CopyButton";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import { useI18n } from "@/i18n";
import { explorerAddressUrl, shortenAddress } from "@/lib/format";

export interface AddressRowProps {
  readonly label: string;
  readonly meta?: string;
  readonly address: string;
  readonly showFullOnDesktop?: boolean;
}

export function AddressRow({
  label,
  meta,
  address,
  showFullOnDesktop = false,
}: AddressRowProps) {
  const { m } = useI18n();

  return (
    <div className="flex flex-col gap-1.5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <div className="min-w-0">
        <div className="text-[13px] font-medium text-zinc-200">{label}</div>
        {meta ? (
          <div className="text-[12px] text-zinc-500">{meta}</div>
        ) : null}
      </div>

      <div className="flex items-center gap-2">
        <code
          title={address}
          className="font-mono text-[12px] text-zinc-300"
        >
          {showFullOnDesktop ? (
            <>
              <span className="hidden lg:inline">{address}</span>
              <span className="lg:hidden">{shortenAddress(address, 6)}</span>
            </>
          ) : (
            shortenAddress(address, 6)
          )}
        </code>

        <CopyButton value={address} ariaLabel={m.common.copyAddressAria(label)} />

        <a
          href={explorerAddressUrl(address, PUBLIC_APP_CONFIG.solanaCluster)}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={m.common.viewAddressExplorerAria(label)}
          title={m.common.viewOnExplorerTitle}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/40"
        >
          <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
        </a>
      </div>
    </div>
  );
}
