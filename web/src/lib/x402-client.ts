import type { X402PaymentProof } from "@znr402/mcp/types";
import {
  type Connection,
  type Keypair,
  PublicKey,
  Transaction,
} from "@solana/web3.js";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import { formatTokenUnits } from "@/lib/format";
import {
  type DecodedVaultPolicy,
  WHITELIST_ENTRY_SPACE,
  buildExecuteX402PaymentInstruction,
  deriveAssociatedTokenAddress,
  deriveReceiptPdaBrowser,
  deriveWhitelistEntryPdaBrowser,
} from "@/lib/vault-codec";
import { requestBootstrapSol } from "@/lib/vault-service";
import {
  encodeXPaymentHeaderBrowser,
  hexToBytes32,
} from "@/lib/x402-browser";
import type { VaultPreviewAddresses } from "@/types/wallet";

const AGENT_SOL_MIN_LAMPORTS = 5_000_000; // 0.005 SOL

export type X402PaymentPhase =
  | "idle"
  | "challenging"
  | "bootstrapping_sol"
  | "settling_onchain"
  | "verifying_receipt"
  | "settled"
  | "error";

export interface X402SettlementTrace {
  readonly signature: string;
  readonly receiptPda: string;
  readonly invoiceHash: string;
  readonly vaultPolicy: string;
  readonly amount: string;
  readonly amountFormatted: string;
  readonly recipient: string;
  readonly mint: string;
  readonly resourceUri: string;
  readonly latencyMs: number;
  readonly payload: Record<string, unknown>;
}

interface RawChallengeResponse {
  amount?: string;
  amountFormatted?: string;
  recipient?: string;
  mint?: string;
  destinationTokenAccount?: string;
  invoiceHash?: string;
  resourceUri?: string;
  error?: string;
}

