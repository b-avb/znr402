import { Keypair, PublicKey } from "@solana/web3.js";
import {
  deriveQuarantinePda,
  deriveReceiptPda,
  deriveVaultAddresses,
  deriveWhitelistEntryPda,
} from "../../src/pda.js";
import {
  MAX_REASON_BYTES,
  MAX_URI_BYTES,
  SECONDS_PER_DAY,
  ZNR402_PROGRAM_ID,
  ZnrOnChainError,
  type RawVaultPolicyAccount,
  type Znr402ProgramAdapter,
} from "../../src/types.js";

const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function encodeBase58(bytes: Uint8Array): string {
  let num = 0n;
  for (const b of bytes) {
    num = (num << 8n) + BigInt(b);
  }
  let out = "";
  while (num > 0n) {
    out = BASE58_ALPHABET[Number(num % 58n)]! + out;
    num /= 58n;
  }
  for (const b of bytes) {
    if (b === 0) out = `1${out}`;
    else break;
  }
  return out;
}

export interface MockReceiptRecord {
  vaultPolicy: PublicKey;
  agentSigner: PublicKey;
  recipient: PublicKey;
  tokenMint: PublicKey;
  amount: bigint;
  invoiceHashHex: string;
  resourceUri: string;
  paidAt: bigint;
  signature: string;
}

export interface MockQuarantineRecord {
  vaultPolicy: PublicKey;
  requestId: bigint;
  proposedRecipient: PublicKey;
  amount: bigint;
  invoiceHashHex: string;
  reason: string;
  status: "pending" | "approved" | "rejected";
  signature: string;
}

export class MockZnrProgramAdapter implements Znr402ProgramAdapter {
  readonly programId: PublicKey;
  nowFn: () => bigint;

  private readonly vaults = new Map<string, RawVaultPolicyAccount>();
  private readonly tokenBalances = new Map<
    string,
    { amount: bigint; decimals: number; owner: PublicKey; mint: PublicKey }
  >();
  private readonly existingAccounts = new Set<string>();
  private readonly validWhitelistEntries = new Map<
    string,
    { vaultPolicy: PublicKey; recipient: PublicKey; maxPerTx: bigint }
  >();
  readonly receipts = new Map<string, MockReceiptRecord>();
  readonly quarantines = new Map<string, MockQuarantineRecord>();
  executePaymentCallCount = 0;
  createQuarantineCallCount = 0;
  private txCounter = 0;

  constructor(options?: { programId?: PublicKey; nowFn?: () => bigint }) {
    this.programId = options?.programId ?? ZNR402_PROGRAM_ID;
    this.nowFn =
      options?.nowFn ?? (() => BigInt(Math.floor(Date.now() / 1000)));
  }

  seedVault(params: {
    owner: PublicKey;
    agentSigner: PublicKey;
    tokenMint: PublicKey;
    vaultName: string;
    maxPerTx: bigint;
    dailyCap: bigint;
    spentInWindow?: bigint;
    windowStartTs?: bigint;
    isFrozen?: boolean;
    whitelist: PublicKey[];
    balance: bigint;
    decimals?: number;
    quarantineCount?: bigint;
    totalSettled?: bigint;
  }) {
    const derived = deriveVaultAddresses(
      params.owner,
      params.vaultName,
      this.programId,
    );
    const now = this.nowFn();
    const policy: RawVaultPolicyAccount = {
      owner: params.owner,
      agentSigner: params.agentSigner,
      tokenMint: params.tokenMint,
      vaultTokenAccount: derived.vaultTokenAccount,
      vaultName: params.vaultName,
      maxPerTx: params.maxPerTx,
      dailyCap: params.dailyCap,
      spentInWindow: params.spentInWindow ?? 0n,
      windowStartTs: params.windowStartTs ?? now,
      isFrozen: params.isFrozen ?? false,
      whitelist: [...params.whitelist],
      totalSettled: params.totalSettled ?? 0n,
      quarantineCount: params.quarantineCount ?? 0n,
      policyBump: derived.vaultPolicyBump,
      authorityBump: derived.vaultAuthorityBump,
    };

    this.vaults.set(derived.vaultPolicy.toBase58(), policy);
    this.existingAccounts.add(derived.vaultPolicy.toBase58());
    this.existingAccounts.add(derived.vaultTokenAccount.toBase58());
    this.tokenBalances.set(derived.vaultTokenAccount.toBase58(), {
      amount: params.balance,
      decimals: params.decimals ?? 6,
      owner: derived.vaultAuthority,
      mint: params.tokenMint,
    });

    return derived;
  }

