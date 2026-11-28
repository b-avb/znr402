import { NextResponse } from "next/server";
import {
  type RateLimitedRpcFetchOptions,
  createRateLimitedRpcFetch,
} from "@/lib/rpc-resilience";
import {
  assertNodeServerRuntime,
  checkSlidingRateLimit,
  getClientIp,
  getServerSolanaRpcUrl,
} from "@/lib/server/http";

assertNodeServerRuntime("web/src/lib/server/solana-rpc-proxy.ts");

export const MAX_RPC_BODY_BYTES = 64 * 1024;
export const MAX_RPC_BATCH_SIZE = 5;
export const READ_CACHE_TTL_MS = 1_500;
export const MAX_READ_CACHE_ENTRIES = 256;
const UPSTREAM_TIMEOUT_MS = 15_000;
const PROXY_RATE_LIMIT_MAX_PER_MIN = 600;
const RETRY_EXHAUSTED_STATUSES = new Set([429, 502, 503, 504]);

export const ALLOWED_SOLANA_RPC_METHODS = new Set<string>([
  "getAccountInfo",
  "getBalance",
  "getBlockHeight",
  "getEpochInfo",
  "getFeeForMessage",
  "getLatestBlockhash",
  "getMinimumBalanceForRentExemption",
  "getMultipleAccounts",
  "getProgramAccounts",
  "getSignatureStatuses",
  "getSlot",
  "getTokenAccountBalance",
  "getTransaction",
  "isBlockhashValid",
  "sendTransaction",
  "simulateTransaction",
  "getRecentPrioritizationFees",
  "getTokenAccountsByOwner",
]);

export const CACHEABLE_SOLANA_READ_METHODS = new Set<string>([
  "getProgramAccounts",
  "getMultipleAccounts",
  "getAccountInfo",
  "getBalance",
  "getTokenAccountBalance",
]);

type JsonRpcId = string | number | null;

export interface SanitizedJsonRpcRequest {
  readonly jsonrpc: "2.0";
  readonly id: JsonRpcId;
  readonly method: string;
  readonly params?: unknown;
}

interface CacheEntry {
  readonly payload: Record<string, unknown>;
  readonly expiresAtMs: number;
}

type UpstreamCallOutcome =
  | {
      readonly kind: "json";
      readonly status: number;
      readonly body: Record<string, unknown> | unknown[];
    }
  | {
      readonly kind: "rate_limited";
    }
  | {
      readonly kind: "invalid_upstream";
    };

interface ProxyGlobalState {
  readCache: Map<string, CacheEntry>;
  inFlight: Map<string, Promise<UpstreamCallOutcome>>;
  cacheEpoch: number;
  rateBuckets: Map<string, number[]>;
  sharedRpcFetch: ReturnType<typeof createRateLimitedRpcFetch> | null;
}

const PROXY_STATE_KEY = "__znr402SolanaRpcProxyState__";

function getProxyState(): ProxyGlobalState {
  const g = globalThis as unknown as Record<string, ProxyGlobalState | undefined>;
  if (!g[PROXY_STATE_KEY]) {
    g[PROXY_STATE_KEY] = {
      readCache: new Map<string, CacheEntry>(),
      inFlight: new Map<string, Promise<UpstreamCallOutcome>>(),
      cacheEpoch: 0,
      rateBuckets: new Map<string, number[]>(),
      sharedRpcFetch: null,
    };
  } else if (typeof g[PROXY_STATE_KEY]!.cacheEpoch !== "number") {
    g[PROXY_STATE_KEY]!.cacheEpoch = 0;
  }
  return g[PROXY_STATE_KEY]!;
}

export function clearSolanaRpcReadCache(): void {
  const state = getProxyState();
  state.cacheEpoch += 1;
  state.readCache.clear();
  state.inFlight.clear();
}

export function resetSolanaRpcProxyStateForTests(): void {
  const state = getProxyState();
  state.readCache.clear();
  state.inFlight.clear();
  state.cacheEpoch = 0;
  state.rateBuckets.clear();
  state.sharedRpcFetch = null;
}

function getSharedServerRpcFetch(): ReturnType<typeof createRateLimitedRpcFetch> {
  const state = getProxyState();
  if (!state.sharedRpcFetch) {
    state.sharedRpcFetch = createRateLimitedRpcFetch(undefined, {
      backoffMs: [350, 750, 1500, 2500],
      maxConcurrent: 4,
      minSpacingMs: 25,
    });
  }
  return state.sharedRpcFetch;
}

