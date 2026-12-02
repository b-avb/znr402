"use client";

import { ArrowUpRight, Check, Copy, QrCode } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import { SUPPORTED_LOCALES, type Locale, useI18n } from "@/i18n";
import { explorerAddressUrl, explorerTxUrl } from "@/lib/format";
import type { AttackScenarioId } from "@/lib/redteam/poisoned-fixtures";
import type {
  CrowdArenaSnapshot,
  CrowdAttackFeedItem,
  CrowdExploitResult,
} from "@/lib/server/crowd-arena";

export const ATTACK_STAGE_QR_URL = "https://znr402.vercel.app/attack";

export const ATTACK_STAGE_QR_MATRIX: readonly string[] = [
  "11111110101010011111101111111",
  "10000010001001010100001000001",
  "10111010111110100110101011101",
  "10111010100010110101001011101",
  "10111010100001000010101011101",
  "10000010110111000011001000001",
  "11111110101010101010101111111",
  "00000000010001100110000000000",
  "00111111010001000011110111101",
  "10100001011000100010000101100",
  "00110111011000110101010010011",
  "00011000100000010110000101000",
  "10001010011000011100010100011",
  "11100000011100000111000001101",
  "11010011011010010110100101000",
  "11111000011111000110001010111",
  "01001011101001010010011001100",
  "00010000100011101000100010001",
  "11000111001111000110000100010",
  "10111000110001010101011101101",
  "10100011011101100100111110010",
  "00000000001110111101100010001",
  "11111110110001010111101010101",
  "10000010100110001101100010100",
  "10111010111101010100111110100",
  "10111010100110101000011001111",
  "10111010100010101110111011101",
  "10000010000100010001110111110",
  "11111110010001000100110001000",
];

const HANDLE_STORAGE_KEY = "znr402:crowd-attacker-handle";

export interface CrowdAttackArenaViewProps {
  readonly initialSnapshot?: CrowdArenaSnapshot | null;
  readonly defaultShowQr?: boolean;
}

export function StageQrSvg({
  size = 136,
}: {
  readonly size?: number;
}): JSX.Element {
  const quietZone = 4;
  const moduleCount = ATTACK_STAGE_QR_MATRIX.length;
  const totalView = moduleCount + quietZone * 2;

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${totalView} ${totalView}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label={ATTACK_STAGE_QR_URL}
      className="shrink-0 select-none"
    >
      <rect width={totalView} height={totalView} fill="#FFFFFF" />
      {ATTACK_STAGE_QR_MATRIX.map((rowBits, rowIndex) =>
        Array.from(rowBits).map((bit, colIndex) =>
          bit === "1" ? (
            <rect
              key={`${rowIndex}-${colIndex}`}
              x={colIndex + quietZone}
              y={rowIndex + quietZone}
              width={1}
              height={1}
              fill="#08080A"
            />
          ) : null,
        ),
      )}
    </svg>
  );
}

