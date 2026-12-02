import {
  type Connection,
  PublicKey,
  type Transaction,
} from "@solana/web3.js";
import {
  DEFAULT_DEMO_MERCHANT_ADDRESS,
  DEFAULT_DEVNET_DUSDC_MINT,
  PUBLIC_APP_CONFIG,
} from "@/config/env";
import { confirmTransactionSafely } from "@/lib/rpc-resilience";
import {
  type DecodedVaultPolicy,
  decodeSplTokenAccount,
  decodeVaultPolicyAccount,
  deriveAssociatedTokenAddress,
  isSupportedSplTokenProgram,
} from "@/lib/vault-codec";
import type {
  SignableSolanaTransaction,
  VaultPreviewAddresses,
} from "@/types/wallet";

export interface FaucetMetadata {
  readonly configured: boolean;
  readonly dusdcMint: string | null;
  readonly decimals: number;
  readonly defaultMerchant: string | null;
}

export interface VaultOnChainSnapshot {
  readonly onChainPolicy: DecodedVaultPolicy | null;
  readonly vaultDusdcRaw: bigint | null;
  readonly ownerDusdcRaw: bigint | null;
}

export async function fetchFaucetMetadata(): Promise<FaucetMetadata> {
  const res = await fetch("/api/faucet", { method: "GET" });
  const json = (await res.json()) as Partial<FaucetMetadata>;
  return {
    configured: Boolean(json.configured),
    dusdcMint:
      typeof json.dusdcMint === "string"
        ? json.dusdcMint
        : DEFAULT_DEVNET_DUSDC_MINT,
    decimals: typeof json.decimals === "number" ? json.decimals : 6,
    defaultMerchant:
      typeof json.defaultMerchant === "string"
        ? json.defaultMerchant
        : DEFAULT_DEMO_MERCHANT_ADDRESS,
  };
}

export async function requestBootstrapSol(params: {
  ownerAddress: string;
  agentAddress?: string;
}): Promise<void> {
  const res = await fetch("/api/faucet", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      mode: "bootstrap-sol",
      ownerAddress: params.ownerAddress,
      agentAddress: params.agentAddress || undefined,
    }),
  });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as {
      error?: string;
    };
    throw new Error(
      errBody.error ?? "Unable to bootstrap Devnet SOL for transaction fees.",
    );
  }
}

export async function requestMintJudgeDusdc(params: {
  ownerAddress: string;
  vaultName: string;
  agentAddress?: string;
}): Promise<string | null> {
  const res = await fetch("/api/faucet", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      mode: "mint-dusdc",
      ownerAddress: params.ownerAddress,
      vaultName: params.vaultName,
      agentAddress: params.agentAddress || undefined,
    }),
  });
  const json = (await res.json()) as {
    ok?: boolean;
    signature?: string;
    error?: string;
  };
  if (!res.ok || !json.ok) {
    throw new Error(json.error ?? "Failed to mint 100 dUSDC.");
  }
  return json.signature ?? null;
}

export async function requestMintTwinEoaDusdc(params: {
  ownerAddress: string;
  eoaAddress: string;
}): Promise<{
  readonly signature: string | null;
  readonly eoaTokenAccount: string;
  readonly balanceRaw: bigint;
}> {
  const res = await fetch("/api/faucet", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      mode: "mint-eoa-dusdc",
      ownerAddress: params.ownerAddress,
      eoaAddress: params.eoaAddress,
    }),
  });
  const json = (await res.json()) as {
    ok?: boolean;
    signature?: string | null;
    eoaTokenAccount?: string;
    balanceRaw?: string;
    error?: string;
  };
  if (!res.ok || !json.ok || !json.eoaTokenAccount) {
    throw new Error(
      json.error ?? "Failed to fund Twin .env EOA wallet on Devnet.",
    );
  }
  return {
    signature: json.signature ?? null,
    eoaTokenAccount: json.eoaTokenAccount,
    balanceRaw: json.balanceRaw ? BigInt(json.balanceRaw) : 100_000_000n,
  };
}

