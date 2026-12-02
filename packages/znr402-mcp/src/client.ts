import { AsyncLocalStorage } from "node:async_hooks";
import {
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { Connection, type Keypair, PublicKey } from "@solana/web3.js";
import {
  AnchorZnrProgramAdapter,
  disposeSolanaConnection,
  parseSolanaError,
} from "./anchor-adapter.js";
import {
  assertUtf8ByteLength,
  deriveQuarantinePda,
  deriveReceiptPda,
  deriveVaultAddresses,
  deriveWhitelistEntryPda,
  formatTokenUnits,
  parseU64,
  publicKeysEqual,
  toPublicKey,
  truncateUtf8,
} from "./pda.js";
import {
  executePinnedFetch,
  readResponseTextBounded,
  redactSecrets,
  sanitizeErrorSecrets,
  validateTargetHttpUrlWithRecords,
  type ResolvedTargetHttpUrl,
} from "./security.js";
import {
  DEFAULT_HTTP_TIMEOUT_MS,
  DEFAULT_MAX_RESPONSE_BYTES,
  DEFAULT_TOKEN_DECIMALS,
  MAX_CHALLENGE_BODY_BYTES,
  MAX_REASON_BYTES,
  MAX_URI_BYTES,
  SECONDS_PER_DAY,
  ZNR402_PROGRAM_ID,
  ZNR_SEEDS,
  ZnrConfigError,
  ZnrDestinationAtaMissingError,
  ZnrOnChainError,
  ZnrValidationError,
  type FetchWithZnr402Options,
  type FetchWithZnr402Result,
  type PolicyCheckResult,
  type PolicyViolationCode,
  type QuarantineApprovalResult,
  type RawVaultPolicyAccount,
  type RedTeamVector,
  type RequestQuarantineParams,
  type VaultStatus,
  type X402Challenge,
  type Znr402ClientConfig,
  type Znr402ProgramAdapter,
  type ZnrMode,
} from "./types.js";
import {
  boundResourceUri,
  encodeXPaymentHeader,
  invoiceHashToHex,
  normalizeInvoiceHash32,
  parseX402Challenge,
} from "./x402.js";

const DEFAULT_RPC_URL = "https://api.devnet.solana.com";
const DEFAULT_RPC_TIMEOUT_MS = 30_000;
const MAX_QUARANTINE_ID_RETRIES = 3;
const MAX_JS_DATE_MS = 8_640_000_000_000_000n;

const QUARANTINABLE_VIOLATIONS: ReadonlySet<PolicyViolationCode> = new Set([
  "ExceedsMaxPerTx",
  "ExceedsMerchantCap",
  "ExceedsDailyCap",
  "RecipientNotWhitelisted",
]);

function parseEnvAllowPrivateHostsFallback(): boolean {
  const raw =
    process.env.ZNR402_ALLOW_PRIVATE_HOSTS?.trim() ||
    process.env.AEGIS402_ALLOW_PRIVATE_HOSTS?.trim();
  if (!raw) {
    return false;
  }
  const normalized = raw.toLowerCase();
  if (normalized === "true" || normalized === "1" || normalized === "yes") {
    return true;
  }
  if (normalized === "false" || normalized === "0" || normalized === "no") {
    return false;
  }
  throw new ZnrConfigError(
    "INVALID_ENV",
    `Invalid boolean environment value "${raw}" for ZNR402_ALLOW_PRIVATE_HOSTS. Expected true/false.`,
  );
}

function headersToRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

function buildInitialProbeHeaders(
  initHeaders: RequestInit["headers"],
): Headers | undefined {
  if (!initHeaders) {
    return undefined;
  }
  const cloned = new Headers(initHeaders);
  cloned.delete("x-payment");
  return cloned;
}

function mergeRequestHeaders(
  initHeaders: RequestInit["headers"],
  xPaymentHeader: string,
): Headers {
  const merged = new Headers(initHeaders);
  merged.set("X-PAYMENT", xPaymentHeader);
  return merged;
}

function createCombinedTimeoutSignal(
  callerSignal: AbortSignal | null | undefined,
  timeoutMs: number,
): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!callerSignal) {
    return timeoutSignal;
  }
  return AbortSignal.any([callerSignal, timeoutSignal]);
}

function isAbortOrTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== "object") {
    return false;
  }
  const name = (err as { name?: unknown }).name;
  if (name === "TimeoutError" || name === "AbortError") {
    return true;
  }
  const code = (err as { code?: unknown }).code;
  return code === "ABORT_ERR" || code === "UND_ERR_HEADERS_TIMEOUT";
}

function isRedirectError(err: unknown): boolean {
  if (!err || typeof err !== "object") {
    return false;
  }
  const msg =
    err instanceof Error ? err.message : String((err as { message?: unknown }).message ?? "");
  const causeMsg =
    "cause" in err && err.cause instanceof Error ? err.cause.message : "";
  return /redirect/i.test(`${msg} ${causeMsg}`);
}

export class Znr402Client {
  static readonly deriveVaultAddresses = deriveVaultAddresses;
  static readonly deriveReceiptPda = deriveReceiptPda;
  static readonly deriveQuarantinePda = deriveQuarantinePda;
  static readonly deriveWhitelistEntryPda = deriveWhitelistEntryPda;

  readonly programId: PublicKey;
  readonly rpcUrl: string;
  readonly connection: Connection;
  readonly adapter: Znr402ProgramAdapter;
  readonly agentKeypair?: Keypair;
  readonly defaultMode: ZnrMode;
  readonly createMissingDestinationAta: boolean;
  readonly allowPrivateHosts: boolean;
  readonly timeoutMs: number;
  readonly rpcTimeoutMs: number;
  readonly maxResponseBytes: number;

