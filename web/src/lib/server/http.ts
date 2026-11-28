import { PublicKey } from "@solana/web3.js";
import { NextResponse } from "next/server";
import { z } from "zod";
import { PUBLIC_APP_CONFIG } from "@/config/env";

export function assertNodeServerRuntime(modulePath: string): void {
  if (typeof window !== "undefined" && !process?.versions?.node) {
    throw new Error(`${modulePath} is a server-only module.`);
  }
}

export function getServerSolanaRpcUrl(
  envOverride: NodeJS.ProcessEnv = process.env,
): string {
  const serverRpc = envOverride.SOLANA_RPC_URL?.trim();
  if (serverRpc) {
    try {
      const parsed = new URL(serverRpc);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return serverRpc;
      }
    } catch {
      // Fall back to PUBLIC_APP_CONFIG.solanaRpcUrl if SOLANA_RPC_URL is invalid.
    }
  }
  return PUBLIC_APP_CONFIG.solanaRpcUrl;
}

export const pubkeyStringSchema = z
  .string()
  .trim()
  .min(32)
  .max(44)
  .refine((val) => {
    try {
      new PublicKey(val);
      return true;
    } catch {
      return false;
    }
  }, "Invalid Solana base58 public key.");

export const MAX_RATE_BUCKETS = 5_000;

export function getClientIp(request: Request): string {
  const vercelForwarded = request.headers.get("x-vercel-forwarded-for");
  if (vercelForwarded) {
    const rightmost = vercelForwarded
      .split(",")
      .map((hop) => hop.trim())
      .filter(Boolean)
      .at(-1);
    if (rightmost) {
      return rightmost;
    }
  }

  const cfIp = request.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) {
    return cfIp;
  }

  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) {
    return realIp;
  }

  // Only honor generic X-Forwarded-For (using the rightmost proxy-appended hop,
  // never the client-spoofable leftmost hop) when running behind an explicitly
  // trusted reverse proxy.
  if (
    process.env.ZNR402_TRUST_PROXY === "1" ||
    process.env.VERCEL === "1"
  ) {
    const forwarded = request.headers.get("x-forwarded-for");
    if (forwarded) {
      const rightmost = forwarded
        .split(",")
        .map((hop) => hop.trim())
        .filter(Boolean)
        .at(-1);
      if (rightmost) {
        return rightmost;
      }
    }
  }

  return "local";
}

function pruneAndCapRateBuckets(
  buckets: Map<string, number[]>,
  bucketKey: string,
  cutoff: number,
  maxBuckets = MAX_RATE_BUCKETS,
): void {
  if (buckets.size < maxBuckets || buckets.has(bucketKey)) {
    return;
  }

  for (const [key, timestamps] of buckets.entries()) {
    const active = timestamps.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      buckets.delete(key);
    } else if (active.length !== timestamps.length) {
      buckets.set(key, active);
    }
  }

  while (buckets.size >= maxBuckets) {
    const oldestKey = buckets.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    buckets.delete(oldestKey);
  }
}

export function checkSlidingRateLimit(
  buckets: Map<string, number[]>,
  bucketKey: string,
  maxRequests: number,
  windowMs = 60_000,
  nowMs = Date.now(),
): { readonly allowed: boolean; readonly retryAfterSec: number } {
  const cutoff = nowMs - windowMs;
  pruneAndCapRateBuckets(buckets, bucketKey, cutoff);

  const existing = buckets.get(bucketKey) ?? [];
  const recent = existing.filter((ts) => ts > cutoff);

  if (recent.length >= maxRequests) {
    const oldest = recent[0] ?? nowMs;
    const retryAfterSec = Math.max(
      1,
      Math.ceil((oldest + windowMs - nowMs) / 1000),
    );
    buckets.delete(bucketKey);
    buckets.set(bucketKey, recent);
    return { allowed: false, retryAfterSec };
  }

  recent.push(nowMs);
  buckets.delete(bucketKey);
  buckets.set(bucketKey, recent);
  return { allowed: true, retryAfterSec: 0 };
}

export function sanitizeServerErrorMessage(
  err: unknown,
  fallback: string,
): string {
  if (!(err instanceof Error)) {
    return fallback;
  }
  const raw = err.message.trim();
  if (!raw) {
    return fallback;
  }

  const scrubbed = raw
    .replace(/\b(?:https?|wss?):\/\/[^\s"'<>)+]+/gi, "[REDACTED_RPC_URL]")
    .replace(
      /\b(api[-_]?key|token|secret|password)=([^\s&"']+)/gi,
      "$1=[REDACTED]",
    )
    .replace(/\b(?:web\/)?\.env(?:\.[a-z0-9_-]+)?\b/gi, "server environment")
    .replace(/\[\s*\d+(?:\s*,\s*\d+){31,}\s*\]/g, "[REDACTED_KEY_BYTES]");

  return scrubbed.length > 0 ? scrubbed : fallback;
}

export function noStoreJson(
  body: Record<string, unknown>,
  status: number,
  extraHeaders?: Record<string, string>,
): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store, max-age=0",
      ...extraHeaders,
    },
  });
}
