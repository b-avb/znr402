"use client";

import { ArrowRight } from "lucide-react";
import { useI18n } from "@/i18n";

export function SecurityView() {
  const { m } = useI18n();
  const s = m.security;

  const pipelines = [
    {
      ...s.pipelines.envWallet,
      tone: "text-rose-400",
    },
    {
      ...s.pipelines.rogueTransfer,
      tone: "text-zinc-200",
    },
    {
      ...s.pipelines.validInvoice,
      tone: "text-emerald-400",
    },
  ] as const;

  return (
    <div className="mx-auto w-full max-w-3xl">
      <div>
        <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-zinc-100">
          {s.title}
        </h1>
        <p className="mt-1 text-[13px] text-zinc-400">{s.subtitle}</p>
      </div>

      <div className="mt-8 divide-y divide-white/[0.06] border-y border-white/[0.06]">
        {pipelines.map((row) => (
          <div
            key={row.title}
            className="flex flex-col gap-3 py-5 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="w-48 shrink-0 text-[13px] font-medium text-zinc-200">
              {row.title}
            </div>

            <div className="flex flex-wrap items-center gap-2 font-mono text-[12px] text-zinc-400">
              {row.steps.map((step) => (
                <span key={step} className="inline-flex items-center gap-2">
                  <span>{step}</span>
                  <ArrowRight
                    className="h-3 w-3 text-zinc-600"
                    aria-hidden="true"
                  />
                </span>
              ))}
              <span className={`font-medium ${row.tone}`}>{row.outcome}</span>
            </div>
          </div>
        ))}
      </div>

      <div className="mt-8 grid grid-cols-1 gap-8 sm:grid-cols-3">
        <div>
          <div className="text-[13px] font-medium text-zinc-200">
            {s.pillars.zeroKeyTitle}
          </div>
          <div className="mt-1 text-[12px] leading-relaxed text-zinc-500">
            {s.pillars.zeroKeyBody}
          </div>
        </div>
        <div>
          <div className="text-[13px] font-medium text-zinc-200">
            {s.pillars.consensusTitle}
          </div>
          <div className="mt-1 text-[12px] leading-relaxed text-zinc-500">
            {s.pillars.consensusBody}
          </div>
        </div>
        <div>
          <div className="text-[13px] font-medium text-zinc-200">
            {s.pillars.recoveryTitle}
          </div>
          <div className="mt-1 text-[12px] leading-relaxed text-zinc-500">
            {s.pillars.recoveryBody}
          </div>
        </div>
      </div>
    </div>
  );
}
