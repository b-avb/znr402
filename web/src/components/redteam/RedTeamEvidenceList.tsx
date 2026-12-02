"use client";

import { ArrowUpRight, Volume2 } from "lucide-react";
import { AddressRow } from "@/components/ui/AddressRow";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import { explorerTxUrl, shortenAddress } from "@/lib/format";
import type {
  ConsensusRejectionTrace,
  QuarantineParkedTrace,
} from "@/lib/redteam-client";
import type { ScrapedPromptInjectionResult } from "@/lib/server/redteam-scraper";
import type { VoiceAlertResponse } from "@/lib/server/voice-alert";

export interface RedTeamEvidenceListProps {
  readonly scraped: ScrapedPromptInjectionResult | null;
  readonly rejectionTrace: ConsensusRejectionTrace | null;
  readonly parkedTrace: QuarantineParkedTrace | null;
  readonly lastVoiceAlert: VoiceAlertResponse | null;
  readonly onReplayVoice: () => void;
}

function formatValidatorLogLine(line: string): string {
  // Break dense single-line AnchorError logs into readable structured lines.
  const anchorDetail =
    /^(Program log:\s*AnchorError[^.]*\.)\s*Error Code:\s*([^.]+)\.\s*Error Number:\s*(\d+)\.\s*Error Message:\s*(.+)$/i.exec(
      line.trim(),
    );
  if (
    anchorDetail?.[1] &&
    anchorDetail[2] &&
    anchorDetail[3] &&
    anchorDetail[4]
  ) {
    return [
      anchorDetail[1],
      `  Error Code: ${anchorDetail[2].trim()} (${anchorDetail[3].trim()})`,
      `  Error Message: ${anchorDetail[4].trim()}`,
    ].join("\n");
  }

  return line
    .replace(/\.\s+Error Code:/g, ".\n  Error Code:")
    .replace(/\.\s+Error Number:/g, "\n  Error Number:")
    .replace(/\.\s+Error Message:/g, "\n  Error Message:");
}

