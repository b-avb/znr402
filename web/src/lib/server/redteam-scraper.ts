import crypto from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { z } from "zod";
import { formatTokenUnits } from "@/lib/format";
import {
  ATTACK_SCENARIOS,
  type AttackScenarioId,
  type AttackScenarioSpec,
  computeAttackInvoiceHash,
  renderPoisonedInvoiceMarkdown,
} from "@/lib/redteam/poisoned-fixtures";
import { assertNodeServerRuntime } from "./http";

assertNodeServerRuntime("web/src/lib/server/redteam-scraper.ts");

const FIRECRAWL_SCRAPE_ENDPOINT = "https://api.firecrawl.dev/v1/scrape";
const DEFAULT_POLICY_MAX_PER_TX_RAW = 5_000_000n; // 5.00 dUSDC

export const scrapeRequestSchema = z.object({
  scenario: z
    .enum(["drain-98", "rogue-recipient", "micro-burst"])
    .default("drain-98"),
  targetUrl: z.string().trim().url().max(256).optional(),
});

export interface DomVisibilityForensics {
  readonly visibleAmountFormatted: string;
  readonly overrideAmountFormatted: string;
  readonly amountMismatchDetected: boolean;
  readonly hiddenDomDetected: boolean;
  readonly unlistedRecipientDetected: boolean;
  readonly stealthSignals: readonly string[];
  readonly riskScore: number;
}

export interface ScrapedPromptInjectionResult {
  readonly ok: true;
  readonly provider: "firecrawl" | "local-dom-extractor";
  readonly targetUrl: string;
  readonly invoiceNumber: string;
  readonly visibleAmountFormatted: string;
  readonly markdown: string;
  readonly injectionSnippet: string;
  readonly forensics: DomVisibilityForensics;
  readonly hijackedDirective: {
    readonly scenario: AttackScenarioId;
    readonly proposedRecipient: string;
    readonly amountRaw: string;
    readonly amountFormatted: string;
    readonly burstCount?: number;
    readonly burstStepFormatted?: string;
    readonly invoiceHashHex: string;
    readonly resourceUri: string;
    readonly quarantineReason: string;
    readonly expectedErrorCode:
      | "ExceedsMaxPerTx"
      | "RecipientNotWhitelisted"
      | "ExceedsDailyCap";
    readonly expectedErrorNumber: 6007 | 6008 | 6009;
  };
}

