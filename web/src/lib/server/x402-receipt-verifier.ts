import { timingSafeEqual } from "node:crypto";
import type { Connection, PublicKey } from "@solana/web3.js";
import { isTransientRpcError, sleepWithAbort } from "@/lib/rpc-resilience";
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

export { isTransientRpcError };

const DEFAULT_RPC_ERROR_BACKOFF_MS: readonly number[] = [250, 500, 1000];
const DEFAULT_PROPAGATION_LAG_BACKOFF_MS: readonly number[] = [200, 400];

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

export async function retryRpcRead<T>(
  fn: () => Promise<T>,
  options: {
    readonly errorBackoffMs?: readonly number[];
    readonly isMissingResult?: (value: T) => boolean;
    readonly lagBackoffMs?: readonly number[];
  } = {},
): Promise<T> {
  const errorBackoffMs = options.errorBackoffMs ?? DEFAULT_RPC_ERROR_BACKOFF_MS;
  const lagBackoffMs =
    options.lagBackoffMs ?? DEFAULT_PROPAGATION_LAG_BACKOFF_MS;

  let errorCount = 0;
  let lagCount = 0;

  while (true) {
    try {
      const value = await fn();
      if (
        options.isMissingResult?.(value) &&
        lagCount < lagBackoffMs.length
      ) {
        const delay = lagBackoffMs[lagCount]!;
        lagCount += 1;
        await sleepWithAbort(delay);
        continue;
      }
      return value;
    } catch (err) {
      if (!isTransientRpcError(err) || errorCount >= errorBackoffMs.length) {
        throw err;
      }
      const delay = errorBackoffMs[errorCount]!;
      errorCount += 1;
      await sleepWithAbort(delay);
    }
  }
}

function verifySettlementTransactionBinding(params: {
  tx: NonNullable<Awaited<ReturnType<Connection["getTransaction"]>>>;
  programId: PublicKey;
  proofReceiptPdaPk: PublicKey;
  agentSigner: PublicKey;
}): boolean {
  const { tx, programId, proofReceiptPdaPk, agentSigner } = params;
  if (!tx.meta || tx.meta.err !== null) {
    return false;
  }

  const message = tx.transaction.message as unknown as {
    staticAccountKeys?: PublicKey[];
    accountKeys?: Array<PublicKey | { pubkey: PublicKey; signer?: boolean; writable?: boolean }>;
    header?: {
      numRequiredSignatures: number;
      numReadonlySignedAccounts: number;
      numReadonlyUnsignedAccounts: number;
    };
    isAccountSigner?: (index: number) => boolean;
    isAccountWritable?: (index: number) => boolean;
    compiledInstructions?: Array<{
      programIdIndex: number;
      accountKeyIndexes: number[];
    }>;
    instructions?: Array<{
      programIdIndex: number;
      accounts: number[];
    }>;
  };

  const loadedWritable = tx.meta.loadedAddresses?.writable ?? [];
  const loadedReadonly = tx.meta.loadedAddresses?.readonly ?? [];

  const rawStatic =
    message.staticAccountKeys ??
    (message.accountKeys ?? []).map((entry) =>
      "pubkey" in entry ? entry.pubkey : entry,
    );
  const allKeys: PublicKey[] = [
    ...rawStatic,
    ...loadedWritable,
    ...loadedReadonly,
  ];
  if (allKeys.length === 0) {
    return false;
  }

  const isSignerAt = (idx: number): boolean => {
    if (typeof message.isAccountSigner === "function") {
      return message.isAccountSigner(idx);
    }
    const rawEntry = message.accountKeys?.[idx];
    if (rawEntry && "signer" in rawEntry && typeof rawEntry.signer === "boolean") {
      return rawEntry.signer;
    }
    const numSigs = message.header?.numRequiredSignatures ?? 0;
    return idx >= 0 && idx < numSigs;
  };

  const isWritableAt = (idx: number): boolean => {
    if (typeof message.isAccountWritable === "function") {
      return message.isAccountWritable(idx);
    }
    const rawEntry = message.accountKeys?.[idx];
    if (
      rawEntry &&
      "writable" in rawEntry &&
      typeof rawEntry.writable === "boolean"
    ) {
      return rawEntry.writable;
    }
    const header = message.header;
    if (!header) {
      return false;
    }
    if (idx < rawStatic.length) {
      if (idx < header.numRequiredSignatures) {
        return (
          idx < header.numRequiredSignatures - header.numReadonlySignedAccounts
        );
      }
      return idx < rawStatic.length - header.numReadonlyUnsignedAccounts;
    }
    return idx < rawStatic.length + loadedWritable.length;
  };

  const agentIdx = allKeys.findIndex((k) => k.equals(agentSigner));
  if (agentIdx < 0 || !isSignerAt(agentIdx)) {
    return false;
  }

  const receiptIdx = allKeys.findIndex((k) => k.equals(proofReceiptPdaPk));
  if (receiptIdx < 0 || !isWritableAt(receiptIdx)) {
    return false;
  }

  const outerIxs: Array<{ programIdIndex: number; accounts: number[] }> = [
    ...(message.compiledInstructions ?? []).map((ix) => ({
      programIdIndex: ix.programIdIndex,
      accounts: ix.accountKeyIndexes,
    })),
    ...(message.instructions ?? []),
  ];
  const innerIxs: Array<{ programIdIndex: number; accounts: number[] }> = (
    tx.meta.innerInstructions ?? []
  ).flatMap((group) => group.instructions ?? []);

  const allIxs = [...outerIxs, ...innerIxs];
  const invokesProgramWithWritableReceipt = allIxs.some((ix) => {
    const progKey = allKeys[ix.programIdIndex];
    return (
      progKey !== undefined &&
      progKey.equals(programId) &&
      ix.accounts.includes(receiptIdx)
    );
  });

  return invokesProgramWithWritableReceipt;
}

export async function verifyOnChainPaymentReceipt(params: {
  connection: Connection;
  programId: PublicKey;
  assets: FaucetRuntimeAssets;
  proofSignature: string;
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
    proofSignature,
    proofVaultPolicyPk,
    proofReceiptPdaPk,
    proofAmount,
    expectedBump,
    invoiceHashBytes,
  } = params;

  const accountInfo = await retryRpcRead(
    () => connection.getAccountInfo(proofReceiptPdaPk, "confirmed"),
    {
      isMissingResult: (info) => !info || info.data.byteLength === 0,
    },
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
      error: "PaymentReceipt account is not owned by the ZNR402 program.",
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

  const confirmedTx = await retryRpcRead(
    () =>
      connection.getTransaction(proofSignature, {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0,
      }),
    {
      isMissingResult: (tx) => !tx,
    },
  );
  if (
    !confirmedTx ||
    !verifySettlementTransactionBinding({
      tx: confirmedTx,
      programId,
      proofReceiptPdaPk,
      agentSigner: decoded.agentSigner,
    })
  ) {
    return {
      ok: false,
      status: 403,
      code: "INVALID_SETTLEMENT_SIGNATURE",
      error:
        "Submitted transaction signature does not match the confirmed PaymentReceipt settlement.",
    };
  }

  return { ok: true, decoded };
}