  private readonly configuredVaultPolicy?: PublicKey;
  private readonly fetchImpl: typeof fetch;
  private readonly hasCustomFetchImpl: boolean;
  private readonly unsafeSkipDnsLookup: boolean;
  private readonly nowFn: () => bigint;
  private readonly rpcSignalStorage = new AsyncLocalStorage<
    AbortSignal | undefined
  >();

  constructor(config: Znr402ClientConfig = {}) {
    this.programId =
      config.programId !== undefined
        ? toPublicKey(config.programId, "programId")
        : config.programAdapter?.programId !== undefined
          ? toPublicKey(config.programAdapter.programId, "programId")
          : ZNR402_PROGRAM_ID;

    const resolvedRpcUrl = config.rpcUrl ?? DEFAULT_RPC_URL;
    this.rpcUrl = config.connection?.rpcEndpoint ?? resolvedRpcUrl;

    this.timeoutMs =
      config.timeoutMs !== undefined &&
      Number.isFinite(config.timeoutMs) &&
      config.timeoutMs > 0
        ? Math.floor(config.timeoutMs)
        : DEFAULT_HTTP_TIMEOUT_MS;
    this.rpcTimeoutMs =
      config.rpcTimeoutMs !== undefined &&
      Number.isFinite(config.rpcTimeoutMs) &&
      config.rpcTimeoutMs > 0
        ? Math.floor(config.rpcTimeoutMs)
        : DEFAULT_RPC_TIMEOUT_MS;

    const rpcFetch: typeof fetch = async (input, init) => {
      const callerSignal = this.rpcSignalStorage.getStore();
      const baseSignal =
        init?.signal && callerSignal
          ? AbortSignal.any([init.signal, callerSignal])
          : (init?.signal ?? callerSignal);
      const signal = createCombinedTimeoutSignal(baseSignal, this.rpcTimeoutMs);
      try {
        return await globalThis.fetch(input, { ...init, signal });
      } catch (err: unknown) {
        throw sanitizeErrorSecrets(err, resolvedRpcUrl);
      }
    };

    try {
      this.connection =
        config.connection ??
        new Connection(resolvedRpcUrl, {
          commitment: config.commitment ?? "confirmed",
          fetch: rpcFetch as never,
        });
    } catch (err: unknown) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      throw new ZnrConfigError(
        "INVALID_ENV",
        `Invalid SOLANA_RPC_URL configuration: ${redactSecrets(rawMsg, resolvedRpcUrl)}`,
      );
    }

    this.agentKeypair = config.agentKeypair;
    this.defaultMode = config.defaultMode ?? "enforce";
    this.createMissingDestinationAta =
      config.createMissingDestinationAta ?? false;
    this.allowPrivateHosts =
      config.allowPrivateHosts ?? parseEnvAllowPrivateHostsFallback();
    this.maxResponseBytes =
      config.maxResponseBytes !== undefined &&
      Number.isSafeInteger(config.maxResponseBytes) &&
      config.maxResponseBytes > 0
        ? config.maxResponseBytes
        : DEFAULT_MAX_RESPONSE_BYTES;

    this.hasCustomFetchImpl = config.fetchImpl !== undefined;
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.unsafeSkipDnsLookup = config.unsafeSkipDnsLookup ?? false;
    this.nowFn =
      config.nowFn ?? (() => BigInt(Math.floor(Date.now() / 1000)));

    this.adapter =
      config.programAdapter ??
      new AnchorZnrProgramAdapter({
        connection: this.connection,
        programId: this.programId,
        rpcUrl: this.rpcUrl,
        payerHint: this.agentKeypair
          ? toPublicKey(this.agentKeypair.publicKey, "agentSigner")
          : undefined,
      });

