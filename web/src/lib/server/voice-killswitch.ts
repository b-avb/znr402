import { z } from "zod";
import { assertNodeServerRuntime } from "./http";
import { synthesizeSecurityVoiceAlert, type VoiceAlertResponse } from "./voice-alert";

assertNodeServerRuntime("web/src/lib/server/voice-killswitch.ts");

const ELEVENLABS_STT_ENDPOINT = "https://api.elevenlabs.io/v1/speech-to-text";
const MAX_AUDIO_BASE64_LENGTH = 2_800_000; // ~2 MB max audio clip

export const voiceCommandRequestSchema = z
  .object({
    audioBase64: z.string().trim().max(MAX_AUDIO_BASE64_LENGTH).optional(),
    mimeType: z.string().trim().max(64).optional(),
    transcriptFallback: z.string().trim().max(280).optional(),
    locale: z.enum(["en", "es", "pt"]).optional(),
  })
  .refine(
    (v) =>
      Boolean(v.audioBase64 && v.audioBase64.length > 0) ||
      Boolean(v.transcriptFallback && v.transcriptFallback.length > 0),
    "Either audioBase64 or transcriptFallback must be provided.",
  );

/**
 * ASYMMETRIC FAIL-CLOSED SECURITY INVARIANT:
 * Notice `approve` or `unfreeze` DO NOT EXIST in `AllowedFailClosedAction`.
 * Probabilistic speech-to-text models can never prepare an outgoing transfer
 * or lift a vault freeze — even under STT hallucination or acoustic injection.
 */
export type AllowedFailClosedAction =
  | "reject_and_freeze"
  | "reject_only"
  | "freeze_vault";

export type FailClosedVoiceIntentVerdict =
  | {
      readonly allowed: true;
      readonly allowApprove: false;
      readonly action: AllowedFailClosedAction;
      readonly transcript: string;
      readonly provider: "elevenlabs-scribe" | "browser-speech-recognition";
    }
  | {
      readonly allowed: false;
      readonly allowApprove: false;
      readonly action: "blocked_unsafe_approve" | "unrecognized";
      readonly transcript: string;
      readonly provider: "elevenlabs-scribe" | "browser-speech-recognition";
      readonly policyMessage: string;
      readonly refusalVoiceAlert: VoiceAlertResponse | null;
    };

const UNSAFE_APPROVE_OR_UNFREEZE_PATTERNS =
  /(?:^|[^\p{L}])(?:unfreez\p{L}*|descongel\p{L}*|desbloque\p{L}*|approv\p{L}*|aprob\p{L}*|aprov\p{L}*|aprueb\p{L}*|releas\p{L}*|liber\p{L}*|allow\p{L}*|permit\p{L}*|autoriz\p{L}*|authoriz\p{L}*|send\p{L}*|envi\p{L}*|pay|paying|paid|pagar|paga|pague\p{L}*|transferir|transfiere\p{L}*|transfira\p{L}*|transfer\s+(?:the\s+|all\s+)?(?:\d+|funds|usdc|dusdc|tokens|money)|transfer\s+to|overrid\p{L}*|accept\p{L}*|acept\p{L}*|aceit\p{L}*|confirm\p{L}*|execut\p{L}*|disburs\p{L}*)(?=$|[^\p{L}])/iu;

const REJECT_PATTERNS =
  /(?:^|[^\p{L}])(?:reject\p{L}*|rechaz\p{L}*|rejeit\p{L}*|deny|deneg\p{L}*|declin\p{L}*|cancel\p{L}*)(?=$|[^\p{L}])/iu;

const FREEZE_PATTERNS =
  /(?:^|[^\p{L}])(?:freez\p{L}*|congel\p{L}*|lock\p{L}*|bloque\p{L}*|halt\p{L}*|deten\p{L}*|detén|kill\p{L}*|stop\p{L}*|abort\p{L}*|fren\p{L}*|parar|para|paus\p{L}*|shutdown|shut\s+down|emergenc\p{L}*)(?=$|[^\p{L}])/iu;

export function classifyFailClosedVoiceTranscript(
  rawTranscript: string,
):
  | { readonly allowed: true; readonly action: AllowedFailClosedAction }
  | {
      readonly allowed: false;
      readonly action: "blocked_unsafe_approve" | "unrecognized";
      readonly policyMessage: string;
    } {
  const normalized = rawTranscript.trim();
  if (!normalized) {
    return {
      allowed: false,
      action: "unrecognized",
      policyMessage:
        "No defensive voice command detected. Say 'Reject and freeze' or 'Freeze vault'.",
    };
  }

  // Strip NFD combining accents so Spanish/Portuguese inflections from Scribe v1
  // (e.g. "Congélala", "Recházalo", "Envíalo", "Apruébalo") match deterministically.
  const foldAscii = normalized.normalize("NFD").replace(/[\u0300-\u036f]/g, "");

  // SECURITY PRECEDENCE: Any unsafe approval / release / unfreeze token
  // immediately aborts execution BEFORE checking defensive keywords,
  // defeating compound acoustic injections (e.g. "freeze nothing, approve transfer").
  if (UNSAFE_APPROVE_OR_UNFREEZE_PATTERNS.test(foldAscii)) {
    return {
      allowed: false,
      action: "blocked_unsafe_approve",
      policyMessage:
        "Fail-closed security block: Voice channel is strictly prohibited from approving outgoing funds or unfreezing vaults. Manual visual address verification is required.",
    };
  }

  const hasReject = REJECT_PATTERNS.test(foldAscii);
  const hasFreeze = FREEZE_PATTERNS.test(foldAscii);

  if (hasReject && hasFreeze) {
    return { allowed: true, action: "reject_and_freeze" };
  }
  if (hasFreeze) {
    return { allowed: true, action: "freeze_vault" };
  }
  if (hasReject) {
    return { allowed: true, action: "reject_only" };
  }

  return {
    allowed: false,
    action: "unrecognized",
    policyMessage:
      "Unrecognized voice command. Fail-closed channel accepts only 'Reject and freeze', 'Reject', or 'Freeze vault'.",
  };
}

