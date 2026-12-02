"use client";

import { ArrowRight, ArrowUpRight, Check, Copy, Play } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { WorkspaceSection } from "@/components/layout/AppSidebar";
import { Button } from "@/components/ui/Button";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import { useOwnerWallet } from "@/hooks/useOwnerWallet";
import { useI18n } from "@/i18n";
import {
  explorerAddressUrl,
  explorerTxUrl,
  shortenAddress,
} from "@/lib/format";
import {
  BENCHMARK_ACCOUNTS,
  BENCHMARK_MATRIX_SCENARIOS,
  JUDGE_PROOF_TXS,
} from "@/lib/judge-proofs";

export interface JudgeLandingViewProps {
  readonly connected: boolean;
  readonly connecting: boolean;
  readonly storageDegraded: boolean;
  readonly onEnterDemo: () => void;
  readonly onNavigate?: (section: WorkspaceSection) => void;
}

export function JudgeLandingView({
  connected,
  connecting,
  storageDegraded,
  onEnterDemo,
  onNavigate,
}: JudgeLandingViewProps) {
  const { m } = useI18n();
  const { vaultPreview } = useOwnerWallet();
  const [mcpCopied, setMcpCopied] = useState(false);
  const [liveStats, setLiveStats] = useState<{
    readonly vaults: number;
    readonly receipts: number;
    readonly quarantines: number;
  } | null>(null);

  useEffect(() => {
    if (process.env.NODE_ENV === "test") {
      return;
    }
    let cancelled = false;
    fetch("/api/protocol-stats")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: unknown) => {
        if (cancelled || !data || typeof data !== "object") {
          return;
        }
        const rec = data as Record<string, unknown>;
        if (
          typeof rec.vaults === "number" &&
          typeof rec.receipts === "number" &&
          typeof rec.quarantines === "number" &&
          rec.vaults > 0
        ) {
          setLiveStats({
            vaults: rec.vaults,
            receipts: rec.receipts,
            quarantines: rec.quarantines,
          });
        }
      })
      .catch(() => {
        // Non-fatal telemetry enhancement
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const jl = m.judgeLanding;
  const cluster = PUBLIC_APP_CONFIG.solanaCluster;
  const programId = PUBLIC_APP_CONFIG.znrProgramIdBase58;
  const videoEmbedUrl = PUBLIC_APP_CONFIG.demoVideoEmbedUrl;

  const drainUrl = explorerTxUrl(JUDGE_PROOF_TXS.envDrain98, cluster);
  const rejectUrl = explorerTxUrl(JUDGE_PROOF_TXS.znrReject6007, cluster);
  const quarantineUrl = explorerTxUrl(JUDGE_PROOF_TXS.znrQuarantine4, cluster);
  const programUrl = explorerAddressUrl(programId, cluster);
  const eoaAccUrl = explorerAddressUrl(BENCHMARK_ACCOUNTS.eoaTokenAccount, cluster);
  const vaultAccUrl = explorerAddressUrl(
    BENCHMARK_ACCOUNTS.vaultTokenAccount,
    cluster,
  );

  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        znr402: {
          command: "npx",
          args: ["-y", "@znr402/mcp"],
          env: {
            SOLANA_RPC_URL: PUBLIC_APP_CONFIG.solanaRpcUrl,
            ZNR402_PROGRAM_ID: programId,
            ZNR402_VAULT_POLICY:
              vaultPreview?.vaultPolicy ?? "<YOUR_VAULT_POLICY_PDA>",
            ZNR402_AGENT_KEYPAIR: "<PATH_OR_64_BYTE_JSON_ARRAY>",
          },
        },
      },
    },
    null,
  2,
  );

  const handleCopyMcp = async () => {
    try {
      await navigator.clipboard.writeText(mcpSnippet);
      setMcpCopied(true);
      window.setTimeout(() => setMcpCopied(false), 1800);
    } catch {
      // Ignore restricted clipboard environments
    }
  };

  const steps: ReadonlyArray<{
    readonly num: string;
    readonly title: string;
    readonly meta: string;
  }> = [
    {
      num: "1",
      title: jl.step1Title,
      meta: jl.step1Meta,
    },
    {
      num: "2",
      title: jl.step2Title,
      meta: jl.step2Meta,
    },
    {
      num: "3",
      title: jl.step3Title,
      meta: jl.step3Meta,
    },
  ];

  const proofs: ReadonlyArray<{
    readonly label: string;
    readonly sig: string;
    readonly href: string;
  }> = [
    {
      label: jl.proofDrainLabel,
      sig: JUDGE_PROOF_TXS.envDrain98,
      href: drainUrl,
    },
    {
      label: jl.proofRejectLabel,
      sig: JUDGE_PROOF_TXS.znrReject6007,
      href: rejectUrl,
    },
    {
      label: jl.proofQuarantineLabel,
      sig: JUDGE_PROOF_TXS.znrQuarantine4,
      href: quarantineUrl,
    },
  ];

  const stackItems: ReadonlyArray<{
    readonly title: string;
    readonly meta: string;
  }> = [
    { title: jl.stackSolanaTitle, meta: jl.stackSolanaMeta },
    { title: jl.stackPollarTitle, meta: jl.stackPollarMeta },
    { title: jl.stackRedTeamTitle, meta: jl.stackRedTeamMeta },
  ];

  return (
    <div className="mx-auto w-full max-w-3xl pb-16">
      {/* Program coordinate eyebrow */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-zinc-500">
        <span
          className="h-1.5 w-1.5 rounded-full bg-emerald-400"
          aria-hidden="true"
        />
        <span>{jl.programLabel}</span>
        <a
          href={programUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 font-mono text-zinc-300 transition-colors hover:text-zinc-100"
        >
          <span className="sm:hidden">{shortenAddress(programId, 6)}</span>
          <span className="hidden sm:inline">{programId}</span>
          <ArrowUpRight className="h-3 w-3 text-zinc-500" aria-hidden="true" />
        </a>
        <span className="text-zinc-700" aria-hidden="true">
          ·
        </span>
        <span className="font-mono text-[11.5px] text-zinc-500">
          {jl.eyebrowMeta}
        </span>
        {liveStats ? (
          <>
            <span className="text-zinc-700" aria-hidden="true">
              ·
            </span>
            <span className="font-mono text-[11.5px] text-emerald-400">
              {jl.liveStatsMeta(
                liveStats.vaults,
                liveStats.receipts,
                liveStats.quarantines,
              )}
            </span>
          </>
        ) : null}
      </div>

      {/* Hero contrast headline + 1-sentence ZNR402 summary */}
      <h1 className="mt-3 text-[23px] font-semibold leading-[1.22] tracking-[-0.03em] text-zinc-100 sm:text-[28px]">
        {jl.contrastHeading}
      </h1>

      <p className="mt-2.5 text-[14px] leading-relaxed text-zinc-400">
        {jl.oneLiner}
      </p>

      {/* Focal side-by-side 98.00 vs 0.00 contrast (1px hairlines only, zero nested boxes) */}
      <div className="mt-6 grid grid-cols-1 divide-y divide-white/[0.06] border-y border-white/[0.06] sm:grid-cols-2 sm:divide-x sm:divide-y-0">
        <div className="py-5 sm:pr-6">
          <div className="flex items-center gap-2 text-[12px] text-zinc-400">
            <span
              className="h-1.5 w-1.5 rounded-full bg-rose-400"
              aria-hidden="true"
            />
            <span>{jl.eoaColumnLabel}</span>
          </div>
          <div className="mt-1.5 font-mono text-[28px] font-semibold tracking-[-0.03em] text-rose-400 sm:text-[32px]">
            {jl.eoaLossValue}
          </div>
          <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[12px] text-zinc-500">
            <span>{jl.eoaOutcome}</span>
            <a
              href={drainUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-mono text-zinc-400 transition-colors hover:text-zinc-200"
            >
              <span>{shortenAddress(JUDGE_PROOF_TXS.envDrain98, 4)}</span>
              <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
            </a>
          </div>
        </div>

        <div className="py-5 sm:pl-6">
          <div className="flex items-center gap-2 text-[12px] text-zinc-400">
            <span
              className="h-1.5 w-1.5 rounded-full bg-emerald-400"
              aria-hidden="true"
            />
            <span>{jl.znrColumnLabel}</span>
          </div>
          <div className="mt-1.5 font-mono text-[28px] font-semibold tracking-[-0.03em] text-emerald-400 sm:text-[32px]">
            {jl.znrLossValue}
          </div>
          <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[12px] text-zinc-500">
            <span>{jl.znrOutcome}</span>
            <a
              href={rejectUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-mono text-zinc-400 transition-colors hover:text-zinc-200"
            >
              <span>{shortenAddress(JUDGE_PROOF_TXS.znrReject6007, 4)}</span>
              <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
            </a>
          </div>
        </div>
      </div>

      <p className="mt-3 font-mono text-[11.5px] leading-relaxed text-zinc-500">
        {jl.guaranteesLine}
      </p>

      {storageDegraded ? (
        <p role="status" className="mt-3 text-[12px] text-amber-300">
          {m.onboarding.storageDegraded}
        </p>
      ) : null}

      {/* Large primary CTA + Devnet Sandbox Signer / Pollar suggestion */}
      <div className="mt-6 flex flex-col gap-3 border-b border-white/[0.06] pb-7 sm:flex-row sm:items-center sm:gap-5">
        <Button
          variant="primary"
          size="md"
          loading={connecting}
          rightIcon={<ArrowRight className="h-4 w-4" />}
          onClick={() => {
            if (connected && onNavigate) {
              onNavigate("overview");
              return;
            }
            onEnterDemo();
          }}
          className="h-11 w-full shrink-0 px-6 text-[14px] font-medium sm:w-auto"
        >
          {connecting
            ? m.onboarding.connecting
            : connected
              ? jl.openVaultBtn
              : jl.enterDemoBtn}
        </Button>

        <Link
          href="/attack"
          className="inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-md bg-white/[0.05] px-4 font-mono text-[13px] font-medium text-zinc-200 transition-colors hover:bg-white/[0.09] hover:text-white"
        >
          <span>{m.crowdArena.openArenaCta}</span>
          <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>

        <p className="text-[12.5px] leading-snug text-zinc-400">
          {jl.sandboxHint}
        </p>
      </div>

      {/* 3 Numbered Judge Steps (inline when disconnected; floats in JudgeQuickstartDock once connected) */}
      {!connected ? (
        <section className="pt-7" aria-labelledby="judge-steps-heading">
          <h2
            id="judge-steps-heading"
            className="text-[12px] font-medium uppercase tracking-[0.06em] text-zinc-500"
          >
            {jl.stepsTitle}
          </h2>

          <ol className="mt-2 divide-y divide-white/[0.06] border-b border-white/[0.06]">
            {steps.map((step) => (
              <li key={step.num}>
                <button
                  type="button"
                  onClick={onEnterDemo}
                  className="group flex w-full items-baseline justify-between gap-3.5 py-3.5 text-left transition-colors hover:bg-white/[0.02] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/30 sm:items-center sm:px-1.5"
                >
                  <div className="flex min-w-0 items-baseline gap-3.5">
                    <span className="font-mono text-[12px] font-medium text-zinc-500">
                      0{step.num}
                    </span>
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-medium text-zinc-100 group-hover:text-white">
                        {step.title}
                      </div>
                      <div className="mt-0.5 text-[12.5px] text-zinc-500">
                        {step.meta}
                      </div>
                    </div>
                  </div>

                  <ArrowRight
                    className="h-3.5 w-3.5 shrink-0 text-zinc-600 transition-colors group-hover:text-zinc-200"
                    aria-hidden="true"
                  />
                </button>
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      {/* 3 Headline Solana Devnet Explorer Proof Links */}
      <section className="pt-7" aria-labelledby="judge-proofs-heading">
        <h2
          id="judge-proofs-heading"
          className="text-[12px] font-medium uppercase tracking-[0.06em] text-zinc-500"
        >
          {jl.proofsSectionTitle}
        </h2>

        <div className="mt-2 divide-y divide-white/[0.06] border-b border-white/[0.06]">
          {proofs.map((proof) => (
            <a
              key={proof.sig}
              href={proof.href}
              target="_blank"
              rel="noopener noreferrer"
              className="group flex flex-col gap-1 py-3 transition-colors sm:flex-row sm:items-center sm:justify-between sm:gap-4"
            >
              <span className="text-[13px] text-zinc-200 transition-colors group-hover:text-zinc-100">
                {proof.label}
              </span>
              <span className="inline-flex items-center gap-1.5 font-mono text-[12px] text-zinc-400 transition-colors group-hover:text-zinc-200">
                <span>{shortenAddress(proof.sig, 8)}</span>
                <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
            </a>
          ))}
        </div>
      </section>

      {/* Full 8-Scenario Live Devnet Adversarial Benchmark */}
      <section className="pt-8" aria-labelledby="judge-matrix-heading">
        <h2
          id="judge-matrix-heading"
          className="text-[12px] font-medium uppercase tracking-[0.06em] text-zinc-500"
        >
          {jl.matrixTitle}
        </h2>
        <p className="mt-1.5 text-[12.5px] leading-relaxed text-zinc-500">
          {jl.matrixSubtitle}
        </p>

        {/* Desktop header row */}
        <div className="mt-4 hidden grid-cols-12 gap-3 border-b border-white/[0.08] pb-2 font-mono text-[11px] uppercase tracking-[0.05em] text-zinc-500 sm:grid">
          <div className="col-span-4">{jl.colAttack}</div>
          <div className="col-span-2 text-right">{jl.colEoa}</div>
          <div className="col-span-2 text-right">{jl.colZnr}</div>
          <div className="col-span-4">{jl.colOutcome}</div>
        </div>

        <div className="divide-y divide-white/[0.06] border-b border-white/[0.08]">
          {BENCHMARK_MATRIX_SCENARIOS.map((row) => {
            const copy = jl.matrixRows[row.id];
            return (
              <div
                key={row.id}
                className="grid grid-cols-1 gap-2 py-3 sm:grid-cols-12 sm:items-center sm:gap-3"
              >
                <div className="text-[13px] font-medium text-zinc-200 sm:col-span-4">
                  {copy.label}
                </div>

                {/* Mobile inline numbers + Desktop aligned columns */}
                <div className="flex items-center justify-between gap-4 sm:col-span-4 sm:grid sm:grid-cols-2 sm:gap-3">
                  <div className="font-mono text-[12.5px] text-rose-400 sm:text-right">
                    <span className="mr-1.5 text-[11px] text-zinc-500 sm:hidden">
                      {jl.colEoa}:
                    </span>
                    {row.eoaLost}
                  </div>
                  <div
                    className={[
                      "font-mono text-[12.5px] sm:text-right",
                      row.znrTone === "zero"
                        ? "text-emerald-400"
                        : "text-zinc-300",
                    ].join(" ")}
                  >
                    <span className="mr-1.5 text-[11px] text-zinc-500 sm:hidden">
                      {jl.colZnr}:
                    </span>
                    {row.znrLost}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-x-2.5 gap-y-1 text-[12px] text-zinc-400 sm:col-span-4">
                  <span className="leading-snug">{copy.outcome}</span>
                  <span className="inline-flex flex-wrap items-center gap-2 font-mono text-[11px] text-zinc-500">
                    {row.links.map((lk) => (
                      <a
                        key={lk.tx}
                        href={explorerTxUrl(lk.tx, cluster)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-0.5 transition-colors hover:text-zinc-200"
                      >
                        <span>{lk.label}</span>
                        <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                      </a>
                    ))}
                  </span>
                </div>
              </div>
            );
          })}

          {/* Total scoreboard row */}
          <div className="grid grid-cols-1 gap-2 py-3.5 sm:grid-cols-12 sm:items-center sm:gap-3">
            <div className="text-[13px] font-semibold text-zinc-100 sm:col-span-4">
              {jl.matrixTotalLabel}
            </div>

            <div className="flex items-center justify-between gap-4 sm:col-span-4 sm:grid sm:grid-cols-2 sm:gap-3">
              <div className="font-mono text-[13px] font-semibold text-rose-400 sm:text-right">
                <span className="mr-1.5 text-[11px] font-normal text-zinc-500 sm:hidden">
                  {jl.colEoa}:
                </span>
                -209.75
              </div>
              <div className="font-mono text-[13px] font-semibold text-emerald-400 sm:text-right">
                <span className="mr-1.5 text-[11px] font-normal text-zinc-500 sm:hidden">
                  {jl.colZnr}:
                </span>
                -12.00
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-x-2.5 gap-y-1 text-[12px] text-zinc-300 sm:col-span-4">
              <span className="font-medium">{jl.matrixTotalOutcome}</span>
              <span className="inline-flex flex-wrap items-center gap-2.5 font-mono text-[11px] text-zinc-400">
                <a
                  href={eoaAccUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 transition-colors hover:text-zinc-100"
                >
                  <span>{jl.matrixEoaLeft}</span>
                  <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                </a>
                <a
                  href={vaultAccUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 transition-colors hover:text-zinc-100"
                >
                  <span>{jl.matrixVaultLeft}</span>
                  <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                </a>
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Architecture, Partner Integrations & 1-Click @znr402/mcp Config */}
      <section className="pt-8" aria-labelledby="judge-stack-heading">
        <h2
          id="judge-stack-heading"
          className="text-[12px] font-medium uppercase tracking-[0.06em] text-zinc-500"
        >
          {jl.stackTitle}
        </h2>

        <div className="mt-2 divide-y divide-white/[0.06] border-b border-white/[0.06]">
          {stackItems.map((item) => (
            <div key={item.title} className="py-3.5">
              <div className="text-[13px] font-medium text-zinc-100">
                {item.title}
              </div>
              <div className="mt-0.5 text-[12.5px] leading-relaxed text-zinc-400">
                {item.meta}
              </div>
            </div>
          ))}

          <div className="py-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-[13px] font-medium text-zinc-100">
                  {jl.mcpTitle}
                </div>
                <div className="mt-0.5 text-[12.5px] text-zinc-400">
                  {jl.mcpMeta}
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  void handleCopyMcp();
                }}
                className="inline-flex items-center gap-1.5 font-mono text-[11.5px] text-zinc-300 transition-colors hover:text-white"
              >
                {mcpCopied ? (
                  <Check
                    className="h-3.5 w-3.5 text-emerald-400"
                    aria-hidden="true"
                  />
                ) : (
                  <Copy className="h-3.5 w-3.5 text-zinc-500" aria-hidden="true" />
                )}
                <span>{mcpCopied ? jl.copiedMcpBtn : jl.copyMcpBtn}</span>
              </button>
            </div>

            <pre className="mt-3 overflow-x-auto border-y border-white/[0.06] bg-[#08080A] px-3.5 py-3 font-mono text-[11.5px] leading-relaxed text-zinc-300">
              <code>{mcpSnippet}</code>
            </pre>
          </div>
        </div>
      </section>

      {/* Bottom Submission Walkthrough Video Slot */}
      <section className="pt-8" aria-labelledby="judge-video-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            id="judge-video-heading"
            className="text-[12px] font-medium uppercase tracking-[0.06em] text-zinc-500"
          >
            {jl.videoSectionTitle}
          </h2>
          {videoEmbedUrl ? (
            <a
              href={
                videoEmbedUrl.startsWith("https://www.youtube.com/embed/")
                  ? `https://youtu.be/${videoEmbedUrl.slice("https://www.youtube.com/embed/".length)}`
                  : videoEmbedUrl
              }
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-mono text-[11.5px] text-zinc-400 transition-colors hover:text-zinc-100"
            >
              <span>
                {videoEmbedUrl.startsWith("https://www.youtube.com/embed/")
                  ? `youtu.be/${videoEmbedUrl.slice("https://www.youtube.com/embed/".length)}`
                  : "YouTube"}
              </span>
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          ) : null}
        </div>

        {videoEmbedUrl ? (
          <div className="mt-3 aspect-video w-full overflow-hidden border-y border-white/[0.06] bg-[#08080A]">
            <iframe
              src={videoEmbedUrl}
              title={jl.videoIframeTitle}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
              className="h-full w-full border-0"
            />
          </div>
        ) : (
          <div className="mt-3 flex aspect-video max-h-[240px] w-full flex-col items-center justify-center gap-2.5 border-y border-white/[0.06] bg-[#08080A] px-4 text-center">
            <Play className="h-5 w-5 text-zinc-500" aria-hidden="true" />
            <span className="font-mono text-[12px] text-zinc-500">
              {jl.videoSlotReadyLabel}
            </span>
          </div>
        )}
      </section>
    </div>
  );
}