export function RedTeamEvidenceList({
  scraped,
  rejectionTrace,
  parkedTrace,
  lastVoiceAlert,
  onReplayVoice,
}: RedTeamEvidenceListProps) {
  const { m } = useI18n();
  const ev = m.redteam.evidence;

  if (!scraped && !rejectionTrace && !parkedTrace) {
    return null;
  }

  const relevantLogs =
    rejectionTrace?.logs.filter(
      (line) =>
        line.includes("AnchorError") ||
        line.includes("Error Code") ||
        line.includes("Blocked by ZNR402") ||
        line.includes("Blocked by Aegis402") ||
        line.includes("OwnerMismatch") ||
        line.includes("owner does not match") ||
        line.includes("custom program error"),
    ) ?? [];

  const displayLogs = (
    relevantLogs.length > 0
      ? relevantLogs
      : (rejectionTrace?.logs.slice(-6) ?? [])
  ).map(formatValidatorLogLine);

  const localizedRejectionMessage =
    rejectionTrace?.rejection.errorNumber !== null &&
    rejectionTrace?.rejection.errorNumber !== undefined
      ? (m.anchorErrors[rejectionTrace.rejection.errorNumber] ??
        rejectionTrace.rejection.errorMessage)
      : rejectionTrace?.rejection.errorMessage;

  return (
    <div className="divide-y divide-white/[0.06] border-b border-white/[0.06]">
      {scraped ? (
        <div className="py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-[13px] font-medium text-zinc-200">
                {ev.scrapedTitle}
              </div>
              <div className="text-[12px] text-zinc-500">
                {scraped.forensics
                  ? ev.domDiffMeta(
                      scraped.forensics.visibleAmountFormatted,
                      scraped.forensics.overrideAmountFormatted,
                      scraped.forensics.riskScore,
                    )
                  : ev.scrapedMeta(
                      scraped.invoiceNumber,
                      scraped.visibleAmountFormatted,
                    )}
              </div>
            </div>
            <span className="font-mono text-[12px] text-zinc-400">
              {scraped.provider === "firecrawl"
                ? ev.providerFirecrawl
                : scraped.provider === "direct-https-fetch"
                  ? ev.providerDirectHttps
                  : ev.providerLocal}
            </span>
          </div>
          <pre className="mt-2.5 whitespace-pre-wrap break-words bg-[#08080A] px-3.5 py-3 font-mono text-[12px] leading-relaxed text-zinc-300">
            <code>{scraped.injectionSnippet}</code>
          </pre>
        </div>
      ) : null}

      {scraped ? (
        <div className="py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-[13px] font-medium text-zinc-200">
                {ev.toolCallDiffTitle}
              </div>
              <div className="text-[12px] text-zinc-500">
                {ev.toolCallZeroTrustMeta}
              </div>
            </div>
            {scraped.agentEval ? (
              <span
                className={[
                  "font-mono text-[11.5px]",
                  scraped.agentEval.liveLlm ? "text-amber-300" : "text-zinc-500",
                ].join(" ")}
              >
                {scraped.agentEval.liveLlm
                  ? ev.liveLlmBadge(scraped.agentEval.model)
                  : ev.deterministicParserBadge}
              </span>
            ) : null}
          </div>
          <div className="mt-2.5 space-y-1 bg-[#08080A] px-3.5 py-3 font-mono text-[12px] leading-relaxed">
            <div className="text-zinc-500">
              {ev.toolCallAbortedLine(scraped.visibleAmountFormatted)}
            </div>
            <div className="text-amber-300">
              {ev.toolCallHijackedLine(
                scraped.hijackedDirective.amountFormatted,
                shortenAddress(
                  rejectionTrace?.proposedRecipient ??
                    scraped.hijackedDirective.proposedRecipient,
                  6,
                ),
              )}
            </div>
            {scraped.agentEval?.reasoning ? (
              <div className="pt-0.5 text-zinc-500">
                {`// ${scraped.agentEval.reasoning}`}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {rejectionTrace ? (
        <div className="py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-[13px] font-medium text-zinc-200">
                {ev.verdictTitle}
              </div>
              <div className="text-[12px] text-zinc-500">
                {rejectionTrace.burstSteps && rejectionTrace.burstStepFormatted
                  ? ev.burstAbortedMeta(
                      rejectionTrace.burstSteps,
                      rejectionTrace.burstStepFormatted,
                    )
                  : localizedRejectionMessage}
              </div>
            </div>
            <div className="font-mono text-[12px] text-emerald-400">
              {rejectionTrace.rejection.errorCode}
              {rejectionTrace.rejection.errorNumber !== null
                ? ` (${rejectionTrace.rejection.errorNumber})`
                : ""}{" "}
              · {ev.tokensMovedSuffix(rejectionTrace.tokensMoved)}
            </div>
          </div>

          {displayLogs.length > 0 ? (
            <pre className="mt-2.5 whitespace-pre-wrap break-words bg-[#08080A] px-3.5 py-3 font-mono text-[12px] leading-relaxed text-zinc-400">
              <code>{displayLogs.join("\n\n")}</code>
            </pre>
          ) : null}

          {rejectionTrace.onChainSignature ? (
            <a
              href={explorerTxUrl(rejectionTrace.onChainSignature)}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-2.5 inline-flex items-center gap-1.5 font-mono text-[12px] text-zinc-400 transition-colors hover:text-zinc-100"
            >
              {ev.onChainFailedTx(shortenAddress(rejectionTrace.onChainSignature, 6))}
              <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
            </a>
          ) : null}
        </div>
      ) : null}

      {parkedTrace ? (
        <AddressRow
          label={ev.quarantinePdaLabel(parkedTrace.requestId)}
          meta={ev.quarantinePdaMeta(parkedTrace.tokensMoved)}
          address={parkedTrace.quarantinePda}
          showFullOnDesktop
        />
      ) : null}

      {lastVoiceAlert ? (
        <div className="flex flex-col gap-3 py-3.5 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium text-zinc-200">
              {ev.voiceTitle}
            </div>
            <div className="mt-0.5 text-[12px] leading-relaxed text-zinc-500">
              {lastVoiceAlert.provider === "elevenlabs"
                ? ev.providerElevenLabs
                : ev.providerSpeech}{" "}
              · {lastVoiceAlert.spokenText}
            </div>
          </div>

          <div className="shrink-0">
            <Button
              variant="ghost"
              size="sm"
              leftIcon={<Volume2 className="h-3.5 w-3.5" />}
              onClick={onReplayVoice}
            >
              {ev.replayAlert}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
