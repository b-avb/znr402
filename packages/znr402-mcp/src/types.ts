import type { Commitment, Connection, Keypair } from "@solana/web3.js";
import { PublicKey } from "@solana/web3.js";

export const ZNR402_PROGRAM_ID = new PublicKey(
  "3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB",
);
export const AEGIS402_PROGRAM_ID = ZNR402_PROGRAM_ID;

export const MAX_VAULT_NAME_BYTES = 32;
export const MAX_WHITELIST_LEN = 16;
export const MAX_URI_BYTES = 128;
export const MAX_REASON_BYTES = 128;
export const MAX_CHALLENGE_BODY_BYTES = 64 * 1024;
export const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const DEFAULT_HTTP_TIMEOUT_MS = 15_000;
export const SECONDS_PER_DAY = 86_400n;
export const DEFAULT_TOKEN_DECIMALS = 6;
export const WHITELIST_ENTRY_LEGACY_SPACE = 81;
export const WHITELIST_ENTRY_SPACE = 89;
export const WHITELIST_ENTRY_DISCRIMINATOR = new Uint8Array([
  51, 70, 173, 81, 219, 192, 234, 62,
]);
export const WHITELIST_ENTRY_DISCRIMINATOR_BASE58 = "9aSeey4EaH3";

export const ZNR_SEEDS = {
  VAULT_POLICY: "vault_policy",
  VAULT_AUTHORITY: "vault_authority",
  VAULT_TOKENS: "vault_tokens",
  X402_RECEIPT: "x402_receipt",
  QUARANTINE: "quarantine",
  WHITELIST: "whitelist",
} as const;
export const AEGIS_SEEDS = ZNR_SEEDS;

export type ZnrMode = "enforce" | "auto-quarantine" | "red-team";
export type AegisMode = ZnrMode;
export type RedTeamVector = "program" | "raw-spl";

export class ZnrConfigError extends Error {
  readonly code: "MISSING_CONFIG" | "INVALID_KEYPAIR" | "INVALID_ENV";

  constructor(
    code: "MISSING_CONFIG" | "INVALID_KEYPAIR" | "INVALID_ENV",
    message: string,
  ) {
    super(message);
    this.name = "ZnrConfigError";
    this.code = code;
  }
}
export { ZnrConfigError as AegisConfigError };

export type ZnrValidationErrorCode =
  | "INVALID_PUBKEY"
  | "INVALID_VAULT_NAME"
  | "INVALID_INVOICE_HASH"
  | "INVALID_AMOUNT"
  | "INVALID_REQUEST_ID"
  | "INVALID_X402_CHALLENGE"
  | "INVALID_URL"
  | "SSRF_BLOCKED"
  | "RESPONSE_TOO_LARGE"
  | "REQUEST_TIMEOUT"
  | "INVALID_HTTP_REQUEST"
  | "INVALID_REASON"
  | "URI_TOO_LONG"
  | "REASON_TOO_LONG"
  | "OFF_CURVE_VIOLATION";
export type AegisValidationErrorCode = ZnrValidationErrorCode;

export class ZnrValidationError extends Error {
  readonly code: ZnrValidationErrorCode;

  constructor(code: ZnrValidationErrorCode, message: string) {
    super(message);
    this.name = "ZnrValidationError";
    this.code = code;
  }
}
export { ZnrValidationError as AegisValidationError };

export class ZnrPolicyViolationError extends Error {
  readonly code = "POLICY_VIOLATION" as const;
  readonly violation: PolicyCheckResult;

  constructor(violation: PolicyCheckResult, message?: string) {
    super(
      message ??
        violation.reason ??
        `Blocked by ZNR402 policy check (${violation.code ?? "UNKNOWN"})`,
    );
    this.name = "ZnrPolicyViolationError";
    this.violation = violation;
  }
}
export { ZnrPolicyViolationError as AegisPolicyViolationError };

export class ZnrDestinationAtaMissingError extends Error {
  readonly code = "DESTINATION_ATA_MISSING" as const;
  readonly recipient: string;
  readonly mint: string;
  readonly expectedAta: string;

  constructor(recipient: string, mint: string, expectedAta: string) {
    super(
      `Destination SPL token account ${expectedAta} does not exist for recipient ${recipient} and mint ${mint}. Enable createMissingDestinationAta or initialize the recipient ATA first.`,
    );
    this.name = "ZnrDestinationAtaMissingError";
    this.recipient = recipient;
    this.mint = mint;
    this.expectedAta = expectedAta;
  }
}
export { ZnrDestinationAtaMissingError as AegisDestinationAtaMissingError };

