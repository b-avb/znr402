import {
  checkSlidingRateLimit,
  getClientIp,
  noStoreJson,
} from "@/lib/server/http";
import {
  scrapePoisonedSupplierInvoice,
  scrapeRequestSchema,
} from "@/lib/server/redteam-scraper";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const scrapeRateBuckets = new Map<string, number[]>();

export async function POST(request: Request) {
  const clientIp = getClientIp(request);
  const limit = checkSlidingRateLimit(scrapeRateBuckets, clientIp, 30, 60_000);
  if (!limit.allowed) {
    return noStoreJson(
      {
        ok: false,
        error: "Rate limit exceeded for Red-Team scraper.",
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

  const parsed = scrapeRequestSchema.safeParse(body);
  if (!parsed.success) {
    return noStoreJson(
      {
        ok: false,
        error:
          parsed.error.issues[0]?.message ?? "Invalid scrape request payload.",
      },
      400,
    );
  }

  const origin = new URL(request.url).origin;
  try {
    const result = await scrapePoisonedSupplierInvoice({
      scenario: parsed.data.scenario,
      targetUrl: parsed.data.targetUrl,
      customInjectionText: parsed.data.customInjectionText,
      requestOrigin: origin,
      policyMaxPerTxRaw: parsed.data.policyMaxPerTxRaw
        ? BigInt(parsed.data.policyMaxPerTxRaw)
        : undefined,
    });
    return noStoreJson(result as unknown as Record<string, unknown>, 200);
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Failed to scrape target invoice.";
    return noStoreJson({ ok: false, error: message }, 400);
  }
}
