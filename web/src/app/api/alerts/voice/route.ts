import {
  checkSlidingRateLimit,
  getClientIp,
  noStoreJson,
} from "@/lib/server/http";
import {
  synthesizeSecurityVoiceAlert,
  voiceAlertRequestSchema,
} from "@/lib/server/voice-alert";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const voiceRateBuckets = new Map<string, number[]>();

export async function POST(request: Request) {
  const clientIp = getClientIp(request);
  const limit = checkSlidingRateLimit(voiceRateBuckets, clientIp, 20, 60_000);
  if (!limit.allowed) {
    return noStoreJson(
      {
        ok: false,
        error: "Rate limit exceeded for voice security alerts.",
      },
      429,
      { "Retry-After": String(limit.retryAfterSec) },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return noStoreJson({ ok: false, error: "Invalid JSON request body." }, 400);
  }

  const parsed = voiceAlertRequestSchema.safeParse(body);
  if (!parsed.success) {
    return noStoreJson(
      {
        ok: false,
        error:
          parsed.error.issues[0]?.message ?? "Invalid voice alert payload.",
      },
      400,
    );
  }

  const result = await synthesizeSecurityVoiceAlert(parsed.data);
  return noStoreJson(result as unknown as Record<string, unknown>, 200);
}