export class ZnrOnChainError extends Error {
  readonly code = "ON_CHAIN_ERROR" as const;
  readonly errorCode: string;
  readonly errorNumber?: number;
  readonly logs: string[];
  readonly vector?: RedTeamVector;

  constructor(params: {
    errorCode: string;
    errorNumber?: number;
    message: string;
    logs?: string[];
    vector?: RedTeamVector;
  }) {
    super(params.message);
    this.name = "ZnrOnChainError";
    this.errorCode = params.errorCode;
    this.errorNumber = params.errorNumber;
    this.logs = params.logs ?? [];
    this.vector = params.vector;
  }
}
export { ZnrOnChainError as AegisOnChainError };

export interface VaultAddresses {
  programId: PublicKey;
  owner: PublicKey;
  vaultName: string;
  vaultPolicy: PublicKey;
  vaultPolicyBump: number;
  vaultAuthority: PublicKey;
  vaultAuthorityBump: number;
  vaultTokenAccount: PublicKey;
  vaultTokenAccountBump: number;
  isOffCurve: boolean;
}

export interface PdaResult {
  address: PublicKey;
  bump: number;
}

export interface RawVaultPolicyAccount {
  owner: PublicKey;
  agentSigner: PublicKey;
  tokenMint: PublicKey;
  vaultTokenAccount: PublicKey;
  vaultName: string;
  maxPerTx: bigint;
  dailyCap: bigint;
  spentInWindow: bigint;
  windowStartTs: bigint;
  isFrozen: boolean;
  whitelist: PublicKey[];
  totalSettled: bigint;
  quarantineCount: bigint;
  policyBump: number;
  authorityBump: number;
}

export interface VaultStatus {
  vaultPolicy: string;
  vaultAuthority: string;
  isOffCurve: boolean;
  owner: string;
  agentSigner: string;
  tokenMint: string;
  vaultTokenAccount: string;
  vaultName: string;
  decimals: number;
  balanceRaw: string;
  balanceFormatted: string;
  maxPerTxRaw: string;
  maxPerTxFormatted: string;
  dailyCapRaw: string;
  dailyCapFormatted: string;
  spentInWindowRaw: string;
  effectiveSpentInWindowRaw: string;
  remainingDailyBudgetRaw: string;
  remainingDailyBudgetFormatted: string;
  windowStartTs: number;
  windowResetsAt: string | null;
  windowResetPending: boolean;
  isFrozen: boolean;
  whitelist: string[];
  totalSettledRaw: string;
  quarantineCount: string;
}

export interface X402Challenge {
  amount: bigint;
  recipient: PublicKey;
  mint: PublicKey;
  invoiceHashBytes: Uint8Array;
  invoiceHashHex: string;
  resourceUri: string;
  destinationTokenAccount?: PublicKey;
  raw: Record<string, unknown>;
}

export interface X402PaymentProof {
  signature: string;
  receiptPda: string;
  invoiceHash: string;
  vaultPolicy: string;
  amount: string;
  recipient: string;
  mint: string;
}

export type PolicyViolationCode =
  | "InvalidAmount"
  | "MintMismatch"
  | "VaultFrozen"
  | "UnauthorizedAgent"
  | "ExceedsMaxPerTx"
  | "ExceedsMerchantCap"
  | "RecipientNotWhitelisted"
  | "SelfTransferNotAllowed"
  | "ExceedsDailyCap";

export interface PolicyCheckResult {
  allowed: boolean;
  code?: PolicyViolationCode;
  errorNumber?: number;
  reason?: string;
}

export interface SettlementResult {
  signature: string;
  receiptPda: string;
  invoiceHash: string;
  vaultPolicy: string;
  amount: string;
  recipient: string;
  mint: string;
  destinationTokenAccount: string;
  xPaymentHeader: string;
}

export interface QuarantineApprovalResult {
  signature: string;
  quarantinePda: string;
  vaultPolicy: string;
  requestId: string;
  proposedRecipient: string;
  amount: string;
  invoiceHash: string;
  reason: string;
  tokensMoved: "0";
}

export interface RedTeamRejectionResult {
  vector: RedTeamVector;
  blocked: true;
  errorCode: string;
  errorNumber?: number;
  errorMessage: string;
  logs: string[];
}

export type FetchOutcome =
  | "passthrough"
  | "settled"
  | "quarantined"
  | "policy_blocked"
  | "red_team_blocked";

