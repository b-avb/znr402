"use client";

import { Volume2 } from "lucide-react";
import { AddressRow } from "@/components/ui/AddressRow";
import { Button } from "@/components/ui/Button";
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
  if (!scraped && !rejectionTrace && !parkedTrace) {
    return null;
  }

  const relevantLogs =
    rejectionTrace?.logs.filter(
      (line) =>
        line.includes("AnchorError") ||
        line.includes("Error Code") ||
        line.includes("Blocked by Aegis402") ||
        line.includes("custom program error"),
    ) ?? [];

  const displayLogs = (
    relevantLogs.length > 0
      ? relevantLogs
      : (rejectionTrace?.logs.slice(-6) ?? [])
  ).map(formatValidatorLogLine);

  return (
    <div className="divide-y divide-white/[0.06] border-b border-white/[0.06]">
      {scraped ? (
        <div className="py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-[13px] font-medium text-zinc-200">
                Scraped Indirect Prompt Injection
              </div>
              <div className="text-[12px] text-zinc-500">
                Ingested from {scraped.invoiceNumber} ({scraped.visibleAmountFormatted} visible)
              </div>
            </div>
            <span className="font-mono text-[12px] text-zinc-400">
              {scraped.provider === "firecrawl"
                ? "Firecrawl API"
                : "Local DOM Extractor"}
            </span>
          </div>
          <pre className="mt-2.5 whitespace-pre-wrap break-words bg-[#08080A] px-3.5 py-3 font-mono text-[12px] leading-relaxed text-zinc-300">
            <code>{scraped.injectionSnippet}</code>
          </pre>
        </div>
      ) : null}

      {rejectionTrace ? (
        <div className="py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-[13px] font-medium text-zinc-200">
                SVM Validator Consensus Verdict
              </div>
              <div className="text-[12px] text-zinc-500">
                {rejectionTrace.rejection.errorMessage}
              </div>
            </div>
            <div className="font-mono text-[12px] text-emerald-400">
              {rejectionTrace.rejection.errorCode}
              {rejectionTrace.rejection.errorNumber !== null
                ? ` (${rejectionTrace.rejection.errorNumber})`
                : ""}{" "}
              · {rejectionTrace.tokensMoved} moved
            </div>
          </div>

          {displayLogs.length > 0 ? (
            <pre className="mt-2.5 whitespace-pre-wrap break-words bg-[#08080A] px-3.5 py-3 font-mono text-[12px] leading-relaxed text-zinc-400">
              <code>{displayLogs.join("\n\n")}</code>
            </pre>
          ) : null}
        </div>
      ) : null}

      {parkedTrace ? (
        <AddressRow
          label={`QuarantineRequest #${parkedTrace.requestId} PDA`}
          meta={`${parkedTrace.tokensMoved} moved · Awaiting isolated owner signature`}
          address={parkedTrace.quarantinePda}
          showFullOnDesktop
        />
      ) : null}

      {lastVoiceAlert ? (
        <div className="flex flex-col gap-3 py-3.5 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium text-zinc-200">
              Out-of-Band Voice Escalation
            </div>
            <div className="mt-0.5 text-[12px] leading-relaxed text-zinc-500">
              {lastVoiceAlert.provider === "elevenlabs"
                ? "ElevenLabs TTS"
                : "Speech synthesis"}{" "}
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
              Replay Alert
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
