import {
  type Connection,
  PublicKey,
  type Transaction,
} from "@solana/web3.js";
import {
  type DecodedVaultPolicy,
  decodeSplTokenAccount,
  decodeVaultPolicyAccount,
  deriveAssociatedTokenAddress,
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
    dusdcMint: typeof json.dusdcMint === "string" ? json.dusdcMint : null,
    decimals: typeof json.decimals === "number" ? json.decimals : 6,
    defaultMerchant:
      typeof json.defaultMerchant === "string" ? json.defaultMerchant : null,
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

export async function fetchVaultOnChainSnapshot(params: {
  connection: Connection;
  ownerPublicKey: PublicKey;
  vaultPreview: VaultPreviewAddresses;
  fallbackMint: string | null;
}): Promise<VaultOnChainSnapshot> {
  const policyPk = new PublicKey(params.vaultPreview.vaultPolicy);
  const vaultTokenPk = new PublicKey(params.vaultPreview.vaultTokenAccount);

  const [policyInfo, vaultTokenInfo] =
    await params.connection.getMultipleAccountsInfo(
      [policyPk, vaultTokenPk],
      "confirmed",
    );

  const onChainPolicy = policyInfo
    ? decodeVaultPolicyAccount(policyInfo.data)
    : null;
  const vaultDusdcRaw = vaultTokenInfo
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
    ownerDusdcRaw = ownerAtaInfo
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
}): () => void {
  const policyPk = new PublicKey(params.vaultPreview.vaultPolicy);
  const vaultTokenPk = new PublicKey(params.vaultPreview.vaultTokenAccount);
  const subIds: number[] = [];

  try {
    subIds.push(
      params.connection.onAccountChange(
        policyPk,
        (info) => {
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
  const confirmation = await params.connection.confirmTransaction(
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
