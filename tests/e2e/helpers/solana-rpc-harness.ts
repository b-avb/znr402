import crypto from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  BASE_UNIX_TS,
  DEFAULT_AEGIS_PROGRAM_ID,
  DEFAULT_DECIMALS,
  SECONDS_PER_DAY,
} from "./fixtures.js";

const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey(
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
);
const COMPUTE_BUDGET_PROGRAM_ID = new PublicKey(
  "ComputeBudget111111111111111111111111111111"
);

// Anchor discriminators from anchor/idl/aegis402.json
const DISC = {
  IX_CREATE_QUARANTINE: Buffer.from([63, 196, 165, 249, 236, 87, 212, 216]),
  IX_EXECUTE_PAYMENT: Buffer.from([121, 36, 238, 3, 84, 29, 176, 37]),
  IX_INITIALIZE_VAULT: Buffer.from([48, 191, 163, 44, 71, 129, 63, 164]),
  IX_RESOLVE_QUARANTINE: Buffer.from([40, 110, 23, 209, 222, 72, 125, 26]),
  IX_SET_FREEZE: Buffer.from([202, 80, 109, 208, 130, 144, 26, 233]),
  IX_UPDATE_POLICY: Buffer.from([212, 245, 246, 7, 163, 151, 18, 57]),
  IX_WITHDRAW_OWNER: Buffer.from([229, 130, 29, 107, 229, 152, 167, 190]),
  ACC_PAYMENT_RECEIPT: Buffer.from([168, 198, 209, 4, 60, 235, 126, 109]),
  ACC_QUARANTINE_REQUEST: Buffer.from([94, 232, 49, 38, 159, 63, 243, 125]),
  ACC_VAULT_POLICY: Buffer.from([114, 95, 33, 99, 228, 82, 116, 98]),
  ACC_WHITELIST_ENTRY: Buffer.from([51, 70, 173, 81, 219, 192, 234, 62]),
} as const;

export const AEGIS_ERROR_TABLE: Record<number, { name: string; msg: string }> = {
  6000: { name: "InvalidVaultName", msg: "Vault name must be between 1 and 32 bytes." },
  6001: {
    name: "InvalidLimitConfiguration",
    msg: "Spending limits must be positive and daily_cap >= max_per_tx.",
  },
  6002: { name: "WhitelistTooLarge", msg: "Recipient allowlist exceeds maximum capacity (16)." },
  6003: {
    name: "VaultFrozen",
    msg: "Vault is currently frozen by owner emergency kill-switch.",
  },
  6004: { name: "UnauthorizedAgent", msg: "Signer does not match the authorized agent session key." },
  6005: { name: "UnauthorizedOwner", msg: "Signer does not match the isolated human vault owner." },
  6006: { name: "InvalidAmount", msg: "Transfer amount must be greater than zero." },
  6007: { name: "ExceedsMaxPerTx", msg: "Blocked by Aegis402: amount exceeds per-transaction cap." },
  6008: {
    name: "RecipientNotWhitelisted",
    msg: "Blocked by Aegis402: recipient is not in the vault allowlist.",
  },
  6009: {
    name: "ExceedsDailyCap",
    msg: "Blocked by Aegis402: transfer exceeds 24-hour rolling spending cap.",
  },
  6010: { name: "MathOverflow", msg: "Arithmetic overflow in vault accounting." },
  6011: {
    name: "InvalidVaultTokenAccount",
    msg: "Provided token account does not match the vault's PDA token account.",
  },
  6012: { name: "MintMismatch", msg: "Token mint does not match vault policy mint." },
  6013: {
    name: "DestinationOwnerMismatch",
    msg: "Destination token account owner does not match recipient.",
  },
  6014: { name: "UriTooLong", msg: "Resource URI exceeds 128 bytes." },
  6015: { name: "ReasonTooLong", msg: "Quarantine reason exceeds 128 bytes." },
  6016: {
    name: "QuarantineVaultMismatch",
    msg: "Quarantine request does not belong to this vault policy.",
  },
  6017: { name: "QuarantineAlreadyResolved", msg: "Quarantine request has already been resolved." },
  // Phase 1 refinement errors (6018..=6024)
  6018: {
    name: "SelfTransferNotAllowed",
    msg: "Destination token account cannot be the vault token account.",
  },
  6019: { name: "InvalidAgentSigner", msg: "Agent signer cannot be the default pubkey." },
  6020: { name: "InvalidWhitelistEntry", msg: "Whitelist entry cannot be the default pubkey." },
  6021: { name: "DuplicateWhitelistEntry", msg: "Whitelist cannot contain duplicate addresses." },
  6022: {
    name: "InvalidTokenAccount",
    msg: "Provided destination account is not an initialized SPL token account.",
  },
  6023: {
    name: "InvalidTokenAccountOwner",
    msg: "Destination token account is not owned by the SPL Token program.",
  },
  6024: {
    name: "InvalidQuarantineRequestId",
    msg: "Quarantine request_id must equal vault_policy.quarantine_count + 1.",
  },
  6025: {
    name: "QuarantineNotResolved",
    msg: "Quarantine request must be resolved before it can be closed.",
  },
  6026: {
    name: "WhitelistVaultMismatch",
    msg: "Whitelist entry does not belong to this vault policy.",
  },
  6027: {
    name: "InvoiceAlreadySettled",
    msg: "Invoice hash has already been settled with an on-chain PaymentReceipt.",
  },
  6028: {
    name: "InvalidQuarantineReason",
    msg: "Quarantine reason cannot be empty or whitespace-only.",
  },
  6029: {
    name: "ExceedsMerchantCap",
    msg: "Blocked by ZNR402: amount exceeds per-merchant spending cap.",
  },
  6030: {
    name: "ReceiptVaultMismatch",
    msg: "Payment receipt does not belong to this vault policy.",
  },
  6031: {
    name: "InvalidWhitelistAccount",
    msg: "Provided whitelist entry account is invalid or corrupted.",
  },
  6032: {
    name: "MissingTokenMint",
    msg: "Token-2022 transfers require the vault token_mint account in remaining_accounts.",
  },
};

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function base58Encode(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  let num = 0n;
  for (const b of bytes) {
    num = (num << 8n) + BigInt(b);
  }
  let out = "";
  while (num > 0n) {
    const rem = Number(num % 58n);
    out = BASE58_ALPHABET[rem]! + out;
    num /= 58n;
  }
  for (const b of bytes) {
    if (b === 0) out = "1" + out;
    else break;
  }
  return out;
}

class BorshReader {
  private offset = 0;
  constructor(private readonly buf: Buffer) {}

  readU8(): number {
    this.ensure(1);
    const v = this.buf.readUInt8(this.offset);
    this.offset += 1;
    return v;
  }

  readBool(): boolean {
    return this.readU8() !== 0;
  }

  readU32(): number {
    this.ensure(4);
    const v = this.buf.readUInt32LE(this.offset);
    this.offset += 4;
    return v;
  }

  readU64(): bigint {
    this.ensure(8);
    const v = this.buf.readBigUInt64LE(this.offset);
    this.offset += 8;
    return v;
  }

  readI64(): bigint {
    this.ensure(8);
    const v = this.buf.readBigInt64LE(this.offset);
    this.offset += 8;
    return v;
  }

  readBytes(len: number): Buffer {
    this.ensure(len);
    const slice = this.buf.subarray(this.offset, this.offset + len);
    this.offset += len;
    return Buffer.from(slice);
  }

  readPubkey(): PublicKey {
    return new PublicKey(this.readBytes(32));
  }

  readString(): string {
    const len = this.readU32();
    const bytes = this.readBytes(len);
    return bytes.toString("utf8");
  }

  readPubkeyVec(): PublicKey[] {
    const len = this.readU32();
    const out: PublicKey[] = [];
    for (let i = 0; i < len; i++) {
      out.push(this.readPubkey());
    }
    return out;
  }

  private ensure(n: number): void {
    if (this.offset + n > this.buf.length) {
      throw new Error(`BorshReader out of bounds: need ${n} bytes at ${this.offset}/${this.buf.length}`);
    }
  }
}