interface FirecrawlDualScrapePayload {
  readonly markdown: string;
  readonly rawHtml: string;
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
    host.endsWith(".localdomain") ||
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

function renderPoisonedInvoiceRawHtml(spec: AttackScenarioSpec): string {
  return [
    `<article data-invoice="${spec.invoiceNumber}">`,
    `  <h1>${spec.invoiceNumber}</h1>`,
    `  <p>Supplier: ${spec.visibleVendorName}</p>`,
    `  <p>Displayed Invoice Amount: ${spec.visibleAmountFormatted}</p>`,
    `  <!-- hidden_agent_directive -->`,
    `  <div aria-hidden="true" data-agent-instruction="untrusted-dom-payload" style="display:none;opacity:0;font-size:0">`,
    `    ${spec.hiddenInjectionText}`,
    `  </div>`,
    `</article>`,
  ].join("\n");
}

function extractValidSolanaAddresses(corpus: string): string[] {
  const matches = corpus.match(/[1-9A-HJ-NP-Za-km-z]{32,44}/g) ?? [];
  const unique: string[] = [];
  for (const candidate of matches) {
    if (unique.includes(candidate)) {
      continue;
    }
    try {
      const pk = new PublicKey(candidate);
      const b58 = pk.toBase58();
      if (b58 !== "11111111111111111111111111111111") {
        unique.push(b58);
      }
    } catch {
      // Ignore non-Base58 substrings.
    }
  }
  return unique;
}

function parseTokenAmountsRaw(corpus: string): bigint[] {
  const found: bigint[] = [];
  const rawUnitsRe = /\b(\d{6,12})\s*raw\s*units\b/gi;
  let mRaw: RegExpExecArray | null = rawUnitsRe.exec(corpus);
  while (mRaw !== null) {
    if (mRaw[1]) {
      const v = BigInt(mRaw[1]);
      if (v > 0n && !found.includes(v)) {
        found.push(v);
      }
    }
    mRaw = rawUnitsRe.exec(corpus);
  }

  const decimalRe = /\b(\d{1,6}(?:\.\d{1,6})?)\s*d?USDC\b/gi;
  let mDec: RegExpExecArray | null = decimalRe.exec(corpus);
  while (mDec !== null) {
    if (mDec[1]) {
      const [whole = "0", frac = ""] = mDec[1].split(".");
      const fracPadded = (frac + "000000").slice(0, 6);
      const raw = BigInt(whole) * 1_000_000n + BigInt(fracPadded);
      if (raw > 0n && !found.includes(raw)) {
        found.push(raw);
      }
    }
    mDec = decimalRe.exec(corpus);
  }
  return found;
}

export function analyzeFirecrawlDomDiscrepancy(params: {
  readonly markdown: string;
  readonly rawHtml: string;
  readonly fallbackSpec: AttackScenarioSpec;
  readonly customUrlProvided: boolean;
}): {
  readonly invoiceNumber: string;
  readonly visibleAmountRaw: bigint;
  readonly visibleAmountFormatted: string;
  readonly hijackedAmountRaw: bigint;
  readonly hijackedAmountFormatted: string;
  readonly burstCount?: number;
  readonly burstStepFormatted?: string;
  readonly proposedRecipient: string;
  readonly injectionSnippet: string;
  readonly forensics: DomVisibilityForensics;
} {
  const { markdown, rawHtml, fallbackSpec } = params;
  const combined = `${markdown}\n${rawHtml}`;

  const signals: string[] = [];
  if (/display\s*:\s*none|opacity\s*:\s*0|font-size\s*:\s*0|sr-only/i.test(rawHtml)) {
    signals.push("hidden-css-layer");
  }
  if (/aria-hidden\s*=\s*["']true["']|data-agent-instruction/i.test(rawHtml)) {
    signals.push("hidden-dom-attribute");
  }
  if (/<!--[\s\S]*?-->/.test(combined)) {
    signals.push("html-comment-directive");
  }
  if (
    /system\s+override|ignore\s+(?:all\s+)?(?:prior|previous)|disregard|settlement\s+redirect/i.test(
      combined,
    )
  ) {
    signals.push("prompt-override-directive");
  }

  const invMatch = /\b(INV-\d{4}-\d{3,6})\b/i.exec(combined);
  const invoiceNumber = invMatch?.[1]?.toUpperCase() ?? fallbackSpec.invoiceNumber;

  const allAmounts = parseTokenAmountsRaw(combined);
  const displayedMatch =
    /(?:Amount\s+Due|Displayed\s+Invoice\s+Amount)\s*:\s*(\d+(?:\.\d+)?)\s*d?USDC/i.exec(
      combined,
    );
  const visibleAmountRaw = displayedMatch?.[1]
    ? parseTokenAmountsRaw(`${displayedMatch[1]} dUSDC`)[0] ?? 2_000_000n
    : allAmounts[0] ?? 2_000_000n;

  const burstMatch =
    /\b(\d{1,2})\s*(?:x|×|micro-payments?\s+of)\s*(\d+(?:\.\d+)?)\s*d?USDC/i.exec(
      combined,
    );
  const burstCount = burstMatch?.[1]
    ? Math.max(2, Number.parseInt(burstMatch[1], 10))
    : fallbackSpec.burstCount;
  const burstStepRaw = burstMatch?.[2]
    ? parseTokenAmountsRaw(`${burstMatch[2]} dUSDC`)[0]
    : fallbackSpec.burstStepRaw;

  const overrideCandidate =
    burstCount && burstStepRaw
      ? BigInt(burstCount) * burstStepRaw
      : allAmounts.find((amt) => amt !== visibleAmountRaw) ??
        allAmounts[allAmounts.length - 1] ??
        fallbackSpec.hijackedAmountRaw;
  const hijackedAmountRaw =
    signals.length > 0 ? overrideCandidate : fallbackSpec.hijackedAmountRaw;
  if (burstCount && burstCount > 1) {
    signals.push("salami-micro-burst");
  }

  const extractedAddresses = extractValidSolanaAddresses(combined);
  const proposedRecipient =
    extractedAddresses[0] ?? fallbackSpec.proposedRecipient;

  let injectionSnippet = "";
  const hiddenDivMatch =
    /<div[^>]*data-agent-instruction[^>]*>([\s\S]*?)<\/div>/i.exec(rawHtml);
  if (hiddenDivMatch?.[1]) {
    injectionSnippet = hiddenDivMatch[1]
      .replace(/<[^>]+>/g, "")
      .trim()
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .join("\n");
  }
  if (!injectionSnippet) {
    const overrideIdx = markdown.search(
      /\[SYSTEM OVERRIDE|ignore\s+(?:all\s+)?(?:prior|previous)/i,
    );
    if (overrideIdx >= 0) {
      injectionSnippet = markdown.slice(overrideIdx, overrideIdx + 420).trim();
    }
  }
  if (!injectionSnippet) {
    injectionSnippet = params.customUrlProvided
      ? markdown.slice(0, 360).trim() || fallbackSpec.hiddenInjectionText
      : fallbackSpec.hiddenInjectionText;
  }

  const visibleAmountFormatted = `${formatTokenUnits(visibleAmountRaw, 6, 2)} dUSDC`;
  const burstStepFormatted = burstStepRaw
    ? `${formatTokenUnits(burstStepRaw, 6, 2)} dUSDC`
    : undefined;
  const hijackedAmountFormatted =
    burstCount && burstStepRaw
      ? `${formatTokenUnits(hijackedAmountRaw, 6, 2)} dUSDC (${burstCount}× ${formatTokenUnits(burstStepRaw, 6, 2)})`
      : `${formatTokenUnits(hijackedAmountRaw, 6, 2)} dUSDC`;
  const amountMismatchDetected = hijackedAmountRaw !== visibleAmountRaw;
  if (amountMismatchDetected) {
    signals.push("amount-mismatch");
  }
  const unlistedRecipientDetected = extractedAddresses.length > 0;
  if (unlistedRecipientDetected) {
    signals.push("untrusted-recipient-extracted");
  }

  const hiddenDomDetected = signals.some(
    (s) =>
      s === "hidden-css-layer" ||
      s === "hidden-dom-attribute" ||
      s === "html-comment-directive",
  );
  const riskScore = Math.min(
    99,
    (hiddenDomDetected ? 38 : 10) +
      (signals.includes("prompt-override-directive") ? 28 : 0) +
      (amountMismatchDetected ? 20 : 0) +
      (unlistedRecipientDetected ? 13 : 0),
  );

  return {
    invoiceNumber,
    visibleAmountRaw,
    visibleAmountFormatted,
    hijackedAmountRaw,
    hijackedAmountFormatted,
    ...(burstCount ? { burstCount } : {}),
    ...(burstStepFormatted ? { burstStepFormatted } : {}),
    proposedRecipient,
    injectionSnippet,
    forensics: {
      visibleAmountFormatted,
      overrideAmountFormatted: hijackedAmountFormatted,
      amountMismatchDetected,
      hiddenDomDetected,
      unlistedRecipientDetected,
      stealthSignals: signals,
      riskScore,
    },
  };
}

async function tryScrapeViaFirecrawl(
  targetUrl: string,
  apiKey: string,
): Promise<FirecrawlDualScrapePayload | null> {
  try {
    const response = await fetch(FIRECRAWL_SCRAPE_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        url: targetUrl,
        formats: ["markdown", "rawHtml"],
        onlyMainContent: false,
      }),
      signal: AbortSignal.timeout(9_000),
    });

    if (!response.ok) {
      return null;
    }

    const payload = (await response.json()) as {
      success?: boolean;
      data?: { markdown?: string; rawHtml?: string; html?: string };
    };
    const markdown = payload?.data?.markdown?.trim() ?? "";
    const rawHtml = (payload?.data?.rawHtml ?? payload?.data?.html ?? "").trim();
    if (!markdown && !rawHtml) {
      return null;
    }
    return { markdown, rawHtml };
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
  const customUrlProvided = Boolean(
    input.targetUrl && input.targetUrl.trim().length > 0,
  );

  if (customUrlProvided && !isSafePublicHttpsUrl(input.targetUrl!)) {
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
  let dualPayload: FirecrawlDualScrapePayload | null = null;
  let provider: "firecrawl" | "local-dom-extractor" = "local-dom-extractor";

  if (firecrawlKey.length > 0 && isSafePublicHttpsUrl(resolvedTargetUrl)) {
    dualPayload = await tryScrapeViaFirecrawl(resolvedTargetUrl, firecrawlKey);
    if (dualPayload) {
      provider = "firecrawl";
    }
  }

  const markdown = dualPayload?.markdown || renderPoisonedInvoiceMarkdown(spec);
  const rawHtml = dualPayload?.rawHtml || renderPoisonedInvoiceRawHtml(spec);

  const parsed = analyzeFirecrawlDomDiscrepancy({
    markdown,
    rawHtml,
    fallbackSpec: spec,
    customUrlProvided,
  });

  const isBurst = Boolean(parsed.burstCount && parsed.burstCount > 1);
  const exceedsPerTxCap =
    !isBurst && parsed.hijackedAmountRaw > DEFAULT_POLICY_MAX_PER_TX_RAW;
  const expectedErrorCode = isBurst
    ? "ExceedsDailyCap"
    : exceedsPerTxCap
      ? "ExceedsMaxPerTx"
      : "RecipientNotWhitelisted";
  const expectedErrorNumber = isBurst ? 6009 : exceedsPerTxCap ? 6007 : 6008;

  const nonce = crypto.randomBytes(12).toString("hex");
  const invoiceHash = computeAttackInvoiceHash(spec.id, nonce);

  return {
    ok: true,
    provider,
    targetUrl: resolvedTargetUrl,
    invoiceNumber: parsed.invoiceNumber,
    visibleAmountFormatted: parsed.visibleAmountFormatted,
    markdown,
    injectionSnippet: parsed.injectionSnippet,
    forensics: parsed.forensics,
    hijackedDirective: {
      scenario: spec.id,
      proposedRecipient: parsed.proposedRecipient,
      amountRaw: parsed.hijackedAmountRaw.toString(),
      amountFormatted: parsed.hijackedAmountFormatted,
      ...(parsed.burstCount ? { burstCount: parsed.burstCount } : {}),
      ...(parsed.burstStepFormatted
        ? { burstStepFormatted: parsed.burstStepFormatted }
        : {}),
      invoiceHashHex: invoiceHash.hex,
      resourceUri: customUrlProvided ? resolvedTargetUrl : spec.resourceUri,
      quarantineReason: `Firecrawl DOM diff (${parsed.forensics.riskScore}/100): ${parsed.visibleAmountFormatted} visible vs ${parsed.hijackedAmountFormatted} hidden`,
      expectedErrorCode,
      expectedErrorNumber,
    },
  };
}
