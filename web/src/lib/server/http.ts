import { PublicKey } from "@solana/web3.js";
import { NextResponse } from "next/server";
import { z } from "zod";

export function assertNodeServerRuntime(modulePath: string): void {
  if (typeof window !== "undefined" && !process?.versions?.node) {
    throw new Error(`${modulePath} is a server-only module.`);
  }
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

export function getClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0]?.trim() || "unknown";
  }
  return request.headers.get("x-real-ip")?.trim() || "local";
}

export function checkSlidingRateLimit(
  buckets: Map<string, number[]>,
  bucketKey: string,
  maxRequests: number,
  windowMs = 60_000,
  nowMs = Date.now(),
): { readonly allowed: boolean; readonly retryAfterSec: number } {
  const existing = buckets.get(bucketKey) ?? [];
  const cutoff = nowMs - windowMs;
  const recent = existing.filter((ts) => ts > cutoff);

  if (recent.length >= maxRequests) {
    const oldest = recent[0] ?? nowMs;
    const retryAfterSec = Math.max(
      1,
      Math.ceil((oldest + windowMs - nowMs) / 1000),
    );
    buckets.set(bucketKey, recent);
    return { allowed: false, retryAfterSec };
  }

  recent.push(nowMs);
  buckets.set(bucketKey, recent);
  return { allowed: true, retryAfterSec: 0 };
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
