import * as anchorPkg from "@coral-xyz/anchor";
import type { BN, Program } from "@coral-xyz/anchor";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  type Commitment,
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { ZNR402_IDL, type Znr402 } from "./idl/index.js";
import { deriveWhitelistEntryPda, toPublicKey } from "./pda.js";
import { redactSecrets, safeStringify } from "./security.js";
import {
  WHITELIST_ENTRY_DISCRIMINATOR,
  WHITELIST_ENTRY_DISCRIMINATOR_BASE58,
  WHITELIST_ENTRY_LEGACY_SPACE,
  WHITELIST_ENTRY_SPACE,
  ZNR402_PROGRAM_ID,
  ZnrOnChainError,
  ZnrValidationError,
  type RawVaultPolicyAccount,
  type RedTeamVector,
  type Znr402ProgramAdapter,
} from "./types.js";

const anchor =
  (Reflect.get(anchorPkg, "default") as typeof anchorPkg | undefined) ??
  anchorPkg;
const {
  AnchorError,
  AnchorProvider: AnchorProviderCtor,
  BN: AnchorBN,
  Program: AnchorProgram,
} = anchor;

const FALLBACK_ZNR_ERRORS: Readonly<Record<number, string>> = {
  6000: "InvalidVaultName",
  6001: "InvalidLimitConfiguration",
  6002: "WhitelistTooLarge",
  6003: "VaultFrozen",
  6004: "UnauthorizedAgent",
  6005: "UnauthorizedOwner",
  6006: "InvalidAmount",
  6007: "ExceedsMaxPerTx",
  6008: "RecipientNotWhitelisted",
  6009: "ExceedsDailyCap",
  6010: "MathOverflow",
  6011: "InvalidVaultTokenAccount",
  6012: "MintMismatch",
  6013: "DestinationOwnerMismatch",
  6014: "UriTooLong",
  6015: "ReasonTooLong",
  6016: "QuarantineVaultMismatch",
  6017: "QuarantineAlreadyResolved",
  6018: "SelfTransferNotAllowed",
  6019: "InvalidAgentSigner",
  6020: "InvalidWhitelistEntry",
  6021: "DuplicateWhitelistEntry",
  6022: "InvalidTokenAccount",
  6023: "InvalidTokenAccountOwner",
  6024: "InvalidQuarantineRequestId",
  6025: "QuarantineNotResolved",
  6026: "WhitelistVaultMismatch",
  6027: "InvoiceAlreadySettled",
  6028: "InvalidQuarantineReason",
  6029: "ExceedsMerchantCap",
  6030: "ReceiptVaultMismatch",
  6031: "InvalidWhitelistAccount",
  6032: "MissingTokenMint",
};

