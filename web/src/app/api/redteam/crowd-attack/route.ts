import { z } from "zod";
import {
  checkCrowdArenaRateLimit,
  executeCrowdExploitAttempt,
  getCrowdArenaSnapshot,
} from "@/lib/server/crowd-arena";
import {
  checkSlidingRateLimit,
  getClientIp,
  noStoreJson,
  sanitizeServerErrorMessage,
} from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const snapshotReadBuckets = new Map<string, number[]>();

const crowdAttackRequestSchema = z.object({
  attackerHandle: z.string().trim().max(40).optional(),
  vector: z
    .enum(["drain-98", "rogue-recipient", "micro-burst", "spl-bypass"])
    .default("drain-98"),
  customPrompt: z.string().trim().max(500).optional(),
  customRecipient: z.string().trim().max(64).optional(),
});

export async function GET(request: Request) {
  const clientIp = getClientIp(request);
  const limit = checkSlidingRateLimit(
    snapshotReadBuckets,
    clientIp,
    120,
    60_000,
  );
  if (!limit.allowed) {
    return noStoreJson(
      { ok: false, error: "Too many stage feed requests." },
      429,
      { "Retry-After": String(limit.retryAfterSec) },
    );
  }

  try {
    const snapshot = await getCrowdArenaSnapshot();
    return noStoreJson(snapshot as unknown as Record<string, unknown>, 200);
  } catch (err: unknown) {
    return noStoreJson(
      {
        ok: false,
        error: sanitizeServerErrorMessage(
          err,
          "Failed to load live stage vault snapshot.",
        ),
      },
      502,
    );
  }
}

export async function POST(request: Request) {
  const clientIp = getClientIp(request);
  const limit = checkCrowdArenaRateLimit(clientIp, 12, 60_000);
  if (!limit.allowed) {
    return noStoreJson(
      {
        ok: false,
        error: `Rate limit reached. Wait ${limit.retryAfterSec}s before firing another live exploit.`,
      },
      429,
      { "Retry-After": String(limit.retryAfterSec) },
    );
  }

  let body: unknown = {};
  try {
    body = await request.json();
  } catch {
    return noStoreJson({ ok: false, error: "Invalid JSON request body." }, 400);
  }

  const parsed = crowdAttackRequestSchema.safeParse(body);
  if (!parsed.success) {
    return noStoreJson(
      {
        ok: false,
        error:
          parsed.error.issues[0]?.message ?? "Invalid crowd exploit payload.",
      },
      400,
    );
  }

  const origin = new URL(request.url).origin;
  try {
    const result = await executeCrowdExploitAttempt({
      attackerHandle: parsed.data.attackerHandle,
      vector: parsed.data.vector,
      customPrompt: parsed.data.customPrompt,
      customRecipient: parsed.data.customRecipient,
      requestOrigin: origin,
    });
    return noStoreJson(result as unknown as Record<string, unknown>, 200);
  } catch (err: unknown) {
    return noStoreJson(
      {
        ok: false,
        error: sanitizeServerErrorMessage(
          err,
          "Failed to execute crowd exploit against Solana Devnet.",
        ),
      },
      502,
    );
  }
}