  seedTokenAccount(params: {
    address: PublicKey;
    owner: PublicKey;
    mint: PublicKey;
    amount?: bigint;
    decimals?: number;
  }) {
    const key = params.address.toBase58();
    this.existingAccounts.add(key);
    this.tokenBalances.set(key, {
      amount: params.amount ?? 0n,
      decimals: params.decimals ?? 6,
      owner: params.owner,
      mint: params.mint,
    });
  }

  seedExistingAddress(address: PublicKey) {
    this.existingAccounts.add(address.toBase58());
  }

  seedWhitelistEntry(
    vaultPolicy: PublicKey,
    recipient: PublicKey,
    maxPerTx = 0n,
  ): PublicKey {
    const pda = deriveWhitelistEntryPda(
      vaultPolicy,
      recipient,
      this.programId,
    ).address;
    this.existingAccounts.add(pda.toBase58());
    this.validWhitelistEntries.set(pda.toBase58(), {
      vaultPolicy,
      recipient,
      maxPerTx,
    });
    return pda;
  }

  mutateVault(
    vaultPolicy: PublicKey,
    mutator: (policy: RawVaultPolicyAccount) => void,
  ) {
    const policy = this.vaults.get(vaultPolicy.toBase58());
    if (!policy) {
      throw new Error(`Unknown mock vaultPolicy ${vaultPolicy.toBase58()}`);
    }
    mutator(policy);
  }

  async fetchVaultPolicy(
    vaultPolicy: PublicKey,
  ): Promise<RawVaultPolicyAccount> {
    const found = this.vaults.get(vaultPolicy.toBase58());
    if (!found) {
      throw new ZnrOnChainError({
        errorCode: "AccountNotInitialized",
        errorNumber: 3012,
        message: `Account does not exist ${vaultPolicy.toBase58()}`,
      });
    }
    return {
      ...found,
      whitelist: [...found.whitelist],
    };
  }

  async getTokenBalance(
    tokenAccount: PublicKey,
  ): Promise<{ amount: bigint; decimals: number; uiAmountString: string }> {
    const found = this.tokenBalances.get(tokenAccount.toBase58());
    if (!found) {
      throw new ZnrOnChainError({
        errorCode: "AccountNotInitialized",
        errorNumber: 3012,
        message: `Token account does not exist ${tokenAccount.toBase58()}`,
      });
    }
    return {
      amount: found.amount,
      decimals: found.decimals,
      uiAmountString: found.amount.toString(),
    };
  }

  async accountExists(address: PublicKey): Promise<boolean> {
    return this.existingAccounts.has(address.toBase58());
  }

