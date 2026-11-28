import type {
  Commitment,
  Connection,
  ConnectionConfig,
  RpcResponseAndContext,
  SignatureResult,
  SignatureStatus,
  TransactionConfirmationStrategy,
} from "@solana/web3.js";

const DEFAULT_RPC_BACKOFF_MS: readonly number[] = [350, 750, 1500, 2500];
const DEFAULT_POLL_INTERVALS_MS: readonly number[] = [800, 1200, 1600];
const DEFAULT_CONFIRM_TIMEOUT_MS = 60_000;
const BLOCK_HEIGHT_CHECK_INTERVAL_MS = 2_400;
const RETRYABLE_HTTP_STATUSES = new Set([429, 502, 503, 504]);

export interface RateLimitedRpcFetchOptions {
  readonly backoffMs?: readonly number[];
  readonly maxConcurrent?: number;
  readonly minSpacingMs?: number;
  readonly proxyPath?: string;
}

export interface ConfirmTransactionSafelyOptions {
  readonly timeoutMs?: number;
  readonly returnNullOnTimeout?: boolean;
  readonly abortSignal?: AbortSignal;
  readonly pollIntervalsMs?: readonly number[];
  readonly blockHeightCheckIntervalMs?: number;
}

function createAbortError(message = "The operation was aborted."): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function isRealHttpBrowser(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  const protocol = window.location?.protocol ?? "";
  if (!/^https?:$/i.test(protocol)) {
    return false;
  }
  if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)) {
    return false;
  }
  return true;
}

export function sleepWithAbort(
  ms: number,
  abortSignal?: AbortSignal,
): Promise<void> {
  if (abortSignal?.aborted) {
    return Promise.reject(createAbortError());
  }
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      abortSignal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    abortSignal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function parseRetryAfterMs(
  headerValue: string | null,
  minMs = 200,
  maxMs = 3000,
): number | null {
  if (!headerValue) {
    return null;
  }
  const trimmed = headerValue.trim();
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return null;
  }
  const seconds = Number.parseFloat(trimmed);
  if (!Number.isFinite(seconds) || seconds < 0) {
    return null;
  }
  const rawMs = Math.round(seconds * 1000);
  return Math.min(maxMs, Math.max(minMs, rawMs));
}

function extractErrorText(err: unknown, depth = 0): string {
  if (depth > 2 || err === null || err === undefined) {
    return "";
  }
  if (typeof err === "string") {
    return err;
  }
  if (err instanceof Error) {
    const causeText =
      "cause" in err && err.cause !== undefined
        ? ` ${extractErrorText(err.cause, depth + 1)}`
        : "";
    return `${err.name} ${err.message}${causeText}`;
  }
  if (typeof err === "object") {
    const record = err as Record<string, unknown>;
    const msg = typeof record.message === "string" ? record.message : "";
    const code = typeof record.code === "string" || typeof record.code === "number"
      ? String(record.code)
      : "";
    const status = typeof record.status === "number" ? String(record.status) : "";
    const cause =
      "cause" in record && record.cause !== undefined
        ? extractErrorText(record.cause, depth + 1)
        : "";
    return `${msg} ${code} ${status} ${cause}`.trim();
  }
  return String(err);
}

export function isTransientRpcError(err: unknown): boolean {
  if (err instanceof Error && err.name === "AbortError") {
    return true;
  }
  const text = extractErrorText(err);
  return (
    /\b429\b/.test(text) ||
    /-32005\b/.test(text) ||
    /too many requests/i.test(text) ||
    /rate[\s-]?limit/i.test(text) ||
    /connection rate limits exceeded/i.test(text) ||
    /\b(?:502|503|504)\b/.test(text) ||
    /ETIMEDOUT/i.test(text) ||
    /ECONNRESET/i.test(text) ||
    /ECONNREFUSED/i.test(text) ||
    /socket hang up/i.test(text) ||
    /fetch failed/i.test(text) ||
    /network\s*error/i.test(text) ||
    /AbortError/i.test(text)
  );
}

function computeJitteredBackoffMs(
  baseMs: number,
  retryAfterHeader: string | null,
): number {
  const jitter = 0.85 + Math.random() * 0.3;
  const jittered = Math.max(1, Math.round(baseMs * jitter));
  const retryAfterMs = parseRetryAfterMs(retryAfterHeader);
  if (retryAfterMs === null) {
    return jittered;
  }
  return Math.min(3000, Math.max(retryAfterMs, jittered));
}

let rpcCacheBypassDepth = 0;

export async function runWithRpcCacheBypass<T>(
  fn: () => Promise<T>,
): Promise<T> {
  rpcCacheBypassDepth += 1;
  try {
    return await fn();
  } finally {
    rpcCacheBypassDepth = Math.max(0, rpcCacheBypassDepth - 1);
  }
}

