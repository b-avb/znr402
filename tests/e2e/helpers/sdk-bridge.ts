import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Commitment, Connection, Keypair, PublicKey } from "@solana/web3.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));

function resolveRepoRoot(): string {
  // When running compiled from tests/e2e/dist/helpers/sdk-bridge.js -> 4 levels up
  // When running from source tests/e2e/helpers/sdk-bridge.ts -> 3 levels up
  const candidate4 = path.resolve(THIS_DIR, "../../../..");
  if (
    fs.existsSync(path.join(candidate4, "packages", "znr402-mcp", "package.json")) ||
    fs.existsSync(path.join(candidate4, "anchor", "idl", "znr402.json")) ||
    fs.existsSync(path.join(candidate4, "anchor", "idl", "aegis402.json"))
  ) {
    return candidate4;
  }
  const candidate3 = path.resolve(THIS_DIR, "../../..");
  if (
    fs.existsSync(path.join(candidate3, "packages", "znr402-mcp", "package.json")) ||
    fs.existsSync(path.join(candidate3, "anchor", "idl", "znr402.json")) ||
    fs.existsSync(path.join(candidate3, "anchor", "idl", "aegis402.json"))
  ) {
    return candidate3;
  }
  return candidate4;
}

export const REPO_ROOT = resolveRepoRoot();
export const DIST_INDEX_PATH = path.resolve(REPO_ROOT, "packages/znr402-mcp/dist/index.js");
export const DIST_CLI_PATH = path.resolve(REPO_ROOT, "packages/znr402-mcp/dist/cli.js");

// Enable loopback mock HTTP x402 merchant servers in local E2E suites unless explicitly overridden
process.env.ZNR402_ALLOW_PRIVATE_HOSTS ??= "true";

export type ZnrMode = "enforce" | "auto-quarantine" | "red-team";
export type AegisMode = ZnrMode;
export type RedTeamVector = "program" | "raw-spl";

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

export interface X402PaymentProof {
  signature: string;
  receiptPda: string;
  invoiceHash: string;
  vaultPolicy: string;
  amount: string;
  recipient: string;
  mint: string;
}

