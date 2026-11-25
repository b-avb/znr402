"use client";

import { ArrowUpRight, Check, Copy } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { PUBLIC_APP_CONFIG } from "@/config/env";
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
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
      timerRef.current = setTimeout(() => {
        setCopied(false);
      }, 1500);
    } catch {
      // Clipboard API unavailable in restricted contexts.
    }
  }, [address]);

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

        <button
          type="button"
          onClick={() => {
            void handleCopy();
          }}
          aria-label={copied ? "Copied" : `Copy ${label} address`}
          title={copied ? "Copied" : `Copy ${label} address`}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/40"
        >
          {copied ? (
            <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
          ) : (
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>

        <a
          href={explorerAddressUrl(address, PUBLIC_APP_CONFIG.solanaCluster)}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`View ${label} on Solana Explorer`}
          title="View on Solana Explorer"
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/40"
        >
          <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
        </a>
      </div>
    </div>
  );
}