    if (config.vaultPolicy !== undefined) {
      this.configuredVaultPolicy = toPublicKey(
        config.vaultPolicy,
        "vaultPolicy",
      );
    } else if (config.owner !== undefined && config.vaultName !== undefined) {
      this.configuredVaultPolicy = deriveVaultAddresses(
        config.owner,
        config.vaultName,
        this.programId,
      ).vaultPolicy;
    }
  }

  private runWithRpcSignal<T>(
    signal: AbortSignal | undefined,
    fn: () => Promise<T>,
  ): Promise<T> {
    if (!signal) {
      return fn();
    }
    if (signal.aborted) {
      return Promise.reject(
        new ZnrValidationError(
          "REQUEST_TIMEOUT",
          "Request aborted due to timeout or cancellation.",
        ),
      );
    }
    return this.rpcSignalStorage.run(signal, fn);
  }

  resolveVaultPolicyPda(override?: PublicKey | string): PublicKey {
    if (override !== undefined) {
      return toPublicKey(override, "vaultPolicy");
    }
    if (this.configuredVaultPolicy) {
      return this.configuredVaultPolicy;
    }
    throw new ZnrConfigError(
      "MISSING_CONFIG",
      "Vault policy PDA is not configured. Provide vaultPolicy or (owner + vaultName).",
    );
  }

  deriveAuthorityForPolicy(vaultPolicy: PublicKey | string): PublicKey {
    const vaultPolicyPk = toPublicKey(vaultPolicy, "vaultPolicy");
    const [vaultAuthority] = PublicKey.findProgramAddressSync(
      [Buffer.from(ZNR_SEEDS.VAULT_AUTHORITY, "utf8"), vaultPolicyPk.toBuffer()],
      this.programId,
    );
    return vaultAuthority;
  }

  async getVaultStatus(
    vaultPolicyOverride?: PublicKey | string,
    options?: { signal?: AbortSignal },
  ): Promise<VaultStatus> {
    return this.runWithRpcSignal(options?.signal, async () => {
      const vaultPolicy = this.resolveVaultPolicyPda(vaultPolicyOverride);
    const policy = await this.adapter.fetchVaultPolicy(vaultPolicy);
    const ownerPk = toPublicKey(policy.owner, "policy.owner");
    const agentSignerPk = toPublicKey(
      policy.agentSigner,
      "policy.agentSigner",
    );
    const tokenMintPk = toPublicKey(policy.tokenMint, "policy.tokenMint");
    const vaultTokenAccountPk = toPublicKey(
      policy.vaultTokenAccount,
      "policy.vaultTokenAccount",
    );
    const balance = await this.adapter.getTokenBalance(vaultTokenAccountPk);
    const pdaWhitelistEntries =
      (await this.adapter.fetchWhitelistEntries?.(vaultPolicy)) ?? [];

    const vaultAuthority = this.deriveAuthorityForPolicy(vaultPolicy);
    const isOffCurve = !PublicKey.isOnCurve(vaultAuthority.toBytes());
    const decimals = balance.decimals ?? DEFAULT_TOKEN_DECIMALS;

    const nowSec = this.nowFn();
    const windowResetPending =
      nowSec > policy.windowStartTs &&
      nowSec - policy.windowStartTs > SECONDS_PER_DAY;
    const effectiveSpentInWindow = windowResetPending
      ? 0n
      : policy.spentInWindow;
    const remainingDailyBudget =
      policy.dailyCap > effectiveSpentInWindow
        ? policy.dailyCap - effectiveSpentInWindow
        : 0n;

    const windowResetEpochMs =
      (policy.windowStartTs + SECONDS_PER_DAY + 1n) * 1000n;
    const windowResetsAt =
      windowResetEpochMs >= -MAX_JS_DATE_MS &&
      windowResetEpochMs <= MAX_JS_DATE_MS
        ? new Date(Number(windowResetEpochMs)).toISOString()
        : null;

    const mergedWhitelist: string[] = [];
    const seenWhitelist = new Set<string>();
    for (let idx = 0; idx < policy.whitelist.length; idx++) {
      const b58 = toPublicKey(
        policy.whitelist[idx]!,
        `policy.whitelist[${idx}]`,
      ).toBase58();
      if (!seenWhitelist.has(b58)) {
        seenWhitelist.add(b58);
        mergedWhitelist.push(b58);
      }
    }
    for (let idx = 0; idx < pdaWhitelistEntries.length; idx++) {
      const b58 = toPublicKey(
        pdaWhitelistEntries[idx]!,
        `whitelistEntry[${idx}]`,
      ).toBase58();
      if (!seenWhitelist.has(b58)) {
        seenWhitelist.add(b58);
        mergedWhitelist.push(b58);
      }
    }

    return {
      vaultPolicy: vaultPolicy.toBase58(),
      vaultAuthority: vaultAuthority.toBase58(),
      isOffCurve,
      owner: ownerPk.toBase58(),
      agentSigner: agentSignerPk.toBase58(),
      tokenMint: tokenMintPk.toBase58(),
      vaultTokenAccount: vaultTokenAccountPk.toBase58(),
      vaultName: policy.vaultName,
      decimals,
      balanceRaw: balance.amount.toString(),
      balanceFormatted: formatTokenUnits(balance.amount, decimals),
      maxPerTxRaw: policy.maxPerTx.toString(),
      maxPerTxFormatted: formatTokenUnits(policy.maxPerTx, decimals),
      dailyCapRaw: policy.dailyCap.toString(),
      dailyCapFormatted: formatTokenUnits(policy.dailyCap, decimals),
      spentInWindowRaw: policy.spentInWindow.toString(),
      effectiveSpentInWindowRaw: effectiveSpentInWindow.toString(),
      remainingDailyBudgetRaw: remainingDailyBudget.toString(),
      remainingDailyBudgetFormatted: formatTokenUnits(
        remainingDailyBudget,
        decimals,
      ),
      windowStartTs: Number(policy.windowStartTs),
      windowResetsAt,
      windowResetPending,
      isFrozen: policy.isFrozen,
      whitelist: mergedWhitelist,
      totalSettledRaw: policy.totalSettled.toString(),
      quarantineCount: policy.quarantineCount.toString(),
    };
    });
  }

  preCheckPolicy(
    policy: RawVaultPolicyAccount,
    challenge: X402Challenge,
    destinationTokenAccount?: PublicKey,
    vaultAuthority?: PublicKey,
    hasWhitelistPda = false,
    merchantMaxPerTx = 0n,
  ): PolicyCheckResult {
    if (challenge.amount <= 0n) {
      return {
        allowed: false,
        code: "InvalidAmount",
        errorNumber: 6006,
        reason: "Transfer amount must be greater than zero.",
      };
    }

    if (policy.isFrozen) {
      return {
        allowed: false,
        code: "VaultFrozen",
        errorNumber: 6003,
        reason: "Vault is currently frozen by owner emergency kill-switch.",
      };
    }

    if (
      this.agentKeypair &&
      !publicKeysEqual(
        this.agentKeypair.publicKey,
        policy.agentSigner,
        "agentSigner",
        "policy.agentSigner",
      )
    ) {
      const configuredSigner = toPublicKey(
        this.agentKeypair.publicKey,
        "agentSigner",
      );
      const policySigner = toPublicKey(
        policy.agentSigner,
        "policy.agentSigner",
      );
      return {
        allowed: false,
        code: "UnauthorizedAgent",
        errorNumber: 6004,
        reason: `Configured agent signer ${configuredSigner.toBase58()} does not match policy agentSigner ${policySigner.toBase58()}.`,
      };
    }

    if (
      !publicKeysEqual(
        challenge.mint,
        policy.tokenMint,
        "challenge.mint",
        "policy.tokenMint",
      )
    ) {
      const challengeMint = toPublicKey(challenge.mint, "challenge.mint");
      const policyMint = toPublicKey(policy.tokenMint, "policy.tokenMint");
      return {
        allowed: false,
        code: "MintMismatch",
        errorNumber: 6012,
        reason: `Challenge mint ${challengeMint.toBase58()} does not match vault policy tokenMint ${policyMint.toBase58()}.`,
      };
    }

    if (challenge.amount > policy.maxPerTx) {
      return {
        allowed: false,
        code: "ExceedsMaxPerTx",
        errorNumber: 6007,
        reason: `Requested amount ${challenge.amount.toString()} exceeds maxPerTx ${policy.maxPerTx.toString()}.`,
      };
    }

    const whitelisted =
      hasWhitelistPda ||
      policy.whitelist.some((entry, idx) =>
        publicKeysEqual(
          entry,
          challenge.recipient,
          `policy.whitelist[${idx}]`,
          "challenge.recipient",
        ),
      );
    if (!whitelisted) {
      const recipientPk = toPublicKey(
        challenge.recipient,
        "challenge.recipient",
      );
      return {
        allowed: false,
        code: "RecipientNotWhitelisted",
        errorNumber: 6008,
        reason: `Recipient ${recipientPk.toBase58()} is not in the vault allowlist.`,
      };
    }

    if (merchantMaxPerTx > 0n && challenge.amount > merchantMaxPerTx) {
      return {
        allowed: false,
        code: "ExceedsMerchantCap",
        errorNumber: 6029,
        reason: `Requested amount ${challenge.amount.toString()} exceeds per-merchant cap ${merchantMaxPerTx.toString()}.`,
      };
    }

    const effectiveDestinationAta =
      destinationTokenAccount ?? challenge.destinationTokenAccount;
    let effectiveVaultAuthority = vaultAuthority;
    let derivedPolicyPda: PublicKey | undefined;
    if (
      effectiveVaultAuthority === undefined &&
      typeof policy.vaultName === "string" &&
      policy.vaultName.trim().length > 0
    ) {
      try {
        const derived = deriveVaultAddresses(
          policy.owner,
          policy.vaultName,
          this.programId,
        );
        effectiveVaultAuthority = derived.vaultAuthority;
        derivedPolicyPda = derived.vaultPolicy;
      } catch {
        // Ignore fallback derivation failure on synthetic policy mocks.
      }
    }

    if (
      (effectiveDestinationAta !== undefined &&
        publicKeysEqual(
          effectiveDestinationAta,
          policy.vaultTokenAccount,
          "destinationTokenAccount",
          "policy.vaultTokenAccount",
        )) ||
      publicKeysEqual(
        challenge.recipient,
        policy.vaultTokenAccount,
        "challenge.recipient",
        "policy.vaultTokenAccount",
      ) ||
      (effectiveVaultAuthority !== undefined &&
        publicKeysEqual(
          challenge.recipient,
          effectiveVaultAuthority,
          "challenge.recipient",
          "vaultAuthority",
        )) ||
      (derivedPolicyPda !== undefined &&
        publicKeysEqual(
          challenge.recipient,
          derivedPolicyPda,
          "challenge.recipient",
          "vaultPolicy",
        ))
    ) {
      return {
        allowed: false,
        code: "SelfTransferNotAllowed",
        errorNumber: 6018,
        reason: "Destination token account or recipient cannot be a vault-controlled PDA.",
      };
    }

    const nowSec = this.nowFn();
    const windowResetPending =
      nowSec > policy.windowStartTs &&
      nowSec - policy.windowStartTs > SECONDS_PER_DAY;
    const effectiveSpent = windowResetPending ? 0n : policy.spentInWindow;
    const projectedSpent = effectiveSpent + challenge.amount;

    if (projectedSpent > policy.dailyCap) {
      return {
        allowed: false,
        code: "ExceedsDailyCap",
        errorNumber: 6009,
        reason: `Projected 24h window spend ${projectedSpent.toString()} exceeds dailyCap ${policy.dailyCap.toString()}.`,
      };
    }

    return { allowed: true };
  }

  private async executeSafeFetch(
    target: ResolvedTargetHttpUrl,
    init: RequestInit,
    timeoutMs: number,
    usePinnedTransport: boolean,
  ): Promise<{ response: Response; signal: AbortSignal }> {
    const signal = createCombinedTimeoutSignal(init.signal, timeoutMs);
    let response: Response;
    try {
      response = usePinnedTransport
        ? await executePinnedFetch(target, init, signal)
        : await this.fetchImpl(target.url.toString(), {
            ...init,
            redirect: "error",
            signal,
          });
    } catch (err: unknown) {
      if (isRedirectError(err)) {
        throw new ZnrValidationError(
          "INVALID_URL",
          "HTTP redirects are disabled to prevent SSRF and X-PAYMENT proof leakage.",
        );
      }
      if (
        isAbortOrTimeoutError(err) ||
        (err instanceof ZnrValidationError && err.code === "REQUEST_TIMEOUT")
      ) {
        throw new ZnrValidationError(
          "REQUEST_TIMEOUT",
          `HTTP request timed out or was cancelled after ${timeoutMs}ms.`,
        );
      }
      throw sanitizeErrorSecrets(err, this.rpcUrl);
    }

    if (
      response.redirected ||
      (response.status >= 300 && response.status < 400)
    ) {
      void response.body?.cancel().catch(() => {});
      throw new ZnrValidationError(
        "INVALID_URL",
        `HTTP redirect (${response.status}) blocked to prevent SSRF and X-PAYMENT proof leakage.`,
      );
    }

    return { response, signal };
  }

  async fetchWithZnr402(
    url: string,
    init?: RequestInit,
    options?: FetchWithZnr402Options,
  ): Promise<FetchWithZnr402Result> {
    const method = (init?.method ?? "GET").toUpperCase();
    if (
      (method === "GET" || method === "HEAD") &&
      init?.body !== undefined &&
      init?.body !== null
    ) {
      throw new ZnrValidationError(
        "INVALID_HTTP_REQUEST",
        `HTTP ${method} requests cannot include a request body.`,
      );
    }

    const effectiveAllowPrivateHosts =
      options?.allowPrivateHosts ?? this.allowPrivateHosts;
    const effectiveTimeoutMs =
      options?.timeoutMs !== undefined &&
      Number.isFinite(options.timeoutMs) &&
      options.timeoutMs > 0
        ? Math.floor(options.timeoutMs)
        : this.timeoutMs;
    const effectiveMaxResponseBytes =
      options?.maxResponseBytes !== undefined &&
      Number.isSafeInteger(options.maxResponseBytes) &&
      options.maxResponseBytes > 0
        ? options.maxResponseBytes
        : this.maxResponseBytes;

    return this.runWithRpcSignal(init?.signal ?? undefined, async () => {
      const resolvedTarget = await validateTargetHttpUrlWithRecords(url, {
        allowPrivateHosts: effectiveAllowPrivateHosts,
        skipDnsLookup:
          options?.unsafeSkipDnsLookup ?? this.unsafeSkipDnsLookup,
      });
      const usePinnedTransport =
        !this.hasCustomFetchImpl && !effectiveAllowPrivateHosts;

      const probeHeaders = buildInitialProbeHeaders(init?.headers);
      const { response: initialResponse, signal: probeSignal } =
        await this.executeSafeFetch(
          resolvedTarget,
          {
            ...init,
            method,
            ...(probeHeaders ? { headers: probeHeaders } : {}),
          },
          effectiveTimeoutMs,
          usePinnedTransport,
        );

      if (initialResponse.status !== 402) {
        const bodyText = await readResponseTextBounded(
          initialResponse,
          effectiveMaxResponseBytes,
          "HTTP response body",
          probeSignal,
        );
        return {
          outcome: "passthrough",
          ok: initialResponse.ok,
          httpStatus: initialResponse.status,
          headers: headersToRecord(initialResponse.headers),
          bodyText,
          response: initialResponse,
        };
      }

      const challenge = await parseX402Challenge(
        initialResponse,
        url,
        MAX_CHALLENGE_BODY_BYTES,
        probeSignal,
      );
      const challengeSummary = {
        amount: challenge.amount.toString(),
        recipient: challenge.recipient.toBase58(),
        mint: challenge.mint.toBase58(),
        invoiceHash: challenge.invoiceHashHex,
        resourceUri: challenge.resourceUri,
      };

      let mode: ZnrMode = options?.mode ?? this.defaultMode;
      if (options?.redTeam === true) {
        mode = "red-team";
      } else if (options?.redTeam === false && mode === "red-team") {
        mode = "enforce";
      }
      if (options?.autoQuarantine === true && options?.redTeam !== true) {
        mode = "auto-quarantine";
      } else if (
        options?.autoQuarantine === false &&
        mode === "auto-quarantine"
      ) {
        mode = "enforce";
      }

      const vaultPolicy = this.resolveVaultPolicyPda(
        options?.vaultPolicyOverride,
      );
      const policy = await this.adapter.fetchVaultPolicy(vaultPolicy);
      const policyTokenMint = toPublicKey(policy.tokenMint, "policy.tokenMint");
      const policyVaultTokenAccount = toPublicKey(
        policy.vaultTokenAccount,
        "policy.vaultTokenAccount",
      );
      const challengeRecipient = toPublicKey(
        challenge.recipient,
        "challenge.recipient",
      );
      const vaultAuthority = this.deriveAuthorityForPolicy(vaultPolicy);
      const tokenProgram = this.adapter.resolveTokenProgram
        ? await this.adapter.resolveTokenProgram(policyVaultTokenAccount)
        : TOKEN_PROGRAM_ID;
      const destinationTokenAccount =
        challenge.destinationTokenAccount !== undefined
          ? toPublicKey(
              challenge.destinationTokenAccount,
              "destinationTokenAccount",
            )
          : getAssociatedTokenAddressSync(
              policyTokenMint,
              challengeRecipient,
              true,
              tokenProgram,
            );
      const receiptPda = deriveReceiptPda(
        vaultPolicy,
        challenge.invoiceHashBytes,
        this.programId,
      ).address;

      const createMissingAta =
        options?.createMissingDestinationAta ??
        this.createMissingDestinationAta;

      const inlineWhitelisted = policy.whitelist.some((entry, idx) =>
        publicKeysEqual(
          entry,
          challengeRecipient,
          `policy.whitelist[${idx}]`,
          "challenge.recipient",
        ),
      );
      const whitelistEntryPda = inlineWhitelisted
        ? null
        : deriveWhitelistEntryPda(vaultPolicy, challengeRecipient, this.programId)
            .address;
      let hasWhitelistPda = false;
      let merchantMaxPerTx = 0n;
      if (whitelistEntryPda !== null) {
        if (this.adapter.getWhitelistEntryInfo) {
          const info = await this.adapter.getWhitelistEntryInfo(
            whitelistEntryPda,
            vaultPolicy,
            challengeRecipient,
          );
          hasWhitelistPda = info.valid;
          merchantMaxPerTx = info.maxPerTx;
        } else if (this.adapter.hasValidWhitelistEntry) {
          hasWhitelistPda = await this.adapter.hasValidWhitelistEntry(
            whitelistEntryPda,
            vaultPolicy,
            challengeRecipient,
          );
        } else {
          hasWhitelistPda = await this.adapter.accountExists(whitelistEntryPda);
        }
      }
      const resolvedWhitelistEntry = hasWhitelistPda
        ? whitelistEntryPda
        : null;

      if (mode === "red-team") {
        const agentSigner = this.requireAgentKeypair();
        const vector: RedTeamVector = options?.redTeamVector ?? "program";
        try {
          if (vector === "raw-spl") {
            await this.adapter.rawSplTransferRedTeam({
              agentSigner,
              sourceTokenAccount: policyVaultTokenAccount,
              destinationTokenAccount,
              amount: challenge.amount,
            });
          } else {
            const ataExists = await this.adapter.accountExists(
              destinationTokenAccount,
            );
            await this.adapter.executeX402Payment({
              agentSigner,
              vaultPolicy,
              vaultAuthority,
              vaultTokenAccount: policyVaultTokenAccount,
              recipient: challengeRecipient,
              destinationTokenAccount,
              paymentReceipt: receiptPda,
              amount: challenge.amount,
              invoiceHashBytes: challenge.invoiceHashBytes,
              resourceUri: challenge.resourceUri,
              createMissingAta: !ataExists && createMissingAta,
              mint: policyTokenMint,
              tokenProgram,
              whitelistEntry: resolvedWhitelistEntry,
            });
          }

          throw new ZnrOnChainError({
            errorCode: "UnexpectedRedTeamSuccess",
            message: `Red-Team vector "${vector}" unexpectedly succeeded instead of being rejected by Solana validators.`,
            vector,
          });
        } catch (err: unknown) {
          const parsed = parseSolanaError(err, vector, this.rpcUrl);
          if (parsed.errorCode === "UnexpectedRedTeamSuccess") {
            throw parsed;
          }
          return {
            outcome: "red_team_blocked",
            ok: false,
            httpStatus: 402,
            headers: headersToRecord(initialResponse.headers),
            bodyText: String(challenge.raw.bodyText ?? ""),
            challenge: challengeSummary,
            redTeamRejection: {
              vector,
              blocked: true,
              errorCode: parsed.errorCode,
              errorNumber: parsed.errorNumber,
              errorMessage: parsed.message,
              logs: parsed.logs,
            },
          };
        }
      }

      const preCheck = this.preCheckPolicy(
        policy,
        challenge,
        destinationTokenAccount,
        vaultAuthority,
        hasWhitelistPda,
        merchantMaxPerTx,
      );

      if (!preCheck.allowed) {
        if (
          mode === "auto-quarantine" &&
          preCheck.code !== undefined &&
          QUARANTINABLE_VIOLATIONS.has(preCheck.code)
        ) {
          const customReason = options?.quarantineReason?.trim();
          const rawReason =
            customReason && customReason.length > 0
              ? customReason
              : `Auto-quarantined (${preCheck.code}): ${preCheck.reason ?? "Out of policy"}`;
          const boundedReason = truncateUtf8(rawReason, MAX_REASON_BYTES).trim();
          const quarantine = await this.requestQuarantineApproval({
            proposedRecipient: challengeRecipient,
            amount: challenge.amount,
            reason: boundedReason,
            invoiceHash: challenge.invoiceHashBytes,
            resourceUri: challenge.resourceUri,
            vaultPolicyOverride: vaultPolicy,
            signal: init?.signal ?? undefined,
          });

          return {
            outcome: "quarantined",
            ok: false,
            httpStatus: 402,
            headers: headersToRecord(initialResponse.headers),
            bodyText: String(challenge.raw.bodyText ?? ""),
            challenge: challengeSummary,
            quarantine,
            policyViolation: preCheck,
          };
        }

        return {
          outcome: "policy_blocked",
          ok: false,
          httpStatus: 402,
          headers: headersToRecord(initialResponse.headers),
          bodyText: String(challenge.raw.bodyText ?? ""),
          challenge: challengeSummary,
          policyViolation: preCheck,
        };
      }

      const agentSigner = this.requireAgentKeypair();
      const ataExists = await this.adapter.accountExists(destinationTokenAccount);
      if (!ataExists && !createMissingAta) {
        throw new ZnrDestinationAtaMissingError(
          challengeRecipient.toBase58(),
          policyTokenMint.toBase58(),
          destinationTokenAccount.toBase58(),
        );
      }

      const vaultBalance = await this.adapter.getTokenBalance(
        policyVaultTokenAccount,
      );
      if (vaultBalance.amount < challenge.amount) {
        throw new ZnrOnChainError({
          errorCode: "TokenError::InsufficientFunds",
          errorNumber: 1,
          message: `Insufficient vault token balance (${vaultBalance.amount.toString()}) for x402 challenge amount (${challenge.amount.toString()}).`,
        });
      }

      const receiptExists = await this.adapter.accountExists(receiptPda);
      if (receiptExists) {
        throw new ZnrOnChainError({
          errorCode: "AccountAlreadyInUse",
          message: `PaymentReceipt PDA ${receiptPda.toBase58()} already exists for invoiceHash ${challenge.invoiceHashHex}.`,
        });
      }

      let signature: string;
      try {
        const txResult = await this.adapter.executeX402Payment({
          agentSigner,
          vaultPolicy,
          vaultAuthority,
          vaultTokenAccount: policyVaultTokenAccount,
          recipient: challengeRecipient,
          destinationTokenAccount,
          paymentReceipt: receiptPda,
          amount: challenge.amount,
          invoiceHashBytes: challenge.invoiceHashBytes,
          resourceUri: boundResourceUri(challenge.resourceUri, MAX_URI_BYTES),
          createMissingAta: !ataExists && createMissingAta,
          mint: policyTokenMint,
          tokenProgram,
          whitelistEntry: resolvedWhitelistEntry,
        });
        signature = txResult.signature;
      } catch (err: unknown) {
        if (err instanceof ZnrValidationError) {
          throw err;
        }
        throw parseSolanaError(err, "program", this.rpcUrl);
      }

      const proof = {
        signature,
        receiptPda: receiptPda.toBase58(),
        invoiceHash: challenge.invoiceHashHex,
        vaultPolicy: vaultPolicy.toBase58(),
        amount: challenge.amount.toString(),
        recipient: challengeRecipient.toBase58(),
        mint: policyTokenMint.toBase58(),
      };
      const xPaymentHeader = encodeXPaymentHeader(proof);

      const retryHeaders = mergeRequestHeaders(init?.headers, xPaymentHeader);
      const { response: retryResponse, signal: retrySignal } =
        await this.executeSafeFetch(
          resolvedTarget,
          {
            ...init,
            method,
            headers: retryHeaders,
          },
          effectiveTimeoutMs,
          usePinnedTransport,
        );
      const retryBodyText = await readResponseTextBounded(
        retryResponse,
        effectiveMaxResponseBytes,
        "HTTP retry response body",
        retrySignal,
      );

      return {
        outcome: "settled",
        ok: retryResponse.ok,
        httpStatus: retryResponse.status,
        headers: headersToRecord(retryResponse.headers),
        bodyText: retryBodyText,
        response: retryResponse,
        challenge: challengeSummary,
        settlement: {
          ...proof,
          destinationTokenAccount: destinationTokenAccount.toBase58(),
          xPaymentHeader,
        },
      };
    });
  }

  async fetchWithAegis402(
    url: string,
    init?: RequestInit,
    options?: FetchWithZnr402Options,
  ): Promise<FetchWithZnr402Result> {
    return this.fetchWithZnr402(url, init, options);
  }

  async requestQuarantineApproval(
    params: RequestQuarantineParams,
  ): Promise<QuarantineApprovalResult> {
    return this.runWithRpcSignal(params.signal, async () => {
      const agentSigner = this.requireAgentKeypair();
      const vaultPolicy = this.resolveVaultPolicyPda(
        params.vaultPolicyOverride,
      );
      const proposedRecipient = toPublicKey(
        params.proposedRecipient,
        "proposedRecipient",
      );
      const vaultAuthority = this.deriveAuthorityForPolicy(vaultPolicy);

      if (proposedRecipient.equals(PublicKey.default)) {
        throw new ZnrValidationError(
          "INVALID_PUBKEY",
          "proposedRecipient must not be the default system address (11111111111111111111111111111111).",
        );
      }
      if (
        proposedRecipient.equals(vaultPolicy) ||
        proposedRecipient.equals(vaultAuthority)
      ) {
        throw new ZnrValidationError(
          "INVALID_PUBKEY",
          "proposedRecipient cannot be vaultPolicy or vaultAuthority.",
        );
      }

      const amount = parsePositiveAmount(params.amount);
      if (
        typeof params.reason !== "string" ||
        params.reason.trim().length === 0
      ) {
        throw new ZnrValidationError(
          "INVALID_REASON",
          "reason must not be empty or whitespace-only.",
        );
      }
      assertUtf8ByteLength(
        params.reason,
        1,
        MAX_REASON_BYTES,
        "reason",
        "REASON_TOO_LONG",
      );

      const normalizedRawHash =
        typeof params.invoiceHash === "string"
          ? params.invoiceHash.trim()
          : params.invoiceHash;
      const hasExplicitHash =
        normalizedRawHash !== undefined &&
        (typeof normalizedRawHash !== "string" || normalizedRawHash.length > 0);

      const boundedFallbackUri = params.resourceUri
        ? boundResourceUri(params.resourceUri, MAX_URI_BYTES)
        : "quarantine";
      const invoiceHashBytes = hasExplicitHash
        ? normalizeInvoiceHash32(normalizedRawHash)
        : normalizeInvoiceHash32(
            `${boundedFallbackUri}|${amount.toString()}|${proposedRecipient.toBase58()}|${params.reason}`,
          );
      const invoiceHashHex = invoiceHashToHex(invoiceHashBytes);

      if (params.requestId !== undefined) {
        const explicitId = parseU64(params.requestId, "requestId");
        const quarantinePda = deriveQuarantinePda(
          vaultPolicy,
          explicitId,
          this.programId,
        ).address;
        try {
          const { signature } = await this.adapter.createQuarantineRequest({
            agentSigner,
            vaultPolicy,
            proposedRecipient,
            quarantineRequest: quarantinePda,
            requestId: explicitId,
            amount,
            invoiceHashBytes,
            reason: params.reason,
          });
          return {
            signature,
            quarantinePda: quarantinePda.toBase58(),
            vaultPolicy: vaultPolicy.toBase58(),
            requestId: explicitId.toString(),
            proposedRecipient: proposedRecipient.toBase58(),
            amount: amount.toString(),
            invoiceHash: invoiceHashHex,
            reason: params.reason,
            tokensMoved: "0",
          };
        } catch (err: unknown) {
          throw parseSolanaError(err, undefined, this.rpcUrl);
        }
      }

      let lastErr: unknown;
      for (let attempt = 0; attempt < MAX_QUARANTINE_ID_RETRIES; attempt++) {
        const policy = await this.adapter.fetchVaultPolicy(vaultPolicy);
        const candidateId = policy.quarantineCount + 1n;
        const quarantinePda = deriveQuarantinePda(
          vaultPolicy,
          candidateId,
          this.programId,
        ).address;

        const pdaOccupied = await this.adapter.accountExists(quarantinePda);
        if (pdaOccupied) {
          const latestPolicy = await this.adapter.fetchVaultPolicy(vaultPolicy);
          if (latestPolicy.quarantineCount > policy.quarantineCount) {
            lastErr = new ZnrOnChainError({
              errorCode: "AccountAlreadyInUse",
              message: `QuarantineRequest PDA ${quarantinePda.toBase58()} for request_id ${candidateId.toString()} was concurrently occupied while quarantine_count advanced to ${latestPolicy.quarantineCount.toString()}.`,
            });
            continue;
          }
          throw new ZnrOnChainError({
            errorCode: "AccountAlreadyInUse",
            message: `QuarantineRequest PDA ${quarantinePda.toBase58()} for request_id ${candidateId.toString()} is already in use while vault quarantine_count is ${policy.quarantineCount.toString()}.`,
          });
        }

        try {
          const { signature } = await this.adapter.createQuarantineRequest({
            agentSigner,
            vaultPolicy,
            proposedRecipient,
            quarantineRequest: quarantinePda,
            requestId: candidateId,
            amount,
            invoiceHashBytes,
            reason: params.reason,
          });

          return {
            signature,
            quarantinePda: quarantinePda.toBase58(),
            vaultPolicy: vaultPolicy.toBase58(),
            requestId: candidateId.toString(),
            proposedRecipient: proposedRecipient.toBase58(),
            amount: amount.toString(),
            invoiceHash: invoiceHashHex,
            reason: params.reason,
            tokensMoved: "0",
          };
        } catch (err: unknown) {
          const parsed = parseSolanaError(err, undefined, this.rpcUrl);
          lastErr = parsed;
          if (
            parsed.errorCode === "InvalidQuarantineRequestId" ||
            parsed.errorCode === "AccountAlreadyInUse"
          ) {
            const latestPolicy =
              await this.adapter.fetchVaultPolicy(vaultPolicy);
            if (latestPolicy.quarantineCount > policy.quarantineCount) {
              continue;
            }
          }
          throw parsed;
        }
      }

      if (lastErr === undefined) {
        throw new ZnrOnChainError({
          errorCode: "AccountAlreadyInUse",
          message: `Failed to allocate QuarantineRequest PDA after ${MAX_QUARANTINE_ID_RETRIES} concurrent attempts.`,
        });
      }
      throw parseSolanaError(lastErr, undefined, this.rpcUrl);
    });
  }

  async close(): Promise<void> {
    try {
      await this.adapter.close?.();
    } finally {
      disposeSolanaConnection(this.connection);
    }
  }

  private requireAgentKeypair(): Keypair {
    if (!this.agentKeypair) {
      throw new ZnrConfigError(
        "MISSING_CONFIG",
        "ZNR402_AGENT_KEYPAIR is required for signing Solana transactions.",
      );
    }
    if (this.agentKeypair.publicKey instanceof PublicKey) {
      return this.agentKeypair;
    }
    return {
      publicKey: toPublicKey(this.agentKeypair.publicKey, "agentSigner"),
      secretKey: this.agentKeypair.secretKey,
    } as unknown as Keypair;
  }
}
export { Znr402Client as Aegis402Client };

