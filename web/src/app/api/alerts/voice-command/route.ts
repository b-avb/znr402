import {
  checkSlidingRateLimit,
  getClientIp,
  noStoreJson,
} from "@/lib/server/http";
import {
  evaluateFailClosedVoiceCommand,
  voiceCommandRequestSchema,
} from "@/lib/server/voice-killswitch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const commandRateBuckets = new Map<string, number[]>();

export async function POST(request: Request) {
  const clientIp = getClientIp(request);
  const limit = checkSlidingRateLimit(commandRateBuckets, clientIp, 20, 60_000);
  if (!limit.allowed) {
    return noStoreJson(
      {
        ok: false,
        error: "Rate limit exceeded for fail-closed voice commands.",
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

  const parsed = voiceCommandRequestSchema.safeParse(body);
  if (!parsed.success) {
    return noStoreJson(
      {
        ok: false,
        error:
          parsed.error.issues[0]?.message ?? "Invalid voice command payload.",
      },
      400,
    );
  }

  const verdict = await evaluateFailClosedVoiceCommand(parsed.data);
  return noStoreJson(
    {
      ok: true,
      ...verdict,
    },
    200,
  );
}