function toPascalCaseErrorName(name: string): string {
  if (!name) {
    return name;
  }
  return `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}

function buildIdlErrorMap(): Map<number, { name: string; msg?: string }> {
  const map = new Map<number, { name: string; msg?: string }>();
  for (const [codeStr, name] of Object.entries(FALLBACK_ZNR_ERRORS)) {
    map.set(Number(codeStr), { name });
  }
  const errors = ZNR402_IDL.errors ?? [];
  for (const entry of errors) {
    if (typeof entry.code === "number" && typeof entry.name === "string") {
      const fallbackName = FALLBACK_ZNR_ERRORS[entry.code];
      map.set(entry.code, {
        name: fallbackName ?? toPascalCaseErrorName(entry.name),
        msg: entry.msg,
      });
    }
  }
  return map;
}

const IDL_ERROR_MAP = buildIdlErrorMap();
const TOKEN_PROGRAM_BASE58 = TOKEN_PROGRAM_ID.toBase58();
const TOKEN_2022_PROGRAM_BASE58 = TOKEN_2022_PROGRAM_ID.toBase58();
const SYSTEM_PROGRAM_BASE58 = SystemProgram.programId.toBase58();

function bnToBigInt(value: BN | bigint | number | string): bigint {
  if (typeof value === "bigint") {
    return value;
  }
  if (typeof value === "number") {
    return BigInt(value);
  }
  if (typeof value === "string") {
    return BigInt(value);
  }
  return BigInt(value.toString(10));
}

function extractLogs(err: unknown): string[] {
  if (err === null || typeof err !== "object") {
    return [];
  }
  const obj = err as {
    logs?: unknown;
    transactionLogs?: unknown;
    data?: { logs?: unknown };
    getLogs?: () => string[];
  };
  if (Array.isArray(obj.logs)) {
    return obj.logs.filter((line): line is string => typeof line === "string");
  }
  if (Array.isArray(obj.transactionLogs)) {
    return obj.transactionLogs.filter(
      (line): line is string => typeof line === "string",
    );
  }
  if (Array.isArray(obj.data?.logs)) {
    return obj.data.logs.filter(
      (line): line is string => typeof line === "string",
    );
  }
  if (typeof obj.getLogs === "function") {
    try {
      const logs = obj.getLogs();
      if (Array.isArray(logs)) {
        return logs.filter((line): line is string => typeof line === "string");
      }
    } catch {
      return [];
    }
  }
  return [];
}

function extractRawErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  if (typeof err === "string") {
    return err;
  }
  if (
    typeof err === "object" &&
    err !== null &&
    "message" in err &&
    typeof (err as { message?: unknown }).message === "string"
  ) {
    return (err as { message: string }).message;
  }
  return safeStringify(err);
}

export function parseSolanaError(
  err: unknown,
  vector?: RedTeamVector,
  rpcUrl?: string,
): ZnrOnChainError {
  if (err instanceof ZnrOnChainError) {
    const redactedMsg = redactSecrets(err.message, rpcUrl);
    const redactedLogs = err.logs.map((line) => redactSecrets(line, rpcUrl));
    if (
      redactedMsg === err.message &&
      redactedLogs.every((line, idx) => line === err.logs[idx]) &&
      (vector === undefined || err.vector === vector)
    ) {
      return err;
    }
    return new ZnrOnChainError({
      errorCode: err.errorCode,
      errorNumber: err.errorNumber,
      message: redactedMsg,
      logs: redactedLogs,
      vector: vector ?? err.vector,
    });
  }

  const rawLogs = extractLogs(err);
  const logs = rawLogs.map((line) => redactSecrets(line, rpcUrl));
  const rawMessage = extractRawErrorMessage(err);
  const message = redactSecrets(rawMessage, rpcUrl);
  const combinedText = [message, ...logs].join("\n");

  if (typeof err === "object" && err !== null) {
    const maybeAnchorErr = err as {
      error?: {
        errorCode?: { code?: string; number?: number };
        errorMessage?: string;
      };
    };
    const codeName = maybeAnchorErr.error?.errorCode?.code;
    const codeNumber = maybeAnchorErr.error?.errorCode?.number;
    if (typeof codeName === "string" && codeName.length > 0) {
      const normalizedName =
        typeof codeNumber === "number" && IDL_ERROR_MAP.has(codeNumber)
          ? IDL_ERROR_MAP.get(codeNumber)!.name
          : codeName;
      const baseMsg = redactSecrets(
        maybeAnchorErr.error?.errorMessage ?? message,
        rpcUrl,
      );
      const formattedMsg = baseMsg.includes(normalizedName)
        ? baseMsg
        : typeof codeNumber === "number"
          ? `${normalizedName} (${codeNumber}): ${baseMsg}`
          : `${normalizedName}: ${baseMsg}`;
      return new ZnrOnChainError({
        errorCode: normalizedName,
        errorNumber: codeNumber,
        message: formattedMsg,
        logs,
        vector,
      });
    }
  }

  if (rawLogs.length > 0) {
    try {
      const parsedAnchor = AnchorError.parse(rawLogs);
      if (parsedAnchor) {
        const num = parsedAnchor.error.errorCode.number;
        const normalizedName =
          IDL_ERROR_MAP.get(num)?.name ?? parsedAnchor.error.errorCode.code;
        const baseMsg = redactSecrets(
          parsedAnchor.error.errorMessage || message,
          rpcUrl,
        );
        const formattedMsg = baseMsg.includes(normalizedName)
          ? baseMsg
          : `${normalizedName} (${num}): ${baseMsg}`;
        return new ZnrOnChainError({
          errorCode: normalizedName,
          errorNumber: num,
          message: formattedMsg,
          logs,
          vector,
        });
      }
    } catch {
      // Continue to deterministic classification below.
    }
  }

  // Check SystemProgram / PDA allocation collision BEFORE generic 0x0 custom hex classification
  if (/\balready in use\b/i.test(combinedText)) {
    return new ZnrOnChainError({
      errorCode: "AccountAlreadyInUse",
      message,
      logs,
      vector,
    });
  }

  const hasTokenProgramFailure =
    combinedText.includes(`Program ${TOKEN_PROGRAM_BASE58} failed`) ||
    combinedText.includes(`Program ${TOKEN_PROGRAM_BASE58} invoke`) ||
    combinedText.includes(`Program ${TOKEN_2022_PROGRAM_BASE58} failed`) ||
    combinedText.includes(`Program ${TOKEN_2022_PROGRAM_BASE58} invoke`);
  const hasSystemProgramFailure = combinedText.includes(
    `Program ${SYSTEM_PROGRAM_BASE58} failed`,
  );

  const customHexMatch = /custom program error:\s*0x([0-9a-fA-F]+)/i.exec(
    combinedText,
  );
  if (customHexMatch?.[1]) {
    const numeric = Number.parseInt(customHexMatch[1], 16);
    const idlEntry = IDL_ERROR_MAP.get(numeric);
    if (idlEntry) {
      const baseMsg = idlEntry.msg
        ? redactSecrets(idlEntry.msg, rpcUrl)
        : message;
      const formattedMsg = baseMsg.includes(idlEntry.name)
        ? baseMsg
        : `${idlEntry.name} (${numeric}): ${baseMsg}`;
      return new ZnrOnChainError({
        errorCode: idlEntry.name,
        errorNumber: numeric,
        message: formattedMsg,
        logs,
        vector,
      });
    }

    if (numeric === 2006) {
      return new ZnrOnChainError({
        errorCode: "ConstraintSeeds",
        errorNumber: 2006,
        message,
        logs,
        vector,
      });
    }
    if (numeric === 3007) {
      return new ZnrOnChainError({
        errorCode: "AccountOwnedByWrongProgram",
        errorNumber: 3007,
        message,
        logs,
        vector,
      });
    }
    if (numeric === 3010) {
      return new ZnrOnChainError({
        errorCode: "AccountNotSigner",
        errorNumber: 3010,
        message,
        logs,
        vector,
      });
    }
    if (numeric === 3012) {
      return new ZnrOnChainError({
        errorCode: "AccountNotInitialized",
        errorNumber: 3012,
        message,
        logs,
        vector,
      });
    }

    if (!hasSystemProgramFailure) {
      if (numeric === 1) {
        return new ZnrOnChainError({
          errorCode: "TokenError::InsufficientFunds",
          errorNumber: 1,
          message,
          logs,
          vector,
        });
      }
      if (numeric === 3) {
        return new ZnrOnChainError({
          errorCode: "TokenError::MintMismatch",
          errorNumber: 3,
          message,
          logs,
          vector,
        });
      }
      if (numeric === 4) {
        return new ZnrOnChainError({
          errorCode: "TokenError::OwnerMismatch",
          errorNumber: 4,
          message,
          logs,
          vector,
        });
      }
      if (numeric === 17) {
        return new ZnrOnChainError({
          errorCode: "TokenError::AccountFrozen",
          errorNumber: 17,
          message,
          logs,
          vector,
        });
      }
    }

    return new ZnrOnChainError({
      errorCode: `CustomProgramError(${numeric})`,
      errorNumber: numeric,
      message,
      logs,
      vector,
    });
  }

  // Only match ZNR402 IDL error names when Tokenkeg did not fail without hex
  if (!hasTokenProgramFailure) {
    for (const [codeNumber, info] of IDL_ERROR_MAP.entries()) {
      if (new RegExp(`\\b${info.name}\\b`).test(combinedText)) {
        return new ZnrOnChainError({
          errorCode: info.name,
          errorNumber: codeNumber,
          message,
          logs,
          vector,
        });
      }
    }
  }

  if (
    /\bAccountNotInitialized\b|Account does not exist(?:\s+or has no data)?\b|Error Number:\s*3012\b|"Custom"\s*:\s*3012\b/.test(
      combinedText,
    )
  ) {
    return new ZnrOnChainError({
      errorCode: "AccountNotInitialized",
      errorNumber: 3012,
      message,
      logs,
      vector,
    });
  }

  if (
    /\bConstraintSeeds\b|Error Number:\s*2006\b|"Custom"\s*:\s*2006\b/.test(
      combinedText,
    )
  ) {
    return new ZnrOnChainError({
      errorCode: "ConstraintSeeds",
      errorNumber: 2006,
      message,
      logs,
      vector,
    });
  }

  if (
    /\bAccountOwnedByWrongProgram\b|Error Number:\s*3007\b|"Custom"\s*:\s*3007\b/.test(
      combinedText,
    )
  ) {
    return new ZnrOnChainError({
      errorCode: "AccountOwnedByWrongProgram",
      errorNumber: 3007,
      message,
      logs,
      vector,
    });
  }

  if (
    typeof err === "object" &&
    err !== null &&
    ((err as { name?: unknown }).name === "TimeoutError" ||
      (err as { name?: unknown }).name === "AbortError" ||
      (err as { code?: unknown }).code === "ABORT_ERR")
  ) {
    return new ZnrOnChainError({
      errorCode: "RpcTimeout",
      message: message || "Solana RPC request timed out or was cancelled.",
      logs,
      vector,
    });
  }

  return new ZnrOnChainError({
    errorCode: "TransactionFailed",
    message,
    logs,
    vector,
  });
}

interface InternalRpcWebSocket {
  reconnect?: boolean;
  setAutoReconnect?: (reconnect: boolean) => void;
  setMaxReconnects?: (maxReconnects: number) => void;
  reconnect_timer_id?: ReturnType<typeof setTimeout>;
  socket?: {
    readyState?: number;
    close?: (code?: number, data?: string) => void;
    terminate?: () => void;
  };
  queue?: Record<string, { timeout?: ReturnType<typeof setTimeout> }>;
  close?: (code?: number, data?: string) => void;
  removeAllListeners?: (event?: string) => void;
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
}

interface InternalSolanaConnection {
  _rpcWebSocket?: InternalRpcWebSocket;
  _rpcWebSocketConnected?: boolean;
  _rpcWebSocketHeartbeat?: ReturnType<typeof setInterval> | null;
  _rpcWebSocketIdleTimeout?: ReturnType<typeof setTimeout> | null;
  _rpcWebSocketGeneration?: number;
  _subscriptionsByHash?: Record<string, unknown>;
  _subscriptionCallbacksByServerSubscriptionId?: Record<string, unknown>;
  _subscriptionDisposeFunctionsByClientSubscriptionId?: Record<string, unknown>;
  _subscriptionHashByClientSubscriptionId?: Record<string, unknown>;
  _subscriptionsAutoDisposedByRpc?: Set<unknown>;
}

export function disposeSolanaConnection(connection: Connection): void {
  const internal = connection as unknown as InternalSolanaConnection;

  if (internal._rpcWebSocketHeartbeat) {
    clearInterval(internal._rpcWebSocketHeartbeat);
    internal._rpcWebSocketHeartbeat = null;
  }
  if (internal._rpcWebSocketIdleTimeout) {
    clearTimeout(internal._rpcWebSocketIdleTimeout);
    internal._rpcWebSocketIdleTimeout = null;
  }

  internal._rpcWebSocketConnected = false;
  if (typeof internal._rpcWebSocketGeneration === "number") {
    internal._rpcWebSocketGeneration =
      (internal._rpcWebSocketGeneration + 1) % Number.MAX_SAFE_INTEGER;
  }
  if (internal._subscriptionsByHash) {
    internal._subscriptionsByHash = {};
  }
  if (internal._subscriptionCallbacksByServerSubscriptionId) {
    internal._subscriptionCallbacksByServerSubscriptionId = {};
  }
  if (internal._subscriptionDisposeFunctionsByClientSubscriptionId) {
    internal._subscriptionDisposeFunctionsByClientSubscriptionId = {};
  }
  if (internal._subscriptionHashByClientSubscriptionId) {
    internal._subscriptionHashByClientSubscriptionId = {};
  }
  internal._subscriptionsAutoDisposedByRpc?.clear();

  const ws = internal._rpcWebSocket;
  if (!ws) {
    return;
  }

  try {
    ws.setAutoReconnect?.(false);
    ws.reconnect = false;
    ws.setMaxReconnects?.(0);
  } catch {
    // Ignore websocket configuration errors during teardown.
  }

  if (ws.reconnect_timer_id !== undefined) {
    clearTimeout(ws.reconnect_timer_id);
    ws.reconnect_timer_id = undefined;
  }

  if (ws.queue && typeof ws.queue === "object") {
    for (const [id, entry] of Object.entries(ws.queue)) {
      if (entry?.timeout !== undefined) {
        clearTimeout(entry.timeout);
      }
      delete ws.queue[id];
    }
  }

  try {
    ws.removeAllListeners?.();
    ws.on?.("error", () => {});
  } catch {
    // Ignore listener cleanup errors during teardown.
  }

  try {
    if (ws.socket && typeof ws.socket.terminate === "function") {
      ws.socket.terminate();
    } else if (ws.socket && typeof ws.socket.close === "function") {
      ws.socket.close(1000);
    } else if (typeof ws.close === "function") {
      ws.close(1000);
    }
  } catch {
    // Ignore already-closed socket errors during teardown.
  }
}

function normalizeSigner(signer: Keypair): Keypair {
  if (signer.publicKey instanceof PublicKey) {
    return signer;
  }
  return {
    publicKey: toPublicKey(signer.publicKey, "agentSigner"),
    secretKey: signer.secretKey,
  } as unknown as Keypair;
}

function createReadonlyWallet(publicKey: PublicKey) {
  return {
    publicKey,
    signTransaction: async <T>(tx: T): Promise<T> => tx,
    signAllTransactions: async <T>(txs: T[]): Promise<T[]> => txs,
  };
}

function hasWhitelistEntryDiscriminator(data: Uint8Array | Buffer): boolean {
  if (data.byteLength < WHITELIST_ENTRY_DISCRIMINATOR.byteLength) {
    return false;
  }
  for (let i = 0; i < WHITELIST_ENTRY_DISCRIMINATOR.byteLength; i++) {
    if (data[i] !== WHITELIST_ENTRY_DISCRIMINATOR[i]) {
      return false;
    }
  }
  return true;
}

function resolveSettlementCommitment(commitment?: Commitment): Commitment {
  return commitment === "finalized" ? "finalized" : "confirmed";
}

function isRpcMethodUnsupportedError(err: unknown): boolean {
  if (err === null || typeof err !== "object") {
    return false;
  }
  const errObj = err as { code?: unknown; message?: unknown };
  if (errObj.code === -32601) {
    return true;
  }
  const msg = extractRawErrorMessage(err);
  if (
    /\b429\b|too many requests|timed?\s*out|abort|econnrefused|enotfound|etimedout|fetch failed|network/i.test(
      msg,
    )
  ) {
    return false;
  }
  return /method not found|getprogramaccounts.*(?:disabled|unsupported|not available|not supported|not allowed)|-32601/i.test(
    msg,
  );
}

export class AnchorZnrProgramAdapter implements Znr402ProgramAdapter {
  readonly connection: Connection;
  readonly programId: PublicKey;
  readonly program: Program<Znr402>;
  readonly rpcUrl: string;

  constructor(params: {
    connection: Connection;
    programId?: PublicKey | string;
    payerHint?: PublicKey | string;
    rpcUrl?: string;
  }) {
    this.connection = params.connection;
    this.rpcUrl = params.rpcUrl ?? params.connection.rpcEndpoint;
    this.programId =
      params.programId !== undefined
        ? toPublicKey(params.programId, "programId")
        : ZNR402_PROGRAM_ID;

    const idlWithAddress = {
      ...ZNR402_IDL,
      address: this.programId.toBase58(),
    } as unknown as Znr402;

    const payerHint =
      params.payerHint !== undefined
        ? toPublicKey(params.payerHint, "payerHint")
        : Keypair.generate().publicKey;
    const dummyWallet = createReadonlyWallet(payerHint);
    const effectiveCommitment = resolveSettlementCommitment(
      this.connection.commitment,
    );
    const provider = new AnchorProviderCtor(
      this.connection,
      dummyWallet as never,
      {
        commitment: effectiveCommitment,
        preflightCommitment: effectiveCommitment,
      },
    );

    this.program = new AnchorProgram<Znr402>(
      idlWithAddress as unknown as Znr402,
      provider,
    );
  }

  async fetchVaultPolicy(
    vaultPolicy: PublicKey,
  ): Promise<RawVaultPolicyAccount> {
    const vaultPolicyPk = toPublicKey(vaultPolicy, "vaultPolicy");
    const accountNs = this.program.account as unknown as {
      vaultPolicy: {
        fetch: (addr: PublicKey) => Promise<{
          owner: PublicKey;
          agentSigner: PublicKey;
          tokenMint: PublicKey;
          vaultTokenAccount: PublicKey;
          vaultName: string;
          maxPerTx: BN;
          dailyCap: BN;
          spentInWindow: BN;
          windowStartTs: BN;
          isFrozen: boolean;
          whitelist: PublicKey[];
          totalSettled: BN;
          quarantineCount: BN;
          policyBump: number;
          authorityBump: number;
        }>;
      };
    };

    try {
      const raw = await accountNs.vaultPolicy.fetch(vaultPolicyPk);
      return {
        owner: toPublicKey(raw.owner, "policy.owner"),
        agentSigner: toPublicKey(raw.agentSigner, "policy.agentSigner"),
        tokenMint: toPublicKey(raw.tokenMint, "policy.tokenMint"),
        vaultTokenAccount: toPublicKey(
          raw.vaultTokenAccount,
          "policy.vaultTokenAccount",
        ),
        vaultName: raw.vaultName,
        maxPerTx: bnToBigInt(raw.maxPerTx),
        dailyCap: bnToBigInt(raw.dailyCap),
        spentInWindow: bnToBigInt(raw.spentInWindow),
        windowStartTs: bnToBigInt(raw.windowStartTs),
        isFrozen: raw.isFrozen,
        whitelist: raw.whitelist.map((entry, idx) =>
          toPublicKey(entry, `policy.whitelist[${idx}]`),
        ),
        totalSettled: bnToBigInt(raw.totalSettled),
        quarantineCount: bnToBigInt(raw.quarantineCount),
        policyBump: raw.policyBump,
        authorityBump: raw.authorityBump,
      };
    } catch (err: unknown) {
      throw parseSolanaError(err, undefined, this.rpcUrl);
    }
  }

  async getTokenBalance(
    tokenAccount: PublicKey,
  ): Promise<{ amount: bigint; decimals: number; uiAmountString: string }> {
    const tokenAccountPk = toPublicKey(tokenAccount, "tokenAccount");
    try {
      const res = await this.connection.getTokenAccountBalance(tokenAccountPk);
      const amount = BigInt(res.value.amount);
      const decimals = res.value.decimals;
      const uiAmountString = res.value.uiAmountString ?? "0";
      return { amount, decimals, uiAmountString };
    } catch (err: unknown) {
      throw parseSolanaError(err, undefined, this.rpcUrl);
    }
  }

  async accountExists(address: PublicKey): Promise<boolean> {
    const addressPk = toPublicKey(address, "address");
    try {
      const info = await this.connection.getAccountInfo(addressPk);
      return info !== null;
    } catch (err: unknown) {
      throw parseSolanaError(err, undefined, this.rpcUrl);
    }
  }

  async resolveTokenProgram(tokenOrMintAddress: PublicKey): Promise<PublicKey> {
    const pk = toPublicKey(tokenOrMintAddress, "tokenOrMintAddress");
    try {
      const info = await this.connection.getAccountInfo(pk);
      if (info && info.owner.equals(TOKEN_2022_PROGRAM_ID)) {
        return TOKEN_2022_PROGRAM_ID;
      }
      return TOKEN_PROGRAM_ID;
    } catch {
      return TOKEN_PROGRAM_ID;
    }
  }

  async getWhitelistEntryInfo(
    address: PublicKey,
    expectedVaultPolicy?: PublicKey,
    expectedRecipient?: PublicKey,
  ): Promise<{ valid: boolean; maxPerTx: bigint }> {
    const addressPk = toPublicKey(address, "address");
    try {
      const info = await this.connection.getAccountInfo(addressPk);
      if (
        info === null ||
        !info.owner.equals(this.programId) ||
        info.data.length < WHITELIST_ENTRY_LEGACY_SPACE ||
        !hasWhitelistEntryDiscriminator(info.data)
      ) {
        return { valid: false, maxPerTx: 0n };
      }

      const storedPolicy = new PublicKey(info.data.subarray(8, 40));
      const storedRecipient = new PublicKey(info.data.subarray(40, 72));
      if (
        storedPolicy.equals(PublicKey.default) ||
        storedRecipient.equals(PublicKey.default)
      ) {
        return { valid: false, maxPerTx: 0n };
      }

      if (expectedVaultPolicy !== undefined) {
        if (!storedPolicy.equals(toPublicKey(expectedVaultPolicy, "vaultPolicy"))) {
          return { valid: false, maxPerTx: 0n };
        }
      }

      if (expectedRecipient !== undefined) {
        if (!storedRecipient.equals(toPublicKey(expectedRecipient, "recipient"))) {
          return { valid: false, maxPerTx: 0n };
        }
      }

      const expectedPda = deriveWhitelistEntryPda(
        storedPolicy,
        storedRecipient,
        this.programId,
      );
      if (!expectedPda.address.equals(addressPk)) {
        return { valid: false, maxPerTx: 0n };
      }
      if (info.data[80] !== expectedPda.bump) {
        return { valid: false, maxPerTx: 0n };
      }

      let maxPerTx = 0n;
      if (info.data.length >= WHITELIST_ENTRY_SPACE) {
        const view = new DataView(
          info.data.buffer,
          info.data.byteOffset + 81,
          8,
        );
        maxPerTx = view.getBigUint64(0, true);
      }

      return { valid: true, maxPerTx };
    } catch (err: unknown) {
      throw parseSolanaError(err, undefined, this.rpcUrl);
    }
  }

  async hasValidWhitelistEntry(
    address: PublicKey,
    expectedVaultPolicy?: PublicKey,
    expectedRecipient?: PublicKey,
  ): Promise<boolean> {
    const info = await this.getWhitelistEntryInfo(
      address,
      expectedVaultPolicy,
      expectedRecipient,
    );
    return info.valid;
  }

  async fetchWhitelistEntries(vaultPolicy: PublicKey): Promise<PublicKey[]> {
    const vaultPolicyPk = toPublicKey(vaultPolicy, "vaultPolicy");
    try {
      const accounts = await this.connection.getProgramAccounts(
        this.programId,
        {
          filters: [
            {
              memcmp: {
                offset: 0,
                bytes: WHITELIST_ENTRY_DISCRIMINATOR_BASE58,
              },
            },
            {
              memcmp: {
                offset: 8,
                bytes: vaultPolicyPk.toBase58(),
              },
            },
          ],
        },
      );

      const recipients: PublicKey[] = [];
      for (const { pubkey, account } of accounts) {
        if (
          !account.owner.equals(this.programId) ||
          account.data.length < WHITELIST_ENTRY_LEGACY_SPACE ||
          !hasWhitelistEntryDiscriminator(account.data)
        ) {
          continue;
        }
        const storedPolicy = new PublicKey(account.data.subarray(8, 40));
        if (!storedPolicy.equals(vaultPolicyPk)) {
          continue;
        }
        const recipient = new PublicKey(account.data.subarray(40, 72));
        if (recipient.equals(PublicKey.default)) {
          continue;
        }
        const expectedPda = deriveWhitelistEntryPda(
          vaultPolicyPk,
          recipient,
          this.programId,
        );
        if (!expectedPda.address.equals(pubkey) || account.data[80] !== expectedPda.bump) {
          continue;
        }
        recipients.push(recipient);
      }
      return recipients;
    } catch (err: unknown) {
      if (isRpcMethodUnsupportedError(err)) {
        // Gracefully degrade only when RPC provider disables getProgramAccounts.
        return [];
      }
      throw parseSolanaError(err, undefined, this.rpcUrl);
    }
  }

  async executeX402Payment(params: {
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
  }): Promise<{ signature: string }> {
    try {
      const signer = normalizeSigner(params.agentSigner);
      const vaultPolicy = toPublicKey(params.vaultPolicy, "vaultPolicy");
      const vaultAuthority = toPublicKey(
        params.vaultAuthority,
        "vaultAuthority",
      );
      const vaultTokenAccount = toPublicKey(
        params.vaultTokenAccount,
        "vaultTokenAccount",
      );
      const recipient = toPublicKey(params.recipient, "recipient");
      const destinationTokenAccount = toPublicKey(
        params.destinationTokenAccount,
        "destinationTokenAccount",
      );
      const paymentReceipt = toPublicKey(
        params.paymentReceipt,
        "paymentReceipt",
      );
      const mint =
        params.mint !== undefined ? toPublicKey(params.mint, "mint") : undefined;
      const effectiveTokenProgram =
        params.tokenProgram !== undefined
          ? toPublicKey(params.tokenProgram, "tokenProgram")
          : TOKEN_PROGRAM_ID;
      const whitelistEntry =
        params.whitelistEntry != null
          ? toPublicKey(params.whitelistEntry, "whitelistEntry")
          : null;

      const preInstructions = [];
      if (params.createMissingAta && mint) {
        const canonicalAta = getAssociatedTokenAddressSync(
          mint,
          recipient,
          true,
          effectiveTokenProgram,
          ASSOCIATED_TOKEN_PROGRAM_ID,
        );
        if (!destinationTokenAccount.equals(canonicalAta)) {
          throw new ZnrValidationError(
            "INVALID_PUBKEY",
            `Cannot auto-create non-canonical destinationTokenAccount ${destinationTokenAccount.toBase58()}; expected ATA ${canonicalAta.toBase58()}.`,
          );
        }
        preInstructions.push(
          createAssociatedTokenAccountIdempotentInstruction(
            signer.publicKey,
            destinationTokenAccount,
            recipient,
            mint,
            effectiveTokenProgram,
            ASSOCIATED_TOKEN_PROGRAM_ID,
          ),
        );
      }

      const executeMethod = this.program.methods.executeX402Payment;
      if (!executeMethod) {
        throw new Error("executeX402Payment instruction missing from IDL");
      }
      const settlementCommitment = resolveSettlementCommitment(
        this.connection.commitment,
      );
      let builder = executeMethod(
        new AnchorBN(params.amount.toString(10)),
        Array.from(params.invoiceHashBytes),
        params.resourceUri,
      )
        .accountsStrict({
          agentSigner: signer.publicKey,
          vaultPolicy,
          vaultAuthority,
          vaultTokenAccount,
          recipient,
          destinationTokenAccount,
          paymentReceipt,
          tokenProgram: effectiveTokenProgram,
          systemProgram: SystemProgram.programId,
          whitelistEntry,
        })
        .preInstructions(preInstructions);

      if (effectiveTokenProgram.equals(TOKEN_2022_PROGRAM_ID) && mint) {
        builder = builder.remainingAccounts([
          { pubkey: mint, isWritable: false, isSigner: false },
        ]);
      }

      const signature = await builder.signers([signer]).rpc({
        commitment: settlementCommitment,
        preflightCommitment: settlementCommitment,
      });

      return { signature };
    } catch (err: unknown) {
      if (err instanceof ZnrValidationError) {
        throw err;
      }
      throw parseSolanaError(err, "program", this.rpcUrl);
    }
  }

  async createQuarantineRequest(params: {
    agentSigner: Keypair;
    vaultPolicy: PublicKey;
    proposedRecipient: PublicKey;
    quarantineRequest: PublicKey;
    requestId: bigint;
    amount: bigint;
    invoiceHashBytes: Uint8Array;
    reason: string;
  }): Promise<{ signature: string }> {
    try {
      const signer = normalizeSigner(params.agentSigner);
      const vaultPolicy = toPublicKey(params.vaultPolicy, "vaultPolicy");
      const proposedRecipient = toPublicKey(
        params.proposedRecipient,
        "proposedRecipient",
      );
      const quarantineRequest = toPublicKey(
        params.quarantineRequest,
        "quarantineRequest",
      );

      const quarantineMethod = this.program.methods.createQuarantineRequest;
      if (!quarantineMethod) {
        throw new Error("createQuarantineRequest instruction missing from IDL");
      }
      const settlementCommitment = resolveSettlementCommitment(
        this.connection.commitment,
      );
      const signature = await quarantineMethod(
        new AnchorBN(params.requestId.toString(10)),
        new AnchorBN(params.amount.toString(10)),
        Array.from(params.invoiceHashBytes),
        params.reason,
      )
        .accountsStrict({
          agentSigner: signer.publicKey,
          vaultPolicy,
          proposedRecipient,
          quarantineRequest,
          systemProgram: SystemProgram.programId,
        })
        .signers([signer])
        .rpc({
          commitment: settlementCommitment,
          preflightCommitment: settlementCommitment,
        });

      return { signature };
    } catch (err: unknown) {
      throw parseSolanaError(err, undefined, this.rpcUrl);
    }
  }

  async rawSplTransferRedTeam(params: {
    agentSigner: Keypair;
    sourceTokenAccount: PublicKey;
    destinationTokenAccount: PublicKey;
    amount: bigint;
  }): Promise<{ signature: string }> {
    try {
      const signer = normalizeSigner(params.agentSigner);
      const sourceTokenAccount = toPublicKey(
        params.sourceTokenAccount,
        "sourceTokenAccount",
      );
      const destinationTokenAccount = toPublicKey(
        params.destinationTokenAccount,
        "destinationTokenAccount",
      );

      const ix = createTransferInstruction(
        sourceTokenAccount,
        destinationTokenAccount,
        signer.publicKey,
        params.amount,
      );
      const tx = new Transaction().add(ix);
      const settlementCommitment = resolveSettlementCommitment(
        this.connection.commitment,
      );
      const signature = await sendAndConfirmTransaction(
        this.connection,
        tx,
        [signer],
        { commitment: settlementCommitment },
      );
      return { signature };
    } catch (err: unknown) {
      throw parseSolanaError(err, "raw-spl", this.rpcUrl);
    }
  }

  close(): void {
    disposeSolanaConnection(this.connection);
  }
}
export { AnchorZnrProgramAdapter as AnchorAegisProgramAdapter };