function noStoreJsonAny(body: unknown, status: number): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store, max-age=0",
    },
  });
}

function makeRateLimitedRpcError(id: JsonRpcId): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id,
    error: {
      code: -32005,
      message: "Solana RPC temporarily rate-limited",
    },
  };
}

function makeInvalidUpstreamRpcError(id: JsonRpcId): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id,
    error: {
      code: -32603,
      message: "Invalid response from upstream Solana RPC.",
    },
  };
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "undefined";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(",")}}`;
}

function buildReadCacheKey(
  rpcUrl: string,
  req: SanitizedJsonRpcRequest,
): string {
  return `${rpcUrl}::${req.method}::${stableStringify(req.params ?? null)}`;
}

function pruneExpiredAndCapCache(
  cache: Map<string, CacheEntry>,
  nowMs: number,
): void {
  for (const [key, entry] of cache.entries()) {
    if (entry.expiresAtMs <= nowMs) {
      cache.delete(key);
    }
  }
  while (cache.size >= MAX_READ_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    cache.delete(oldest);
  }
}

function validateSingleRpcItem(
  raw: unknown,
):
  | { readonly ok: true; readonly req: SanitizedJsonRpcRequest }
  | { readonly ok: false; readonly error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return {
      ok: false,
      error: "JSON-RPC request must be a JSON object.",
    };
  }
  const record = raw as Record<string, unknown>;
  if (record.jsonrpc !== "2.0") {
    return {
      ok: false,
      error: 'JSON-RPC "jsonrpc" field must equal "2.0".',
    };
  }
  if (typeof record.method !== "string" || record.method.length === 0) {
    return {
      ok: false,
      error: 'JSON-RPC "method" must be a non-empty string.',
    };
  }
  if (!ALLOWED_SOLANA_RPC_METHODS.has(record.method)) {
    return {
      ok: false,
      error: `JSON-RPC method "${record.method}" is not allowlisted.`,
    };
  }

  let normalizedId: JsonRpcId = null;
  if (record.id !== undefined && record.id !== null) {
    if (typeof record.id === "string") {
      normalizedId = record.id;
    } else if (typeof record.id === "number" && Number.isFinite(record.id)) {
      normalizedId = record.id;
    } else {
      return {
        ok: false,
        error: 'JSON-RPC "id" must be a string, finite number, or null.',
      };
    }
  }

  if (
    record.params !== undefined &&
    !Array.isArray(record.params) &&
    (typeof record.params !== "object" || record.params === null)
  ) {
    return {
      ok: false,
      error: 'JSON-RPC "params" must be an array or object when provided.',
    };
  }

  return {
    ok: true,
    req: {
      jsonrpc: "2.0",
      id: normalizedId,
      method: record.method,
      ...(record.params !== undefined ? { params: record.params } : {}),
    },
  };
}

async function readBoundedUtf8Body(
  request: Request,
  maxBytes: number,
): Promise<
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly status: 400 | 413; readonly error: string }
> {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const parsedLen = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      return {
        ok: false,
        status: 413,
        error: `JSON-RPC payload exceeds ${maxBytes} byte limit.`,
      };
    }
  }

  if (!request.body) {
    return {
      ok: false,
      status: 400,
      error: "JSON-RPC request body is required.",
    };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (!value) {
      continue;
    }
    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      void reader.cancel().catch(() => {});
      return {
        ok: false,
        status: 413,
        error: `JSON-RPC payload exceeds ${maxBytes} byte limit.`,
      };
    }
    chunks.push(value);
  }

  if (totalBytes === 0) {
    return {
      ok: false,
      status: 400,
      error: "JSON-RPC request body is empty.",
    };
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return {
    ok: true,
    text: new TextDecoder().decode(merged),
  };
}

function createTimeoutSignal(ms: number): {
  readonly signal: AbortSignal;
  readonly cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return {
    signal: controller.signal,
    cleanup: () => clearTimeout(timer),
  };
}

async function forwardUpstreamRpc(params: {
  readonly rpcUrl: string;
  readonly payload: SanitizedJsonRpcRequest | readonly SanitizedJsonRpcRequest[];
  readonly rpcFetch: ReturnType<typeof createRateLimitedRpcFetch>;
  readonly expectArray: boolean;
}): Promise<UpstreamCallOutcome> {
  const { rpcUrl, payload, rpcFetch, expectArray } = params;
  const { signal, cleanup } = createTimeoutSignal(UPSTREAM_TIMEOUT_MS);

  let response: Response;
  try {
    response = await rpcFetch(rpcUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal,
    });
  } catch {
    cleanup();
    return { kind: "rate_limited" };
  }

  if (RETRY_EXHAUSTED_STATUSES.has(response.status)) {
    void response.body?.cancel?.().catch(() => {});
    cleanup();
    return { kind: "rate_limited" };
  }

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    cleanup();
    return { kind: "invalid_upstream" };
  }
  cleanup();

  if (expectArray) {
    if (!Array.isArray(parsed)) {
      return { kind: "invalid_upstream" };
    }
    return { kind: "json", status: response.status, body: parsed };
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { kind: "invalid_upstream" };
  }

  return {
    kind: "json",
    status: response.status,
    body: parsed as Record<string, unknown>,
  };
}

export interface SolanaRpcProxyDeps {
  readonly baseFetch?: typeof fetch;
  readonly rpcFetchOptions?: RateLimitedRpcFetchOptions;
  readonly envOverride?: NodeJS.ProcessEnv;
  readonly nowMs?: () => number;
}

function isReadCacheBypassed(request: Request): boolean {
  const bypassHeader = request.headers
    .get("x-znr-bypass-cache")
    ?.trim()
    .toLowerCase();
  if (bypassHeader === "1" || bypassHeader === "true") {
    return true;
  }
  const cacheControl =
    request.headers.get("cache-control")?.toLowerCase() ?? "";
  return /\bno-cache\b/.test(cacheControl) || /\bno-store\b/.test(cacheControl);
}

function isJsonRpcSuccessResult(body: unknown): body is Record<string, unknown> {
  return (
    typeof body === "object" &&
    body !== null &&
    !Array.isArray(body) &&
    "result" in body &&
    !("error" in body)
  );
}

export async function handleSolanaRpcProxyRequest(
  request: Request,
  deps: SolanaRpcProxyDeps = {},
): Promise<NextResponse> {
  const state = getProxyState();
  const nowMs = deps.nowMs ? deps.nowMs() : Date.now();

  const bodyRead = await readBoundedUtf8Body(request, MAX_RPC_BODY_BYTES);
  if (!bodyRead.ok) {
    return noStoreJsonAny(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: bodyRead.error },
      },
      bodyRead.status,
    );
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(bodyRead.text);
  } catch {
    return noStoreJsonAny(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Invalid JSON-RPC request body." },
      },
      400,
    );
  }

  let validatedSingle: SanitizedJsonRpcRequest | null = null;
  let validatedBatch: SanitizedJsonRpcRequest[] | null = null;

  if (Array.isArray(parsedRaw)) {
    if (parsedRaw.length === 0 || parsedRaw.length > MAX_RPC_BATCH_SIZE) {
      return noStoreJsonAny(
        {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32600,
            message: `JSON-RPC batch must contain 1 to ${MAX_RPC_BATCH_SIZE} requests.`,
          },
        },
        400,
      );
    }
    const items: SanitizedJsonRpcRequest[] = [];
    for (const item of parsedRaw) {
      const check = validateSingleRpcItem(item);
      if (!check.ok) {
        return noStoreJsonAny(
          {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32600, message: check.error },
          },
          400,
        );
      }
      items.push(check.req);
    }
    validatedBatch = items;
  } else {
    const check = validateSingleRpcItem(parsedRaw);
    if (!check.ok) {
      return noStoreJsonAny(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: check.error },
        },
        400,
      );
    }
    validatedSingle = check.req;
  }

  const clientIp = getClientIp(request);
  const rateCheck = checkSlidingRateLimit(
    state.rateBuckets,
    `rpc-proxy:${clientIp}`,
    PROXY_RATE_LIMIT_MAX_PER_MIN,
    60_000,
    nowMs,
  );
  if (!rateCheck.allowed) {
    if (validatedBatch) {
      return noStoreJsonAny(
        validatedBatch.map((item) => makeRateLimitedRpcError(item.id)),
        200,
      );
    }
    return noStoreJsonAny(
      makeRateLimitedRpcError(validatedSingle?.id ?? null),
      200,
    );
  }

  const rpcUrl = getServerSolanaRpcUrl(deps.envOverride);
  const rpcFetch = deps.baseFetch
    ? createRateLimitedRpcFetch(deps.baseFetch, deps.rpcFetchOptions)
    : getSharedServerRpcFetch();

  if (validatedBatch) {
    const outcome = await forwardUpstreamRpc({
      rpcUrl,
      payload: validatedBatch,
      rpcFetch,
      expectArray: true,
    });
    if (outcome.kind === "rate_limited") {
      return noStoreJsonAny(
        validatedBatch.map((item) => makeRateLimitedRpcError(item.id)),
        200,
      );
    }
    if (outcome.kind === "invalid_upstream") {
      return noStoreJsonAny(makeInvalidUpstreamRpcError(null), 502);
    }
    if (outcome.status === 200 && Array.isArray(outcome.body)) {
      const batchBodies = outcome.body;
      if (
        validatedBatch.some(
          (item, idx) =>
            item.method === "sendTransaction" &&
            isJsonRpcSuccessResult(batchBodies[idx]),
        )
      ) {
        clearSolanaRpcReadCache();
      }
    }
    return noStoreJsonAny(outcome.body, outcome.status);
  }

  const singleReq = validatedSingle!;
  const isCacheable = CACHEABLE_SOLANA_READ_METHODS.has(singleReq.method);
  const bypassCache = isCacheable && isReadCacheBypassed(request);

  if (!isCacheable || bypassCache) {
    const outcome = await forwardUpstreamRpc({
      rpcUrl,
      payload: singleReq,
      rpcFetch,
      expectArray: false,
    });
    if (outcome.kind === "rate_limited") {
      return noStoreJsonAny(makeRateLimitedRpcError(singleReq.id), 200);
    }
    if (outcome.kind === "invalid_upstream") {
      return noStoreJsonAny(makeInvalidUpstreamRpcError(singleReq.id), 502);
    }
    if (
      singleReq.method === "sendTransaction" &&
      outcome.status === 200 &&
      isJsonRpcSuccessResult(outcome.body)
    ) {
      clearSolanaRpcReadCache();
    }
    return noStoreJsonAny(outcome.body, outcome.status);
  }

  const cacheKey = buildReadCacheKey(rpcUrl, singleReq);
  const cached = state.readCache.get(cacheKey);
  if (cached && cached.expiresAtMs > nowMs) {
    return noStoreJsonAny({ ...cached.payload, id: singleReq.id }, 200);
  }
  if (cached) {
    state.readCache.delete(cacheKey);
  }

  let sharedPromise = state.inFlight.get(cacheKey);
  if (!sharedPromise) {
    const requestEpoch = state.cacheEpoch;
    sharedPromise = forwardUpstreamRpc({
      rpcUrl,
      payload: singleReq,
      rpcFetch,
      expectArray: false,
    }).then((outcome) => {
      if (
        state.cacheEpoch === requestEpoch &&
        outcome.kind === "json" &&
        outcome.status === 200 &&
        isJsonRpcSuccessResult(outcome.body)
      ) {
        const writeNowMs = deps.nowMs ? deps.nowMs() : Date.now();
        pruneExpiredAndCapCache(state.readCache, writeNowMs);
        state.readCache.set(cacheKey, {
          payload: outcome.body,
          expiresAtMs: writeNowMs + READ_CACHE_TTL_MS,
        });
      }
      return outcome;
    });

    state.inFlight.set(cacheKey, sharedPromise);
    void sharedPromise.finally(() => {
      if (state.inFlight.get(cacheKey) === sharedPromise) {
        state.inFlight.delete(cacheKey);
      }
    });
  }

  const outcome = await sharedPromise;
  if (outcome.kind === "rate_limited") {
    return noStoreJsonAny(makeRateLimitedRpcError(singleReq.id), 200);
  }
  if (outcome.kind === "invalid_upstream") {
    return noStoreJsonAny(makeInvalidUpstreamRpcError(singleReq.id), 502);
  }
  if (!Array.isArray(outcome.body)) {
    return noStoreJsonAny(
      { ...outcome.body, id: singleReq.id },
      outcome.status,
    );
  }
  return noStoreJsonAny(outcome.body, outcome.status);
}