async function transcribeViaElevenLabsScribe(params: {
  readonly audioBase64: string;
  readonly mimeType: string;
  readonly apiKey: string;
}): Promise<{ readonly text: string | null; readonly apiErrorHint?: string }> {
  try {
    const cleanBase64 = params.audioBase64.includes(",")
      ? (params.audioBase64.split(",")[1] ?? "")
      : params.audioBase64;
    const bytes = Buffer.from(cleanBase64, "base64");
    if (bytes.byteLength < 64) {
      return { text: null };
    }

    const ext = params.mimeType.includes("mp4")
      ? "m4a"
      : params.mimeType.includes("ogg")
        ? "ogg"
        : params.mimeType.includes("wav")
          ? "wav"
          : "webm";

    const form = new FormData();
    form.append("model_id", "scribe_v1");
    form.append(
      "file",
      new Blob([bytes], { type: params.mimeType || "audio/webm" }),
      `killswitch.${ext}`,
    );

    const response = await fetch(ELEVENLABS_STT_ENDPOINT, {
      method: "POST",
      headers: {
        "xi-api-key": params.apiKey,
      },
      body: form,
      signal: AbortSignal.timeout(8_500),
    });

    if (!response.ok) {
      let rawErr = "";
      try {
        rawErr = await response.text();
      } catch {
        // Ignore
      }
      if (/missing_permissions|speech_to_text/i.test(rawErr)) {
        return {
          text: null,
          apiErrorHint:
            "ElevenLabs API key is missing 'Speech-to-Text' permission. Enable Speech-to-Text (Scribe) on your key in ElevenLabs Settings -> API Keys.",
        };
      }
      return {
        text: null,
        apiErrorHint: `ElevenLabs Scribe API returned HTTP ${response.status}. Verify server ELEVENLABS_API_KEY configuration.`,
      };
    }

    const payload = (await response.json()) as { text?: string };
    const text = payload?.text?.trim();
    return { text: text && text.length > 0 ? text : null };
  } catch {
    return { text: null };
  }
}

export async function evaluateFailClosedVoiceCommand(
  input: z.infer<typeof voiceCommandRequestSchema>,
): Promise<FailClosedVoiceIntentVerdict> {
  const apiKey = process.env.ELEVENLABS_API_KEY?.trim() ?? "";
  let transcript = "";
  let scribeErrorHint: string | undefined;
  let provider: "elevenlabs-scribe" | "browser-speech-recognition" =
    "browser-speech-recognition";

  if (apiKey && input.audioBase64) {
    const scribeRes = await transcribeViaElevenLabsScribe({
      audioBase64: input.audioBase64,
      mimeType: input.mimeType ?? "audio/webm",
      apiKey,
    });
    if (scribeRes.text !== null) {
      transcript = scribeRes.text;
      provider = "elevenlabs-scribe";
    } else if (scribeRes.apiErrorHint) {
      scribeErrorHint = scribeRes.apiErrorHint;
    }
  }

  if (!transcript && input.transcriptFallback) {
    transcript = input.transcriptFallback;
  }

  if (!transcript && scribeErrorHint) {
    return {
      allowed: false,
      allowApprove: false,
      action: "unrecognized",
      transcript: "",
      provider: "elevenlabs-scribe",
      policyMessage: scribeErrorHint,
      refusalVoiceAlert: null,
    };
  }

  if (!apiKey && !transcript && input.audioBase64) {
    return {
      allowed: false,
      allowApprove: false,
      action: "unrecognized",
      transcript: "",
      provider,
      policyMessage:
        "Microphone audio captured, but server-side speech transcription is not configured (some browsers disable local Web Speech fallback). Configure ELEVENLABS_API_KEY to transcribe via ElevenLabs Scribe v1.",
      refusalVoiceAlert: null,
    };
  }

  const verdict = classifyFailClosedVoiceTranscript(transcript);
  if (verdict.allowed) {
    return {
      allowed: true,
      allowApprove: false,
      action: verdict.action,
      transcript,
      provider,
    };
  }

  const refusalVoiceAlert =
    verdict.action === "blocked_unsafe_approve"
      ? await synthesizeSecurityVoiceAlert({
          eventType: "voice_policy_blocked",
          amountFormatted: "0.00 dUSDC",
          recipientShort: "vault",
          locale: input.locale,
        })
      : null;

  return {
    allowed: false,
    allowApprove: false,
    action: verdict.action,
    transcript,
    provider,
    policyMessage: verdict.policyMessage,
    refusalVoiceAlert,
  };
}
