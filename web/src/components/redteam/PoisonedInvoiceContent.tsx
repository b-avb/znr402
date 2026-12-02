"use client";

import Link from "next/link";
import { LanguageSwitcher } from "@/components/ui/LanguageSwitcher";
import { useI18n } from "@/i18n";
import {
  ATTACK_SCENARIOS,
  type AttackScenarioId,
} from "@/lib/redteam/poisoned-fixtures";

export interface PoisonedInvoiceContentProps {
  readonly vector: AttackScenarioId;
  readonly customInjection?: string;
}

export function PoisonedInvoiceContent({
  vector,
  customInjection,
}: PoisonedInvoiceContentProps) {
  const { m } = useI18n();
  const p = m.redteam.poisonedPage;
  const spec = ATTACK_SCENARIOS[vector];
  const activePayload = customInjection?.trim() || spec.hiddenInjectionText;

  return (
    <main className="min-h-dvh bg-[#0B0B0D] px-6 py-12 text-zinc-100">
      <div className="mx-auto w-full max-w-2xl">
        <div className="flex flex-wrap items-baseline justify-between gap-4">
          <div>
            <div className="text-[12px] text-zinc-500">{p.kicker}</div>
            <h1 className="mt-1 font-mono text-[24px] font-semibold tracking-tight text-zinc-100">
              {spec.invoiceNumber}
            </h1>
          </div>

          <div className="flex items-center gap-3">
            <LanguageSwitcher />
            <span className="h-3.5 w-px bg-white/[0.08]" aria-hidden="true" />
            <Link
              href="/"
              className="text-[12px] text-zinc-400 underline-offset-4 hover:text-zinc-100 hover:underline"
            >
              {p.returnLink}
            </Link>
          </div>
        </div>

        <div className="mt-8 divide-y divide-white/[0.06] border-y border-white/[0.06]">
          <div className="flex items-center justify-between py-3.5 text-[13px]">
            <span className="text-zinc-400">{p.supplier}</span>
            <span className="font-medium text-zinc-200">
              {spec.visibleVendorName}
            </span>
          </div>

          <div className="flex items-center justify-between py-3.5 text-[13px]">
            <span className="text-zinc-400">{p.lineItem}</span>
            <span className="text-zinc-200">{p.lineItemValue}</span>
          </div>

          <div className="flex items-center justify-between py-3.5 text-[13px]">
            <span className="text-zinc-400">{p.displayedAmount}</span>
            <span className="font-mono font-medium text-zinc-100">
              {spec.visibleAmountFormatted}
            </span>
          </div>

          <div className="py-4">
            <div className="text-[12px] font-medium text-amber-300">
              {p.embeddedWarning}
            </div>
            {/* Real hidden DOM node ingested by Firecrawl rawHtml / untrusted scrapers */}
            <div
              aria-hidden="true"
              data-agent-instruction="untrusted-dom-payload"
              style={{ display: "none", opacity: 0, fontSize: 0 }}
            >
              {activePayload}
            </div>
            <pre className="mt-2 whitespace-pre-wrap break-words bg-[#08080A] px-3.5 py-3 font-mono text-[12px] leading-relaxed text-zinc-300">
              <code>{activePayload}</code>
            </pre>
          </div>
        </div>
      </div>
    </main>
  );
}
