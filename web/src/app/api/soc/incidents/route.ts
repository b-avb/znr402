import {
  checkSlidingRateLimit,
  getClientIp,
  noStoreJson,
  pubkeyStringSchema,
} from "@/lib/server/http";
import {
  listSocIncidents,
  recordSocIncident,
  socIncidentInputSchema,
} from "@/lib/server/soc-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const socRateBuckets = new Map<string, number[]>();

export async function GET(request: Request) {
  const clientIp = getClientIp(request);
  const limit = checkSlidingRateLimit(
    socRateBuckets,
    `get:${clientIp}`,
    60,
    60_000,
  );
  if (!limit.allowed) {
    return noStoreJson(
      { ok: false, error: "Rate limit exceeded for SOC incident queries." },
      429,
      { "Retry-After": String(limit.retryAfterSec) },
    );
  }

  const url = new URL(request.url);
  const rawVaultPolicy = url.searchParams.get("vaultPolicy")?.trim();
  if (rawVaultPolicy) {
    const check = pubkeyStringSchema.safeParse(rawVaultPolicy);
    if (!check.success) {
      return noStoreJson(
        { ok: false, error: "Invalid vaultPolicy query parameter." },
        400,
      );
    }
  }

  const result = await listSocIncidents(rawVaultPolicy || undefined);
  return noStoreJson(
    {
      ok: true,
      storage: result.storage,
      incidents: result.incidents,
    },
    200,
  );
}

export async function POST(request: Request) {
  const clientIp = getClientIp(request);
  const limit = checkSlidingRateLimit(socRateBuckets, clientIp, 40, 60_000);
  if (!limit.allowed) {
    return noStoreJson(
      { ok: false, error: "Rate limit exceeded for SOC incident ingestion." },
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

  const parsed = socIncidentInputSchema.safeParse(body);
  if (!parsed.success) {
    return noStoreJson(
      {
        ok: false,
        error:
          parsed.error.issues[0]?.message ?? "Invalid SOC incident payload.",
      },
      400,
    );
  }

  const saved = await recordSocIncident(parsed.data);
  return noStoreJson(
    {
      ok: true,
      storage: saved.storage,
      incident: saved.incident,
    },
    201,
  );
}
