"use client";

import { Check, Copy } from "lucide-react";
import { useCopyFeedback } from "@/hooks/useCopyFeedback";
import { useI18n } from "@/i18n";

export interface CopyButtonProps {
  readonly value: string;
  readonly ariaLabel: string;
  readonly label?: string;
}

export function CopyButton({ value, ariaLabel, label }: CopyButtonProps) {
  const { copied, copyText } = useCopyFeedback();
  const { m } = useI18n();
  const effectiveAriaLabel = copied ? m.common.copied : ariaLabel;

  if (label !== undefined) {
    return (
      <button
        type="button"
        onClick={() => {
          void copyText(value);
        }}
        aria-label={effectiveAriaLabel}
        className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/40"
      >
        {copied ? (
          <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
        ) : (
          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
        )}
        <span>{copied ? m.common.copied : label}</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={() => {
        void copyText(value);
      }}
      aria-label={effectiveAriaLabel}
      title={effectiveAriaLabel}
      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/40"
    >
      {copied ? (
        <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
      ) : (
        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
      )}
    </button>
  );
}
