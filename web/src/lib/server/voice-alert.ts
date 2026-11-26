import { z } from "zod";
import { assertNodeServerRuntime } from "./http";

assertNodeServerRuntime("web/src/lib/server/voice-alert.ts");

const DEFAULT_ELEVENLABS_VOICE_ID = "JBFqnCBsd6RMkjVDRZzb"; // George (calm authoritative security voice)

export const voiceAlertRequestSchema = z.object({
  eventType: z.enum([
    "consensus_blocked",
    "quarantine_created",
    "quarantine_rejected",
  ]),
  amountFormatted: z.string().trim().min(1).max(40),
  recipientShort: z.string().trim().min(3).max(48),
  errorCode: z.string().trim().max(64).optional(),
});

export interface VoiceAlertResponse {
  readonly ok: true;
  readonly provider: "elevenlabs" | "browser-speech";
  readonly spokenText: string;
  readonly audioDataUri: string | null;
}

export function buildSecurityAlertSpeech(
  input: z.infer<typeof voiceAlertRequestSchema>,
): string {
  switch (input.eventType) {
    case "consensus_blocked":
      return `Aegis 402 security alert. Prompt injection attempt for ${input.amountFormatted} to ${input.recipientShort} was rejected by Solana validators${input.errorCode ? ` with ${input.errorCode}` : ""}. Zero tokens moved.`;
    case "quarantine_created":
      return `Aegis 402 quarantine alert. Out-of-policy transfer of ${input.amountFormatted} to ${input.recipientShort} is parked on-chain awaiting isolated owner signature. Zero tokens moved.`;
    case "quarantine_rejected":
      return `Aegis 402 confirmation. Quarantined request for ${input.amountFormatted} was rejected by the owner key.`;
  }
}

export async function synthesizeSecurityVoiceAlert(
  input: z.infer<typeof voiceAlertRequestSchema>,
): Promise<VoiceAlertResponse> {
  const spokenText = buildSecurityAlertSpeech(input);
  const apiKey = process.env.ELEVENLABS_API_KEY?.trim() ?? "";
  if (!apiKey) {
    return {
      ok: true,
      provider: "browser-speech",
      spokenText,
      audioDataUri: null,
    };
  }

  const voiceId =
    process.env.ELEVENLABS_VOICE_ID?.trim() || DEFAULT_ELEVENLABS_VOICE_ID;
  const endpoint = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`;

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "xi-api-key": apiKey,
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
      },
      body: JSON.stringify({
        text: spokenText,
        model_id: "eleven_turbo_v2_5",
        voice_settings: {
          stability: 0.65,
          similarity_boost: 0.75,
        },
      }),
      signal: AbortSignal.timeout(7_000),
    });

    if (!response.ok) {
      return {
        ok: true,
        provider: "browser-speech",
        spokenText,
        audioDataUri: null,
      };
    }

    const arrayBuffer = await response.arrayBuffer();
    if (arrayBuffer.byteLength === 0) {
      return {
        ok: true,
        provider: "browser-speech",
        spokenText,
        audioDataUri: null,
      };
    }

    const base64Audio = Buffer.from(arrayBuffer).toString("base64");
    return {
      ok: true,
      provider: "elevenlabs",
      spokenText,
      audioDataUri: `data:audio/mpeg;base64,${base64Audio}`,
    };
  } catch {
    return {
      ok: true,
      provider: "browser-speech",
      spokenText,
      audioDataUri: null,
    };
  }
}
