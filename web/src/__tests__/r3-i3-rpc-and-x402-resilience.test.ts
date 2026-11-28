import * as anchorPkg from "@coral-xyz/anchor";
import { AEGIS402_IDL } from "@znr402/mcp/idl";
import { AEGIS402_PROGRAM_ID, type X402PaymentProof } from "@znr402/mcp/types";
import { encodeXPaymentHeader } from "@znr402/mcp/x402";
import {
  type AccountInfo,
  type Connection,
  Keypair,
} from "@solana/web3.js";
import bs58 from "bs58";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  confirmTransactionSafely,
  createRateLimitedRpcFetch,
} from "@/lib/rpc-resilience";
import {
  type FaucetRuntimeAssets,
  deriveDeterministicSubKeypair,
} from "@/lib/server/faucet";
import {
  ALPHA_FEED_AMOUNT_RAW,
  createGlobalReplayStore,
  handleAlphaFeedRequest,
  issueChallengeInvoiceHash,
  resetX402MerchantStateForTests,
} from "@/lib/server/x402-merchant";
import { retryRpcRead } from "@/lib/server/x402-receipt-verifier";
import { computeVaultPreview } from "@/lib/solana";
import {
  type DecodedVaultPolicy,
  PAYMENT_RECEIPT_SPACE,
  deriveReceiptPdaBrowser,
} from "@/lib/vault-codec";
import { executeAutonomousAlphaFeedSettlement } from "@/lib/x402-client";

const anchor =
  (Reflect.get(anchorPkg, "default") as typeof anchorPkg | undefined) ??
  anchorPkg;
const { BN, BorshAccountsCoder } = anchor;

const accountsCoder = new BorshAccountsCoder(
  AEGIS402_IDL as unknown as anchorPkg.Idl,
);

function buildTestAssets(): FaucetRuntimeAssets {
  const authority = Keypair.generate();
  const dusdcMintKeypair = deriveDeterministicSubKeypair(
    "aegis402:devnet:dusdc-mint:v1",
    authority.secretKey,
  );
  const demoMerchantKeypair = deriveDeterministicSubKeypair(
    "aegis402:devnet:demo-merchant:v1",
    authority.secretKey,
  );
  return {
    authority,
    dusdcMintKeypair,
    dusdcMint: dusdcMintKeypair.publicKey,
    demoMerchantKeypair,
    demoMerchant: demoMerchantKeypair.publicKey,
  };
}