export function createRateLimitedRpcFetch(
  options?: RateLimitedRpcFetchOptions,
): NonNullable<ConnectionConfig["fetch"]>;
export function createRateLimitedRpcFetch(
  baseFetch?: typeof fetch,
  options?: RateLimitedRpcFetchOptions,
): NonNullable<ConnectionConfig["fetch"]>;
export function createRateLimitedRpcFetch(
  baseFetchOrOptions?: typeof fetch | RateLimitedRpcFetchOptions,
  maybeOptions: RateLimitedRpcFetchOptions = {},
): NonNullable<ConnectionConfig["fetch"]> {
  const baseFetch =
    typeof baseFetchOrOptions === "function" ? baseFetchOrOptions : undefined;
  const options =
    typeof baseFetchOrOptions === "function"
      ? maybeOptions
      : (baseFetchOrOptions ?? maybeOptions);

  const backoffMs = options.backoffMs ?? DEFAULT_RPC_BACKOFF_MS;
  const proxyPath = options.proxyPath?.trim() || undefined;
  const isBrowser = typeof window !== "undefined";
  const maxConcurrent = Math.max(
    1,
    options.maxConcurrent ?? (isBrowser ? 3 : 8),
  );
  const minSpacingMs = Math.max(
    0,
    options.minSpacingMs ?? (isBrowser ? 40 : 0),
  );

  let inFlight = 0;
  let lastStartAt = 0;
  const waiters: Array<() => void> = [];

  const acquireSlot = async (abortSignal?: AbortSignal): Promise<void> => {
    if (abortSignal?.aborted) {
      throw createAbortError();
    }
    while (inFlight >= maxConcurrent) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          const idx = waiters.indexOf(wake);
          if (idx >= 0) {
            waiters.splice(idx, 1);
          }
          reject(createAbortError());
        };
        const wake = () => {
          abortSignal?.removeEventListener("abort", onAbort);
          resolve();
        };
        waiters.push(wake);
        abortSignal?.addEventListener("abort", onAbort, { once: true });
      });
    }

    inFlight += 1;
    try {
      if (minSpacingMs > 0) {
        const now = Date.now();
        const waitForSpacing = lastStartAt + minSpacingMs - now;
        lastStartAt = Math.max(now, lastStartAt + minSpacingMs);
        if (waitForSpacing > 0) {
          await sleepWithAbort(waitForSpacing, abortSignal);
        }
      }
    } catch (err) {
      inFlight = Math.max(0, inFlight - 1);
      const next = waiters.shift();
      next?.();
      throw err;
    }
  };

  const releaseSlot = () => {
    inFlight = Math.max(0, inFlight - 1);
    const next = waiters.shift();
    next?.();
  };

  return async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> => {
    const fetchImpl = baseFetch ?? globalThis.fetch;
    const isRequestObj = typeof Request !== "undefined" && input instanceof Request;
    const method = (
      init?.method ??
      (isRequestObj ? input.method : "GET")
    ).toUpperCase();
    const shouldPace = method === "POST";
    const signal = init?.signal ?? (isRequestObj ? input.signal : undefined);

    let targetInput: Parameters<typeof fetch>[0] = input;
    let targetInit: Parameters<typeof fetch>[1] = init;

    if (proxyPath && method === "POST" && isRealHttpBrowser()) {
      targetInput = proxyPath;
      const rawHeaders = init?.headers ?? (isRequestObj ? input.headers : undefined);
      let nextHeaders = rawHeaders;
      if (rpcCacheBypassDepth > 0) {
        const headers = new Headers(rawHeaders);
        headers.set("x-znr-bypass-cache", "1");
        nextHeaders = headers;
      }
      if (isRequestObj) {
        const bodyText =
          init?.body !== undefined ? init.body : await input.clone().text();
        targetInit = {
          method: "POST",
          headers: nextHeaders,
          body: bodyText,
          signal,
          credentials: init?.credentials ?? "same-origin",
        };
      } else {
        targetInit = {
          ...init,
          method: "POST",
          headers: nextHeaders,
          credentials: init?.credentials ?? "same-origin",
        };
      }
    }

    for (let attempt = 0; attempt <= backoffMs.length; attempt++) {
      if (signal?.aborted) {
        throw createAbortError();
      }

      if (shouldPace) {
        await acquireSlot(signal);
      }

      let response: Response;
      try {
        response = await fetchImpl(targetInput, targetInit);
      } catch (err) {
        if (shouldPace) {
          releaseSlot();
        }
        const canRetryErr =
          attempt < backoffMs.length &&
          !signal?.aborted &&
          isTransientRpcError(err);
        if (!canRetryErr) {
          throw err;
        }
        const waitMs = computeJitteredBackoffMs(backoffMs[attempt]!, null);
        await sleepWithAbort(waitMs, signal);
        continue;
      }

      if (shouldPace) {
        releaseSlot();
      }

      if (
        !RETRYABLE_HTTP_STATUSES.has(response.status) ||
        attempt >= backoffMs.length
      ) {
        return response;
      }

      const retryAfterHeader = response.headers?.get?.("retry-after") ?? null;
      void response.body?.cancel?.().catch(() => {});
      const waitMs = computeJitteredBackoffMs(
        backoffMs[attempt]!,
        retryAfterHeader,
      );
      await sleepWithAbort(waitMs, signal);
    }

    // Unreachable, satisfies TypeScript exhaustiveness cleanly.
    return fetchImpl(targetInput, targetInit);
  };
}

