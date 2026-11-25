"use client";

import { ArrowRight } from "lucide-react";

const PIPELINES = [
  {
    title: "Standard .env Wallet",
    steps: ["Poisoned page", "Agent runtime", "Raw .env key"],
    outcome: "100% drained",
    tone: "text-rose-400",
  },
  {
    title: "Aegis402 · Rogue Transfer",
    steps: ["Poisoned page", "Agent runtime", "Solana Rust PDA"],
    outcome: "Blocked (0 moved)",
    tone: "text-zinc-200",
  },
  {
    title: "Aegis402 · Valid x402 Invoice",
    steps: ["HTTP 402 challenge", "Agent runtime", "Solana Rust PDA"],
    outcome: "Settled (~400ms)",
    tone: "text-emerald-400",
  },
] as const;

export function SecurityView() {
  return (
    <div className="mx-auto w-full max-w-3xl">
      <div>
        <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-zinc-100">
          Security Model
        </h1>
        <p className="mt-1 text-[13px] text-zinc-400">
          Execution comparison between exposed agent keys and off-curve PDAs.
        </p>
      </div>

      <div className="mt-8 divide-y divide-white/[0.06] border-y border-white/[0.06]">
        {PIPELINES.map((row) => (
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
            Zero Private Key
          </div>
          <div className="mt-1 text-[12px] leading-relaxed text-zinc-500">
            Funds sit off the Ed25519 curve; only the on-chain program can sign.
          </div>
        </div>
        <div>
          <div className="text-[13px] font-medium text-zinc-200">
            Consensus Limits
          </div>
          <div className="mt-1 text-[12px] leading-relaxed text-zinc-500">
            Per-tx caps, 24h budgets, and allowlists run inside Solana validators.
          </div>
        </div>
        <div>
          <div className="text-[13px] font-medium text-zinc-200">
            Isolated Recovery
          </div>
          <div className="mt-1 text-[12px] leading-relaxed text-zinc-500">
            Only your separate owner wallet can freeze or approve quarantined items.
          </div>
        </div>
      </div>
    </div>
  );
}
