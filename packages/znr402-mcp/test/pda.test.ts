import vm from "node:vm";
import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  deriveQuarantinePda,
  deriveReceiptPda,
  deriveVaultAddresses,
  deriveWhitelistEntryPda,
  formatTokenUnits,
  parseU64,
  publicKeysEqual,
  toPublicKey,
  truncateUtf8,
} from "../src/pda.js";
import {
  AEGIS402_PROGRAM_ID,
  AegisValidationError,
  ZNR402_PROGRAM_ID,
  ZnrValidationError,
} from "../src/types.js";

describe("pda helpers", () => {
  it("derives deterministic vault addresses and verifies vaultAuthority is off-curve", () => {
    expect(ZNR402_PROGRAM_ID.equals(AEGIS402_PROGRAM_ID)).toBe(true);
    const owner = Keypair.generate().publicKey;
    const derived = deriveVaultAddresses(owner, "prod-agent-01");

    const [expectedPolicy] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("vault_policy"),
        owner.toBuffer(),
        Buffer.from("prod-agent-01"),
      ],
      ZNR402_PROGRAM_ID,
    );
    const [expectedAuthority] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_authority"), expectedPolicy.toBuffer()],
      ZNR402_PROGRAM_ID,
    );
    const [expectedTokens] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_tokens"), expectedPolicy.toBuffer()],
      ZNR402_PROGRAM_ID,
    );

    expect(derived.vaultPolicy.equals(expectedPolicy)).toBe(true);
    expect(derived.vaultAuthority.equals(expectedAuthority)).toBe(true);
    expect(derived.vaultTokenAccount.equals(expectedTokens)).toBe(true);
    expect(derived.isOffCurve).toBe(true);
    expect(PublicKey.isOnCurve(derived.vaultAuthority.toBytes())).toBe(false);
  });

  it("enforces UTF-8 byte bounds (1..=32) and rejects whitespace-only vaultName (GC2-F1)", () => {
    const owner = Keypair.generate().publicKey;

    expect(() => deriveVaultAddresses(owner, "")).toThrowError(
      ZnrValidationError,
    );
    expect(() => deriveVaultAddresses(owner, "   ")).toThrowError(
      ZnrValidationError,
    );
    expect(() => deriveVaultAddresses(owner, "\t\n ")).toThrowError(
      AegisValidationError,
    );
    expect(() => deriveVaultAddresses(owner, "a".repeat(32))).not.toThrow();
    expect(() => deriveVaultAddresses(owner, "a".repeat(33))).toThrowError(
      ZnrValidationError,
    );
    expect(() =>
      deriveVaultAddresses(owner, "\u{1F680}".repeat(11)),
    ).toThrowError(ZnrValidationError);
  });

  it("derives deterministic PaymentReceipt and QuarantineRequest PDAs across valid u64 boundaries and rejects requestId < 1 (R1-B3) & unsafe numbers (R2-M3)", () => {
    const vaultPolicy = Keypair.generate().publicKey;
    const receiptA = deriveReceiptPda(vaultPolicy, "invoice-001");
    const receiptB = deriveReceiptPda(vaultPolicy, "invoice-001");
    expect(receiptA.address.equals(receiptB.address)).toBe(true);

    const q1 = deriveQuarantinePda(vaultPolicy, 1n);
    const q2 = deriveQuarantinePda(vaultPolicy, 2n);
    const qMax = deriveQuarantinePda(vaultPolicy, 18446744073709551615n);

    expect(q1.address.equals(q2.address)).toBe(false);
    expect(q1.address.equals(qMax.address)).toBe(false);

    // R1-B3: requestId = 0 rejected
    expect(() => deriveQuarantinePda(vaultPolicy, 0)).toThrowError(
      ZnrValidationError,
    );
    expect(() => deriveQuarantinePda(vaultPolicy, 0n)).toThrowError(
      ZnrValidationError,
    );
    expect(() => deriveQuarantinePda(vaultPolicy, "0")).toThrowError(
      ZnrValidationError,
    );
    expect(() => deriveQuarantinePda(vaultPolicy, -1n)).toThrowError(
      ZnrValidationError,
    );
    expect(() =>
      deriveQuarantinePda(vaultPolicy, 18446744073709551616n),
    ).toThrowError(ZnrValidationError);

    // R2-M3: Number.isSafeInteger enforced in parseU64
    expect(() => parseU64(9007199254740993, "requestId")).toThrowError(
      ZnrValidationError,
    );
    expect(parseU64("9007199254740993", "requestId")).toBe(9007199254740993n);
    expect(parseU64(9007199254740993n, "requestId")).toBe(9007199254740993n);
  });

  it("truncates UTF-8 cleanly without splitting multi-byte code points and formats BigInt token units", () => {
    const emojiStr = "\u{1F680}".repeat(5); // 20 UTF-8 bytes
    const truncated = truncateUtf8(emojiStr, 10);
    expect(Buffer.byteLength(truncated, "utf8")).toBe(8);
    expect(truncated).toBe("\u{1F680}".repeat(2));

    expect(formatTokenUnits(2_000_000n, 6)).toBe("2.000000");
    expect(formatTokenUnits(12_345n, 6)).toBe("0.012345");
  });

  it("normalizes cross-realm and duck-typed PublicKey objects across PDA helpers", () => {
    const owner = Keypair.generate().publicKey;
    const programId = Keypair.generate().publicKey;

    const toBase58Only = {
      toBase58: () => owner.toBase58(),
    } as unknown as PublicKey;
    const toBytesOnly = {
      toBytes: () => owner.toBytes(),
    } as unknown as PublicKey;
    const bnOnly = {
      _bn: (owner as unknown as { _bn: unknown })._bn,
    } as unknown as PublicKey;

    const vmPubkeyFactory = vm.runInNewContext(
      "class ForeignPublicKey { constructor(b) { this.b = b; } toBase58() { return this.b; } }; (b) => new ForeignPublicKey(b)",
    ) as (b: string) => PublicKey;
    const vmPubkey = vmPubkeyFactory(owner.toBase58());
    expect(vmPubkey instanceof PublicKey).toBe(false);

    const vmUint8Factory = vm.runInNewContext(
      "(arr) => Uint8Array.from(arr)",
    ) as (arr: number[]) => Uint8Array;
    const vmRawBytes = vmUint8Factory(Array.from(owner.toBytes()));
    expect(vmRawBytes instanceof Uint8Array).toBe(false);
    const vmBytesHolder = {
      toBytes: () => vmRawBytes,
    } as unknown as PublicKey;

    for (const candidate of [
      toBase58Only,
      toBytesOnly,
      bnOnly,
      vmPubkey,
      vmBytesHolder,
    ]) {
      const normalized = toPublicKey(candidate);
      expect(normalized instanceof PublicKey).toBe(true);
      expect(normalized.equals(owner)).toBe(true);
    }

    const expectedVault = deriveVaultAddresses(owner, "cross-realm", programId);
    const crossProgramId = {
      toBase58: () => programId.toBase58(),
    } as unknown as PublicKey;
    const crossVault = deriveVaultAddresses(
      vmPubkey,
      "cross-realm",
      crossProgramId,
    );
    expect(crossVault.owner instanceof PublicKey).toBe(true);
    expect(crossVault.vaultPolicy.equals(expectedVault.vaultPolicy)).toBe(true);
    expect(crossVault.vaultAuthority.equals(expectedVault.vaultAuthority)).toBe(
      true,
    );
    expect(
      crossVault.vaultTokenAccount.equals(expectedVault.vaultTokenAccount),
    ).toBe(true);

    const expectedReceipt = deriveReceiptPda(owner, "inv-cross", programId);
    const crossReceipt = deriveReceiptPda(
      toBase58Only,
      "inv-cross",
      toBytesOnly,
    );
    expect(crossReceipt.address.equals(expectedReceipt.address)).toBe(false);
    const crossReceiptSameProg = deriveReceiptPda(
      toBase58Only,
      "inv-cross",
      crossProgramId,
    );
    expect(crossReceiptSameProg.address.equals(expectedReceipt.address)).toBe(
      true,
    );

    const expectedQuarantine = deriveQuarantinePda(owner, 1n);
    const crossQuarantine = deriveQuarantinePda(bnOnly, 1n);
    expect(crossQuarantine.address.equals(expectedQuarantine.address)).toBe(
      true,
    );

    expect(publicKeysEqual(toBase58Only, toBytesOnly)).toBe(true);
    expect(publicKeysEqual(toBase58Only, Keypair.generate().publicKey)).toBe(
      false,
    );
  });

  it("rejects invalid string, object, byte-length, and _bn PublicKey inputs with INVALID_PUBKEY", () => {
    const invalidInputs: unknown[] = [
      "",
      "   ",
      "not-valid-base58",
      {},
      null,
      undefined,
      123,
      { toBase58: () => "" },
      { toBase58: () => "bad-base58" },
      { toBase58: () => 42 },
      {
        toBase58: () => {
          throw new Error("boom");
        },
      },
      { toBytes: () => new Uint8Array(0) },
      { toBytes: () => new Uint8Array(16) },
      { toBytes: () => new Uint8Array(31) },
      { toBytes: () => new Uint8Array(33) },
      { toBytes: () => "not-bytes" },
      { _bn: null },
      { _bn: "bad" },
      {
        _bn: {
          isNeg: () => true,
          byteLength: () => 1,
          toArray: () => new Array(32).fill(0),
        },
      },
      {
        _bn: {
          isNeg: () => false,
          byteLength: () => 33,
          toArray: () => new Array(33).fill(1),
        },
      },
    ];

    for (const invalid of invalidInputs) {
      let caught: unknown;
      try {
        toPublicKey(invalid as PublicKey | string, "testField");
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ZnrValidationError);
      expect((caught as ZnrValidationError).code).toBe("INVALID_PUBKEY");
    }
  });

  it("derives deterministic WhitelistEntry PDAs matching Rust SEED_WHITELIST", () => {
    const owner = Keypair.generate().publicKey;
    const recipient = Keypair.generate().publicKey;
    const { vaultPolicy, programId } = deriveVaultAddresses(owner, "prod-vault");

    const derived = deriveWhitelistEntryPda(vaultPolicy, recipient, programId);
    const [expected, expectedBump] = PublicKey.findProgramAddressSync(
      [Buffer.from("whitelist"), vaultPolicy.toBuffer(), recipient.toBuffer()],
      programId,
    );

    expect(derived.address.toBase58()).toBe(expected.toBase58());
    expect(derived.bump).toBe(expectedBump);
  });
});