function isCommitmentSatisfied(
  status: SignatureStatus,
  commitment: Commitment,
): boolean {
  const conf = status.confirmationStatus;
  if (conf === undefined || conf === null) {
    if (commitment === "processed") {
      return (
        status.err !== null ||
        status.confirmations === null ||
        status.confirmations > 0
      );
    }
    if (commitment === "finalized") {
      return status.confirmations === null;
    }
    return (
      status.confirmations === null ||
      (typeof status.confirmations === "number" && status.confirmations > 0)
    );
  }

  if (commitment === "processed") {
    return (
      conf === "processed" ||
      conf === "confirmed" ||
      conf === "finalized" ||
      status.err !== null
    );
  }
  if (commitment === "finalized") {
    return conf === "finalized";
  }
  return conf === "confirmed" || conf === "finalized";
}

export async function confirmTransactionSafely(
  connection: Connection,
  strategy: TransactionConfirmationStrategy,
  commitment: Commitment,
  options: ConfirmTransactionSafelyOptions & { readonly returnNullOnTimeout: true },
): Promise<RpcResponseAndContext<SignatureResult> | null>;
export async function confirmTransactionSafely(
  connection: Connection,
  strategy: TransactionConfirmationStrategy,
  commitment?: Commitment,
  options?: ConfirmTransactionSafelyOptions & {
    readonly returnNullOnTimeout?: false;
  },
): Promise<RpcResponseAndContext<SignatureResult>>;
export async function confirmTransactionSafely(
  connection: Connection,
  strategy: TransactionConfirmationStrategy,
  commitment: Commitment = "confirmed",
  options: ConfirmTransactionSafelyOptions = {},
): Promise<RpcResponseAndContext<SignatureResult> | null> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_CONFIRM_TIMEOUT_MS;
  const returnNullOnTimeout = options.returnNullOnTimeout === true;
  const abortSignal = options.abortSignal;

  if (abortSignal?.aborted) {
    throw createAbortError();
  }

  const hasPollingApis =
    typeof connection.getSignatureStatuses === "function" &&
    typeof connection.getBlockHeight === "function";

  if (!hasPollingApis) {
    const confirmPromise = Promise.resolve(
      connection.confirmTransaction(strategy, commitment),
    );
    if (!options.timeoutMs && !abortSignal) {
      return confirmPromise;
    }
    // Keep any rejection on the losing branch caught so it never becomes unhandled.
    confirmPromise.catch(() => {});
    return await new Promise<RpcResponseAndContext<SignatureResult> | null>(
      (resolve, reject) => {
        let done = false;
        const cleanup = () => {
          if (timer !== null) {
            clearTimeout(timer);
          }
          abortSignal?.removeEventListener("abort", onAbort);
        };
        const onAbort = () => {
          if (done) return;
          done = true;
          cleanup();
          reject(createAbortError());
        };
        const timer = options.timeoutMs
          ? setTimeout(() => {
              if (done) return;
              done = true;
              cleanup();
              if (returnNullOnTimeout) {
                resolve(null);
              } else {
                reject(
                  new Error(
                    `Transaction confirmation timed out after ${timeoutMs}ms (${strategy.signature}).`,
                  ),
                );
              }
            }, timeoutMs)
          : null;
        abortSignal?.addEventListener("abort", onAbort, { once: true });
        confirmPromise.then(
          (res) => {
            if (done) return;
            done = true;
            cleanup();
            resolve(res);
          },
          (err: unknown) => {
            if (done) return;
            done = true;
            cleanup();
            reject(err);
          },
        );
      },
    );
  }

  const pollIntervals = options.pollIntervalsMs ?? DEFAULT_POLL_INTERVALS_MS;
  const blockHeightCheckIntervalMs =
    options.blockHeightCheckIntervalMs ?? BLOCK_HEIGHT_CHECK_INTERVAL_MS;
  const deadlineAt = Date.now() + timeoutMs;

  let settled = false;
  let subId: number | null = null;
  let sigEventResult: RpcResponseAndContext<SignatureResult> | null = null;
  let notifySignatureEvent: (() => void) | null = null;

  const sigEventPromise = new Promise<void>((resolve) => {
    notifySignatureEvent = resolve;
  });

  if (typeof connection.onSignature === "function") {
    try {
      subId = connection.onSignature(
        strategy.signature,
        (result, context) => {
          sigEventResult = { context, value: result };
          notifySignatureEvent?.();
        },
        commitment,
      );
    } catch {
      subId = null;
    }
  }

  try {
    let pollIdx = 0;
    let lastBlockHeightCheckAt = 0;

    while (!settled) {
      if (abortSignal?.aborted) {
        throw createAbortError();
      }
      if (sigEventResult) {
        settled = true;
        return sigEventResult;
      }

      const now = Date.now();
      if (now >= deadlineAt) {
        if (returnNullOnTimeout) {
          settled = true;
          return null;
        }
        throw new Error(
          `Transaction confirmation timed out after ${timeoutMs}ms (${strategy.signature}).`,
        );
      }

      try {
        const statusRes = await connection.getSignatureStatuses([
          strategy.signature,
        ]);
        const status = statusRes.value?.[0] ?? null;
        if (status && isCommitmentSatisfied(status, commitment)) {
          settled = true;
          return {
            context: statusRes.context,
            value: { err: status.err },
          };
        }
      } catch (err) {
        if (!isTransientRpcError(err)) {
          throw err;
        }
      }

      if (sigEventResult) {
        settled = true;
        return sigEventResult;
      }

      const lastValidBlockHeight =
        "lastValidBlockHeight" in strategy &&
        typeof strategy.lastValidBlockHeight === "number"
          ? strategy.lastValidBlockHeight
          : null;
      const afterStatusNow = Date.now();
      if (
        lastValidBlockHeight !== null &&
        afterStatusNow - lastBlockHeightCheckAt >= blockHeightCheckIntervalMs
      ) {
        lastBlockHeightCheckAt = afterStatusNow;
        try {
          const currentBlockHeight =
            await connection.getBlockHeight(commitment);
          if (currentBlockHeight > lastValidBlockHeight) {
            // One final status check in case confirmation landed on the boundary block.
            try {
              const finalCheck = await connection.getSignatureStatuses([
                strategy.signature,
              ]);
              const finalStatus = finalCheck.value?.[0] ?? null;
              if (
                finalStatus &&
                isCommitmentSatisfied(finalStatus, commitment)
              ) {
                settled = true;
                return {
                  context: finalCheck.context,
                  value: { err: finalStatus.err },
                };
              }
            } catch (finalErr) {
              if (!isTransientRpcError(finalErr)) {
                throw finalErr;
              }
            }

            if (returnNullOnTimeout) {
              settled = true;
              return null;
            }
            throw new Error(
              `Transaction expired: block height ${currentBlockHeight} exceeded lastValidBlockHeight ${lastValidBlockHeight} (${strategy.signature}).`,
            );
          }
        } catch (err) {
          if (!isTransientRpcError(err)) {
            throw err;
          }
        }
      }

      if (sigEventResult) {
        settled = true;
        return sigEventResult;
      }

      const remainingMs = deadlineAt - Date.now();
      if (remainingMs <= 0) {
        if (returnNullOnTimeout) {
          settled = true;
          return null;
        }
        throw new Error(
          `Transaction confirmation timed out after ${timeoutMs}ms (${strategy.signature}).`,
        );
      }

      const baseInterval =
        pollIntervals[Math.min(pollIdx, pollIntervals.length - 1)] ?? 1200;
      pollIdx += 1;
      const waitMs = Math.min(baseInterval, remainingMs);

      await new Promise<void>((resolve, reject) => {
        if (abortSignal?.aborted) {
          reject(createAbortError());
          return;
        }
        let waitDone = false;
        const finishWait = (err?: unknown) => {
          if (waitDone) return;
          waitDone = true;
          clearTimeout(timer);
          abortSignal?.removeEventListener("abort", onAbort);
          if (err !== undefined) {
            reject(err);
          } else {
            resolve();
          }
        };
        const onAbort = () => finishWait(createAbortError());
        const timer = setTimeout(() => finishWait(), waitMs);
        abortSignal?.addEventListener("abort", onAbort, { once: true });
        void sigEventPromise.then(() => finishWait());
      });
    }

    return null;
  } finally {
    settled = true;
    if (
      subId !== null &&
      typeof connection.removeSignatureListener === "function"
    ) {
      await connection.removeSignatureListener(subId).catch(() => {});
    }
  }
}
