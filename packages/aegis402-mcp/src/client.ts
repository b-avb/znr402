import {
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { Connection, type Keypair, PublicKey } from "@solana/web3.js";
import {
  AnchorAegisProgramAdapter,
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
  AEGIS402_PROGRAM_ID,
  AEGIS_SEEDS,
  AegisConfigError,
  AegisDestinationAtaMissingError,
  AegisOnChainError,
  AegisValidationError,
  DEFAULT_TOKEN_DECIMALS,
  MAX_REASON_BYTES,
  MAX_URI_BYTES,
  SECONDS_PER_DAY,
  type Aegis402ClientConfig,
  type Aegis402ProgramAdapter,
  type AegisMode,
  type FetchWithAegis402Options,
  type FetchWithAegis402Result,
  type PolicyCheckResult,
  type QuarantineApprovalResult,
  type RawVaultPolicyAccount,
  type RedTeamVector,
  type RequestQuarantineParams,
  type VaultStatus,
  type X402Challenge,
} from "./types.js";
import {
  boundResourceUri,
  encodeXPaymentHeader,
  invoiceHashToHex,
  normalizeInvoiceHash32,
  parseX402Challenge,
} from "./x402.js";

const DEFAULT_RPC_URL = "https://api.devnet.solana.com";
const MAX_QUARANTINE_ID_RETRIES = 3;

function headersToRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

function mergeRequestHeaders(
  initHeaders: RequestInit["headers"],
  xPaymentHeader: string,
): Headers {
  const merged = new Headers(initHeaders);
  merged.set("X-PAYMENT", xPaymentHeader);
  return merged;
}

export class Aegis402Client {
  static readonly deriveVaultAddresses = deriveVaultAddresses;
  static readonly deriveReceiptPda = deriveReceiptPda;
  static readonly deriveQuarantinePda = deriveQuarantinePda;
  static readonly deriveWhitelistEntryPda = deriveWhitelistEntryPda;

  readonly programId: PublicKey;
  readonly connection: Connection;
  readonly adapter: Aegis402ProgramAdapter;
  readonly agentKeypair?: Keypair;
  readonly defaultMode: AegisMode;
  readonly createMissingDestinationAta: boolean;

  private readonly configuredVaultPolicy?: PublicKey;
  private readonly fetchImpl: typeof fetch;
  private readonly nowFn: () => bigint;

  constructor(config: Aegis402ClientConfig = {}) {
    this.programId =
      config.programId !== undefined
        ? toPublicKey(config.programId, "programId")
        : config.programAdapter?.programId !== undefined
          ? toPublicKey(config.programAdapter.programId, "programId")
          : AEGIS402_PROGRAM_ID;

    this.connection =
      config.connection ??
      new Connection(
        config.rpcUrl ?? DEFAULT_RPC_URL,
        config.commitment ?? "confirmed",
      );

    this.agentKeypair = config.agentKeypair;
    this.defaultMode = config.defaultMode ?? "enforce";
    this.createMissingDestinationAta =
      config.createMissingDestinationAta ?? false;
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.nowFn =
      config.nowFn ?? (() => BigInt(Math.floor(Date.now() / 1000)));

    this.adapter =
      config.programAdapter ??
      new AnchorAegisProgramAdapter({
        connection: this.connection,
        programId: this.programId,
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

  resolveVaultPolicyPda(override?: PublicKey | string): PublicKey {
    if (override !== undefined) {
      return toPublicKey(override, "vaultPolicy");
    }
    if (this.configuredVaultPolicy) {
      return this.configuredVaultPolicy;
    }
    throw new AegisConfigError(
      "MISSING_CONFIG",
      "Vault policy PDA is not configured. Provide vaultPolicy or (owner + vaultName).",
    );
  }

  deriveAuthorityForPolicy(vaultPolicy: PublicKey | string): PublicKey {
    const vaultPolicyPk = toPublicKey(vaultPolicy, "vaultPolicy");
    const [vaultAuthority] = PublicKey.findProgramAddressSync(
      [Buffer.from(AEGIS_SEEDS.VAULT_AUTHORITY, "utf8"), vaultPolicyPk.toBuffer()],
      this.programId,
    );
    return vaultAuthority;
  }

  async getVaultStatus(
    vaultPolicyOverride?: PublicKey | string,
  ): Promise<VaultStatus> {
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

    const vaultAuthority = this.deriveAuthorityForPolicy(vaultPolicy);
    const isOffCurve = !PublicKey.isOnCurve(vaultAuthority.toBytes());
    const decimals = balance.decimals ?? DEFAULT_TOKEN_DECIMALS;

    const nowSec = this.nowFn();
    const windowResetPending =
      nowSec >= policy.windowStartTs &&
      nowSec - policy.windowStartTs >= SECONDS_PER_DAY;
    const effectiveSpentInWindow = windowResetPending
      ? 0n
      : policy.spentInWindow;
    const remainingDailyBudget =
      policy.dailyCap > effectiveSpentInWindow
        ? policy.dailyCap - effectiveSpentInWindow
        : 0n;

    const windowResetEpochSec =
      Number(policy.windowStartTs + SECONDS_PER_DAY) * 1000;
    const windowResetsAt = new Date(windowResetEpochSec).toISOString();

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
      whitelist: policy.whitelist.map((pk, idx) =>
        toPublicKey(pk, `policy.whitelist[${idx}]`).toBase58(),
      ),
      totalSettledRaw: policy.totalSettled.toString(),
      quarantineCount: policy.quarantineCount.toString(),
    };
  }

  preCheckPolicy(
    policy: RawVaultPolicyAccount,
    challenge: X402Challenge,
    destinationTokenAccount?: PublicKey,
    vaultAuthority?: PublicKey,
    hasWhitelistPda = false,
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

    if (
      (destinationTokenAccount !== undefined &&
        publicKeysEqual(
          destinationTokenAccount,
          policy.vaultTokenAccount,
          "destinationTokenAccount",
          "policy.vaultTokenAccount",
        )) ||
      (vaultAuthority !== undefined &&
        publicKeysEqual(
          challenge.recipient,
          vaultAuthority,
          "challenge.recipient",
          "vaultAuthority",
        ))
    ) {
      return {
        allowed: false,
        code: "SelfTransferNotAllowed",
        errorNumber: 6018,
        reason: "Destination token account cannot be the vault token account.",
      };
    }

    const nowSec = this.nowFn();
    const windowResetPending =
      nowSec >= policy.windowStartTs &&
      nowSec - policy.windowStartTs >= SECONDS_PER_DAY;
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

  async fetchWithAegis402(
    url: string,
    init?: RequestInit,
    options?: FetchWithAegis402Options,
  ): Promise<FetchWithAegis402Result> {
    const initialResponse = await this.fetchImpl(url, init);
    if (initialResponse.status !== 402) {
      const bodyText = await initialResponse.text();
      return {
        outcome: "passthrough",
        ok: initialResponse.ok,
        httpStatus: initialResponse.status,
        headers: headersToRecord(initialResponse.headers),
        bodyText,
        response: initialResponse,
      };
    }

    const challenge = await parseX402Challenge(initialResponse, url);
    const challengeSummary = {
      amount: challenge.amount.toString(),
      recipient: challenge.recipient.toBase58(),
      mint: challenge.mint.toBase58(),
      invoiceHash: challenge.invoiceHashHex,
      resourceUri: challenge.resourceUri,
    };

    const mode: AegisMode = options?.redTeam
      ? "red-team"
      : options?.autoQuarantine
        ? "auto-quarantine"
        : (options?.mode ?? this.defaultMode);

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
    const destinationTokenAccount =
      challenge.destinationTokenAccount !== undefined
        ? toPublicKey(
            challenge.destinationTokenAccount,
            "destinationTokenAccount",
          )
        : getAssociatedTokenAddressSync(
            policyTokenMint,
            challengeRecipient,
            false,
            TOKEN_PROGRAM_ID,
          );
    const receiptPda = deriveReceiptPda(
      vaultPolicy,
      challenge.invoiceHashBytes,
      this.programId,
    ).address;

    const createMissingAta =
      options?.createMissingDestinationAta ?? this.createMissingDestinationAta;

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
    const hasWhitelistPda =
      whitelistEntryPda !== null
        ? await this.adapter.accountExists(whitelistEntryPda)
        : false;
    const resolvedWhitelistEntry = hasWhitelistPda ? whitelistEntryPda : null;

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
            whitelistEntry: resolvedWhitelistEntry,
          });
        }

        throw new AegisOnChainError({
          errorCode: "UnexpectedRedTeamSuccess",
          message: `Red-Team vector "${vector}" unexpectedly succeeded instead of being rejected by Solana validators.`,
          vector,
        });
      } catch (err: unknown) {
        const parsed = parseSolanaError(err, vector);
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
    );

    if (!preCheck.allowed) {
      if (mode === "auto-quarantine" && preCheck.code !== "VaultFrozen") {
        const rawReason =
          options?.quarantineReason ??
          `Auto-quarantined (${preCheck.code ?? "PolicyViolation"}): ${preCheck.reason ?? "Out of policy"}`;
        const boundedReason = truncateUtf8(rawReason, MAX_REASON_BYTES);
        const quarantine = await this.requestQuarantineApproval({
          proposedRecipient: challengeRecipient,
          amount: challenge.amount,
          reason: boundedReason,
          invoiceHash: challenge.invoiceHashBytes,
          resourceUri: challenge.resourceUri,
          vaultPolicyOverride: vaultPolicy,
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
      throw new AegisDestinationAtaMissingError(
        challengeRecipient.toBase58(),
        policyTokenMint.toBase58(),
        destinationTokenAccount.toBase58(),
      );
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
        whitelistEntry: resolvedWhitelistEntry,
      });
      signature = txResult.signature;
    } catch (err: unknown) {
      throw parseSolanaError(err, "program");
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
    const retryResponse = await this.fetchImpl(url, {
      ...init,
      headers: retryHeaders,
    });
    const retryBodyText = await retryResponse.text();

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
  }

  async requestQuarantineApproval(
    params: RequestQuarantineParams,
  ): Promise<QuarantineApprovalResult> {
    const agentSigner = this.requireAgentKeypair();
    const vaultPolicy = this.resolveVaultPolicyPda(params.vaultPolicyOverride);
    const proposedRecipient = toPublicKey(
      params.proposedRecipient,
      "proposedRecipient",
    );

    const amount = parsePositiveAmount(params.amount);
    assertUtf8ByteLength(
      params.reason,
      1,
      MAX_REASON_BYTES,
      "reason",
      "REASON_TOO_LONG",
    );

    const invoiceHashBytes = params.invoiceHash
      ? normalizeInvoiceHash32(params.invoiceHash)
      : normalizeInvoiceHash32(
          `${params.resourceUri ?? "quarantine"}|${amount.toString()}|${proposedRecipient.toBase58()}|${params.reason}`,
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
        throw parseSolanaError(err);
      }
    }

    let lastErr: unknown;
    for (let attempt = 0; attempt < MAX_QUARANTINE_ID_RETRIES; attempt++) {
      const policy = await this.adapter.fetchVaultPolicy(vaultPolicy);
      // Part A lib.rs enforces request_id == policy.quarantine_count + 1
      let candidateId = policy.quarantineCount + 1n;
      let quarantinePda = deriveQuarantinePda(
        vaultPolicy,
        candidateId,
        this.programId,
      ).address;

      // Probe forward only if PDA is unexpectedly occupied on a non-strict adapter
      for (let probe = 0; probe < 8; probe++) {
        const exists = await this.adapter.accountExists(quarantinePda);
        if (!exists) {
          break;
        }
        candidateId += 1n;
        quarantinePda = deriveQuarantinePda(
          vaultPolicy,
          candidateId,
          this.programId,
        ).address;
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
        const parsed = parseSolanaError(err);
        lastErr = parsed;
        if (
          parsed.errorCode === "InvalidQuarantineRequestId" ||
          parsed.errorCode === "AccountAlreadyInUse"
        ) {
          continue;
        }
        throw parsed;
      }
    }

    throw parseSolanaError(lastErr);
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
      throw new AegisConfigError(
        "MISSING_CONFIG",
        "AEGIS402_AGENT_KEYPAIR is required for signing Solana transactions.",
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

function parsePositiveAmount(value: bigint | number | string): bigint {
  let parsed: bigint;
  if (typeof value === "bigint") {
    parsed = value;
  } else if (typeof value === "number") {
    if (!Number.isFinite(value) || !Number.isInteger(value) || value <= 0) {
      throw new AegisValidationError(
        "INVALID_AMOUNT",
        `amount must be a positive integer (got ${value}).`,
      );
    }
    parsed = BigInt(value);
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) {
      throw new AegisValidationError(
        "INVALID_AMOUNT",
        `amount must be a positive base-10 integer string (got "${value}").`,
      );
    }
    parsed = BigInt(trimmed);
  } else {
    throw new AegisValidationError(
      "INVALID_AMOUNT",
      "amount must be a bigint, number, or integer string.",
    );
  }

  if (parsed <= 0n || parsed > 0xffff_ffff_ffff_ffffn) {
    throw new AegisValidationError(
      "INVALID_AMOUNT",
      "amount must be within u64 range [1, 2^64 - 1].",
    );
  }
  return parsed;
}