export interface PolicyCheckResult {
  allowed: boolean;
  code?: string;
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

export interface FetchWithZnr402Options {
  mode?: ZnrMode;
  autoQuarantine?: boolean;
  redTeam?: boolean;
  redTeamVector?: RedTeamVector;
  quarantineReason?: string;
  createMissingDestinationAta?: boolean;
  allowPrivateHosts?: boolean;
  timeoutMs?: number;
  maxResponseBytes?: number;
}
export type FetchWithAegis402Options = FetchWithZnr402Options;

export interface RequestQuarantineParams {
  proposedRecipient: PublicKey | string;
  amount: bigint | number | string;
  reason: string;
  invoiceHash?: Uint8Array | number[] | string;
  resourceUri?: string;
  requestId?: bigint | number | string;
}

export interface Znr402ClientConfig {
  rpcUrl?: string;
  connection?: Connection;
  programId?: PublicKey | string;
  vaultPolicy?: PublicKey | string;
  owner?: PublicKey | string;
  vaultName?: string;
  agentKeypair?: Keypair;
  commitment?: Commitment;
  defaultMode?: ZnrMode;
  createMissingDestinationAta?: boolean;
  allowPrivateHosts?: boolean;
  timeoutMs?: number;
  maxResponseBytes?: number;
  fetchImpl?: typeof fetch;
  nowFn?: () => bigint;
}
export type Aegis402ClientConfig = Znr402ClientConfig;

export interface Znr402ClientInstance {
  resolveVaultPolicyPda(override?: PublicKey | string): PublicKey;
  getVaultStatus(vaultPolicyOverride?: PublicKey | string): Promise<VaultStatus>;
  fetchWithZnr402(
    url: string,
    init?: RequestInit,
    options?: FetchWithZnr402Options
  ): Promise<FetchWithZnr402Result>;
  fetchWithAegis402(
    url: string,
    init?: RequestInit,
    options?: FetchWithAegis402Options
  ): Promise<FetchWithAegis402Result>;
  requestQuarantineApproval(params: RequestQuarantineParams): Promise<QuarantineApprovalResult>;
  close?(): Promise<void>;
}
export type Aegis402ClientInstance = Znr402ClientInstance;

export interface Znr402ClientConstructor {
  new (config: Znr402ClientConfig): Znr402ClientInstance;
  deriveVaultAddresses?: typeof deriveVaultAddressesFn;
  deriveReceiptPda?: typeof deriveReceiptPdaFn;
  deriveQuarantinePda?: typeof deriveQuarantinePdaFn;
}
export type Aegis402ClientConstructor = Znr402ClientConstructor;

declare function deriveVaultAddressesFn(
  owner: PublicKey | string,
  vaultName: string,
  programId?: PublicKey | string
): VaultAddresses;

declare function deriveReceiptPdaFn(
  vaultPolicy: PublicKey | string,
  invoiceHash32: Uint8Array | number[] | string,
  programId?: PublicKey | string
): PdaResult;

declare function deriveQuarantinePdaFn(
  vaultPolicy: PublicKey | string,
  requestId: bigint | number | string,
  programId?: PublicKey | string
): PdaResult;

export interface ZnrSdkModule {
  ZNR402_PROGRAM_ID: PublicKey;
  AEGIS402_PROGRAM_ID: PublicKey;
  Znr402Client: Znr402ClientConstructor;
  Aegis402Client: Aegis402ClientConstructor;
  deriveVaultAddresses: typeof deriveVaultAddressesFn;
  deriveReceiptPda: typeof deriveReceiptPdaFn;
  deriveQuarantinePda: typeof deriveQuarantinePdaFn;
  normalizeInvoiceHash32?: (input: Uint8Array | number[] | string) => Uint8Array;
  encodeXPaymentHeader?: (proof: X402PaymentProof) => string;
  decodeXPaymentHeader?: (encoded: string) => X402PaymentProof;
}
export type AegisSdkModule = ZnrSdkModule;

export function isSdkBuilt(): boolean {
  return fs.existsSync(DIST_INDEX_PATH) && fs.existsSync(DIST_CLI_PATH);
}

export function getCliPath(): string {
  return DIST_CLI_PATH;
}

let cachedSdk: ZnrSdkModule | null = null;
const trackedClients = new Set<Znr402ClientInstance>();

export function disposeTrackedClients(): void {
  for (const client of trackedClients) {
    try {
      void client.close?.();
    } catch {
      // ignore
    }
    const conn = (client as unknown as {
      connection?: {
        _rpcWebSocket?: {
          reconnect?: boolean;
          reconnect_timer_id?: ReturnType<typeof setTimeout>;
          close?: () => void;
        };
      };
    }).connection;
    const ws = conn?._rpcWebSocket;
    if (ws) {
      ws.reconnect = false;
      if (ws.reconnect_timer_id) {
        clearTimeout(ws.reconnect_timer_id);
      }
      try {
        ws.close?.();
      } catch {
        // ignore
      }
    }
  }
  trackedClients.clear();
}

/**
 * Opaque-box loader: imports ONLY from @znr402/mcp public dist/index.js
 * and NEVER references packages/znr402-mcp/src/.
 */
export async function loadZnrSdk(): Promise<ZnrSdkModule> {
  if (cachedSdk) {
    return cachedSdk;
  }

  let mod: unknown;
  const packageName: string = "@znr402/mcp";
  try {
    mod = await import(packageName);
  } catch {
    if (!fs.existsSync(DIST_INDEX_PATH)) {
      throw new Error(
        `Compiled @znr402/mcp entrypoint not found at ${DIST_INDEX_PATH}. ` +
          `Build packages/znr402-mcp first (npm --prefix packages/znr402-mcp run build).`
      );
    }
    mod = await import(pathToFileURL(DIST_INDEX_PATH).href);
  }

  const rawSdk = mod as ZnrSdkModule;
  const TrackedClientCtor = new Proxy(rawSdk.Znr402Client, {
    construct(target, argArray, newTarget) {
      const instance = Reflect.construct(target, argArray, newTarget) as Znr402ClientInstance;
      trackedClients.add(instance);
      return instance;
    },
  });

  cachedSdk = {
    ...rawSdk,
    Znr402Client: TrackedClientCtor,
    Aegis402Client: TrackedClientCtor,
  };
  return cachedSdk;
}

export const loadAegisSdk = loadZnrSdk;