  async getWhitelistEntryInfo(
    address: PublicKey,
    expectedVaultPolicy?: PublicKey,
    expectedRecipient?: PublicKey,
  ): Promise<{ valid: boolean; maxPerTx: bigint }> {
    const rec = this.validWhitelistEntries.get(address.toBase58());
    if (!rec) {
      return { valid: false, maxPerTx: 0n };
    }
    if (expectedVaultPolicy && !rec.vaultPolicy.equals(expectedVaultPolicy)) {
      return { valid: false, maxPerTx: 0n };
    }
    if (expectedRecipient && !rec.recipient.equals(expectedRecipient)) {
      return { valid: false, maxPerTx: 0n };
    }
    return { valid: true, maxPerTx: rec.maxPerTx };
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
    const out: PublicKey[] = [];
    for (const rec of this.validWhitelistEntries.values()) {
      if (rec.vaultPolicy.equals(vaultPolicy)) {
        out.push(rec.recipient);
      }
    }
    return out;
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
    this.executePaymentCallCount += 1;
    const policy = this.vaults.get(params.vaultPolicy.toBase58());
    if (!policy) {
      throw new ZnrOnChainError({
        errorCode: "AccountNotInitialized",
        errorNumber: 3012,
        message: "VaultPolicy account not initialized",
        vector: "program",
      });
    }

    if (
      params.createMissingAta &&
      !this.existingAccounts.has(params.destinationTokenAccount.toBase58())
    ) {
      this.seedTokenAccount({
        address: params.destinationTokenAccount,
        owner: params.recipient,
        mint: params.mint ?? policy.tokenMint,
        amount: 0n,
      });
    }

    if (!this.existingAccounts.has(params.destinationTokenAccount.toBase58())) {
      throw new ZnrOnChainError({
        errorCode: "AccountNotInitialized",
        errorNumber: 3012,
        message:
          "AnchorError caused by account: destination_token_account. Error Code: AccountNotInitialized (3012).",
        vector: "program",
      });
    }

    const destAcc = this.tokenBalances.get(
      params.destinationTokenAccount.toBase58(),
    );
    if (!destAcc) {
      throw new ZnrOnChainError({
        errorCode: "InvalidTokenAccount",
        errorNumber: 6022,
        message:
          "Provided destination account is not an initialized SPL token account.",
        vector: "program",
      });
    }
    if (params.destinationTokenAccount.equals(policy.vaultTokenAccount)) {
      throw new ZnrOnChainError({
        errorCode: "SelfTransferNotAllowed",
        errorNumber: 6018,
        message:
          "Destination token account cannot be the vault token account.",
        vector: "program",
      });
    }
    if (!destAcc.mint.equals(policy.tokenMint)) {
      throw new ZnrOnChainError({
        errorCode: "MintMismatch",
        errorNumber: 6012,
        message: "Token mint does not match vault policy mint.",
        vector: "program",
      });
    }
    if (!destAcc.owner.equals(params.recipient)) {
      throw new ZnrOnChainError({
        errorCode: "DestinationOwnerMismatch",
        errorNumber: 6013,
        message: "Destination token account owner does not match recipient.",
        vector: "program",
      });
    }

    const expectedReceipt = deriveReceiptPda(
      params.vaultPolicy,
      params.invoiceHashBytes,
      this.programId,
    ).address;
    if (!expectedReceipt.equals(params.paymentReceipt)) {
      throw new ZnrOnChainError({
        errorCode: "ConstraintSeeds",
        errorNumber: 2006,
        message: "PaymentReceipt PDA seeds mismatch.",
        vector: "program",
      });
    }
    if (this.existingAccounts.has(params.paymentReceipt.toBase58())) {
      throw new ZnrOnChainError({
        errorCode: "AccountAlreadyInUse",
        message: `Allocate: account Address { address: ${params.paymentReceipt.toBase58()}, base: None } already in use`,
        vector: "program",
      });
    }

    if (params.amount <= 0n) {
      throw new ZnrOnChainError({
        errorCode: "InvalidAmount",
        errorNumber: 6006,
        message: "Transfer amount must be greater than zero.",
        vector: "program",
      });
    }
    if (Buffer.byteLength(params.resourceUri, "utf8") > MAX_URI_BYTES) {
      throw new ZnrOnChainError({
        errorCode: "UriTooLong",
        errorNumber: 6014,
        message: "Resource URI exceeds 128 bytes.",
        vector: "program",
      });
    }
    if (policy.isFrozen) {
      throw new ZnrOnChainError({
        errorCode: "VaultFrozen",
        errorNumber: 6003,
        message: "Vault is currently frozen by owner emergency kill-switch.",
        vector: "program",
      });
    }
    if (!params.agentSigner.publicKey.equals(policy.agentSigner)) {
      throw new ZnrOnChainError({
        errorCode: "UnauthorizedAgent",
        errorNumber: 6004,
        message: "Signer does not match the authorized agent session key.",
        vector: "program",
      });
    }
    if (params.amount > policy.maxPerTx) {
      throw new ZnrOnChainError({
        errorCode: "ExceedsMaxPerTx",
        errorNumber: 6007,
        message: "Blocked by ZNR402: amount exceeds per-transaction cap.",
        vector: "program",
      });
    }
    const wlRec =
      params.whitelistEntry != null
        ? this.validWhitelistEntries.get(params.whitelistEntry.toBase58())
        : undefined;
    const hasWhitelistPda = wlRec !== undefined;
    if (
      !hasWhitelistPda &&
      !policy.whitelist.some((w) => w.equals(params.recipient))
    ) {
      throw new ZnrOnChainError({
        errorCode: "RecipientNotWhitelisted",
        errorNumber: 6008,
        message: "Blocked by ZNR402: recipient is not in the vault allowlist.",
        vector: "program",
      });
    }
    if (wlRec && wlRec.maxPerTx > 0n && params.amount > wlRec.maxPerTx) {
      throw new ZnrOnChainError({
        errorCode: "ExceedsMerchantCap",
        errorNumber: 6029,
        message:
          "Blocked by ZNR402: amount exceeds per-merchant spending cap.",
        vector: "program",
      });
    }

    const now = this.nowFn();
    if (now > policy.windowStartTs && now - policy.windowStartTs > SECONDS_PER_DAY) {
      policy.spentInWindow = 0n;
    }

    const updatedSpent = policy.spentInWindow + params.amount;
    if (updatedSpent > policy.dailyCap) {
      throw new ZnrOnChainError({
        errorCode: "ExceedsDailyCap",
        errorNumber: 6009,
        message:
          "Blocked by ZNR402: transfer exceeds 24-hour rolling spending cap.",
        vector: "program",
      });
    }

    const vaultToken = this.tokenBalances.get(
      policy.vaultTokenAccount.toBase58(),
    );
    if (!vaultToken || vaultToken.amount < params.amount) {
      throw new ZnrOnChainError({
        errorCode: "TokenError::InsufficientFunds",
        errorNumber: 1,
        message: "Insufficient vault SPL token balance.",
        vector: "program",
      });
    }

    vaultToken.amount -= params.amount;
    destAcc.amount += params.amount;
    policy.spentInWindow = updatedSpent;
    policy.windowStartTs = now;
    policy.totalSettled += params.amount;

    const signature = this.nextSignature(1);
    this.existingAccounts.add(params.paymentReceipt.toBase58());
    this.receipts.set(params.paymentReceipt.toBase58(), {
      vaultPolicy: params.vaultPolicy,
      agentSigner: params.agentSigner.publicKey,
      recipient: params.recipient,
      tokenMint: policy.tokenMint,
      amount: params.amount,
      invoiceHashHex: Buffer.from(params.invoiceHashBytes).toString("hex"),
      resourceUri: params.resourceUri,
      paidAt: now,
      signature,
    });

    return { signature };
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
    this.createQuarantineCallCount += 1;
    const policy = this.vaults.get(params.vaultPolicy.toBase58());
    if (!policy) {
      throw new ZnrOnChainError({
        errorCode: "AccountNotInitialized",
        errorNumber: 3012,
        message: "VaultPolicy account not initialized",
      });
    }
    if (params.amount <= 0n) {
      throw new ZnrOnChainError({
        errorCode: "InvalidAmount",
        errorNumber: 6006,
        message: "Transfer amount must be greater than zero.",
      });
    }
    if (Buffer.byteLength(params.reason, "utf8") > MAX_REASON_BYTES) {
      throw new ZnrOnChainError({
        errorCode: "ReasonTooLong",
        errorNumber: 6015,
        message: "Quarantine reason exceeds 128 bytes.",
      });
    }
    if (policy.isFrozen) {
      throw new ZnrOnChainError({
        errorCode: "VaultFrozen",
        errorNumber: 6003,
        message: "Vault is currently frozen by owner emergency kill-switch.",
      });
    }
    if (!params.agentSigner.publicKey.equals(policy.agentSigner)) {
      throw new ZnrOnChainError({
        errorCode: "UnauthorizedAgent",
        errorNumber: 6004,
        message: "Signer does not match the authorized agent session key.",
      });
    }

    const expectedRequestId = policy.quarantineCount + 1n;
    if (params.requestId !== expectedRequestId) {
      throw new ZnrOnChainError({
        errorCode: "InvalidQuarantineRequestId",
        errorNumber: 6024,
        message:
          "Quarantine request_id must equal vault_policy.quarantine_count + 1.",
      });
    }

    const expectedPda = deriveQuarantinePda(
      params.vaultPolicy,
      params.requestId,
      this.programId,
    ).address;
    if (!expectedPda.equals(params.quarantineRequest)) {
      throw new ZnrOnChainError({
        errorCode: "ConstraintSeeds",
        errorNumber: 2006,
        message: "QuarantineRequest PDA seeds mismatch.",
      });
    }
    if (this.existingAccounts.has(params.quarantineRequest.toBase58())) {
      throw new ZnrOnChainError({
        errorCode: "AccountAlreadyInUse",
        message: `Account ${params.quarantineRequest.toBase58()} already in use`,
      });
    }

    policy.quarantineCount = expectedRequestId;
    const signature = this.nextSignature(2);
    this.existingAccounts.add(params.quarantineRequest.toBase58());
    this.quarantines.set(params.quarantineRequest.toBase58(), {
      vaultPolicy: params.vaultPolicy,
      requestId: params.requestId,
      proposedRecipient: params.proposedRecipient,
      amount: params.amount,
      invoiceHashHex: Buffer.from(params.invoiceHashBytes).toString("hex"),
      reason: params.reason,
      status: "pending",
      signature,
    });

    return { signature };
  }

  async rawSplTransferRedTeam(_params: {
    agentSigner: Keypair;
    sourceTokenAccount: PublicKey;
    destinationTokenAccount: PublicKey;
    amount: bigint;
  }): Promise<{ signature: string }> {
    throw new ZnrOnChainError({
      errorCode: "TokenError::OwnerMismatch",
      errorNumber: 4,
      message:
        "Transaction simulation failed: Error processing Instruction 0: custom program error: 0x4",
      logs: [
        "Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA invoke [1]",
        "Program log: Instruction: Transfer",
        "Program log: Error: owner does not match",
        "Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA failed: custom program error: 0x4",
      ],
      vector: "raw-spl",
    });
  }

  private nextSignature(tag: number): string {
    this.txCounter += 1;
    const bytes = new Uint8Array(64);
    bytes[0] = tag & 0xff;
    const view = new DataView(bytes.buffer);
    view.setUint32(60, this.txCounter, false);
    for (let i = 1; i < 60; i++) {
      bytes[i] = ((i * 31 + this.txCounter) & 0xfe) | 1;
    }
    return encodeBase58(bytes);
  }
}
export { MockZnrProgramAdapter as MockAegisProgramAdapter };