export interface FetchWithZnr402Result {
  outcome: FetchOutcome;
  ok: boolean;
  httpStatus: number;
  headers: Record<string, string>;
  bodyText: string;
  response?: Response;
  challenge?: {
    amount: string;
    recipient: string;
    mint: string;
    invoiceHash: string;
    resourceUri: string;
  };
  settlement?: SettlementResult;
  quarantine?: QuarantineApprovalResult;
  policyViolation?: PolicyCheckResult;
  redTeamRejection?: RedTeamRejectionResult;
}
export type FetchWithAegis402Result = FetchWithZnr402Result;

export interface Znr402ProgramAdapter {
  readonly programId: PublicKey;
  close?(): Promise<void> | void;
  fetchVaultPolicy(vaultPolicy: PublicKey): Promise<RawVaultPolicyAccount>;
  getTokenBalance(
    tokenAccount: PublicKey,
  ): Promise<{ amount: bigint; decimals: number; uiAmountString: string }>;
  accountExists(address: PublicKey): Promise<boolean>;
  resolveTokenProgram?(tokenOrMintAddress: PublicKey): Promise<PublicKey>;
  hasValidWhitelistEntry?(
    address: PublicKey,
    expectedVaultPolicy?: PublicKey,
    expectedRecipient?: PublicKey,
  ): Promise<boolean>;
  getWhitelistEntryInfo?(
    address: PublicKey,
    expectedVaultPolicy?: PublicKey,
    expectedRecipient?: PublicKey,
  ): Promise<{ valid: boolean; maxPerTx: bigint }>;
  fetchWhitelistEntries?(vaultPolicy: PublicKey): Promise<PublicKey[]>;
  executeX402Payment(params: {
    agentSigner: Keypair;
    vaultPolicy: PublicKey;
    vaultAuthority: PublicKey;
    vaultTokenAccount: PublicKey;
    recipient: PublicKey;
    destinationTokenAccount: PublicKey;
    paymentReceipt: PublicKey;
    amount: bigint;
    invoiceHashBytes: Uint8Array;
    resourceUri: string;
    createMissingAta?: boolean;
    mint?: PublicKey;
    tokenProgram?: PublicKey;
    whitelistEntry?: PublicKey | null;
  }): Promise<{ signature: string }>;
  createQuarantineRequest(params: {
    agentSigner: Keypair;
    vaultPolicy: PublicKey;
    proposedRecipient: PublicKey;
    quarantineRequest: PublicKey;
    requestId: bigint;
    amount: bigint;
    invoiceHashBytes: Uint8Array;
    reason: string;
  }): Promise<{ signature: string }>;
  rawSplTransferRedTeam(params: {
    agentSigner: Keypair;
    sourceTokenAccount: PublicKey;
    destinationTokenAccount: PublicKey;
    amount: bigint;
  }): Promise<{ signature: string }>;
}
export type Aegis402ProgramAdapter = Znr402ProgramAdapter;

export interface Znr402ClientConfig {
  rpcUrl?: string;
  connection?: Connection;
  programId?: PublicKey | string;
  vaultPolicy?: PublicKey | string;
  owner?: PublicKey | string;
  vaultName?: string;
  agentKeypair?: Keypair;
  /** Commitment level for reads/writes (defaults to "confirmed"; x402 settlement enforces at least "confirmed"). */
  commitment?: Commitment;
  defaultMode?: ZnrMode;
  createMissingDestinationAta?: boolean;
  allowPrivateHosts?: boolean;
  timeoutMs?: number;
  rpcTimeoutMs?: number;
  maxResponseBytes?: number;
  fetchImpl?: typeof fetch;
  /** @internal Test-only flag; never enabled implicitly by fetchImpl. */
  unsafeSkipDnsLookup?: boolean;
  nowFn?: () => bigint;
  programAdapter?: Znr402ProgramAdapter;
}
export type Aegis402ClientConfig = Znr402ClientConfig;

export interface FetchWithZnr402Options {
  mode?: ZnrMode;
  autoQuarantine?: boolean;
  redTeam?: boolean;
  redTeamVector?: RedTeamVector;
  quarantineReason?: string;
  vaultPolicyOverride?: PublicKey | string;
  createMissingDestinationAta?: boolean;
  allowPrivateHosts?: boolean;
  timeoutMs?: number;
  maxResponseBytes?: number;
  /** @internal Test-only flag; never enabled implicitly by fetchImpl. */
  unsafeSkipDnsLookup?: boolean;
}
export type FetchWithAegis402Options = FetchWithZnr402Options;

export interface RequestQuarantineParams {
  proposedRecipient: PublicKey | string;
  amount: bigint | number | string;
  reason: string;
  invoiceHash?: Uint8Array | number[] | string;
  resourceUri?: string;
  requestId?: bigint | number | string;
  vaultPolicyOverride?: PublicKey | string;
  signal?: AbortSignal;
}