export async function fetchWithZnr402(
  url: string,
  init?: RequestInit,
  options?: FetchWithZnr402Options & {
    client?: Znr402Client;
    config?: Znr402ClientConfig;
  },
): Promise<FetchWithZnr402Result> {
  if (options?.client) {
    return options.client.fetchWithZnr402(url, init, options);
  }
  const ephemeralClient = new Znr402Client(options?.config);
  try {
    return await ephemeralClient.fetchWithZnr402(url, init, options);
  } finally {
    await ephemeralClient.close();
  }
}
export { fetchWithZnr402 as fetchWithAegis402 };

function parsePositiveAmount(value: bigint | number | string): bigint {
  let parsed: bigint;
  if (typeof value === "bigint") {
    parsed = value;
  } else if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new ZnrValidationError(
        "INVALID_AMOUNT",
        `amount must be a safe positive integer <= ${Number.MAX_SAFE_INTEGER} (got ${value}); pass a bigint or decimal string for larger u64 values.`,
      );
    }
    parsed = BigInt(value);
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) {
      throw new ZnrValidationError(
        "INVALID_AMOUNT",
        `amount must be a positive base-10 integer string (got "${value}").`,
      );
    }
    parsed = BigInt(trimmed);
  } else {
    throw new ZnrValidationError(
      "INVALID_AMOUNT",
      "amount must be a bigint, safe integer number, or integer string.",
    );
  }

  if (parsed <= 0n || parsed > 0xffff_ffff_ffff_ffffn) {
    throw new ZnrValidationError(
      "INVALID_AMOUNT",
      "amount must be within u64 range [1, 2^64 - 1].",
    );
  }
  return parsed;
}
