import type {
  PublicKey,
  Transaction,
  VersionedTransaction,
} from "@solana/web3.js";

export type OwnerAuthSource =
  | "pollar-embedded"
  | "pollar-external"
  | "solana-wallet-adapter"
  | "devnet-sandbox";

export type SignableSolanaTransaction = Transaction | VersionedTransaction;

export interface VaultPreviewAddresses {
  readonly vaultName: string;
  readonly vaultPolicy: string;
  readonly vaultPolicyBump: number;
  readonly vaultAuthority: string;
  readonly vaultAuthorityBump: number;
  readonly vaultTokenAccount: string;
  readonly vaultTokenAccountBump: number;
  readonly isOffCurve: boolean;
}

export interface VaultPreviewOutcome {
  readonly preview: VaultPreviewAddresses | null;
  readonly validationError: string | null;
}

export interface OwnerSessionState {
  readonly connected: boolean;
  readonly verified: boolean;
  readonly connecting: boolean;
  readonly publicKey: PublicKey | null;
  readonly address: string | null;
  readonly authSource: OwnerAuthSource | null;
  readonly providerLabel: string;
  readonly canSignAnchorTransactions: boolean;
  readonly solBalanceLamports: bigint | null;
  readonly solBalanceFormatted: string | null;
  readonly balanceLoading: boolean;
  readonly balanceError: string | null;
  readonly vaultName: string;
  readonly vaultPreview: VaultPreviewAddresses | null;
  readonly vaultNameError: string | null;
  readonly isPollarConfigured: boolean;
  readonly isPollarReady: boolean;
  readonly isPollarAuthenticated: boolean;
  readonly pollarSolanaAddress: string | null;
  readonly walletAdapterAddress: string | null;
  readonly storageDegraded: boolean;
  readonly isConnectModalOpen: boolean;
}

export interface OwnerSessionContextValue extends OwnerSessionState {
  setVaultName: (nextName: string) => void;
  openConnectModal: () => void;
  closeConnectModal: () => void;
  openPollarLogin: () => void;
  openPollarRamp: () => void;
  openPollarWalletBalance: () => void;
  openSolanaWalletModal: () => void;
  connectSandboxSigner: () => void;
  refreshSolBalance: () => Promise<void>;
  disconnectAll: () => Promise<void>;
  signOwnerTransaction: <T extends SignableSolanaTransaction>(
    transaction: T,
  ) => Promise<T>;
}