export async function fetchVaultOnChainSnapshot(params: {
  connection: Connection;
  ownerPublicKey: PublicKey;
  vaultPreview: VaultPreviewAddresses;
  fallbackMint: string | null;
  programId?: PublicKey;
}): Promise<VaultOnChainSnapshot> {
  const programId = params.programId ?? PUBLIC_APP_CONFIG.aegisProgramId;
  const policyPk = new PublicKey(params.vaultPreview.vaultPolicy);
  const vaultTokenPk = new PublicKey(params.vaultPreview.vaultTokenAccount);

  const [policyInfo, vaultTokenInfo] =
    await params.connection.getMultipleAccountsInfo(
      [policyPk, vaultTokenPk],
      "confirmed",
    );

  const onChainPolicy =
    policyInfo && policyInfo.owner.equals(programId)
      ? decodeVaultPolicyAccount(policyInfo.data)
      : null;
  const vaultDusdcRaw =
    vaultTokenInfo && isSupportedSplTokenProgram(vaultTokenInfo.owner)
      ? decodeSplTokenAccount(vaultTokenInfo.data).amount
      : null;

  const activeMintStr =
    onChainPolicy?.tokenMint.toBase58() ?? params.fallbackMint;
  let ownerDusdcRaw: bigint | null = null;

  if (activeMintStr) {
    const ownerAta = deriveAssociatedTokenAddress(
      params.ownerPublicKey,
      new PublicKey(activeMintStr),
    );
    const ownerAtaInfo = await params.connection.getAccountInfo(
      ownerAta,
      "confirmed",
    );
    ownerDusdcRaw =
      ownerAtaInfo && isSupportedSplTokenProgram(ownerAtaInfo.owner)
        ? decodeSplTokenAccount(ownerAtaInfo.data).amount
        : 0n;
  }

  return {
    onChainPolicy,
    vaultDusdcRaw,
    ownerDusdcRaw,
  };
}

export function subscribeVaultOnChainAccounts(params: {
  connection: Connection;
  vaultPreview: VaultPreviewAddresses;
  onPolicyChange: (policy: DecodedVaultPolicy) => void;
  onVaultBalanceChange: (amount: bigint) => void;
  programId?: PublicKey;
}): () => void {
  const programId = params.programId ?? PUBLIC_APP_CONFIG.aegisProgramId;
  const policyPk = new PublicKey(params.vaultPreview.vaultPolicy);
  const vaultTokenPk = new PublicKey(params.vaultPreview.vaultTokenAccount);
  const subIds: number[] = [];

  try {
    subIds.push(
      params.connection.onAccountChange(
        policyPk,
        (info) => {
          if (!info.owner.equals(programId)) {
            return;
          }
          try {
            params.onPolicyChange(decodeVaultPolicyAccount(info.data));
          } catch {
            // Ignore malformed intermediate account updates.
          }
        },
        "confirmed",
      ),
    );
    subIds.push(
      params.connection.onAccountChange(
        vaultTokenPk,
        (info) => {
          if (!isSupportedSplTokenProgram(info.owner)) {
            return;
          }
          try {
            params.onVaultBalanceChange(decodeSplTokenAccount(info.data).amount);
          } catch {
            // Ignore malformed intermediate account updates.
          }
        },
        "confirmed",
      ),
    );
  } catch {
    // WebSocket subscriptions are best-effort over public RPC endpoints.
  }

  return () => {
    for (const id of subIds) {
      params.connection.removeAccountChangeListener(id).catch(() => {});
    }
  };
}

export async function signAndConfirmOwnerTransaction(params: {
  connection: Connection;
  ownerPublicKey: PublicKey;
  tx: Transaction;
  signOwnerTransaction: <T extends SignableSolanaTransaction>(
    transaction: T,
  ) => Promise<T>;
}): Promise<string> {
  const latestBlockhash =
    await params.connection.getLatestBlockhash("confirmed");
  params.tx.feePayer = params.ownerPublicKey;
  params.tx.recentBlockhash = latestBlockhash.blockhash;

  const signed = await params.signOwnerTransaction(params.tx);
  const signature = await params.connection.sendRawTransaction(
    signed.serialize(),
    { preflightCommitment: "confirmed" },
  );
  const confirmation = await confirmTransactionSafely(
    params.connection,
    {
      signature,
      blockhash: latestBlockhash.blockhash,
      lastValidBlockHeight: latestBlockhash.lastValidBlockHeight,
    },
    "confirmed",
  );
  if (confirmation.value.err) {
    throw new Error(
      `Transaction failed on-chain: ${JSON.stringify(confirmation.value.err)}`,
    );
  }
  return signature;
}