export async function executeAutonomousAlphaFeedSettlement(params: {
  connection: Connection;
  ownerPublicKey: PublicKey;
  vaultPreview: VaultPreviewAddresses;
  onChainPolicy: DecodedVaultPolicy;
  agentKeypair: Keypair;
  onPhaseChange: (phase: X402PaymentPhase) => void;
}): Promise<X402SettlementTrace> {
  const {
    connection,
    ownerPublicKey,
    vaultPreview,
    onChainPolicy,
    agentKeypair,
    onPhaseChange,
  } = params;

  const startedAt =
    typeof performance !== "undefined" ? performance.now() : Date.now();

  onPhaseChange("challenging");
  const challengeRes = await fetch("/api/x402/alpha-feed", {
    method: "GET",
    cache: "no-store",
  });
  const challengeJson = (await challengeRes
    .json()
    .catch(() => ({}))) as RawChallengeResponse;

  if (challengeRes.status !== 402) {
    throw new Error(
      challengeJson.error ??
        `Expected HTTP 402 Payment Required (got ${challengeRes.status}).`,
    );
  }

  if (
    !challengeJson.amount ||
    !challengeJson.recipient ||
    !challengeJson.mint ||
    !challengeJson.invoiceHash ||
    !challengeJson.resourceUri
  ) {
    throw new Error("HTTP 402 challenge response is missing required fields.");
  }

  const amountBigInt = BigInt(challengeJson.amount);
  const recipientPk = new PublicKey(challengeJson.recipient);
  const mintPk = new PublicKey(challengeJson.mint);
  const invoiceHashBytes = hexToBytes32(challengeJson.invoiceHash);
  const resourceUri = challengeJson.resourceUri;
  const destinationAtaPk = challengeJson.destinationTokenAccount
    ? new PublicKey(challengeJson.destinationTokenAccount)
    : deriveAssociatedTokenAddress(recipientPk, mintPk);

  onPhaseChange("bootstrapping_sol");
  const agentBalance = await connection.getBalance(
    agentKeypair.publicKey,
    "confirmed",
  );
  if (agentBalance < AGENT_SOL_MIN_LAMPORTS) {
    await requestBootstrapSol({
      ownerAddress: ownerPublicKey.toBase58(),
      agentAddress: agentKeypair.publicKey.toBase58(),
    });
  }

  onPhaseChange("settling_onchain");
  const vaultPolicyPk = new PublicKey(vaultPreview.vaultPolicy);
  const vaultAuthorityPk = new PublicKey(vaultPreview.vaultAuthority);

  const isInlineWhitelisted = onChainPolicy.whitelist.some((pk) =>
    pk.equals(recipientPk),
  );
  let whitelistEntryPk: PublicKey | null = null;
  if (!isInlineWhitelisted) {
    const [candidatePda] = deriveWhitelistEntryPdaBrowser(
      vaultPolicyPk,
      recipientPk,
      PUBLIC_APP_CONFIG.aegisProgramId,
    );
    const wlAccountInfo = await connection.getAccountInfo(
      candidatePda,
      "confirmed",
    );
    if (
      wlAccountInfo &&
      wlAccountInfo.owner.equals(PUBLIC_APP_CONFIG.aegisProgramId) &&
      wlAccountInfo.data.byteLength >= WHITELIST_ENTRY_SPACE
    ) {
      whitelistEntryPk = candidatePda;
    }
  }

  const [paymentReceiptPda] = deriveReceiptPdaBrowser(
    vaultPolicyPk,
    invoiceHashBytes,
    PUBLIC_APP_CONFIG.aegisProgramId,
  );

  const ix = buildExecuteX402PaymentInstruction({
    agentSigner: agentKeypair.publicKey,
    vaultPolicy: vaultPolicyPk,
    vaultAuthority: vaultAuthorityPk,
    vaultTokenAccount: onChainPolicy.vaultTokenAccount,
    recipient: recipientPk,
    destinationTokenAccount: destinationAtaPk,
    paymentReceipt: paymentReceiptPda,
    amount: amountBigInt,
    invoiceHash: invoiceHashBytes,
    resourceUri,
    whitelistEntry: whitelistEntryPk,
    programId: PUBLIC_APP_CONFIG.aegisProgramId,
  });

  const latestBlockhash = await connection.getLatestBlockhash("confirmed");
  const tx = new Transaction({
    feePayer: agentKeypair.publicKey,
    blockhash: latestBlockhash.blockhash,
    lastValidBlockHeight: latestBlockhash.lastValidBlockHeight,
  }).add(ix);
  tx.sign(agentKeypair);

  const signature = await connection.sendRawTransaction(tx.serialize(), {
    preflightCommitment: "confirmed",
  });
  const confirmation = await connection.confirmTransaction(
    {
      signature,
      blockhash: latestBlockhash.blockhash,
      lastValidBlockHeight: latestBlockhash.lastValidBlockHeight,
    },
    "confirmed",
  );
  if (confirmation.value.err) {
    throw new Error(
      `On-chain x402 settlement failed: ${JSON.stringify(confirmation.value.err)}`,
    );
  }

  onPhaseChange("verifying_receipt");
  const proof: X402PaymentProof = {
    signature,
    receiptPda: paymentReceiptPda.toBase58(),
    invoiceHash: challengeJson.invoiceHash,
    vaultPolicy: vaultPolicyPk.toBase58(),
    amount: amountBigInt.toString(),
    recipient: recipientPk.toBase58(),
    mint: mintPk.toBase58(),
  };

  const unlockedRes = await fetch("/api/x402/alpha-feed", {
    method: "GET",
    cache: "no-store",
    headers: {
      "X-PAYMENT": encodeXPaymentHeaderBrowser(proof),
    },
  });
  const unlockedJson = (await unlockedRes
    .json()
    .catch(() => ({}))) as Record<string, unknown>;

  if (!unlockedRes.ok) {
    throw new Error(
      typeof unlockedJson.error === "string"
        ? unlockedJson.error
        : `Merchant rejected X-PAYMENT proof (${unlockedRes.status}).`,
    );
  }

  const elapsed =
    (typeof performance !== "undefined" ? performance.now() : Date.now()) -
    startedAt;

  return {
    signature,
    receiptPda: paymentReceiptPda.toBase58(),
    invoiceHash: challengeJson.invoiceHash,
    vaultPolicy: vaultPolicyPk.toBase58(),
    amount: amountBigInt.toString(),
    amountFormatted:
      challengeJson.amountFormatted ??
      `${formatTokenUnits(amountBigInt, 6, 2)} dUSDC`,
    recipient: recipientPk.toBase58(),
    mint: mintPk.toBase58(),
    resourceUri,
    latencyMs: Math.max(1, Math.round(elapsed)),
    payload: unlockedJson,
  };
}
