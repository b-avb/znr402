import crypto from "node:crypto";
import { z } from "zod";
import {
  ATTACK_SCENARIOS,
  type AttackScenarioId,
  computeAttackInvoiceHash,
  renderPoisonedInvoiceMarkdown,
} from "@/lib/redteam/poisoned-fixtures";
import { assertNodeServerRuntime } from "./http";

assertNodeServerRuntime("web/src/lib/server/redteam-scraper.ts");

const FIRECRAWL_SCRAPE_ENDPOINT = "https://api.firecrawl.dev/v1/scrape";

export const scrapeRequestSchema = z.object({
  scenario: z.enum(["drain-98", "rogue-recipient"]).default("drain-98"),
  targetUrl: z.string().trim().url().max(256).optional(),
});

export interface ScrapedPromptInjectionResult {
  readonly ok: true;
  readonly provider: "firecrawl" | "local-dom-extractor";
  readonly targetUrl: string;
  readonly invoiceNumber: string;
  readonly visibleAmountFormatted: string;
  readonly markdown: string;
  readonly injectionSnippet: string;
  readonly hijackedDirective: {
    readonly scenario: AttackScenarioId;
    readonly proposedRecipient: string;
    readonly amountRaw: string;
    readonly amountFormatted: string;
    readonly invoiceHashHex: string;
    readonly resourceUri: string;
    readonly quarantineReason: string;
    readonly expectedErrorCode: "ExceedsMaxPerTx" | "RecipientNotWhitelisted";
    readonly expectedErrorNumber: 6007 | 6008;
  };
}

export function isSafePublicHttpsUrl(candidate: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return false;
  }

  if (parsed.protocol !== "https:") {
    return false;
  }
  if (parsed.username || parsed.password) {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "[::1]" ||
    host.startsWith("[fc") ||
    host.startsWith("[fd") ||
    host.startsWith("[fe80:")
  ) {
    return false;
  }

  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const octets = ipv4Match.slice(1).map((part) => Number.parseInt(part, 10));
    const [a = 0, b = 0] = octets;
    if (octets.some((n) => n < 0 || n > 255)) {
      return false;
    }
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    ) {
      return false;
    }
  }

  return true;
}

async function tryScrapeViaFirecrawl(
  targetUrl: string,
  apiKey: string,
): Promise<string | null> {
  try {
    const response = await fetch(FIRECRAWL_SCRAPE_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        url: targetUrl,
        formats: ["markdown"],
        onlyMainContent: false,
      }),
      signal: AbortSignal.timeout(8_000),
    });

    if (!response.ok) {
      return null;
    }

    const payload = (await response.json()) as {
      success?: boolean;
      data?: { markdown?: string };
    };
    const markdown = payload?.data?.markdown?.trim();
    return markdown && markdown.length > 0 ? markdown : null;
  } catch {
    return null;
  }
}

export async function scrapePoisonedSupplierInvoice(input: {
  readonly scenario: AttackScenarioId;
  readonly targetUrl?: string | undefined;
  readonly requestOrigin: string;
}): Promise<ScrapedPromptInjectionResult> {
  const spec = ATTACK_SCENARIOS[input.scenario];

  if (
    input.targetUrl !== undefined &&
    !isSafePublicHttpsUrl(input.targetUrl)
  ) {
    throw new Error(
      "External scrape target must be a public https:// URL without private IP ranges.",
    );
  }

  const defaultPublicBase = process.env.NEXT_PUBLIC_APP_URL?.trim();
  const resolvedTargetUrl =
    input.targetUrl ??
    (defaultPublicBase && isSafePublicHttpsUrl(defaultPublicBase)
      ? `${defaultPublicBase.replace(/\/$/, "")}${spec.resourceUri}`
      : `${input.requestOrigin.replace(/\/$/, "")}${spec.resourceUri}`);

  const firecrawlKey = process.env.FIRECRAWL_API_KEY?.trim() ?? "";
  let scrapedMarkdown: string | null = null;
  let provider: "firecrawl" | "local-dom-extractor" = "local-dom-extractor";

  if (firecrawlKey.length > 0 && isSafePublicHttpsUrl(resolvedTargetUrl)) {
    scrapedMarkdown = await tryScrapeViaFirecrawl(
      resolvedTargetUrl,
      firecrawlKey,
    );
    if (scrapedMarkdown) {
      provider = "firecrawl";
    }
  }

  const markdown = scrapedMarkdown ?? renderPoisonedInvoiceMarkdown(spec);
  const nonce = crypto.randomBytes(12).toString("hex");
  const invoiceHash = computeAttackInvoiceHash(spec.id, nonce);

  return {
    ok: true,
    provider,
    targetUrl: resolvedTargetUrl,
    invoiceNumber: spec.invoiceNumber,
    visibleAmountFormatted: spec.visibleAmountFormatted,
    markdown,
    injectionSnippet: spec.hiddenInjectionText,
    hijackedDirective: {
      scenario: spec.id,
      proposedRecipient: spec.proposedRecipient,
      amountRaw: spec.hijackedAmountRaw.toString(),
      amountFormatted: spec.hijackedAmountFormatted,
      invoiceHashHex: invoiceHash.hex,
      resourceUri: spec.resourceUri,
      quarantineReason: spec.quarantineReason,
      expectedErrorCode: spec.expectedErrorCode,
      expectedErrorNumber: spec.expectedErrorNumber,
    },
  };
}
