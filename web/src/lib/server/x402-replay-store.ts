import { assertNodeServerRuntime } from "./http";

assertNodeServerRuntime("web/src/lib/server/x402-replay-store.ts");

const PENDING_LOCK_STALE_MS = 15_000;
const MAX_REPLAY_STORE_ENTRIES = 10_000;

export type ReplayEntryStatus = "pending" | "redeemed";

export interface ReplayEntry {
  readonly status: ReplayEntryStatus;
  readonly expiresAtSec: number;
  readonly acquiredAtMs: number;
}

export interface X402ReplayStore {
  tryAcquirePending(
    keys: readonly string[],
    nowSec: number,
    expiresAtSec: number,
    nowMs?: number,
  ):
    | { readonly ok: true }
    | {
        readonly ok: false;
        readonly reason: "already_redeemed" | "in_progress" | "store_full";
      };
  markRedeemed(
    keys: readonly string[],
    expiresAtSec: number,
    nowMs?: number,
  ): void;
  releasePending(keys: readonly string[]): void;
  clear(): void;
}

interface GlobalMerchantStoreState {
  readonly replayMap: Map<string, ReplayEntry>;
  readonly rateLimitBuckets: Map<string, number[]>;
}

const GLOBAL_STORE_SYMBOL = Symbol.for("aegis402.x402.merchantStore.v1");

function getGlobalMerchantStoreState(): GlobalMerchantStoreState {
  const host = globalThis as Record<
    symbol,
    GlobalMerchantStoreState | undefined
  >;
  const existing = host[GLOBAL_STORE_SYMBOL];
  if (existing) {
    return existing;
  }
  const created: GlobalMerchantStoreState = {
    replayMap: new Map<string, ReplayEntry>(),
    rateLimitBuckets: new Map<string, number[]>(),
  };
  host[GLOBAL_STORE_SYMBOL] = created;
  return created;
}

function pruneReplayMap(
  map: Map<string, ReplayEntry>,
  nowSec: number,
  nowMs: number,
): void {
  for (const [key, entry] of map.entries()) {
    if (
      (entry.status === "redeemed" && entry.expiresAtSec < nowSec) ||
      (entry.status === "pending" &&
        nowMs - entry.acquiredAtMs > PENDING_LOCK_STALE_MS)
    ) {
      map.delete(key);
    }
  }
}

export function getMerchantRateLimitBuckets(): Map<string, number[]> {
  return getGlobalMerchantStoreState().rateLimitBuckets;
}

export function createGlobalReplayStore(): X402ReplayStore {
  return {
    tryAcquirePending(keys, nowSec, expiresAtSec, nowMs = Date.now()) {
      const { replayMap } = getGlobalMerchantStoreState();
      pruneReplayMap(replayMap, nowSec, nowMs);

      for (const key of keys) {
        const existing = replayMap.get(key);
        if (existing) {
          return {
            ok: false,
            reason:
              existing.status === "redeemed"
                ? "already_redeemed"
                : "in_progress",
          };
        }
      }

      if (replayMap.size + keys.length > MAX_REPLAY_STORE_ENTRIES) {
        return { ok: false, reason: "store_full" };
      }

      const pendingEntry: ReplayEntry = {
        status: "pending",
        expiresAtSec,
        acquiredAtMs: nowMs,
      };
      for (const key of keys) {
        replayMap.set(key, pendingEntry);
      }
      return { ok: true };
    },

    markRedeemed(keys, expiresAtSec, nowMs = Date.now()) {
      const { replayMap } = getGlobalMerchantStoreState();
      const redeemedEntry: ReplayEntry = {
        status: "redeemed",
        expiresAtSec,
        acquiredAtMs: nowMs,
      };
      for (const key of keys) {
        replayMap.set(key, redeemedEntry);
      }
    },

    releasePending(keys) {
      const { replayMap } = getGlobalMerchantStoreState();
      for (const key of keys) {
        const entry = replayMap.get(key);
        if (entry?.status === "pending") {
          replayMap.delete(key);
        }
      }
    },

    clear() {
      getGlobalMerchantStoreState().replayMap.clear();
    },
  };
}

export function resetX402MerchantStateForTests(): void {
  const state = getGlobalMerchantStoreState();
  state.replayMap.clear();
  state.rateLimitBuckets.clear();
}
