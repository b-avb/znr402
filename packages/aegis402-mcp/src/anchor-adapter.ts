import * as anchorPkg from "@coral-xyz/anchor";
import type { BN, Program } from "@coral-xyz/anchor";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferInstruction,
} from "@solana/spl-token";
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { AEGIS402_IDL, type Aegis402 } from "./idl/index.js";
import { toPublicKey } from "./pda.js";
import {
  AEGIS402_PROGRAM_ID,
  AegisOnChainError,
  type Aegis402ProgramAdapter,
  type RawVaultPolicyAccount,
  type RedTeamVector,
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

const FALLBACK_AEGIS_ERRORS: Readonly<Record<number, string>> = {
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
};

function buildIdlErrorMap(): Map<number, { name: string; msg?: string }> {
  const map = new Map<number, { name: string; msg?: string }>();
  for (const [codeStr, name] of Object.entries(FALLBACK_AEGIS_ERRORS)) {
    map.set(Number(codeStr), { name });
  }
  const errors = AEGIS402_IDL.errors ?? [];
  for (const entry of errors) {
    if (typeof entry.code === "number" && typeof entry.name === "string") {
      map.set(entry.code, { name: entry.name, msg: entry.msg });
    }
  }
  return map;
}

const IDL_ERROR_MAP = buildIdlErrorMap();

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

export function parseSolanaError(
  err: unknown,
  vector?: RedTeamVector,
): AegisOnChainError {
  if (err instanceof AegisOnChainError) {
    return err;
  }

  const logs = extractLogs(err);
  const message =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : JSON.stringify(err);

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
      return new AegisOnChainError({
        errorCode: codeName,
        errorNumber: codeNumber,
        message: maybeAnchorErr.error?.errorMessage ?? message,
        logs,
        vector,
      });
    }
  }

  if (logs.length > 0) {
    try {
      const parsedAnchor = AnchorError.parse(logs);
      if (parsedAnchor) {
        return new AegisOnChainError({
          errorCode: parsedAnchor.error.errorCode.code,
          errorNumber: parsedAnchor.error.errorCode.number,
          message: parsedAnchor.error.errorMessage || message,
          logs,
          vector,
        });
      }
    } catch {
      // Continue to regex/name matching.
    }
  }

  for (const [codeNumber, info] of IDL_ERROR_MAP.entries()) {
    if (combinedText.includes(info.name)) {
      return new AegisOnChainError({
        errorCode: info.name,
        errorNumber: codeNumber,
        message,
        logs,
        vector,
      });
    }
  }

  const customHexMatch = /custom program error:\s*0x([0-9a-fA-F]+)/i.exec(
    combinedText,
  );
  if (customHexMatch?.[1]) {
    const numeric = Number.parseInt(customHexMatch[1], 16);
    const idlEntry = IDL_ERROR_MAP.get(numeric);
    if (idlEntry) {
      return new AegisOnChainError({
        errorCode: idlEntry.name,
        errorNumber: numeric,
        message: idlEntry.msg ?? message,
        logs,
        vector,
      });
    }
    if (numeric === 4) {
      return new AegisOnChainError({
        errorCode: "TokenError::OwnerMismatch",
        errorNumber: 4,
        message,
        logs,
        vector,
      });
    }
    return new AegisOnChainError({
      errorCode: `CustomProgramError(${numeric})`,
      errorNumber: numeric,
      message,
      logs,
      vector,
    });
  }

  if (/already in use/i.test(combinedText)) {
    return new AegisOnChainError({
      errorCode: "AccountAlreadyInUse",
      message,
      logs,
      vector,
    });
  }

  if (/AccountNotInitialized|3012/.test(combinedText)) {
    return new AegisOnChainError({
      errorCode: "AccountNotInitialized",
      errorNumber: 3012,
      message,
      logs,
      vector,
    });
  }

  if (/ConstraintSeeds|2006/.test(combinedText)) {
    return new AegisOnChainError({
      errorCode: "ConstraintSeeds",
      errorNumber: 2006,
      message,
      logs,
      vector,
    });
  }

  return new AegisOnChainError({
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

export class AnchorAegisProgramAdapter implements Aegis402ProgramAdapter {
  readonly connection: Connection;
  readonly programId: PublicKey;
  readonly program: Program<Aegis402>;

  constructor(params: {
    connection: Connection;
    programId?: PublicKey | string;
    payerHint?: PublicKey | string;
  }) {
    this.connection = params.connection;
    this.programId =
      params.programId !== undefined
        ? toPublicKey(params.programId, "programId")
        : AEGIS402_PROGRAM_ID;

    const idlWithAddress = {
      ...AEGIS402_IDL,
      address: this.programId.toBase58(),
    } as unknown as Aegis402;

    const payerHint =
      params.payerHint !== undefined
        ? toPublicKey(params.payerHint, "payerHint")
        : Keypair.generate().publicKey;
    const dummyWallet = createReadonlyWallet(payerHint);
    const provider = new AnchorProviderCtor(
      this.connection,
      dummyWallet as never,
      {
        commitment: this.connection.commitment ?? "confirmed",
        preflightCommitment: this.connection.commitment ?? "confirmed",
      },
    );

    this.program = new AnchorProgram<Aegis402>(
      idlWithAddress as unknown as Aegis402,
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
  }

  async getTokenBalance(
    tokenAccount: PublicKey,
  ): Promise<{ amount: bigint; decimals: number; uiAmountString: string }> {
    const tokenAccountPk = toPublicKey(tokenAccount, "tokenAccount");
    const res = await this.connection.getTokenAccountBalance(tokenAccountPk);
    const amount = BigInt(res.value.amount);
    const decimals = res.value.decimals;
    const uiAmountString = res.value.uiAmountString ?? "0";
    return { amount, decimals, uiAmountString };
  }

  async accountExists(address: PublicKey): Promise<boolean> {
    const addressPk = toPublicKey(address, "address");
    const info = await this.connection.getAccountInfo(addressPk);
    return info !== null;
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
      const whitelistEntry =
        params.whitelistEntry != null
          ? toPublicKey(params.whitelistEntry, "whitelistEntry")
          : null;

      const preInstructions = [];
      if (params.createMissingAta && mint) {
        preInstructions.push(
          createAssociatedTokenAccountIdempotentInstruction(
            signer.publicKey,
            destinationTokenAccount,
            recipient,
            mint,
            TOKEN_PROGRAM_ID,
            ASSOCIATED_TOKEN_PROGRAM_ID,
          ),
        );
      }

      const executeMethod = this.program.methods.executeX402Payment;
      if (!executeMethod) {
        throw new Error("executeX402Payment instruction missing from IDL");
      }
      const signature = await executeMethod(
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
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          whitelistEntry,
        })
        .preInstructions(preInstructions)
        .signers([signer])
        .rpc();

      return { signature };
    } catch (err: unknown) {
      throw parseSolanaError(err, "program");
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
        .rpc();

      return { signature };
    } catch (err: unknown) {
      throw parseSolanaError(err);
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
      const signature = await sendAndConfirmTransaction(
        this.connection,
        tx,
        [signer],
        { commitment: this.connection.commitment ?? "confirmed" },
      );
      return { signature };
    } catch (err: unknown) {
      throw parseSolanaError(err, "raw-spl");
    }
  }

  close(): void {
    disposeSolanaConnection(this.connection);
  }
}