describe("ZNR402 R3-I3 RPC 429 Resilience & Post-Settlement x402 Recovery", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    resetX402MerchantStateForTests();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("createRateLimitedRpcFetch retries HTTP 429 cleanly with Retry-After and paces concurrent POST calls", async () => {
    let attempts = 0;
    const baseFetch = vi.fn(async () => {
      attempts += 1;
      if (attempts <= 2) {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            error: { code: 429, message: "Connection rate limits exceeded" },
          }),
          { status: 429, headers: { "Retry-After": "0.01" } },
        );
      }
      return new Response(JSON.stringify({ jsonrpc: "2.0", result: 42 }), {
        status: 200,
      });
    });

    const rpcFetch = createRateLimitedRpcFetch(baseFetch as typeof fetch, {
      backoffMs: [5, 10, 20, 40],
      maxConcurrent: 2,
      minSpacingMs: 5,
    });

    const res = await rpcFetch("https://api.devnet.solana.com", {
      method: "POST",
      body: "{}",
    });
    expect(res.status).toBe(200);
    expect(attempts).toBe(3);

    // Concurrency pacing: 5 parallel POST calls never exceed maxConcurrent = 2
    let active = 0;
    let peakActive = 0;
    const pacedBaseFetch = vi.fn(async () => {
      active += 1;
      peakActive = Math.max(peakActive, active);
      await new Promise((r) => setTimeout(r, 15));
      active -= 1;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const pacedFetch = createRateLimitedRpcFetch(
      pacedBaseFetch as typeof fetch,
      {
        backoffMs: [5, 10],
        maxConcurrent: 2,
        minSpacingMs: 2,
      },
    );

    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        pacedFetch("https://api.devnet.solana.com", {
          method: "POST",
          body: "{}",
        }),
      ),
    );
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(peakActive).toBeLessThanOrEqual(2);
  });

  it("confirmTransactionSafely survives 429 in getSignatureStatuses without unhandledRejection, cleans up onSignature, and supports returnNullOnTimeout", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    try {
      let statusCalls = 0;
      const removeListenerSpy = vi.fn(async () => {});
      const conn429ThenConfirm = {
        confirmTransaction: vi.fn(() => {
          throw new Error("Must never call buggy connection.confirmTransaction");
        }),
        onSignature: vi.fn(() => 77),
        removeSignatureListener: removeListenerSpy,
        getSignatureStatuses: vi.fn(async () => {
          statusCalls += 1;
          if (statusCalls <= 2) {
            throw new Error(
              '429 : {"jsonrpc":"2.0","error":{"code": 429, "message":"Connection rate limits exceeded"}}',
            );
          }
          return {
            context: { slot: 527322200 },
            value: [
              {
                slot: 527322200,
                confirmations: 1,
                err: null,
                confirmationStatus: "confirmed" as const,
              },
            ],
          };
        }),
        getBlockHeight: vi.fn(async () => 100),
      } as unknown as Connection;

      const confirmed = await confirmTransactionSafely(
        conn429ThenConfirm,
        {
          signature: "5".repeat(88),
          blockhash: Keypair.generate().publicKey.toBase58(),
          lastValidBlockHeight: 200,
        },
        "confirmed",
        { pollIntervalsMs: [5, 5, 5] },
      );

      expect(confirmed.value.err).toBeNull();
      expect(statusCalls).toBe(3);
      expect(removeListenerSpy).toHaveBeenCalledWith(77);
      expect(unhandled).toHaveLength(0);

      // returnNullOnTimeout returns null cleanly on timeout without throwing
      const connTimeout = {
        onSignature: vi.fn(() => 88),
        removeSignatureListener: vi.fn(async () => {}),
        getSignatureStatuses: vi.fn(async () => ({
          context: { slot: 1 },
          value: [null],
        })),
        getBlockHeight: vi.fn(async () => 100),
      } as unknown as Connection;

      const timedOut = await confirmTransactionSafely(
        connTimeout,
        {
          signature: "4".repeat(88),
          blockhash: Keypair.generate().publicKey.toBase58(),
          lastValidBlockHeight: 200,
        },
        "confirmed",
        { timeoutMs: 25, returnNullOnTimeout: true, pollIntervalsMs: [10] },
      );
      expect(timedOut).toBeNull();
      expect(unhandled).toHaveLength(0);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("verifyOnChainPaymentReceipt & handleAlphaFeedRequest recover from transient 429 and short null lag, emit Retry-After: 1 on exhausted 503, and release replay lock", async () => {
    const assets = buildTestAssets();
    const nowSec = 1_764_000_500;
    const vaultPolicy = Keypair.generate().publicKey;
    const agentSigner = Keypair.generate().publicKey;
    const issued = issueChallengeInvoiceHash({ assets, nowSec });
    const [receiptPda, bump] = deriveReceiptPdaBrowser(
      vaultPolicy,
      issued.invoiceHashBytes,
      AEGIS402_PROGRAM_ID,
    );

    const compact = await accountsCoder.encode("PaymentReceipt", {
      vault_policy: vaultPolicy,
      agent_signer: agentSigner,
      recipient: assets.demoMerchant,
      token_mint: assets.dusdcMint,
      amount: new BN(ALPHA_FEED_AMOUNT_RAW.toString()),
      invoice_hash: Array.from(issued.invoiceHashBytes),
      resource_uri: "/api/x402/alpha-feed",
      paid_at: new BN(nowSec.toString()),
      bump,
    });
    const padded = Buffer.alloc(PAYMENT_RECEIPT_SPACE);
    compact.copy(padded, 0);

    const receiptAccountInfo: AccountInfo<Buffer> = {
      data: padded,
      executable: false,
      lamports: 3_100_000,
      owner: AEGIS402_PROGRAM_ID,
      rentEpoch: 0,
    };

    const signature = bs58.encode(Buffer.alloc(64, 9));
    const txObject = {
      meta: { err: null, loadedAddresses: { writable: [], readonly: [] } },
      transaction: {
        message: {
          header: {
            numRequiredSignatures: 1,
            numReadonlySignedAccounts: 0,
            numReadonlyUnsignedAccounts: 1,
          },
          staticAccountKeys: [agentSigner, receiptPda, AEGIS402_PROGRAM_ID],
          compiledInstructions: [
            {
              programIdIndex: 2,
              accountKeyIndexes: [0, 1],
              data: new Uint8Array([1]),
            },
          ],
        },
      },
    };

    const proof: X402PaymentProof = {
      signature,
      receiptPda: receiptPda.toBase58(),
      invoiceHash: issued.invoiceHashHex,
      vaultPolicy: vaultPolicy.toBase58(),
      amount: ALPHA_FEED_AMOUNT_RAW.toString(),
      recipient: assets.demoMerchant.toBase58(),
      mint: assets.dusdcMint.toBase58(),
    };
    const header = encodeXPaymentHeader(proof);

    // 1. Unit check on retryRpcRead with fast backoff: 429 -> null lag -> success
    let unitAttempt = 0;
    const recovered = await retryRpcRead(
      async () => {
        unitAttempt += 1;
        if (unitAttempt === 1) {
          throw new Error("429 Too Many Requests");
        }
        if (unitAttempt === 2) {
          return null;
        }
        return "ok-value";
      },
      {
        errorBackoffMs: [5, 10],
        isMissingResult: (v) => v === null,
        lagBackoffMs: [5, 10],
      },
    );
    expect(recovered).toBe("ok-value");
    expect(unitAttempt).toBe(3);

    // 2. Full handleAlphaFeedRequest: 1x 429 on getAccountInfo + 1x null lag on getTransaction -> recovers to 200
    let accCalls = 0;
    let txCalls = 0;
    const flakyConn = {
      getAccountInfo: vi.fn(async () => {
        accCalls += 1;
        if (accCalls === 1) {
          throw new Error(
            '429 : {"jsonrpc":"2.0","error":{"code": 429, "message":"Connection rate limits exceeded"}}',
          );
        }
        return receiptAccountInfo;
      }),
      getTransaction: vi.fn(async () => {
        txCalls += 1;
        if (txCalls === 1) {
          return null;
        }
        return txObject;
      }),
    } as unknown as Connection;

    const replayStore = createGlobalReplayStore();
    const resRecovered = await handleAlphaFeedRequest(
      new Request("http://127.0.0.1:3402/api/x402/alpha-feed", {
        method: "GET",
        headers: { "X-PAYMENT": header },
      }),
      {
        assets,
        connection: flakyConn,
        nowSec: () => nowSec,
        replayStore,
        ensureAssets: async () => {},
      },
    );
    expect(resRecovered.status).toBe(200);
    expect(accCalls).toBe(2);
    expect(txCalls).toBe(2);

    // 3. Exhausted 429 returns 503 with Retry-After: 1 and releases replay lock so subsequent retry succeeds
    const issued2 = issueChallengeInvoiceHash({ assets, nowSec });
    const [receiptPda2, bump2] = deriveReceiptPdaBrowser(
      vaultPolicy,
      issued2.invoiceHashBytes,
      AEGIS402_PROGRAM_ID,
    );
    const compact2 = await accountsCoder.encode("PaymentReceipt", {
      vault_policy: vaultPolicy,
      agent_signer: agentSigner,
      recipient: assets.demoMerchant,
      token_mint: assets.dusdcMint,
      amount: new BN(ALPHA_FEED_AMOUNT_RAW.toString()),
      invoice_hash: Array.from(issued2.invoiceHashBytes),
      resource_uri: "/api/x402/alpha-feed",
      paid_at: new BN(nowSec.toString()),
      bump: bump2,
    });
    const padded2 = Buffer.alloc(PAYMENT_RECEIPT_SPACE);
    compact2.copy(padded2, 0);

    const proof2: X402PaymentProof = {
      signature,
      receiptPda: receiptPda2.toBase58(),
      invoiceHash: issued2.invoiceHashHex,
      vaultPolicy: vaultPolicy.toBase58(),
      amount: ALPHA_FEED_AMOUNT_RAW.toString(),
      recipient: assets.demoMerchant.toBase58(),
      mint: assets.dusdcMint.toBase58(),
    };
    const header2 = encodeXPaymentHeader(proof2);

    let failAll429 = true;
    const exhaustedConn = {
      getAccountInfo: vi.fn(async () => {
        if (failAll429) {
          throw new Error("429 Too Many Requests");
        }
        return {
          ...receiptAccountInfo,
          data: padded2,
        };
      }),
      getTransaction: vi.fn(async () => ({
        ...txObject,
        transaction: {
          ...txObject.transaction,
          message: {
            ...txObject.transaction.message,
            staticAccountKeys: [agentSigner, receiptPda2, AEGIS402_PROGRAM_ID],
          },
        },
      })),
    } as unknown as Connection;

    const replayStore2 = createGlobalReplayStore();
    const res503 = await handleAlphaFeedRequest(
      new Request("http://127.0.0.1:3402/api/x402/alpha-feed", {
        method: "GET",
        headers: { "X-PAYMENT": header2 },
      }),
      {
        assets,
        connection: exhaustedConn,
        nowSec: () => nowSec,
        replayStore: replayStore2,
        ensureAssets: async () => {},
      },
    );
    expect(res503.status).toBe(503);
    expect(res503.headers.get("retry-after")).toBe("1");

    // Lock was released on 503; retry with the exact same X-PAYMENT header succeeds!
    failAll429 = false;
    const resRetry = await handleAlphaFeedRequest(
      new Request("http://127.0.0.1:3402/api/x402/alpha-feed", {
        method: "GET",
        headers: { "X-PAYMENT": header2 },
      }),
      {
        assets,
        connection: exhaustedConn,
        nowSec: () => nowSec,
        replayStore: replayStore2,
        ensureAssets: async () => {},
      },
    );
    expect(resRetry.status).toBe(200);
  });

  it("executeAutonomousAlphaFeedSettlement retries 503 and 402 PAYMENT_RECEIPT_NOT_FOUND after on-chain debit without retrying deterministic 403", async () => {
    const ownerPk = Keypair.generate().publicKey;
    const agentKp = Keypair.generate();
    const mintPk = Keypair.generate().publicKey;
    const merchantPk = Keypair.generate().publicKey;
    const preview = computeVaultPreview(
      ownerPk,
      "x402-retry",
      AEGIS402_PROGRAM_ID,
    ).preview!;

    const basePolicy: DecodedVaultPolicy = {
      owner: ownerPk,
      agentSigner: agentKp.publicKey,
      tokenMint: mintPk,
      vaultTokenAccount: Keypair.generate().publicKey,
      vaultName: "x402-retry",
      maxPerTx: 5_000_000n,
      dailyCap: 25_000_000n,
      spentInWindow: 0n,
      windowStartTs: 1_700_000_000n,
      isFrozen: false,
      whitelist: [merchantPk],
      totalSettled: 0n,
      quarantineCount: 0n,
      policyBump: preview.vaultPolicyBump,
      authorityBump: preview.vaultAuthorityBump,
    };

    const fakeConn = {
      getBalance: vi.fn(async () => 25_000_000),
      getLatestBlockhash: vi.fn(async () => ({
        blockhash: Keypair.generate().publicKey.toBase58(),
        lastValidBlockHeight: 100,
      })),
      sendRawTransaction: vi.fn(async () => "5".repeat(88)),
      confirmTransaction: vi.fn(async () => ({ value: { err: null } })),
    } as unknown as Connection;

    const invoiceHex = "ab".repeat(32);
    let step = 0;
    globalThis.fetch = vi.fn(async () => {
      step += 1;
      // 1: initial challenge 503 -> retried -> 2: 402 challenge
      if (step === 1) {
        return new Response(
          JSON.stringify({ code: "CHALLENGE_PREP_FAILED", error: "Busy" }),
          { status: 503, headers: { "Retry-After": "0.01" } },
        );
      }
      if (step === 2) {
        return new Response(
          JSON.stringify({
            amount: "2000000",
            recipient: merchantPk.toBase58(),
            mint: mintPk.toBase58(),
            invoiceHash: invoiceHex,
            resourceUri: "/api/x402/alpha-feed",
          }),
          { status: 402 },
        );
      }
      // 3: post-debit 503 -> 4: post-debit 402 PAYMENT_RECEIPT_NOT_FOUND -> 5: 200 OK
      if (step === 3) {
        return new Response(
          JSON.stringify({
            code: "RPC_VERIFICATION_FAILED",
            error: "Unable to verify PaymentReceipt account on Solana Devnet.",
          }),
          { status: 503, headers: { "Retry-After": "0.01" } },
        );
      }
      if (step === 4) {
        return new Response(
          JSON.stringify({
            code: "PAYMENT_RECEIPT_NOT_FOUND",
            error: "On-chain PaymentReceipt PDA was not found on Solana Devnet.",
          }),
          { status: 402 },
        );
      }
      return new Response(
        JSON.stringify({ ok: true, feed: { title: "Alpha" } }),
        { status: 200 },
      );
    }) as typeof fetch;

    const trace = await executeAutonomousAlphaFeedSettlement({
      connection: fakeConn,
      ownerPublicKey: ownerPk,
      vaultPreview: preview,
      onChainPolicy: basePolicy,
      agentKeypair: agentKp,
      onPhaseChange: () => {},
      retryBackoffMs: { challenge: [5, 5], verify: [5, 5, 5] },
    });
    expect(trace.signature).toBe("5".repeat(88));
    expect(step).toBe(5);
    expect(fakeConn.sendRawTransaction).toHaveBeenCalledTimes(1);

    // Deterministic 403 MUST NOT be retried
    let deterministicCalls = 0;
    globalThis.fetch = vi.fn(async () => {
      deterministicCalls += 1;
      if (deterministicCalls === 1) {
        return new Response(
          JSON.stringify({
            amount: "2000000",
            recipient: merchantPk.toBase58(),
            mint: mintPk.toBase58(),
            invoiceHash: invoiceHex,
            resourceUri: "/api/x402/alpha-feed",
          }),
          { status: 402 },
        );
      }
      return new Response(
        JSON.stringify({
          code: "INVALID_RECEIPT_OWNER",
          error: "PaymentReceipt account is not owned by the ZNR402 program.",
        }),
        { status: 403 },
      );
    }) as typeof fetch;

    await expect(
      executeAutonomousAlphaFeedSettlement({
        connection: fakeConn,
        ownerPublicKey: ownerPk,
        vaultPreview: preview,
        onChainPolicy: basePolicy,
        agentKeypair: agentKp,
        onPhaseChange: () => {},
        retryBackoffMs: { challenge: [5, 5], verify: [5, 5, 5] },
      }),
    ).rejects.toThrow(/not owned by the ZNR402 program/i);
    expect(deterministicCalls).toBe(2);
  });
});
