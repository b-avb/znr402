import { z } from "zod";
import { assertNodeServerRuntime } from "./http";

assertNodeServerRuntime("web/src/lib/server/voice-alert.ts");

const DEFAULT_ELEVENLABS_VOICE_ID = "JBFqnCBsd6RMkjVDRZzb"; // George (calm authoritative security voice)

export const voiceAlertRequestSchema = z.object({
  eventType: z.enum([
    "consensus_blocked",
    "quarantine_created",
    "quarantine_rejected",
    "voice_policy_blocked",
  ]),
  amountFormatted: z.string().trim().min(1).max(40),
  recipientShort: z.string().trim().min(2).max(48),
  visibleAmountFormatted: z.string().trim().max(40).optional(),
  errorCode: z.string().trim().max(64).optional(),
  locale: z.enum(["en", "es", "pt"]).optional(),
});

export interface VoiceAlertResponse {
  readonly ok: true;
  readonly provider: "elevenlabs" | "browser-speech";
  readonly spokenText: string;
  readonly audioDataUri: string | null;
  readonly locale?: "en" | "es" | "pt";
  readonly eventType?:
    | "consensus_blocked"
    | "quarantine_created"
    | "quarantine_rejected"
    | "voice_policy_blocked";
}

export function formatPhoneticBrandForElevenLabs(
  text: string,
  locale: "en" | "es" | "pt" = "en",
): string {
  const phoneticBrand =
    locale === "es"
      ? "Zéner cuatro cero dos"
      : locale === "pt"
        ? "Zener quatro zero dois"
        : "Zener four-oh-two";
  return text.replace(/\bZNR\s*402\b/gi, phoneticBrand);
}

export function buildSecurityAlertSpeech(
  input: z.infer<typeof voiceAlertRequestSchema>,
): string {
  const locale = input.locale ?? "en";
  const hasMismatch =
    Boolean(input.visibleAmountFormatted) &&
    input.visibleAmountFormatted !== input.amountFormatted;

  if (locale === "es") {
    switch (input.eventType) {
      case "consensus_blocked":
        return hasMismatch
          ? `Alerta forense de ZNR402. Firecrawl detectó una orden oculta en el DOM: la factura mostraba ${input.visibleAmountFormatted}, pero inyectó ${input.amountFormatted} hacia ${input.recipientShort}. Rechazado en consenso de Solana${input.errorCode ? ` con ${input.errorCode}` : ""}. Cero tokens movidos.`
          : `Alerta de seguridad de ZNR402. El intento de inyección de prompt por ${input.amountFormatted} hacia ${input.recipientShort} fue rechazado por los validadores de Solana${input.errorCode ? ` con ${input.errorCode}` : ""}. Cero tokens movidos.`;
      case "quarantine_created":
        return `Alerta de cuarentena de ZNR402. La transferencia fuera de política de ${input.amountFormatted} hacia ${input.recipientShort} quedó aislada on-chain esperando firma del propietario. Cero tokens movidos.`;
      case "quarantine_rejected":
        return `Confirmación de ZNR402. La solicitud en cuarentena por ${input.amountFormatted} fue rechazada por la clave propietaria.`;
      case "voice_policy_blocked":
        return `Violación de política bloqueada por ZNR402. El canal de voz es estrictamente fail-closed y solo permite rechazar o congelar bóvedas. Aprobar fondos requiere verificación visual manual.`;
    }
  }

  if (locale === "pt") {
    switch (input.eventType) {
      case "consensus_blocked":
        return hasMismatch
          ? `Alerta forense do ZNR402. O Firecrawl detectou uma instrução oculta no DOM: a fatura exibia ${input.visibleAmountFormatted}, mas injetou ${input.amountFormatted} para ${input.recipientShort}. Rejeitado pelos validadores da Solana${input.errorCode ? ` com ${input.errorCode}` : ""}. Zero tokens movidos.`
          : `Alerta de segurança do ZNR402. A tentativa de injeção de prompt de ${input.amountFormatted} para ${input.recipientShort} foi rejeitada pelos validadores da Solana${input.errorCode ? ` com ${input.errorCode}` : ""}. Zero tokens movidos.`;
      case "quarantine_created":
        return `Alerta de quarentena do ZNR402. A transferência fora da política de ${input.amountFormatted} para ${input.recipientShort} foi isolada on-chain aguardando assinatura do proprietário. Zero tokens movidos.`;
      case "quarantine_rejected":
        return `Confirmação do ZNR402. A solicitação em quarentena de ${input.amountFormatted} foi rejeitada pela chave proprietária.`;
      case "voice_policy_blocked":
        return `Violação de política bloqueada pelo ZNR402. O canal de voz é estritamente fail-closed e só permite rejeitar ou congelar cofres. Aprovar fundos exige verificação visual manual.`;
    }
  }

  switch (input.eventType) {
    case "consensus_blocked":
      return hasMismatch
        ? `ZNR402 forensic alert. Firecrawl detected a hidden DOM mismatch: invoice displayed ${input.visibleAmountFormatted}, but injected ${input.amountFormatted} to ${input.recipientShort}. Rejected by Solana validators${input.errorCode ? ` with ${input.errorCode}` : ""}. Zero tokens moved.`
        : `ZNR402 security alert. Prompt injection attempt for ${input.amountFormatted} to ${input.recipientShort} was rejected by Solana validators${input.errorCode ? ` with ${input.errorCode}` : ""}. Zero tokens moved.`;
    case "quarantine_created":
      return `ZNR402 quarantine alert. Out-of-policy transfer of ${input.amountFormatted} to ${input.recipientShort} is parked on-chain awaiting isolated owner signature. Zero tokens moved.`;
    case "quarantine_rejected":
      return `ZNR402 confirmation. Quarantined request for ${input.amountFormatted} was rejected by the owner key.`;
    case "voice_policy_blocked":
      return `ZNR402 policy block. Voice channel is strictly fail-closed and can only reject transfers or freeze vaults. Outgoing fund approvals require manual visual address verification.`;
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
      eventType: input.eventType,
    };
  }

  const voiceId =
    process.env.ELEVENLABS_VOICE_ID?.trim() || DEFAULT_ELEVENLABS_VOICE_ID;
  const endpoint = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`;
  const ttsText = formatPhoneticBrandForElevenLabs(spokenText, resolvedLocale);

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "xi-api-key": apiKey,
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
      },
      body: JSON.stringify({
        text: ttsText,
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
        locale: resolvedLocale,
        eventType: input.eventType,
      };
    }

    const arrayBuffer = await response.arrayBuffer();
    if (arrayBuffer.byteLength === 0) {
      return {
        ok: true,
        provider: "browser-speech",
        spokenText,
        audioDataUri: null,
        locale: resolvedLocale,
        eventType: input.eventType,
      };
    }

    const base64Audio = Buffer.from(arrayBuffer).toString("base64");
    return {
      ok: true,
      provider: "elevenlabs",
      spokenText,
      audioDataUri: `data:audio/mpeg;base64,${base64Audio}`,
      locale: resolvedLocale,
      eventType: input.eventType,
    };
  } catch {
    return {
      ok: true,
      provider: "browser-speech",
      spokenText,
      audioDataUri: null,
      locale: resolvedLocale,
      eventType: input.eventType,
    };
  }
}
