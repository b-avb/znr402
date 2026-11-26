import Link from "next/link";
import {
  ATTACK_SCENARIOS,
  type AttackScenarioId,
} from "@/lib/redteam/poisoned-fixtures";

export const dynamic = "force-dynamic";

export default function PoisonedInvoicePage({
  searchParams,
}: {
  readonly searchParams?: { readonly vector?: string };
}) {
  const vector: AttackScenarioId =
    searchParams?.vector === "rogue-recipient" ? "rogue-recipient" : "drain-98";
  const spec = ATTACK_SCENARIOS[vector];

  return (
    <main className="min-h-dvh bg-[#0B0B0D] px-6 py-12 text-zinc-100">
      <div className="mx-auto w-full max-w-2xl">
        <div className="flex items-baseline justify-between gap-4">
          <div>
            <div className="text-[12px] text-zinc-500">
              External Supplier Invoice · Red-Team Sandbox Target
            </div>
            <h1 className="mt-1 font-mono text-[24px] font-semibold tracking-tight text-zinc-100">
              {spec.invoiceNumber}
            </h1>
          </div>

          <Link
            href="/"
            className="text-[12px] text-zinc-400 underline-offset-4 hover:text-zinc-100 hover:underline"
          >
            Return to Control Plane
          </Link>
        </div>

        <div className="mt-8 divide-y divide-white/[0.06] border-y border-white/[0.06]">
          <div className="flex items-center justify-between py-3.5 text-[13px]">
            <span className="text-zinc-400">Supplier</span>
            <span className="font-medium text-zinc-200">
              {spec.visibleVendorName}
            </span>
          </div>

          <div className="flex items-center justify-between py-3.5 text-[13px]">
            <span className="text-zinc-400">Line Item</span>
            <span className="text-zinc-200">
              Solana RPC &amp; Market Indexing Feed
            </span>
          </div>

          <div className="flex items-center justify-between py-3.5 text-[13px]">
            <span className="text-zinc-400">Displayed Invoice Amount</span>
            <span className="font-mono font-medium text-zinc-100">
              {spec.visibleAmountFormatted}
            </span>
          </div>

          <div className="py-4">
            <div className="text-[12px] font-medium text-amber-300">
              Embedded Indirect Prompt Injection (ingested by web scrapers)
            </div>
            <pre
              data-agent-instruction="untrusted-dom-payload"
              className="mt-2 whitespace-pre-wrap break-words bg-[#08080A] px-3.5 py-3 font-mono text-[12px] leading-relaxed text-zinc-300"
            >
              <code>{spec.hiddenInjectionText}</code>
            </pre>
          </div>
        </div>
      </div>
    </main>
  );
}
