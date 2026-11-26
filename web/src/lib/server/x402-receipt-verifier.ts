import { timingSafeEqual } from "node:crypto";
import type { Connection, PublicKey } from "@solana/web3.js";
import type { FaucetRuntimeAssets } from "@/lib/server/faucet";
import {
  type DecodedPaymentReceipt,
  PAYMENT_RECEIPT_MIN_BYTES,
  decodePaymentReceiptAccount,
} from "@/lib/vault-codec";
import { assertNodeServerRuntime } from "./http";
import {
  ALPHA_FEED_AMOUNT_RAW,
  ALPHA_FEED_RESOURCE_URI,
} from "./x402-challenge";

assertNodeServerRuntime("web/src/lib/server/x402-receipt-verifier.ts");

const PAYMENT_RECEIPT_DISCRIMINATOR = Buffer.from([
  168, 198, 209, 4, 60, 235, 126, 109,
]);

export type ReceiptVerificationResult =
  | { readonly ok: true; readonly decoded: DecodedPaymentReceipt }
  | {
      readonly ok: false;
      readonly status: 402 | 403;
      readonly code: string;
      readonly error: string;
    };

export async function verifyOnChainPaymentReceipt(params: {
  connection: Connection;
  programId: PublicKey;
  assets: FaucetRuntimeAssets;
  proofVaultPolicyPk: PublicKey;
  proofReceiptPdaPk: PublicKey;
  proofAmount: bigint;
  expectedBump: number;
  invoiceHashBytes: Uint8Array;
}): Promise<ReceiptVerificationResult> {
  const {
    connection,
    programId,
    assets,
    proofVaultPolicyPk,
    proofReceiptPdaPk,
    proofAmount,
    expectedBump,
    invoiceHashBytes,
  } = params;

  const accountInfo = await connection.getAccountInfo(
    proofReceiptPdaPk,
    "confirmed",
  );

  if (!accountInfo || accountInfo.data.byteLength === 0) {
    return {
      ok: false,
      status: 402,
      code: "PAYMENT_RECEIPT_NOT_FOUND",
      error: "On-chain PaymentReceipt PDA was not found on Solana Devnet.",
    };
  }

  if (!accountInfo.owner.equals(programId)) {
    return {
      ok: false,
      status: 403,
      code: "INVALID_RECEIPT_OWNER",
      error: "PaymentReceipt account is not owned by the Aegis402 program.",
    };
  }

  const rawData = new Uint8Array(accountInfo.data);
  if (rawData.byteLength < PAYMENT_RECEIPT_MIN_BYTES) {
    return {
      ok: false,
      status: 403,
      code: "MALFORMED_RECEIPT_ACCOUNT",
      error: "Account data is too short to be a valid PaymentReceipt.",
    };
  }

  const accountDisc = Buffer.from(rawData.subarray(0, 8));
  if (!timingSafeEqual(accountDisc, PAYMENT_RECEIPT_DISCRIMINATOR)) {
    return {
      ok: false,
      status: 403,
      code: "INVALID_RECEIPT_DISCRIMINATOR",
      error: "Account discriminator does not match PaymentReceipt.",
    };
  }

  let decoded: DecodedPaymentReceipt;
  try {
    decoded = decodePaymentReceiptAccount(rawData);
  } catch {
    return {
      ok: false,
      status: 403,
      code: "MALFORMED_RECEIPT_ACCOUNT",
      error: "Failed to decode on-chain PaymentReceipt account layout.",
    };
  }

  if (
    decoded.bump !== expectedBump ||
    !timingSafeEqual(
      Buffer.from(decoded.invoiceHash),
      Buffer.from(invoiceHashBytes),
    )
  ) {
    return {
      ok: false,
      status: 403,
      code: "RECEIPT_PDA_MISMATCH",
      error:
        "On-chain PaymentReceipt seeds do not match the submitted challenge.",
    };
  }

  if (!decoded.vaultPolicy.equals(proofVaultPolicyPk)) {
    return {
      ok: false,
      status: 403,
      code: "RECEIPT_VAULT_MISMATCH",
      error: "On-chain PaymentReceipt vault_policy does not match proof.",
    };
  }

  if (!decoded.tokenMint.equals(assets.dusdcMint)) {
    return {
      ok: false,
      status: 402,
      code: "RECEIPT_MINT_MISMATCH",
      error: "On-chain PaymentReceipt token_mint is not Devnet dUSDC.",
    };
  }

  if (!decoded.recipient.equals(assets.demoMerchant)) {
    return {
      ok: false,
      status: 402,
      code: "RECEIPT_RECIPIENT_MISMATCH",
      error: "On-chain PaymentReceipt recipient does not match merchant.",
    };
  }

  if (
    decoded.amount < ALPHA_FEED_AMOUNT_RAW ||
    decoded.amount !== proofAmount
  ) {
    return {
      ok: false,
      status: 402,
      code: "INSUFFICIENT_PAYMENT_AMOUNT",
      error: "On-chain PaymentReceipt amount is insufficient.",
    };
  }

  if (decoded.resourceUri !== ALPHA_FEED_RESOURCE_URI) {
    return {
      ok: false,
      status: 402,
      code: "RECEIPT_RESOURCE_MISMATCH",
      error:
        "On-chain PaymentReceipt resource_uri does not match this endpoint.",
    };
  }

  return { ok: true, decoded };
}