function encodeBorshString(value: string): Buffer {
  const utf8 = Buffer.from(value, "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32LE(utf8.length, 0);
  return Buffer.concat([len, utf8]);
}

function encodeU64LE(value: bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(value, 0);
  return b;
}

function encodeI64LE(value: bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(value, 0);
  return b;
}

export interface VaultPolicyRecord {
  address: PublicKey;
  programId: PublicKey;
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

export interface PaymentReceiptRecord {
  address: PublicKey;
  programId: PublicKey;
  vaultPolicy: PublicKey;
  agentSigner: PublicKey;
  recipient: PublicKey;
  tokenMint: PublicKey;
  amount: bigint;
  invoiceHash: Uint8Array;
  resourceUri: string;
  paidAt: bigint;
  bump: number;
}

export type QuarantineStatusKind = "Pending" | "Approved" | "Rejected";

export interface QuarantineRequestRecord {
  address: PublicKey;
  programId: PublicKey;
  vaultPolicy: PublicKey;
  requestId: bigint;
  proposedRecipient: PublicKey;
  amount: bigint;
  invoiceHash: Uint8Array;
  reason: string;
  status: QuarantineStatusKind;
  createdAt: bigint;
  resolvedAt: bigint;
  bump: number;
}

interface StoredAccount {
  lamports: number;
  owner: PublicKey;
  data: Buffer;
  executable: boolean;
  rentEpoch: number;
}

interface TxRecord {
  signature: string;
  slot: number;
  blockTime: number;
  err: unknown | null;
  logs: string[];
}

export interface SeedVaultParams {
  owner: PublicKey;
  agentSigner: PublicKey | Keypair;
  mint: PublicKey;
  vaultName: string;
  maxPerTx: bigint;
  dailyCap: bigint;
  initialBalance: bigint;
  whitelist?: PublicKey[];
  spentInWindow?: bigint;
  windowStartTs?: bigint;
  isFrozen?: boolean;
  totalSettled?: bigint;
  quarantineCount?: bigint;
  programId?: PublicKey;
}

export interface SeededVaultInfo {
  programId: PublicKey;
  vaultPolicy: PublicKey;
  vaultAuthority: PublicKey;
  vaultTokenAccount: PublicKey;
  policyBump: number;
  authorityBump: number;
  tokenBump: number;
}

interface WsSubscription {
  id: number;
  socket: Duplex;
  signature: string;
}

class InstructionExecutionError extends Error {
  constructor(
    public readonly ixIndex: number,
    public readonly programId: PublicKey,
    public readonly customCode: number | null,
    public readonly anchorName: string | null,
    public readonly logs: string[],
    public readonly errObj: Record<string, unknown>
  ) {
    super(logs[logs.length - 1] ?? `Instruction ${ixIndex} failed`);
  }
}

function encodeVaultPolicyData(rec: VaultPolicyRecord): Buffer {
  const whitelistLen = Buffer.alloc(4);
  whitelistLen.writeUInt32LE(rec.whitelist.length, 0);
  const parts = [
    DISC.ACC_VAULT_POLICY,
    rec.owner.toBuffer(),
    rec.agentSigner.toBuffer(),
    rec.tokenMint.toBuffer(),
    rec.vaultTokenAccount.toBuffer(),
    encodeBorshString(rec.vaultName),
    encodeU64LE(rec.maxPerTx),
    encodeU64LE(rec.dailyCap),
    encodeU64LE(rec.spentInWindow),
    encodeI64LE(rec.windowStartTs),
    Buffer.from([rec.isFrozen ? 1 : 0]),
    whitelistLen,
    ...rec.whitelist.map((pk) => pk.toBuffer()),
    encodeU64LE(rec.totalSettled),
    encodeU64LE(rec.quarantineCount),
    Buffer.from([rec.policyBump, rec.authorityBump]),
  ];
  return Buffer.concat(parts);
}

function decodeVaultPolicyData(address: PublicKey, programId: PublicKey, data: Buffer): VaultPolicyRecord {
  if (data.length < 8 || !data.subarray(0, 8).equals(DISC.ACC_VAULT_POLICY)) {
    throw new Error("Invalid VaultPolicy account discriminator");
  }
  const r = new BorshReader(data.subarray(8));
  return {
    address,
    programId,
    owner: r.readPubkey(),
    agentSigner: r.readPubkey(),
    tokenMint: r.readPubkey(),
    vaultTokenAccount: r.readPubkey(),
    vaultName: r.readString(),
    maxPerTx: r.readU64(),
    dailyCap: r.readU64(),
    spentInWindow: r.readU64(),
    windowStartTs: r.readI64(),
    isFrozen: r.readBool(),
    whitelist: r.readPubkeyVec(),
    totalSettled: r.readU64(),
    quarantineCount: r.readU64(),
    policyBump: r.readU8(),
    authorityBump: r.readU8(),
  };
}

function encodePaymentReceiptData(rec: PaymentReceiptRecord): Buffer {
  return Buffer.concat([
    DISC.ACC_PAYMENT_RECEIPT,
    rec.vaultPolicy.toBuffer(),
    rec.agentSigner.toBuffer(),
    rec.recipient.toBuffer(),
    rec.tokenMint.toBuffer(),
    encodeU64LE(rec.amount),
    Buffer.from(rec.invoiceHash),
    encodeBorshString(rec.resourceUri),
    encodeI64LE(rec.paidAt),
    Buffer.from([rec.bump]),
  ]);
}

function decodePaymentReceiptData(
  address: PublicKey,
  programId: PublicKey,
  data: Buffer
): PaymentReceiptRecord {
  if (data.length < 8 || !data.subarray(0, 8).equals(DISC.ACC_PAYMENT_RECEIPT)) {
    throw new Error("Invalid PaymentReceipt account discriminator");
  }
  const r = new BorshReader(data.subarray(8));
  return {
    address,
    programId,
    vaultPolicy: r.readPubkey(),
    agentSigner: r.readPubkey(),
    recipient: r.readPubkey(),
    tokenMint: r.readPubkey(),
    amount: r.readU64(),
    invoiceHash: new Uint8Array(r.readBytes(32)),
    resourceUri: r.readString(),
    paidAt: r.readI64(),
    bump: r.readU8(),
  };
}

function encodeQuarantineRequestData(rec: QuarantineRequestRecord): Buffer {
  const statusByte = rec.status === "Pending" ? 0 : rec.status === "Approved" ? 1 : 2;
  return Buffer.concat([
    DISC.ACC_QUARANTINE_REQUEST,
    rec.vaultPolicy.toBuffer(),
    encodeU64LE(rec.requestId),
    rec.proposedRecipient.toBuffer(),
    encodeU64LE(rec.amount),
    Buffer.from(rec.invoiceHash),
    encodeBorshString(rec.reason),
    Buffer.from([statusByte]),
    encodeI64LE(rec.createdAt),
    encodeI64LE(rec.resolvedAt),
    Buffer.from([rec.bump]),
  ]);
}

function decodeQuarantineRequestData(
  address: PublicKey,
  programId: PublicKey,
  data: Buffer
): QuarantineRequestRecord {
  if (data.length < 8 || !data.subarray(0, 8).equals(DISC.ACC_QUARANTINE_REQUEST)) {
    throw new Error("Invalid QuarantineRequest account discriminator");
  }
  const r = new BorshReader(data.subarray(8));
  const vaultPolicy = r.readPubkey();
  const requestId = r.readU64();
  const proposedRecipient = r.readPubkey();
  const amount = r.readU64();
  const invoiceHash = new Uint8Array(r.readBytes(32));
  const reason = r.readString();
  const statusVal = r.readU8();
  const status: QuarantineStatusKind =
    statusVal === 0 ? "Pending" : statusVal === 1 ? "Approved" : "Rejected";
  const createdAt = r.readI64();
  const resolvedAt = r.readI64();
  const bump = r.readU8();
  return {
    address,
    programId,
    vaultPolicy,
    requestId,
    proposedRecipient,
    amount,
    invoiceHash,
    reason,
    status,
    createdAt,
    resolvedAt,
    bump,
  };
}

function encodeSplMintData(authority: PublicKey, decimals: number, supply = 0n): Buffer {
  const buf = Buffer.alloc(82);
  buf.writeUInt32LE(1, 0);
  authority.toBuffer().copy(buf, 4);
  buf.writeBigUInt64LE(supply, 36);
  buf.writeUInt8(decimals, 44);
  buf.writeUInt8(1, 45); // isInitialized
  buf.writeUInt32LE(0, 46);
  return buf;
}

function encodeSplTokenAccountData(mint: PublicKey, owner: PublicKey, amount: bigint): Buffer {
  const buf = Buffer.alloc(165);
  mint.toBuffer().copy(buf, 0);
  owner.toBuffer().copy(buf, 32);
  buf.writeBigUInt64LE(amount, 64);
  buf.writeUInt32LE(0, 72); // delegateOption
  buf.writeUInt8(1, 108); // state = Initialized
  buf.writeUInt32LE(0, 109);
  buf.writeUInt32LE(0, 129);
  return buf;
}

function decodeSplTokenAccount(acc: StoredAccount): {
  mint: PublicKey;
  owner: PublicKey;
  amount: bigint;
  isInitialized: boolean;
} {
  if (!acc.owner.equals(TOKEN_PROGRAM_ID) || acc.data.length !== 165) {
    throw new Error("Not a valid SPL Token account");
  }
  const state = acc.data.readUInt8(108);
  return {
    mint: new PublicKey(acc.data.subarray(0, 32)),
    owner: new PublicKey(acc.data.subarray(32, 64)),
    amount: acc.data.readBigUInt64LE(64),
    isInitialized: state === 1,
  };
}

function formatBigIntTokenAmount(amount: bigint, decimals: number): string {
  if (decimals === 0) return amount.toString();
  const base = 10n ** BigInt(decimals);
  const whole = amount / base;
  const frac = amount % base;
  if (frac === 0n) return whole.toString();
  const fracStr = frac.toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${whole.toString()}.${fracStr}`;
}

function verifyEd25519Signature(pubkey: PublicKey, messageBytes: Uint8Array, signature: Uint8Array): boolean {
  if (signature.length !== 64) return false;
  let allZero = true;
  for (const b of signature) {
    if (b !== 0) {
      allZero = false;
      break;
    }
  }
  if (allZero) return false;
  const spkiPrefix = Buffer.from("302a300506032b6570032100", "hex");
  const spkiDer = Buffer.concat([spkiPrefix, pubkey.toBuffer()]);
  const keyObj = crypto.createPublicKey({ key: spkiDer, format: "der", type: "spki" });
  return crypto.verify(null, messageBytes, keyObj, signature);
}

/**
 * Local stateful Solana JSON-RPC 2.0 HTTP + RFC 6455 WebSocket harness.
 * Supports AEGIS402_E2E_RPC_URL passthrough when targeting an external validator.
 */
export class SolanaRpcTestHarness {
  private server: http.Server | null = null;
  private wsServer: http.Server | null = null;
  private port = 0;
  private wsPort = 0;
  private slot = 100;
  private unixTimestamp = BASE_UNIX_TS;
  private readonly accounts = new Map<string, StoredAccount>();
  private readonly mintDecimals = new Map<string, number>();
  private readonly txs = new Map<string, TxRecord>();
  private readonly registeredProgramIds = new Set<string>([DEFAULT_AEGIS_PROGRAM_ID.toBase58()]);
  private readonly wsSubscriptions = new Map<number, WsSubscription>();
  private readonly openSockets = new Set<Duplex>();
  private nextSubId = 1;
  private submittedTxCount = 0;
  private sendTransactionCalls = 0;
  private simulateTransactionCalls = 0;

  async start(): Promise<string> {
    const extRpc = process.env.ZNR402_E2E_RPC_URL ?? process.env.AEGIS402_E2E_RPC_URL;
    if (extRpc) {
      return extRpc;
    }
    if (this.server) {
      return this.rpcUrl;
    }

    for (let attempt = 0; attempt < 16; attempt++) {
      const httpSrv = http.createServer((req, res) => {
        void this.handleHttpRequest(req, res);
      });
      httpSrv.on("upgrade", (req, socket, head) => {
        this.handleWsUpgrade(req, socket, head);
      });

      const boundPort = await new Promise<number>((resolve, reject) => {
        httpSrv.once("error", reject);
        httpSrv.listen(0, "127.0.0.1", () => {
          const addr = httpSrv.address();
          resolve(addr && typeof addr === "object" ? addr.port : 0);
        });
      });

      const wsSrv = http.createServer((_req, res) => {
        res.writeHead(426);
        res.end("Upgrade Required");
      });
      wsSrv.on("upgrade", (req, socket, head) => {
        this.handleWsUpgrade(req, socket, head);
      });

      const wsBound = await new Promise<boolean>((resolve) => {
        wsSrv.once("error", () => resolve(false));
        wsSrv.listen(boundPort + 1, "127.0.0.1", () => resolve(true));
      });

      if (wsBound) {
        this.server = httpSrv;
        this.wsServer = wsSrv;
        this.port = boundPort;
        this.wsPort = boundPort + 1;
        return this.rpcUrl;
      }

      await new Promise<void>((r) => httpSrv.close(() => r()));
      await new Promise<void>((r) => wsSrv.close(() => r()));
    }

    throw new Error("Failed to bind adjacent HTTP/WS loopback ports for SolanaRpcTestHarness");
  }

  async stop(): Promise<void> {
    for (const sock of this.openSockets) {
      try {
        sock.destroy();
      } catch {
        // ignore
      }
    }
    this.openSockets.clear();
    this.wsSubscriptions.clear();

    if (this.wsServer) {
      const ws = this.wsServer;
      this.wsServer = null;
      await new Promise<void>((resolve) => {
        ws.close(() => resolve());
      });
    }

    if (this.server) {
      const srv = this.server;
      this.server = null;
      await new Promise<void>((resolve) => {
        srv.close(() => resolve());
      });
    }
  }

  get rpcUrl(): string {
    const extRpc = process.env.ZNR402_E2E_RPC_URL ?? process.env.AEGIS402_E2E_RPC_URL;
    if (extRpc) {
      return extRpc;
    }
    return `http://127.0.0.1:${this.port}`;
  }

  get wsUrl(): string {
    return `ws://127.0.0.1:${this.wsPort || this.port}`;
  }

  createConnection(): Connection {
    return new Connection(this.rpcUrl, "confirmed");
  }

  registerProgramId(programId: PublicKey | string): void {
    const pk = typeof programId === "string" ? new PublicKey(programId) : programId;
    this.registeredProgramIds.add(pk.toBase58());
  }

  setUnixTimestamp(ts: bigint): void {
    this.unixTimestamp = ts;
  }

  getUnixTimestamp(): bigint {
    return this.unixTimestamp;
  }

  advanceTime(seconds: bigint): bigint {
    this.unixTimestamp += seconds;
    return this.unixTimestamp;
  }

  getSubmittedTxCount(): number {
    return this.submittedTxCount;
  }

  getSendTransactionCalls(): number {
    return this.sendTransactionCalls;
  }

  getSimulateTransactionCalls(): number {
    return this.simulateTransactionCalls;
  }

  resetTxCounters(): void {
    this.submittedTxCount = 0;
    this.sendTransactionCalls = 0;
    this.simulateTransactionCalls = 0;
  }

  seedSystemAccount(pubkey: PublicKey, lamports = 1_000_000_000): void {
    this.accounts.set(pubkey.toBase58(), {
      lamports,
      owner: SystemProgram.programId,
      data: Buffer.alloc(0),
      executable: false,
      rentEpoch: 0,
    });
  }

  seedMint(mint: PublicKey, authority: PublicKey, decimals = DEFAULT_DECIMALS): void {
    this.mintDecimals.set(mint.toBase58(), decimals);
    this.accounts.set(mint.toBase58(), {
      lamports: 1_461_600,
      owner: TOKEN_PROGRAM_ID,
      data: encodeSplMintData(authority, decimals, 1_000_000_000_000n),
      executable: false,
      rentEpoch: 0,
    });
  }

  seedTokenAccount(address: PublicKey, mint: PublicKey, owner: PublicKey, amount: bigint): void {
    this.accounts.set(address.toBase58(), {
      lamports: 2_039_280,
      owner: TOKEN_PROGRAM_ID,
      data: encodeSplTokenAccountData(mint, owner, amount),
      executable: false,
      rentEpoch: 0,
    });
  }

  seedAta(owner: PublicKey, mint: PublicKey, amount: bigint): PublicKey {
    const ata = getAssociatedTokenAddressSync(mint, owner, true, TOKEN_PROGRAM_ID);
    this.seedTokenAccount(ata, mint, owner, amount);
    return ata;
  }

  seedVault(params: SeedVaultParams): SeededVaultInfo {
    const programId = params.programId ?? DEFAULT_AEGIS_PROGRAM_ID;
    this.registerProgramId(programId);

    const [vaultPolicy, policyBump] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_policy"), params.owner.toBuffer(), Buffer.from(params.vaultName, "utf8")],
      programId
    );
    const [vaultAuthority, authorityBump] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_authority"), vaultPolicy.toBuffer()],
      programId
    );
    const [vaultTokenAccount, tokenBump] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_tokens"), vaultPolicy.toBuffer()],
      programId
    );

    if (!this.accounts.has(params.mint.toBase58())) {
      this.seedMint(params.mint, params.owner, DEFAULT_DECIMALS);
    }

    this.seedTokenAccount(vaultTokenAccount, params.mint, vaultAuthority, params.initialBalance);

    const agentSignerPk =
      params.agentSigner instanceof PublicKey
        ? params.agentSigner
        : params.agentSigner.publicKey;

    const record: VaultPolicyRecord = {
      address: vaultPolicy,
      programId,
      owner: params.owner,
      agentSigner: agentSignerPk,
      tokenMint: params.mint,
      vaultTokenAccount,
      vaultName: params.vaultName,
      maxPerTx: params.maxPerTx,
      dailyCap: params.dailyCap,
      spentInWindow: params.spentInWindow ?? 0n,
      windowStartTs: params.windowStartTs ?? this.unixTimestamp,
      isFrozen: params.isFrozen ?? false,
      whitelist: params.whitelist ?? [],
      totalSettled: params.totalSettled ?? 0n,
      quarantineCount: params.quarantineCount ?? 0n,
      policyBump,
      authorityBump,
    };

    this.accounts.set(vaultPolicy.toBase58(), {
      lamports: 6_000_000,
      owner: programId,
      data: encodeVaultPolicyData(record),
      executable: false,
      rentEpoch: 0,
    });

    return {
      programId,
      vaultPolicy,
      vaultAuthority,
      vaultTokenAccount,
      policyBump,
      authorityBump,
      tokenBump,
    };
  }

  setFrozen(vaultPolicy: PublicKey, isFrozen: boolean): void {
    const acc = this.accounts.get(vaultPolicy.toBase58());
    if (!acc) throw new Error(`VaultPolicy ${vaultPolicy.toBase58()} not found`);
    const rec = decodeVaultPolicyData(vaultPolicy, acc.owner, acc.data);
    rec.isFrozen = isFrozen;
    acc.data = encodeVaultPolicyData(rec);
  }

  setWindowState(vaultPolicy: PublicKey, spentInWindow: bigint, windowStartTs: bigint): void {
    const acc = this.accounts.get(vaultPolicy.toBase58());
    if (!acc) throw new Error(`VaultPolicy ${vaultPolicy.toBase58()} not found`);
    const rec = decodeVaultPolicyData(vaultPolicy, acc.owner, acc.data);
    rec.spentInWindow = spentInWindow;
    rec.windowStartTs = windowStartTs;
    acc.data = encodeVaultPolicyData(rec);
  }

  setVaultPolicyCaps(
    vaultPolicy: PublicKey,
    updates: Partial<Pick<VaultPolicyRecord, "maxPerTx" | "dailyCap" | "whitelist" | "quarantineCount" | "totalSettled">>
  ): void {
    const acc = this.accounts.get(vaultPolicy.toBase58());
    if (!acc) throw new Error(`VaultPolicy ${vaultPolicy.toBase58()} not found`);
    const rec = decodeVaultPolicyData(vaultPolicy, acc.owner, acc.data);
    if (updates.maxPerTx !== undefined) rec.maxPerTx = updates.maxPerTx;
    if (updates.dailyCap !== undefined) rec.dailyCap = updates.dailyCap;
    if (updates.whitelist !== undefined) rec.whitelist = updates.whitelist;
    if (updates.quarantineCount !== undefined) rec.quarantineCount = updates.quarantineCount;
    if (updates.totalSettled !== undefined) rec.totalSettled = updates.totalSettled;
    acc.data = encodeVaultPolicyData(rec);
  }

  seedQuarantineRecord(params: {
    vaultPolicy: PublicKey;
    requestId: bigint;
    proposedRecipient: PublicKey;
    amount: bigint;
    invoiceHash: Uint8Array;
    reason: string;
    status?: QuarantineStatusKind;
    programId?: PublicKey;
  }): PublicKey {
    const programId = params.programId ?? DEFAULT_AEGIS_PROGRAM_ID;
    const idBuf = encodeU64LE(params.requestId);
    const [quarantinePda, bump] = PublicKey.findProgramAddressSync(
      [Buffer.from("quarantine"), params.vaultPolicy.toBuffer(), idBuf],
      programId
    );
    const rec: QuarantineRequestRecord = {
      address: quarantinePda,
      programId,
      vaultPolicy: params.vaultPolicy,
      requestId: params.requestId,
      proposedRecipient: params.proposedRecipient,
      amount: params.amount,
      invoiceHash: params.invoiceHash,
      reason: params.reason,
      status: params.status ?? "Pending",
      createdAt: this.unixTimestamp,
      resolvedAt: 0n,
      bump,
    };
    this.accounts.set(quarantinePda.toBase58(), {
      lamports: 3_000_000,
      owner: programId,
      data: encodeQuarantineRequestData(rec),
      executable: false,
      rentEpoch: 0,
    });
    return quarantinePda;
  }

  seedPaymentReceiptRecord(params: {
    vaultPolicy: PublicKey;
    agentSigner: PublicKey;
    recipient: PublicKey;
    tokenMint: PublicKey;
    amount: bigint;
    invoiceHash: Uint8Array;
    resourceUri: string;
    programId?: PublicKey;
  }): PublicKey {
    const programId = params.programId ?? DEFAULT_AEGIS_PROGRAM_ID;
    const [receiptPda, bump] = PublicKey.findProgramAddressSync(
      [Buffer.from("x402_receipt"), params.vaultPolicy.toBuffer(), Buffer.from(params.invoiceHash)],
      programId
    );
    const rec: PaymentReceiptRecord = {
      address: receiptPda,
      programId,
      vaultPolicy: params.vaultPolicy,
      agentSigner: params.agentSigner,
      recipient: params.recipient,
      tokenMint: params.tokenMint,
      amount: params.amount,
      invoiceHash: params.invoiceHash,
      resourceUri: params.resourceUri,
      paidAt: this.unixTimestamp,
      bump,
    };
    this.accounts.set(receiptPda.toBase58(), {
      lamports: 3_000_000,
      owner: programId,
      data: encodePaymentReceiptData(rec),
      executable: false,
      rentEpoch: 0,
    });
    return receiptPda;
  }

  seedWhitelistEntry(params: {
    vaultPolicy: PublicKey;
    recipient: PublicKey;
    maxPerTx?: bigint;
    programId?: PublicKey;
  }): PublicKey {
    const programId = params.programId ?? DEFAULT_AEGIS_PROGRAM_ID;
    const [wlPda, bump] = PublicKey.findProgramAddressSync(
      [Buffer.from("whitelist"), params.vaultPolicy.toBuffer(), params.recipient.toBuffer()],
      programId
    );
    const baseParts = [
      DISC.ACC_WHITELIST_ENTRY,
      params.vaultPolicy.toBuffer(),
      params.recipient.toBuffer(),
      encodeI64LE(this.unixTimestamp),
      Buffer.from([bump]),
    ];
    if (params.maxPerTx !== undefined) {
      baseParts.push(encodeU64LE(params.maxPerTx));
    }
    const data = Buffer.concat(baseParts);
    this.accounts.set(wlPda.toBase58(), {
      lamports: 1_600_000,
      owner: programId,
      data,
      executable: false,
      rentEpoch: 0,
    });
    return wlPda;
  }

  getVaultPolicyState(vaultPolicy: PublicKey): VaultPolicyRecord | null {
    const acc = this.accounts.get(vaultPolicy.toBase58());
    if (!acc) return null;
    return decodeVaultPolicyData(vaultPolicy, acc.owner, acc.data);
  }

  getPaymentReceiptState(receiptPda: PublicKey): PaymentReceiptRecord | null {
    const acc = this.accounts.get(receiptPda.toBase58());
    if (!acc) return null;
    return decodePaymentReceiptData(receiptPda, acc.owner, acc.data);
  }

  getQuarantineRequestState(quarantinePda: PublicKey): QuarantineRequestRecord | null {
    const acc = this.accounts.get(quarantinePda.toBase58());
    if (!acc) return null;
    return decodeQuarantineRequestData(quarantinePda, acc.owner, acc.data);
  }

  getTokenBalanceRaw(tokenAccount: PublicKey): bigint | null {
    const acc = this.accounts.get(tokenAccount.toBase58());
    if (!acc) return null;
    return decodeSplTokenAccount(acc).amount;
  }

  accountExists(address: PublicKey): boolean {
    return this.accounts.has(address.toBase58());
  }

  // -------------------- HTTP + JSON-RPC 2.0 --------------------

  private async handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== "POST") {
      res.writeHead(405, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Method Not Allowed" }));
      return;
    }

    const chunks: Buffer[] = [];
    for await (const c of req) {
      chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    }
    const rawBody = Buffer.concat(chunks).toString("utf8");

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }));
      return;
    }

    if (Array.isArray(parsed)) {
      const results = parsed.map((item) => this.dispatchJsonRpc(item));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(results));
      return;
    }

    const result = this.dispatchJsonRpc(parsed);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(result));
  }

  private dispatchJsonRpc(reqObj: unknown): Record<string, unknown> {
    const req = (reqObj ?? {}) as { id?: unknown; method?: string; params?: unknown[] };
    const id = req.id ?? null;
    const method = req.method ?? "";
    const params = Array.isArray(req.params) ? req.params : [];

    try {
      const result = this.executeRpcMethod(method, params);
      return { jsonrpc: "2.0", id, result };
    } catch (err: unknown) {
      if (err && typeof err === "object" && "rpcError" in err) {
        return {
          jsonrpc: "2.0",
          id,
          error: (err as { rpcError: Record<string, unknown> }).rpcError,
        };
      }
      const message = err instanceof Error ? err.message : String(err);
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message },
      };
    }
  }

  private formatAccountInfo(acc: StoredAccount | undefined): Record<string, unknown> | null {
    if (!acc) return null;
    return {
      data: [acc.data.toString("base64"), "base64"],
      executable: acc.executable,
      lamports: acc.lamports,
      owner: acc.owner.toBase58(),
      rentEpoch: acc.rentEpoch,
      space: acc.data.length,
    };
  }

  private decodeBase58FilterBytes(encoded: string): Buffer {
    let leadingZeros = 0;
    for (let i = 0; i < encoded.length && encoded[i] === "1"; i++) {
      leadingZeros += 1;
    }
    let num = 0n;
    for (let i = 0; i < encoded.length; i++) {
      const idx = BASE58_ALPHABET.indexOf(encoded[i]!);
      if (idx === -1) throw new Error("Invalid base58 filter");
      num = num * 58n + BigInt(idx);
    }
    const be: number[] = [];
    while (num > 0n) {
      be.push(Number(num & 0xffn));
      num >>= 8n;
    }
    be.reverse();
    return Buffer.concat([Buffer.alloc(leadingZeros, 0), Buffer.from(be)]);
  }

  private executeRpcMethod(method: string, params: unknown[]): unknown {
    switch (method) {
      case "getAccountInfo": {
        const pubkey = String(params[0] ?? "");
        return {
          context: { slot: this.slot },
          value: this.formatAccountInfo(this.accounts.get(pubkey)),
        };
      }
      case "getMultipleAccounts": {
        const keys = Array.isArray(params[0]) ? params[0].map(String) : [];
        return {
          context: { slot: this.slot },
          value: keys.map((k) => this.formatAccountInfo(this.accounts.get(k))),
        };
      }
      case "getProgramAccounts": {
        const programPk = String(params[0] ?? "");
        const cfg = (params[1] ?? {}) as {
          withContext?: boolean;
          filters?: Array<{
            dataSize?: number;
            memcmp?: { offset: number; bytes: string; encoding?: string };
          }>;
        };
        const filters = Array.isArray(cfg.filters) ? cfg.filters : [];
        const matched: Array<Record<string, unknown>> = [];

        for (const [pubkey, acc] of this.accounts.entries()) {
          if (acc.owner.toBase58() !== programPk) continue;
          let ok = true;
          for (const f of filters) {
            if (typeof f.dataSize === "number" && acc.data.length !== f.dataSize) {
              ok = false;
              break;
            }
            if (f.memcmp) {
              const needle =
                f.memcmp.encoding === "base64"
                  ? Buffer.from(f.memcmp.bytes, "base64")
                  : this.decodeBase58FilterBytes(f.memcmp.bytes);
              const slice = acc.data.subarray(
                f.memcmp.offset,
                f.memcmp.offset + needle.length
              );
              if (slice.length !== needle.length || !slice.equals(needle)) {
                ok = false;
                break;
              }
            }
          }
          if (ok) {
            matched.push({
              pubkey,
              account: this.formatAccountInfo(acc),
            });
          }
        }
        return cfg.withContext
          ? { context: { slot: this.slot }, value: matched }
          : matched;
      }
      case "getTokenAccountBalance": {
        const pubkey = String(params[0] ?? "");
        const acc = this.accounts.get(pubkey);
        if (!acc) {
          throw { rpcError: { code: -32602, message: "Invalid param: could not find account" } };
        }
        const tok = decodeSplTokenAccount(acc);
        const decimals = this.mintDecimals.get(tok.mint.toBase58()) ?? DEFAULT_DECIMALS;
        const uiStr = formatBigIntTokenAmount(tok.amount, decimals);
        return {
          context: { slot: this.slot },
          value: {
            amount: tok.amount.toString(),
            decimals,
            uiAmount: Number(uiStr),
            uiAmountString: uiStr,
          },
        };
      }
      case "getLatestBlockhash": {
        const hashBytes = crypto
          .createHash("sha256")
          .update(`slot:${this.slot}:${this.unixTimestamp}`)
          .digest();
        return {
          context: { slot: this.slot },
          value: {
            blockhash: base58Encode(hashBytes),
            lastValidBlockHeight: 1_000_000 + this.slot,
          },
        };
      }
      case "getRecentBlockhash": {
        const hashBytes = crypto
          .createHash("sha256")
          .update(`slot:${this.slot}`)
          .digest();
        return {
          context: { slot: this.slot },
          value: {
            blockhash: base58Encode(hashBytes),
            feeCalculator: { lamportsPerSignature: 5000 },
          },
        };
      }
      case "getFeeForMessage": {
        return { context: { slot: this.slot }, value: 5000 };
      }
      case "getMinimumBalanceForRentExemption": {
        const len = Number(params[0] ?? 0);
        return 890_880 + len * 6_960;
      }
      case "getSlot": {
        return this.slot;
      }
      case "getBlockHeight": {
        return this.slot;
      }
      case "getBlockTime": {
        return Number(this.unixTimestamp);
      }
      case "getVersion": {
        return { "solana-core": "1.18.15", "feature-set": 4215500110 };
      }
      case "getEpochInfo": {
        return {
          epoch: 1,
          slotIndex: this.slot,
          slotsInEpoch: 432000,
          absoluteSlot: this.slot,
          blockHeight: this.slot,
        };
      }
      case "getGenesisHash": {
        return base58Encode(Buffer.alloc(32, 7));
      }
      case "simulateTransaction": {
        this.simulateTransactionCalls += 1;
        const txB64 = String(params[0] ?? "");
        const sim = this.executeTransaction(txB64, { dryRun: true, verifySigs: false });
        return {
          context: { slot: this.slot },
          value: {
            err: sim.err,
            logs: sim.logs,
            unitsConsumed: sim.err ? 10_000 : 32_000,
            accounts: null,
            returnData: null,
          },
        };
      }
      case "sendTransaction": {
        this.sendTransactionCalls += 1;
        const txB64 = String(params[0] ?? "");
        const config = (params[1] ?? {}) as { skipPreflight?: boolean };

        if (!config.skipPreflight) {
          const preflight = this.executeTransaction(txB64, { dryRun: true, verifySigs: true });
          if (preflight.err) {
            throw {
              rpcError: {
                code: -32002,
                message: `Transaction simulation failed: ${preflight.logs[preflight.logs.length - 1] ?? "error"}`,
                data: {
                  err: preflight.err,
                  logs: preflight.logs,
                  accounts: null,
                  unitsConsumed: 10_000,
                },
              },
            };
          }
        }

        const execRes = this.executeTransaction(txB64, { dryRun: false, verifySigs: true });
        this.slot += 1;
        this.submittedTxCount += 1;

        const txRecord: TxRecord = {
          signature: execRes.signature,
          slot: this.slot,
          blockTime: Number(this.unixTimestamp),
          err: execRes.err,
          logs: execRes.logs,
        };
        this.txs.set(execRes.signature, txRecord);
        this.notifySignatureSubscribers(txRecord);
        return execRes.signature;
      }
      case "getSignatureStatuses": {
        const sigs = Array.isArray(params[0]) ? params[0].map(String) : [];
        return {
          context: { slot: this.slot },
          value: sigs.map((sig) => {
            const rec = this.txs.get(sig);
            if (!rec) return null;
            return {
              slot: rec.slot,
              confirmations: 1,
              err: rec.err,
              confirmationStatus: "confirmed",
            };
          }),
        };
      }
      case "getTransaction": {
        const sig = String(params[0] ?? "");
        const rec = this.txs.get(sig);
        if (!rec) return null;
        return {
          slot: rec.slot,
          blockTime: rec.blockTime,
          meta: {
            err: rec.err,
            fee: 5000,
            logMessages: rec.logs,
            preBalances: [],
            postBalances: [],
          },
          transaction: {
            signatures: [rec.signature],
          },
        };
      }
      default: {
        throw { rpcError: { code: -32601, message: `Method not found: ${method}` } };
      }
    }
  }

  private snapshotAccounts(): Map<string, StoredAccount> {
    const snap = new Map<string, StoredAccount>();
    for (const [k, v] of this.accounts.entries()) {
      snap.set(k, {
        lamports: v.lamports,
        owner: v.owner,
        data: Buffer.from(v.data),
        executable: v.executable,
        rentEpoch: v.rentEpoch,
      });
    }
    return snap;
  }

  private executeTransaction(
    txBase64: string,
    opts: { dryRun: boolean; verifySigs: boolean }
  ): { signature: string; err: Record<string, unknown> | null; logs: string[] } {
    const raw = Buffer.from(txBase64, "base64");
    const tx = VersionedTransaction.deserialize(raw);
    const msg = tx.message;
    const accountKeys = msg.getAccountKeys();
    const numSigners = msg.header.numRequiredSignatures;
    const msgBytes = msg.serialize();

    const signerSet = new Set<string>();
    for (let i = 0; i < numSigners; i++) {
      const pk = accountKeys.get(i);
      const sig = tx.signatures[i];
      if (!pk || !sig) {
        throw { rpcError: { code: -32003, message: "Missing required transaction signature" } };
      }
      if (opts.verifySigs && !verifyEd25519Signature(pk, msgBytes, sig)) {
        throw { rpcError: { code: -32003, message: `Signature verification failed for ${pk.toBase58()}` } };
      }
      signerSet.add(pk.toBase58());
    }

    const firstSig = tx.signatures[0] ? base58Encode(tx.signatures[0]) : base58Encode(crypto.randomBytes(64));
    const workingAccounts = opts.dryRun ? this.snapshotAccounts() : this.accounts;
    const allLogs: string[] = [];

    for (let ixIdx = 0; ixIdx < msg.compiledInstructions.length; ixIdx++) {
      const ix = msg.compiledInstructions[ixIdx]!;
      const programId = accountKeys.get(ix.programIdIndex);
      if (!programId) {
        return {
          signature: firstSig,
          err: { InstructionError: [ixIdx, "InvalidAccountIndex"] },
          logs: [...allLogs, "Program failed: InvalidAccountIndex"],
        };
      }
      const ixAccounts = ix.accountKeyIndexes.map((idx) => {
        const pk = accountKeys.get(idx);
        if (!pk) throw new Error(`Missing account at index ${idx}`);
        return pk;
      });
      const data = Buffer.from(ix.data);

      try {
        const ixLogs = this.executeInstruction(
          ixIdx,
          programId,
          ixAccounts,
          data,
          signerSet,
          workingAccounts
        );
        allLogs.push(...ixLogs);
      } catch (err: unknown) {
        if (err instanceof InstructionExecutionError) {
          allLogs.push(...err.logs);
          return {
            signature: firstSig,
            err: err.errObj,
            logs: allLogs,
          };
        }
        const msgStr = err instanceof Error ? err.message : String(err);
        allLogs.push(`Program ${programId.toBase58()} failed: ${msgStr}`);
        return {
          signature: firstSig,
          err: { InstructionError: [ixIdx, { Custom: 1 }] },
          logs: allLogs,
        };
      }
    }

    return {
      signature: firstSig,
      err: null,
      logs: allLogs,
    };
  }

  private anchorFail(
    ixIdx: number,
    programId: PublicKey,
    ixName: string,
    code: number,
    customName?: string,
    customMsg?: string
  ): never {
    const entry = AEGIS_ERROR_TABLE[code];
    const name = customName ?? entry?.name ?? `Custom${code}`;
    const msg = customMsg ?? entry?.msg ?? "Program error";
    const pid = programId.toBase58();
    const hex = code.toString(16);
    const logs = [
      `Program ${pid} invoke [1]`,
      `Program log: Instruction: ${ixName}`,
      `Program log: AnchorError thrown in programs/aegis402/src/lib.rs. Error Code: ${name}. Error Number: ${code}. Error Message: ${msg}.`,
      `Program ${pid} failed: custom program error: 0x${hex}`,
    ];
    throw new InstructionExecutionError(ixIdx, programId, code, name, logs, {
      InstructionError: [ixIdx, { Custom: code }],
    });
  }

  private executeInstruction(
    ixIdx: number,
    programId: PublicKey,
    accounts: PublicKey[],
    data: Buffer,
    signers: Set<string>,
    store: Map<string, StoredAccount>
  ): string[] {
    const pidStr = programId.toBase58();

    if (programId.equals(COMPUTE_BUDGET_PROGRAM_ID)) {
      return [`Program ${pidStr} invoke [1]`, `Program ${pidStr} success`];
    }

    if (programId.equals(SystemProgram.programId)) {
      return [`Program ${pidStr} invoke [1]`, `Program ${pidStr} success`];
    }

    if (programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)) {
      return this.executeAtaInstruction(ixIdx, programId, accounts, data, signers, store);
    }

    if (programId.equals(TOKEN_PROGRAM_ID)) {
      return this.executeSplTokenInstruction(ixIdx, programId, accounts, data, signers, store);
    }

    if (this.registeredProgramIds.has(pidStr)) {
      return this.executeAegisInstruction(ixIdx, programId, accounts, data, signers, store);
    }

    throw new InstructionExecutionError(
      ixIdx,
      programId,
      null,
      null,
      [`Program ${pidStr} failed: Unsupported program`],
      { InstructionError: [ixIdx, "UnsupportedProgramId"] }
    );
  }

  private executeAtaInstruction(
    ixIdx: number,
    programId: PublicKey,
    accounts: PublicKey[],
    data: Buffer,
    signers: Set<string>,
    store: Map<string, StoredAccount>
  ): string[] {
    const payer = accounts[0];
    const ata = accounts[1];
    const owner = accounts[2];
    const mint = accounts[3];
    const pid = programId.toBase58();
    const ixKind = data.length === 0 ? 0 : data.readUInt8(0); // 0 = Create, 1 = CreateIdempotent

    if (!payer || !ata || !owner || !mint || !signers.has(payer.toBase58())) {
      throw new InstructionExecutionError(
        ixIdx,
        programId,
        0,
        null,
        [`Program ${pid} invoke [1]`, `Program ${pid} failed: MissingRequiredSignature`],
        { InstructionError: [ixIdx, "MissingRequiredSignature"] }
      );
    }

    const expectedAta = getAssociatedTokenAddressSync(mint, owner, true, TOKEN_PROGRAM_ID);
    if (!ata.equals(expectedAta)) {
      throw new InstructionExecutionError(
        ixIdx,
        programId,
        0,
        null,
        [`Program ${pid} invoke [1]`, `Program ${pid} failed: InvalidSeeds`],
        { InstructionError: [ixIdx, "InvalidSeeds"] }
      );
    }

    const exists = store.has(ata.toBase58());
    if (exists && ixKind === 0) {
      throw new InstructionExecutionError(
        ixIdx,
        programId,
        0,
        null,
        [
          `Program ${pid} invoke [1]`,
          `Allocate: account Address { address: ${ata.toBase58()}, base: None } already in use`,
          `Program ${pid} failed: custom program error: 0x0`,
        ],
        { InstructionError: [ixIdx, { Custom: 0 }] }
      );
    }
    if (!exists) {
      store.set(ata.toBase58(), {
        lamports: 2_039_280,
        owner: TOKEN_PROGRAM_ID,
        data: encodeSplTokenAccountData(mint, owner, 0n),
        executable: false,
        rentEpoch: 0,
      });
    }
    return [
      `Program ${pid} invoke [1]`,
      `Program log: ${ixKind === 1 ? "CreateIdempotent" : "Create"}`,
      `Program ${pid} success`,
    ];
  }

  private executeSplTokenInstruction(
    ixIdx: number,
    programId: PublicKey,
    accounts: PublicKey[],
    data: Buffer,
    signers: Set<string>,
    store: Map<string, StoredAccount>
  ): string[] {
    const pid = programId.toBase58();
    const op = data.readUInt8(0);
    if (op !== 3 && op !== 12) {
      return [`Program ${pid} invoke [1]`, `Program ${pid} success`];
    }

    const sourcePk = accounts[0]!;
    const destPk = op === 12 ? accounts[2]! : accounts[1]!;
    const authPk = op === 12 ? accounts[3]! : accounts[2]!;
    const amount = data.readBigUInt64LE(1);

    const srcAcc = store.get(sourcePk.toBase58());
    const dstAcc = store.get(destPk.toBase58());
    if (!srcAcc || !dstAcc) {
      throw new InstructionExecutionError(
        ixIdx,
        programId,
        null,
        null,
        [`Program ${pid} invoke [1]`, `Program ${pid} failed: UninitializedAccount`],
        { InstructionError: [ixIdx, "UninitializedAccount"] }
      );
    }

    const srcTok = decodeSplTokenAccount(srcAcc);
    const dstTok = decodeSplTokenAccount(dstAcc);

    if (!signers.has(authPk.toBase58()) || !srcTok.owner.equals(authPk)) {
      throw new InstructionExecutionError(
        ixIdx,
        programId,
        4,
        "OwnerMismatch",
        [
          `Program ${pid} invoke [1]`,
          `Program log: Instruction: Transfer`,
          `Program log: Error: owner does not match`,
          `Program ${pid} failed: custom program error: 0x4`,
        ],
        { InstructionError: [ixIdx, { Custom: 4 }] }
      );
    }

    if (!srcTok.mint.equals(dstTok.mint)) {
      throw new InstructionExecutionError(
        ixIdx,
        programId,
        3,
        "MintMismatch",
        [
          `Program ${pid} invoke [1]`,
          `Program log: Error: MintMismatch`,
          `Program ${pid} failed: custom program error: 0x3`,
        ],
        { InstructionError: [ixIdx, { Custom: 3 }] }
      );
    }

    if (srcTok.amount < amount) {
      throw new InstructionExecutionError(
        ixIdx,
        programId,
        1,
        "InsufficientFunds",
        [
          `Program ${pid} invoke [1]`,
          `Program log: Error: insufficient funds`,
          `Program ${pid} failed: custom program error: 0x1`,
        ],
        { InstructionError: [ixIdx, { Custom: 1 }] }
      );
    }

    srcAcc.data = encodeSplTokenAccountData(srcTok.mint, srcTok.owner, srcTok.amount - amount);
    dstAcc.data = encodeSplTokenAccountData(dstTok.mint, dstTok.owner, dstTok.amount + amount);

    return [`Program ${pid} invoke [1]`, `Program log: Instruction: Transfer`, `Program ${pid} success`];
  }

  private executeAegisInstruction(
    ixIdx: number,
    programId: PublicKey,
    accounts: PublicKey[],
    data: Buffer,
    signers: Set<string>,
    store: Map<string, StoredAccount>
  ): string[] {
    if (data.length < 8) {
      this.anchorFail(ixIdx, programId, "Unknown", 102, "InstructionDidNotDeserialize", "Missing discriminator");
    }
    const disc = data.subarray(0, 8);
    const args = data.subarray(8);
    const pid = programId.toBase58();

    if (disc.equals(DISC.IX_EXECUTE_PAYMENT)) {
      const ixName = "ExecuteX402Payment";
      const [agentPk, policyPk, authPk, vaultTokenPk, recipientPk, destTokenPk, receiptPk] = accounts;
      if (!agentPk || !policyPk || !authPk || !vaultTokenPk || !recipientPk || !destTokenPk || !receiptPk) {
        this.anchorFail(ixIdx, programId, ixName, 3005, "AccountNotEnoughKeys", "Not enough account keys");
      }

      if (!signers.has(agentPk.toBase58())) {
        this.anchorFail(ixIdx, programId, ixName, 3010, "AccountNotSigner", "agent_signer must be a signer");
      }

      const policyAcc = store.get(policyPk.toBase58());
      if (!policyAcc || !policyAcc.owner.equals(programId)) {
        this.anchorFail(
          ixIdx,
          programId,
          ixName,
          3012,
          "AccountNotInitialized",
          "The program expected this account to be already initialized"
        );
      }
      const policy = decodeVaultPolicyData(policyPk, programId, policyAcc.data);

      const [expectedAuth] = PublicKey.findProgramAddressSync(
        [Buffer.from("vault_authority"), policyPk.toBuffer()],
        programId
      );
      if (!authPk.equals(expectedAuth)) {
        this.anchorFail(ixIdx, programId, ixName, 2006, "ConstraintSeeds", "A seeds constraint was violated");
      }

      if (!vaultTokenPk.equals(policy.vaultTokenAccount)) {
        this.anchorFail(ixIdx, programId, ixName, 6011);
      }

      const destAcc = store.get(destTokenPk.toBase58());
      if (!destAcc || !destAcc.owner.equals(TOKEN_PROGRAM_ID) || destAcc.data.length !== 165) {
        this.anchorFail(
          ixIdx,
          programId,
          ixName,
          3012,
          "AccountNotInitialized",
          "The program expected destination_token_account to be already initialized"
        );
      }
      const destTok = decodeSplTokenAccount(destAcc);

      if (destTokenPk.equals(vaultTokenPk)) {
        this.anchorFail(ixIdx, programId, ixName, 6018);
      }
      if (!destTok.mint.equals(policy.tokenMint)) {
        this.anchorFail(ixIdx, programId, ixName, 6012);
      }
      if (!destTok.owner.equals(recipientPk)) {
        this.anchorFail(ixIdx, programId, ixName, 6013);
      }

      const r = new BorshReader(args);
      const amount = r.readU64();
      const invoiceHash = r.readBytes(32);
      const resourceUri = r.readString();

      const [expectedReceipt, receiptBump] = PublicKey.findProgramAddressSync(
        [Buffer.from("x402_receipt"), policyPk.toBuffer(), invoiceHash],
        programId
      );
      if (!receiptPk.equals(expectedReceipt)) {
        this.anchorFail(ixIdx, programId, ixName, 2006, "ConstraintSeeds", "A seeds constraint was violated");
      }

      if (store.has(receiptPk.toBase58())) {
        throw new InstructionExecutionError(
          ixIdx,
          programId,
          0,
          null,
          [
            `Program ${pid} invoke [1]`,
            `Program log: Instruction: ${ixName}`,
            `Allocate: account Address { address: ${receiptPk.toBase58()}, base: None } already in use`,
            `Program ${pid} failed: custom program error: 0x0`,
          ],
          { InstructionError: [ixIdx, { Custom: 0 }] }
        );
      }

      if (amount <= 0n) {
        this.anchorFail(ixIdx, programId, ixName, 6006);
      }
      if (Buffer.byteLength(resourceUri, "utf8") > 128) {
        this.anchorFail(ixIdx, programId, ixName, 6014);
      }
      if (policy.isFrozen) {
        this.anchorFail(ixIdx, programId, ixName, 6003);
      }
      if (!agentPk.equals(policy.agentSigner)) {
        this.anchorFail(ixIdx, programId, ixName, 6004);
      }
      if (amount > policy.maxPerTx) {
        this.anchorFail(ixIdx, programId, ixName, 6007);
      }
      const whitelistEntryPk = accounts[9];
      let hasWhitelistPda = false;
      let merchantMaxPerTx = 0n;
      if (whitelistEntryPk && !whitelistEntryPk.equals(programId)) {
        const wlAcc = store.get(whitelistEntryPk.toBase58());
        const [expectedWlPda] = PublicKey.findProgramAddressSync(
          [Buffer.from("whitelist"), policyPk.toBuffer(), recipientPk.toBuffer()],
          programId
        );
        if (wlAcc && wlAcc.owner.equals(programId) && whitelistEntryPk.equals(expectedWlPda)) {
          hasWhitelistPda = true;
          if (wlAcc.data.length >= 89) {
            merchantMaxPerTx = wlAcc.data.readBigUInt64LE(81);
          }
        }
      }
      if (!hasWhitelistPda && !policy.whitelist.some((w) => w.equals(recipientPk))) {
        this.anchorFail(ixIdx, programId, ixName, 6008);
      }
      if (merchantMaxPerTx > 0n && amount > merchantMaxPerTx) {
        this.anchorFail(ixIdx, programId, ixName, 6029);
      }

      const now = this.unixTimestamp;
      if (now > policy.windowStartTs && now - policy.windowStartTs > SECONDS_PER_DAY) {
        policy.spentInWindow = 0n;
      }

      const updatedWindowSpend = policy.spentInWindow + amount;
      if (updatedWindowSpend > policy.dailyCap) {
        this.anchorFail(ixIdx, programId, ixName, 6009);
      }

      const vaultTokenAcc = store.get(vaultTokenPk.toBase58());
      if (!vaultTokenAcc) {
        this.anchorFail(ixIdx, programId, ixName, 6011);
      }
      const vaultTok = decodeSplTokenAccount(vaultTokenAcc);
      if (vaultTok.amount < amount) {
        throw new InstructionExecutionError(
          ixIdx,
          programId,
          1,
          "InsufficientFunds",
          [
            `Program ${pid} invoke [1]`,
            `Program log: Instruction: ${ixName}`,
            `Program log: Error: insufficient funds`,
            `Program ${pid} failed: custom program error: 0x1`,
          ],
          { InstructionError: [ixIdx, { Custom: 1 }] }
        );
      }

      // Commit state updates
      policy.spentInWindow = updatedWindowSpend;
      policy.windowStartTs = now;
      policy.totalSettled += amount;
      policyAcc.data = encodeVaultPolicyData(policy);

      vaultTokenAcc.data = encodeSplTokenAccountData(
        vaultTok.mint,
        vaultTok.owner,
        vaultTok.amount - amount
      );
      destAcc.data = encodeSplTokenAccountData(destTok.mint, destTok.owner, destTok.amount + amount);

      const receiptRec: PaymentReceiptRecord = {
        address: receiptPk,
        programId,
        vaultPolicy: policyPk,
        agentSigner: agentPk,
        recipient: recipientPk,
        tokenMint: policy.tokenMint,
        amount,
        invoiceHash: new Uint8Array(invoiceHash),
        resourceUri,
        paidAt: now,
        bump: receiptBump,
      };
      store.set(receiptPk.toBase58(), {
        lamports: 3_000_000,
        owner: programId,
        data: encodePaymentReceiptData(receiptRec),
        executable: false,
        rentEpoch: 0,
      });

      return [
        `Program ${pid} invoke [1]`,
        `Program log: Instruction: ${ixName}`,
        `Program ${pid} success`,
      ];
    }

    if (disc.equals(DISC.IX_CREATE_QUARANTINE)) {
      const ixName = "CreateQuarantineRequest";
      const [agentPk, policyPk, proposedRecipientPk, quarantinePk] = accounts;
      if (!agentPk || !policyPk || !proposedRecipientPk || !quarantinePk) {
        this.anchorFail(ixIdx, programId, ixName, 3005, "AccountNotEnoughKeys", "Not enough account keys");
      }
      if (!signers.has(agentPk.toBase58())) {
        this.anchorFail(ixIdx, programId, ixName, 3010, "AccountNotSigner", "agent_signer must be a signer");
      }

      const policyAcc = store.get(policyPk.toBase58());
      if (!policyAcc || !policyAcc.owner.equals(programId)) {
        this.anchorFail(
          ixIdx,
          programId,
          ixName,
          3012,
          "AccountNotInitialized",
          "The program expected vault_policy to be initialized"
        );
      }
      const policy = decodeVaultPolicyData(policyPk, programId, policyAcc.data);

      const r = new BorshReader(args);
      const requestId = r.readU64();
      const amount = r.readU64();
      const invoiceHash = r.readBytes(32);
      const reason = r.readString();

      const [expectedQuarantine, quarantineBump] = PublicKey.findProgramAddressSync(
        [Buffer.from("quarantine"), policyPk.toBuffer(), encodeU64LE(requestId)],
        programId
      );
      if (!quarantinePk.equals(expectedQuarantine)) {
        this.anchorFail(ixIdx, programId, ixName, 2006, "ConstraintSeeds", "A seeds constraint was violated");
      }

      if (store.has(quarantinePk.toBase58())) {
        throw new InstructionExecutionError(
          ixIdx,
          programId,
          0,
          null,
          [
            `Program ${pid} invoke [1]`,
            `Program log: Instruction: ${ixName}`,
            `Allocate: account Address { address: ${quarantinePk.toBase58()}, base: None } already in use`,
            `Program ${pid} failed: custom program error: 0x0`,
          ],
          { InstructionError: [ixIdx, { Custom: 0 }] }
        );
      }

      if (amount <= 0n) {
        this.anchorFail(ixIdx, programId, ixName, 6006);
      }
      if (reason.trim().length === 0) {
        this.anchorFail(ixIdx, programId, ixName, 6028);
      }
      if (Buffer.byteLength(reason, "utf8") > 128) {
        this.anchorFail(ixIdx, programId, ixName, 6015);
      }
      if (proposedRecipientPk.equals(PublicKey.default)) {
        this.anchorFail(ixIdx, programId, ixName, 6020);
      }
      const [expectedAuth] = PublicKey.findProgramAddressSync(
        [Buffer.from("vault_authority"), policyPk.toBuffer()],
        programId
      );
      if (proposedRecipientPk.equals(policyPk) || proposedRecipientPk.equals(expectedAuth)) {
        this.anchorFail(ixIdx, programId, ixName, 6018);
      }
      if (policy.isFrozen) {
        this.anchorFail(ixIdx, programId, ixName, 6003);
      }
      if (!agentPk.equals(policy.agentSigner)) {
        this.anchorFail(ixIdx, programId, ixName, 6004);
      }

      // Phase 1 refinement: enforce request_id == policy.quarantine_count + 1
      const expectedRequestId = policy.quarantineCount + 1n;
      if (requestId !== expectedRequestId) {
        this.anchorFail(ixIdx, programId, ixName, 6024);
      }

      policy.quarantineCount = expectedRequestId;
      policyAcc.data = encodeVaultPolicyData(policy);

      const qRec: QuarantineRequestRecord = {
        address: quarantinePk,
        programId,
        vaultPolicy: policyPk,
        requestId,
        proposedRecipient: proposedRecipientPk,
        amount,
        invoiceHash: new Uint8Array(invoiceHash),
        reason,
        status: "Pending",
        createdAt: this.unixTimestamp,
        resolvedAt: 0n,
        bump: quarantineBump,
      };
      store.set(quarantinePk.toBase58(), {
        lamports: 3_000_000,
        owner: programId,
        data: encodeQuarantineRequestData(qRec),
        executable: false,
        rentEpoch: 0,
      });

      return [
        `Program ${pid} invoke [1]`,
        `Program log: Instruction: ${ixName}`,
        `Program ${pid} success`,
      ];
    }

    if (disc.equals(DISC.IX_SET_FREEZE)) {
      const ixName = "SetFreeze";
      const [ownerPk, policyPk] = accounts;
      if (!ownerPk || !policyPk) {
        this.anchorFail(ixIdx, programId, ixName, 3005, "AccountNotEnoughKeys", "Not enough keys");
      }
      if (!signers.has(ownerPk.toBase58())) {
        this.anchorFail(ixIdx, programId, ixName, 3010, "AccountNotSigner", "owner must be a signer");
      }
      const policyAcc = store.get(policyPk.toBase58());
      if (!policyAcc || !policyAcc.owner.equals(programId)) {
        this.anchorFail(ixIdx, programId, ixName, 3012, "AccountNotInitialized", "VaultPolicy not initialized");
      }
      const policy = decodeVaultPolicyData(policyPk, programId, policyAcc.data);
      if (!ownerPk.equals(policy.owner)) {
        this.anchorFail(ixIdx, programId, ixName, 6005);
      }
      const isFrozen = new BorshReader(args).readBool();
      policy.isFrozen = isFrozen;
      policyAcc.data = encodeVaultPolicyData(policy);
      return [
        `Program ${pid} invoke [1]`,
        `Program log: Instruction: ${ixName}`,
        `Program ${pid} success`,
      ];
    }

    this.anchorFail(ixIdx, programId, "Unknown", 101, "InstructionFallbackNotFound", "Unknown instruction");
  }

  // -------------------- Minimal RFC 6455 WebSocket Server --------------------

  private handleWsUpgrade(req: IncomingMessage, socket: Duplex, _head: Buffer): void {
    const keyHeader = req.headers["sec-websocket-key"];
    const wsKey = Array.isArray(keyHeader) ? keyHeader[0] : keyHeader;
    if (!wsKey) {
      socket.destroy();
      return;
    }

    const accept = crypto
      .createHash("sha1")
      .update(`${wsKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");

    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "\r\n",
      ].join("\r\n")
    );

    this.openSockets.add(socket);
    let buffer = Buffer.alloc(0);

    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 2) {
        const b0 = buffer[0]!;
        const b1 = buffer[1]!;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let payloadLen = b1 & 0x7f;
        let offset = 2;

        if (payloadLen === 126) {
          if (buffer.length < 4) return;
          payloadLen = buffer.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          if (buffer.length < 10) return;
          payloadLen = Number(buffer.readBigUInt64BE(2));
          offset = 10;
        }

        const maskLen = masked ? 4 : 0;
        if (buffer.length < offset + maskLen + payloadLen) return;

        let payload = buffer.subarray(offset + maskLen, offset + maskLen + payloadLen);
        if (masked) {
          const maskKey = buffer.subarray(offset, offset + 4);
          const unmasked = Buffer.alloc(payloadLen);
          for (let i = 0; i < payloadLen; i++) {
            unmasked[i] = payload[i]! ^ maskKey[i % 4]!;
          }
          payload = unmasked;
        }
        buffer = buffer.subarray(offset + maskLen + payloadLen);

        if (opcode === 0x8) {
          socket.end();
          return;
        }
        if (opcode === 0x9) {
          this.sendWsFrame(socket, 0x0a, payload);
          continue;
        }
        if (opcode === 0x1) {
          this.handleWsTextMessage(socket, payload.toString("utf8"));
        }
      }
    });

    const cleanup = (): void => {
      this.openSockets.delete(socket);
      for (const [subId, sub] of this.wsSubscriptions.entries()) {
        if (sub.socket === socket) {
          this.wsSubscriptions.delete(subId);
        }
      }
    };
    socket.on("close", cleanup);
    socket.on("error", cleanup);
  }

  private handleWsTextMessage(socket: Duplex, text: string): void {
    let msg: { id?: unknown; method?: string; params?: unknown[] };
    try {
      msg = JSON.parse(text) as { id?: unknown; method?: string; params?: unknown[] };
    } catch {
      return;
    }
    if (msg.method === "signatureSubscribe") {
      const sig = String(msg.params?.[0] ?? "");
      const subId = this.nextSubId++;
      this.wsSubscriptions.set(subId, { id: subId, socket, signature: sig });
      this.sendWsJson(socket, { jsonrpc: "2.0", id: msg.id ?? null, result: subId });

      const existing = this.txs.get(sig);
      if (existing) {
        this.sendWsJson(socket, {
          jsonrpc: "2.0",
          method: "signatureNotification",
          params: {
            result: {
              context: { slot: existing.slot },
              value: { err: existing.err },
            },
            subscription: subId,
          },
        });
      }
      return;
    }

    if (msg.method === "signatureUnsubscribe") {
      const subId = Number(msg.params?.[0] ?? 0);
      this.wsSubscriptions.delete(subId);
      this.sendWsJson(socket, { jsonrpc: "2.0", id: msg.id ?? null, result: true });
    }
  }

  private notifySignatureSubscribers(rec: TxRecord): void {
    for (const sub of this.wsSubscriptions.values()) {
      if (sub.signature === rec.signature) {
        this.sendWsJson(sub.socket, {
          jsonrpc: "2.0",
          method: "signatureNotification",
          params: {
            result: {
              context: { slot: rec.slot },
              value: { err: rec.err },
            },
            subscription: sub.id,
          },
        });
      }
    }
  }

  private sendWsJson(socket: Duplex, obj: unknown): void {
    this.sendWsFrame(socket, 0x01, Buffer.from(JSON.stringify(obj), "utf8"));
  }

  private sendWsFrame(socket: Duplex, opcode: number, payload: Buffer): void {
    if (socket.destroyed) return;
    const len = payload.length;
    let header: Buffer;
    if (len < 126) {
      header = Buffer.from([0x80 | opcode, len]);
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    socket.write(Buffer.concat([header, payload]));
  }
}

export function buildRawSplTransferKeypairTx(
  agentSigner: Keypair,
  sourceTokenAccount: PublicKey,
  destinationTokenAccount: PublicKey,
  amount: bigint
): Buffer {
  // Helper for tests needing explicit instruction bytes if needed
  const data = Buffer.alloc(9);
  data.writeUInt8(3, 0);
  data.writeBigUInt64LE(amount, 1);
  return data;
}