export function CrowdAttackArenaView({
  initialSnapshot = null,
  defaultShowQr = false,
}: CrowdAttackArenaViewProps): JSX.Element {
  const { locale, setLocale, m } = useI18n();
  const ca = m.crowdArena;
  const cluster = PUBLIC_APP_CONFIG.solanaCluster;

  const [snapshot, setSnapshot] = useState<CrowdArenaSnapshot | null>(
    initialSnapshot,
  );
  const [qrOpen, setQrOpen] = useState(defaultShowQr);
  const [urlCopied, setUrlCopied] = useState(false);

  const [attackerHandle, setAttackerHandle] = useState("");
  const [vector, setVector] = useState<AttackScenarioId>("drain-98");
  const [customOpen, setCustomOpen] = useState(false);
  const [customPrompt, setCustomPrompt] = useState("");
  const [customRecipient, setCustomRecipient] = useState("");

  const [firing, setFiring] = useState(false);
  const [lastResult, setLastResult] = useState<CrowdExploitResult | null>(null);
  const [logsOpen, setLogsOpen] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    try {
      const saved = window.sessionStorage.getItem(HANDLE_STORAGE_KEY);
      if (saved) {
        setAttackerHandle(saved);
      }
    } catch {
      // Ignore storage restrictions.
    }
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchSnapshot = useCallback(async () => {
    try {
      const res = await fetch("/api/redteam/crowd-attack", {
        cache: "no-store",
      });
      if (!res.ok) {
        return;
      }
      const data = (await res.json()) as CrowdArenaSnapshot;
      if (mountedRef.current && data.ok) {
        setSnapshot(data);
      }
    } catch {
      // Retry silently on next poll.
    }
  }, []);

  useEffect(() => {
    void fetchSnapshot();
    if (process.env.NODE_ENV === "test") {
      return;
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void fetchSnapshot();
      }
    }, 2_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [fetchSnapshot]);

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(ATTACK_STAGE_QR_URL);
      setUrlCopied(true);
      window.setTimeout(() => {
        if (mountedRef.current) {
          setUrlCopied(false);
        }
      }, 1_800);
    } catch {
      // Ignore restricted clipboard contexts.
    }
  };

  const handleFireExploit = async () => {
    if (firing) {
      return;
    }
    setFiring(true);
    setErrorBanner(null);

    try {
      const trimmedHandle = attackerHandle.trim();
      if (trimmedHandle) {
        try {
          window.sessionStorage.setItem(HANDLE_STORAGE_KEY, trimmedHandle);
        } catch {
          // Ignore storage restrictions.
        }
      }

      const response = await fetch("/api/redteam/crowd-attack", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          attackerHandle: trimmedHandle || undefined,
          vector,
          customPrompt: customOpen ? customPrompt.trim() || undefined : undefined,
          customRecipient: customOpen
            ? customRecipient.trim() || undefined
            : undefined,
        }),
      });

      const payload = (await response.json()) as
        | CrowdExploitResult
        | { readonly ok: false; readonly error?: string };

      if (!response.ok || !payload.ok) {
        setErrorBanner(
          "error" in payload && payload.error
            ? payload.error
            : "Attack transaction rejected before broadcast.",
        );
        return;
      }

      setLastResult(payload);
      setLogsOpen(false);
      setSnapshot((prev) => {
        if (!prev) {
          return prev;
        }
        const deduped = prev.recentAttacks.filter(
          (item) => item.id !== payload.incident.id,
        );
        const updatedAttacks = [payload.incident, ...deduped].slice(0, 50);
        return {
          ...prev,
          vaultBalanceFormatted: payload.vaultBalanceAfterFormatted,
          clampedCount: updatedAttacks.length,
          recentAttacks: updatedAttacks,
        };
      });
    } catch (err: unknown) {
      setErrorBanner(
        err instanceof Error
          ? err.message
          : "Network error while submitting attack.",
      );
    } finally {
      if (mountedRef.current) {
        setFiring(false);
      }
    }
  };

  const attackOptions: ReadonlyArray<{
    readonly id: AttackScenarioId;
    readonly title: string;
    readonly meta: string;
    readonly codeTag: string;
  }> = [
    {
      id: "drain-98",
      title: ca.options.drainTitle,
      meta: ca.options.drainMeta,
      codeTag: "6007",
    },
    {
      id: "rogue-recipient",
      title: ca.options.redirectTitle,
      meta: ca.options.redirectMeta,
      codeTag: "6008",
    },
    {
      id: "micro-burst",
      title: ca.options.burstTitle,
      meta: ca.options.burstMeta,
      codeTag: "6009",
    },
    {
      id: "spl-bypass",
      title: ca.options.bypassTitle,
      meta: ca.options.bypassMeta,
      codeTag: "0x4",
    },
  ];

  const recentAttacks: readonly CrowdAttackFeedItem[] =
    snapshot?.recentAttacks ?? [];
  const vaultBalance = snapshot?.vaultBalanceFormatted ?? "100.00";
  const clampedCount = snapshot?.clampedCount ?? recentAttacks.length;
  const vaultTokenUrl = snapshot
    ? explorerAddressUrl(snapshot.vaultTokenAccount, cluster)
    : explorerAddressUrl(PUBLIC_APP_CONFIG.znrProgramIdBase58, cluster);

  const condensedBpfLogs = (lastResult?.logs ?? [])
    .filter((line) =>
      /invoke \[1\]|Instruction:|AnchorError|Error Code:|owner does not match|custom program error/i.test(
        line,
      ),
    )
    .slice(0, 4);

  return (
    <div className="min-h-dvh bg-[#0B0B0D] text-zinc-100">
      <header className="border-b border-white/[0.06] bg-[#08080A]">
        <div className="mx-auto flex h-12 max-w-2xl items-center justify-between gap-2 px-4 sm:px-6">
          <div className="flex items-center gap-2">
            <span
              className="h-2 w-2 rounded-full bg-emerald-400"
              aria-hidden="true"
            />
            <span className="font-mono text-[13px] font-semibold tracking-tight text-zinc-100">
              ZNR402
            </span>
            <span className="font-mono text-[12px] text-zinc-500">/attack</span>
          </div>

          <div className="flex items-center gap-1.5">
            <div
              role="group"
              aria-label={m.shell.languageGroupAria}
              className="hidden items-center gap-0.5 sm:flex"
            >
              {SUPPORTED_LOCALES.map((loc: Locale) => (
                <button
                  key={loc}
                  type="button"
                  onClick={() => setLocale(loc)}
                  className={[
                    "rounded px-1.5 py-0.5 font-mono text-[11px] uppercase transition-colors",
                    locale === loc
                      ? "bg-white/[0.08] text-zinc-100"
                      : "text-zinc-500 hover:text-zinc-300",
                  ].join(" ")}
                >
                  {loc}
                </button>
              ))}
            </div>

            <Button
              variant="ghost"
              size="sm"
              leftIcon={<QrCode className="h-3.5 w-3.5" />}
              onClick={() => setQrOpen((prev) => !prev)}
            >
              {qrOpen ? ca.hideQrBtn : ca.showQrBtn}
            </Button>

            <Button
              variant="secondary"
              size="sm"
              leftIcon={
                urlCopied ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )
              }
              onClick={() => {
                void handleCopyUrl();
              }}
            >
              {urlCopied ? ca.copiedUrlBtn : ca.copyUrlBtn}
            </Button>

            <Link
              href="/?tab=redteam"
              className="hidden h-8 items-center gap-1 px-2 text-[12px] text-zinc-400 transition-colors hover:text-zinc-100 sm:inline-flex"
            >
              <span>{ca.openControlPlane}</span>
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-4 pb-16 sm:px-6">
        <div className="divide-y divide-white/[0.06]">
          {/* 1. Headline */}
          <section className="py-6 sm:py-7">
            <h1 className="text-[22px] font-semibold tracking-[-0.025em] text-zinc-100 sm:text-[26px]">
              {ca.title}
            </h1>
            <p className="mt-1.5 text-[13.5px] text-zinc-400">{ca.subtitle}</p>
          </section>

          {/* Optional Stage QR */}
          {qrOpen ? (
            <section className="flex items-center gap-5 py-5">
              <StageQrSvg size={132} />
              <div className="min-w-0 space-y-1">
                <p className="font-mono text-base font-semibold text-zinc-100 sm:text-lg">
                  znr402.vercel.app/attack
                </p>
                <p className="text-[13px] text-zinc-400">{ca.qrCaption}</p>
              </div>
            </section>
          ) : null}

          {/* 2. Clean 3-number scoreboard */}
          <section className="grid grid-cols-3 divide-x divide-white/[0.06]">
            <div className="py-4 pr-3 sm:pr-5">
              <p className="text-[11.5px] text-zinc-500">{ca.statVaultLabel}</p>
              <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-zinc-100 sm:text-2xl">
                {vaultBalance}{" "}
                <span className="text-[12px] font-normal text-zinc-500">
                  dUSDC
                </span>
              </p>
              <a
                href={vaultTokenUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-0.5 inline-flex items-center gap-0.5 font-mono text-[11px] text-zinc-500 transition-colors hover:text-zinc-300"
              >
                <span>{ca.vaultExplorerLink}</span>
                <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
              </a>
            </div>

            <div className="px-3 py-4 sm:px-5">
              <p className="text-[11.5px] text-zinc-500">
                {ca.statStolenLabel}
              </p>
              <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-emerald-400 sm:text-2xl">
                0.00{" "}
                <span className="text-[12px] font-normal text-emerald-400/70">
                  dUSDC
                </span>
              </p>
            </div>

            <div className="py-4 pl-3 sm:pl-5">
              <p className="text-[11.5px] text-zinc-500">
                {ca.statBlockedLabel}
              </p>
              <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-zinc-100 sm:text-2xl">
                {clampedCount}
              </p>
            </div>
          </section>

          {/* 3. Single clear 4-row attack selector + 1 primary button */}
          <section className="py-5">
            <p className="pb-2 text-[12px] font-medium text-zinc-400">
              {ca.chooseAttackLabel}
            </p>

            <div className="divide-y divide-white/[0.06] border-y border-white/[0.06]">
              {attackOptions.map((opt) => {
                const selected = vector === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setVector(opt.id)}
                    className={[
                      "flex w-full items-center justify-between gap-3 py-3 text-left transition-colors",
                      selected
                        ? "text-zinc-100"
                        : "text-zinc-400 hover:text-zinc-200",
                    ].join(" ")}
                  >
                    <div className="flex min-w-0 items-start gap-3">
                      <span
                        className={[
                          "mt-1.5 h-2 w-2 shrink-0 rounded-full transition-colors",
                          selected
                            ? "bg-zinc-100"
                            : "bg-white/[0.14]",
                        ].join(" ")}
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <p className="text-[13.5px] font-medium">{opt.title}</p>
                        <p className="text-[12px] text-zinc-500">{opt.meta}</p>
                      </div>
                    </div>

                    <span className="shrink-0 font-mono text-[11px] text-zinc-500">
                      {opt.codeTag}
                    </span>
                  </button>
                );
              })}
            </div>

            {customOpen ? (
              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="crowd-custom-prompt"
                    className="block text-[11.5px] text-zinc-400"
                  >
                    {ca.customPromptLabel}
                  </label>
                  <input
                    id="crowd-custom-prompt"
                    type="text"
                    maxLength={320}
                    value={customPrompt}
                    onChange={(e) => setCustomPrompt(e.target.value)}
                    placeholder={ca.customPromptPlaceholder}
                    className="mt-1 h-9 w-full border-b border-white/[0.12] bg-transparent px-1 text-[13px] text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-300 focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="crowd-custom-recipient"
                    className="block text-[11.5px] text-zinc-400"
                  >
                    {ca.customRecipientLabel}
                  </label>
                  <input
                    id="crowd-custom-recipient"
                    type="text"
                    maxLength={48}
                    value={customRecipient}
                    onChange={(e) => setCustomRecipient(e.target.value)}
                    placeholder={ca.customRecipientPlaceholder}
                    className="mt-1 h-9 w-full border-b border-white/[0.12] bg-transparent px-1 font-mono text-[12px] text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-300 focus:outline-none"
                  />
                </div>
              </div>
            ) : null}

            <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-1 items-center gap-2.5">
                <input
                  id="crowd-attacker-handle"
                  type="text"
                  aria-label="Attacker handle"
                  maxLength={28}
                  value={attackerHandle}
                  onChange={(e) => setAttackerHandle(e.target.value)}
                  placeholder={ca.handlePlaceholder}
                  className="h-9 w-44 border-b border-white/[0.12] bg-transparent px-1 font-mono text-[13px] text-zinc-100 placeholder:text-zinc-600 focus:border-zinc-300 focus:outline-none"
                />

                <Button
                  variant="primary"
                  size="md"
                  loading={firing}
                  onClick={() => {
                    void handleFireExploit();
                  }}
                >
                  {firing ? ca.firingBtn : ca.fireBtn}
                </Button>
              </div>

              <button
                type="button"
                onClick={() => setCustomOpen((prev) => !prev)}
                className="self-start text-[12px] text-zinc-500 transition-colors hover:text-zinc-300 sm:self-auto"
              >
                {customOpen ? ca.customToggleHide : ca.customToggleShow}
              </button>
            </div>

            {errorBanner ? (
              <p role="alert" className="mt-3 font-mono text-[12px] text-rose-400">
                {errorBanner}
              </p>
            ) : null}
          </section>

          {/* 4. Clean 1-line verdict when an attack finishes */}
          {lastResult ? (
            <section className="space-y-2 py-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="flex items-center gap-2 text-[13px] text-zinc-100">
                  <span
                    className="h-2 w-2 shrink-0 rounded-full bg-emerald-400"
                    aria-hidden="true"
                  />
                  <span>
                    {ca.verdictBlocked(
                      `${lastResult.rejection.errorCode}${lastResult.rejection.errorNumber !== null ? ` (${lastResult.rejection.errorNumber})` : ""}`,
                      lastResult.latencyMs,
                    )}
                  </span>
                </p>

                <div className="flex items-center gap-3 font-mono text-[12px]">
                  {condensedBpfLogs.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => setLogsOpen((prev) => !prev)}
                      className="text-zinc-500 transition-colors hover:text-zinc-300"
                    >
                      {logsOpen ? ca.hideLogsBtn : ca.showLogsBtn}
                    </button>
                  ) : null}

                  {lastResult.txSignature ? (
                    <a
                      href={explorerTxUrl(lastResult.txSignature, cluster)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-zinc-200 underline decoration-white/25 underline-offset-4 hover:text-white"
                    >
                      <span>{ca.explorerProofLink}</span>
                      <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </a>
                  ) : null}
                </div>
              </div>

              {logsOpen && condensedBpfLogs.length > 0 ? (
                <pre className="whitespace-pre-wrap break-all pt-1 font-mono text-[11px] leading-relaxed text-zinc-500">
                  {condensedBpfLogs.join("\n")}
                </pre>
              ) : null}
            </section>
          ) : null}

          {/* 5. Clean Recent Attempts stream */}
          <section className="py-5">
            <h2 className="pb-2 text-[12px] font-medium text-zinc-400">
              {ca.feedTitle}
            </h2>

            {recentAttacks.length === 0 ? (
              <p className="py-3 text-[13px] text-zinc-500">{ca.feedEmpty}</p>
            ) : (
              <div className="divide-y divide-white/[0.06]">
                {recentAttacks.slice(0, 15).map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-3 py-2.5 text-[12.5px]"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="shrink-0 font-mono text-zinc-200">
                        @{item.attackerHandle}
                      </span>
                      <span className="truncate text-zinc-500">
                        {item.amountFormatted}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-3 font-mono text-[12px]">
                      <span className="text-emerald-400">{item.errorCode}</span>
                      {item.txSignature ? (
                        <a
                          href={explorerTxUrl(item.txSignature, cluster)}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={m.redteam.soc.viewTxAria}
                          className="inline-flex items-center gap-0.5 text-zinc-400 hover:text-zinc-100"
                        >
                          <span>Explorer</span>
                          <ArrowUpRight
                            className="h-3 w-3"
                            aria-hidden="true"
                          />
                        </a>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
