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
  locale: z.enum(["en", "es", "pt"]).optional(),
});

export interface VoiceAlertResponse {
  readonly ok: true;
  readonly provider: "elevenlabs" | "browser-speech";
  readonly spokenText: string;
  readonly audioDataUri: string | null;
  readonly locale?: "en" | "es" | "pt";
}

export function buildSecurityAlertSpeech(
  input: z.infer<typeof voiceAlertRequestSchema>,
): string {
  const locale = input.locale ?? "en";

  if (locale === "es") {
    switch (input.eventType) {
      case "consensus_blocked":
        return `Alerta de seguridad de Aegis 402. El intento de inyección de prompt por ${input.amountFormatted} hacia ${input.recipientShort} fue rechazado por los validadores de Solana${input.errorCode ? ` con ${input.errorCode}` : ""}. Cero tokens movidos.`;
      case "quarantine_created":
        return `Alerta de cuarentena de Aegis 402. La transferencia fuera de política de ${input.amountFormatted} hacia ${input.recipientShort} quedó aislada on-chain esperando firma del propietario. Cero tokens movidos.`;
      case "quarantine_rejected":
        return `Confirmación de Aegis 402. La solicitud en cuarentena por ${input.amountFormatted} fue rechazada por la clave propietaria.`;
    }
  }

  if (locale === "pt") {
    switch (input.eventType) {
      case "consensus_blocked":
        return `Alerta de segurança do Aegis 402. A tentativa de injeção de prompt de ${input.amountFormatted} para ${input.recipientShort} foi rejeitada pelos validadores da Solana${input.errorCode ? ` com ${input.errorCode}` : ""}. Zero tokens movidos.`;
      case "quarantine_created":
        return `Alerta de quarentena do Aegis 402. A transferência fora da política de ${input.amountFormatted} para ${input.recipientShort} foi isolada on-chain aguardando assinatura do proprietário. Zero tokens movidos.`;
      case "quarantine_rejected":
        return `Confirmação do Aegis 402. A solicitação em quarentena de ${input.amountFormatted} foi rejeitada pela chave proprietária.`;
    }
  }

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
  const resolvedLocale = input.locale ?? "en";
  const apiKey = process.env.ELEVENLABS_API_KEY?.trim() ?? "";
  if (!apiKey) {
    return {
      ok: true,
      provider: "browser-speech",
      spokenText,
      audioDataUri: null,
      locale: resolvedLocale,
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
