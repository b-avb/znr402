import {
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { Connection, PublicKey } from "@solana/web3.js";
import type { NextResponse } from "next/server";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import { createRateLimitedRpcFetch } from "@/lib/rpc-resilience";
import {
  type FaucetRuntimeAssets,
  ensureFaucetAssetsOnChain,
  getServerSolanaRpcUrl,
  loadFaucetRuntimeAssets,
} from "@/lib/server/faucet";
import { deriveReceiptPdaBrowser } from "@/lib/vault-codec";
import {
  assertNodeServerRuntime,
  checkSlidingRateLimit,
  getClientIp,
  noStoreJson,
} from "./http";
import {
  ALPHA_FEED_AMOUNT_FORMATTED,
  ALPHA_FEED_AMOUNT_RAW,
  ALPHA_FEED_RESOURCE_URI,
  CHALLENGE_TTL_SEC,
  MAX_CLOCK_SKEW_SEC,
  issueChallengeInvoiceHash,
  parseAndValidateXPaymentHeader,
  verifyChallengeInvoiceHash,
} from "./x402-challenge";
import { verifyOnChainPaymentReceipt } from "./x402-receipt-verifier";
import {
  type ReplayEntry,
  type ReplayEntryStatus,
  type X402ReplayStore,
  createGlobalReplayStore,
  getMerchantRateLimitBuckets,
  resetX402MerchantStateForTests,
} from "./x402-replay-store";

assertNodeServerRuntime("web/src/lib/server/x402-merchant.ts");

export {
  ALPHA_FEED_AMOUNT_FORMATTED,
  ALPHA_FEED_AMOUNT_RAW,
  ALPHA_FEED_RESOURCE_URI,
  CHALLENGE_TTL_SEC,
  MAX_CLOCK_SKEW_SEC,
  type ReplayEntry,
  type ReplayEntryStatus,
  type X402ReplayStore,
  createGlobalReplayStore,
  issueChallengeInvoiceHash,
  resetX402MerchantStateForTests,
};

export function checkAlphaFeedRateLimit(
  bucketKey: string,
  maxRequests = 60,
  windowMs = 60_000,
  nowMs = Date.now(),
): { readonly allowed: boolean; readonly retryAfterSec: number } {
  return checkSlidingRateLimit(
    getMerchantRateLimitBuckets(),
    bucketKey,
    maxRequests,
    windowMs,
    nowMs,
  );
}

export interface AlphaFeedHandlerDeps {
  readonly connection?: Connection;
  readonly assets?: FaucetRuntimeAssets | null;
  readonly nowSec?: () => number;
  readonly replayStore?: X402ReplayStore;
  readonly programId?: PublicKey;
  readonly ensureAssets?: (
    connection: Connection,
    assets: FaucetRuntimeAssets,
  ) => Promise<void>;
  readonly envOverride?: NodeJS.ProcessEnv;
}

export async function handleAlphaFeedRequest(
  request: Request,
  deps: AlphaFeedHandlerDeps = {},
): Promise<NextResponse> {
  const clientIp = getClientIp(request);
  const rateCheck = checkAlphaFeedRateLimit(`alpha-feed:${clientIp}`);
  if (!rateCheck.allowed) {
    return noStoreJson(
      {
        error: "Rate limit exceeded. Please retry shortly.",
        code: "RATE_LIMITED",
      },
      429,
      { "Retry-After": String(rateCheck.retryAfterSec) },
    );
  }

  const assets =
    deps.assets !== undefined
      ? deps.assets
      : loadFaucetRuntimeAssets(deps.envOverride);
  if (!assets) {
    return noStoreJson(
      {
        error: "Merchant settlement service is not configured.",
        code: "MERCHANT_UNCONFIGURED",
      },
      503,
    );
  }

  const connection =
    deps.connection ??
    new Connection(getServerSolanaRpcUrl(deps.envOverride), {
      commitment: "confirmed",
      fetch: createRateLimitedRpcFetch(),
      disableRetryOnRateLimit: true,
    });
  const programId = deps.programId ?? PUBLIC_APP_CONFIG.aegisProgramId;
  const nowSec = Math.floor(deps.nowSec ? deps.nowSec() : Date.now() / 1000);
  const replayStore = deps.replayStore ?? createGlobalReplayStore();

  const xPaymentHeader = request.headers.get("x-payment");
  if (xPaymentHeader === null) {
    try {
      const ensureFn = deps.ensureAssets ?? ensureFaucetAssetsOnChain;
      await ensureFn(connection, assets);
    } catch {
      return noStoreJson(
        {
          error: "Unable to prepare x402 payment challenge on Solana Devnet.",
          code: "CHALLENGE_PREP_FAILED",
        },
        503,
        { "Retry-After": "1" },
      );
    }

    const challenge = issueChallengeInvoiceHash({
      assets,
      nowSec,
      amount: ALPHA_FEED_AMOUNT_RAW,
      resourceUri: ALPHA_FEED_RESOURCE_URI,
      envOverride: deps.envOverride,
    });

    const destinationTokenAccount = getAssociatedTokenAddressSync(
      assets.dusdcMint,
      assets.demoMerchant,
      false,
      TOKEN_PROGRAM_ID,
    ).toBase58();

    const recipient = assets.demoMerchant.toBase58();
    const mint = assets.dusdcMint.toBase58();
    const amountStr = ALPHA_FEED_AMOUNT_RAW.toString();

    return noStoreJson(
      {
        error: "Payment Required",
        scheme: "znr402-x402",
        network: "solana-devnet",
        amount: amountStr,
        amountFormatted: ALPHA_FEED_AMOUNT_FORMATTED,
        recipient,
        mint,
        destinationTokenAccount,
        invoiceHash: challenge.invoiceHashHex,
        resourceUri: ALPHA_FEED_RESOURCE_URI,
        expiresAt: challenge.issuedAtSec + CHALLENGE_TTL_SEC,
      },
      402,
      {
        "x-payment-amount": amountStr,
        "x-payment-recipient": recipient,
        "x-payment-mint": mint,
        "x-payment-invoice-hash": challenge.invoiceHashHex,
        "x-payment-token-account": destinationTokenAccount,
        "x-payment-resource-uri": ALPHA_FEED_RESOURCE_URI,
      },
    );
  }

  const parsedProof = parseAndValidateXPaymentHeader(xPaymentHeader);
  if (!parsedProof.ok) {
    return noStoreJson(
      { error: parsedProof.message, code: parsedProof.code },
      400,
    );
  }

  const { proof, invoiceHashBytes, invoiceHashHex } = parsedProof;
  const proofVaultPolicyPk = new PublicKey(proof.vaultPolicy);
  const proofReceiptPdaPk = new PublicKey(proof.receiptPda);
  const proofRecipientPk = new PublicKey(proof.recipient);
  const proofMintPk = new PublicKey(proof.mint);
  const proofAmount = BigInt(proof.amount);

  if (!proofMintPk.equals(assets.dusdcMint)) {
    return noStoreJson(
      {
        error: "Payment proof token mint does not match Devnet dUSDC.",
        code: "RECEIPT_MINT_MISMATCH",
      },
      402,
    );
  }
  if (!proofRecipientPk.equals(assets.demoMerchant)) {
    return noStoreJson(
      {
        error: "Payment proof recipient does not match merchant wallet.",
        code: "RECEIPT_RECIPIENT_MISMATCH",
      },
      402,
    );
  }
  if (proofAmount < ALPHA_FEED_AMOUNT_RAW) {
    return noStoreJson(
      {
        error: "Payment amount is below the required 2.00 dUSDC invoice.",
        code: "INSUFFICIENT_PAYMENT_AMOUNT",
      },
      402,
    );
  }

  const challengeCheck = verifyChallengeInvoiceHash({
    invoiceHashBytes,
    assets,
    nowSec,
    amount: ALPHA_FEED_AMOUNT_RAW,
    resourceUri: ALPHA_FEED_RESOURCE_URI,
    envOverride: deps.envOverride,
  });
  if (!challengeCheck.ok) {
    return noStoreJson(
      { error: challengeCheck.message, code: challengeCheck.code },
      challengeCheck.status,
    );
  }

  const [expectedReceiptPda, expectedBump] = deriveReceiptPdaBrowser(
    proofVaultPolicyPk,
    invoiceHashBytes,
    programId,
  );
  if (!expectedReceiptPda.equals(proofReceiptPdaPk)) {
    return noStoreJson(
      {
        error:
          "PaymentReceipt PDA does not match derived seeds for vaultPolicy and invoiceHash.",
        code: "RECEIPT_PDA_MISMATCH",
      },
      403,
    );
  }

  const lockExpiresAtSec =
    challengeCheck.issuedAtSec + CHALLENGE_TTL_SEC + MAX_CLOCK_SKEW_SEC;
  const lockKeys = [
    `invoice:${invoiceHashHex}`,
    `receipt:${proofReceiptPdaPk.toBase58()}`,
  ];
  const lockResult = replayStore.tryAcquirePending(
    lockKeys,
    nowSec,
    lockExpiresAtSec,
  );
  if (!lockResult.ok) {
    if (lockResult.reason === "store_full") {
      return noStoreJson(
        {
          error: "Replay protection store capacity reached. Retry shortly.",
          code: "REPLAY_STORE_BUSY",
        },
        503,
      );
    }
    return noStoreJson(
      {
        error:
          lockResult.reason === "already_redeemed"
            ? "This x402 PaymentReceipt proof has already been redeemed."
            : "Redemption for this x402 PaymentReceipt is already in progress.",
        code:
          lockResult.reason === "already_redeemed"
            ? "PAYMENT_PROOF_ALREADY_REDEEMED"
            : "PAYMENT_REDEMPTION_IN_PROGRESS",
      },
      409,
    );
  }

  let redeemed = false;
  try {
    const verification = await verifyOnChainPaymentReceipt({
      connection,
      programId,
      assets,
      proofSignature: proof.signature,
      proofVaultPolicyPk,
      proofReceiptPdaPk,
      proofAmount,
      expectedBump,
      invoiceHashBytes,
    });

    if (!verification.ok) {
      return noStoreJson(
        { error: verification.error, code: verification.code },
        verification.status,
      );
    }

    replayStore.markRedeemed(lockKeys, lockExpiresAtSec);
    redeemed = true;
    const { decoded } = verification;

    return noStoreJson(
      {
        ok: true,
        verifiedOnChain: true,
        resourceUri: ALPHA_FEED_RESOURCE_URI,
        settlement: {
          signature: proof.signature,
          receiptPda: proofReceiptPdaPk.toBase58(),
          vaultPolicy: decoded.vaultPolicy.toBase58(),
          agentSigner: decoded.agentSigner.toBase58(),
          recipient: decoded.recipient.toBase58(),
          mint: decoded.tokenMint.toBase58(),
          amount: decoded.amount.toString(),
          amountFormatted: ALPHA_FEED_AMOUNT_FORMATTED,
          invoiceHash: decoded.invoiceHashHex,
          resourceUri: decoded.resourceUri,
          paidAt: decoded.paidAt.toString(),
        },
        feed: {
          title: "Solana Institutional Security & Liquidity Alpha",
          generatedAt: new Date(nowSec * 1000).toISOString(),
          network: "solana-devnet",
          signals: [
            {
              venue: "Solana Validator Consensus",
              metric: "x402 Custody Isolation",
              status: "ACTIVE",
              summary:
                "Zero raw private keys exposed in agent runtime; off-curve PDA authority verified.",
            },
            {
              venue: "Devnet SPL Liquidity",
              metric: "dUSDC Settlement Rail",
              status: "NOMINAL",
              summary:
                "Sub-second PaymentReceipt PDA confirmation with single-use replay protection.",
            },
          ],
        },
      },
      200,
    );
  } catch {
    return noStoreJson(
      {
        error: "Unable to verify PaymentReceipt account on Solana Devnet.",
        code: "RPC_VERIFICATION_FAILED",
      },
      503,
      { "Retry-After": "1" },
    );
  } finally {
    if (!redeemed) {
      replayStore.releasePending(lockKeys);
    }
  }
}
