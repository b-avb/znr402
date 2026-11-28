import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  DEFAULT_AEGIS_PROGRAM_ID,
  DEFAULT_VAULT_NAME,
  U64_MAX,
  ABOVE_MAX_SAFE_INT,
  VAULT_NAME_1_BYTE,
  VAULT_NAME_32_ASCII,
  VAULT_NAME_32_UTF8_MULTIBYTE,
  VAULT_NAME_33_UTF8_MULTIBYTE,
  deterministicKeypair,
  sha256Bytes,
  sha256Hex,
} from "../helpers/fixtures.js";
import { loadAegisSdk } from "../helpers/sdk-bridge.js";

describe("Suite 01: F6 Deterministic PDA Derivation (Tiers 1 & 2)", () => {
  it("T1-01: deriveVaultAddresses matches findProgramAddressSync seeds under default Program ID", async () => {
    const sdk = await loadAegisSdk();
    const owner = deterministicKeypair("t1-01-owner").publicKey;
    const derived = sdk.deriveVaultAddresses(owner.toBase58(), DEFAULT_VAULT_NAME);

    const [expectedPolicy, expectedPolicyBump] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_policy"), owner.toBuffer(), Buffer.from(DEFAULT_VAULT_NAME, "utf8")],
      DEFAULT_AEGIS_PROGRAM_ID
    );
    const [expectedAuthority, expectedAuthorityBump] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_authority"), expectedPolicy.toBuffer()],
      DEFAULT_AEGIS_PROGRAM_ID
    );
    const [expectedTokens, expectedTokensBump] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_tokens"), expectedPolicy.toBuffer()],
      DEFAULT_AEGIS_PROGRAM_ID
    );

    assert.equal(derived.programId.toBase58(), DEFAULT_AEGIS_PROGRAM_ID.toBase58());
    assert.equal(derived.vaultPolicy.toBase58(), expectedPolicy.toBase58());
    assert.equal(derived.vaultPolicyBump, expectedPolicyBump);
    assert.equal(derived.vaultAuthority.toBase58(), expectedAuthority.toBase58());
    assert.equal(derived.vaultAuthorityBump, expectedAuthorityBump);
    assert.equal(derived.vaultTokenAccount.toBase58(), expectedTokens.toBase58());
    assert.equal(derived.vaultTokenAccountBump, expectedTokensBump);
  });

  it("T1-02: vaultAuthority lies strictly off the Ed25519 curve across 10 distinct vaults", async () => {
    const sdk = await loadAegisSdk();
    for (let i = 0; i < 10; i++) {
      const owner = deterministicKeypair(`t1-02-owner-${i}`).publicKey;
      const derived = sdk.deriveVaultAddresses(owner.toBase58(), `agent-vault-${i}`);
      assert.equal(derived.isOffCurve, true);
      assert.equal(PublicKey.isOnCurve(derived.vaultAuthority.toBytes()), false);
    }
  });

  it("T1-03: deriveReceiptPda is deterministic across Uint8Array, number[], 64-char hex, and 0x-hex", async () => {
    const sdk = await loadAegisSdk();
    const vaultPolicy = deterministicKeypair("t1-03-policy").publicKey;
    const hashBytes = sha256Bytes("invoice-t1-03");
    const hashHex = sha256Hex("invoice-t1-03");

    const [expectedPda, expectedBump] = PublicKey.findProgramAddressSync(
      [Buffer.from("x402_receipt"), vaultPolicy.toBuffer(), Buffer.from(hashBytes)],
      DEFAULT_AEGIS_PROGRAM_ID
    );

    const vpStr = vaultPolicy.toBase58();
    const fromUint8 = sdk.deriveReceiptPda(vpStr, hashBytes);
    const fromArray = sdk.deriveReceiptPda(vpStr, Array.from(hashBytes));
    const fromHex = sdk.deriveReceiptPda(vpStr, hashHex);
    const from0xHex = sdk.deriveReceiptPda(vpStr, `0x${hashHex}`);

    for (const res of [fromUint8, fromArray, fromHex, from0xHex]) {
      assert.equal(res.address.toBase58(), expectedPda.toBase58());
      assert.equal(res.bump, expectedBump);
    }
  });

  it("T1-04: deriveQuarantinePda produces identical PDA and bump for number, bigint, and numeric string in 8-byte LE", async () => {
    const sdk = await loadAegisSdk();
    const vaultPolicy = deterministicKeypair("t1-04-policy").publicKey;
    const idBuf = Buffer.alloc(8);
    idBuf.writeBigUInt64LE(42n, 0);

    const [expectedPda, expectedBump] = PublicKey.findProgramAddressSync(
      [Buffer.from("quarantine"), vaultPolicy.toBuffer(), idBuf],
      DEFAULT_AEGIS_PROGRAM_ID
    );

    const vpStr = vaultPolicy.toBase58();
    const fromNum = sdk.deriveQuarantinePda(vpStr, 42);
    const fromBig = sdk.deriveQuarantinePda(vpStr, 42n);
    const fromStr = sdk.deriveQuarantinePda(vpStr, "42");

    for (const res of [fromNum, fromBig, fromStr]) {
      assert.equal(res.address.toBase58(), expectedPda.toBase58());
      assert.equal(res.bump, expectedBump);
    }
  });

  it("T1-05: custom programId overrides default Devnet Program ID across all PDA helpers", async () => {
    const sdk = await loadAegisSdk();
    const customProgramId = Keypair.generate().publicKey;
    const customPidStr = customProgramId.toBase58();
    const owner = deterministicKeypair("t1-05-owner").publicKey;
    const hash = sha256Bytes("invoice-t1-05");

    const defaultVault = sdk.deriveVaultAddresses(owner.toBase58(), DEFAULT_VAULT_NAME);
    const customVault = sdk.deriveVaultAddresses(owner.toBase58(), DEFAULT_VAULT_NAME, customPidStr);
    assert.notEqual(customVault.vaultPolicy.toBase58(), defaultVault.vaultPolicy.toBase58());
    assert.equal(customVault.programId.toBase58(), customPidStr);

    const vpStr = customVault.vaultPolicy.toBase58();
    const defaultReceipt = sdk.deriveReceiptPda(vpStr, hash);
    const customReceipt = sdk.deriveReceiptPda(vpStr, hash, customPidStr);
    assert.notEqual(customReceipt.address.toBase58(), defaultReceipt.address.toBase58());

    const defaultQuarantine = sdk.deriveQuarantinePda(vpStr, 1n);
    const customQuarantine = sdk.deriveQuarantinePda(vpStr, 1n, customPidStr);
    assert.notEqual(customQuarantine.address.toBase58(), defaultQuarantine.address.toBase58());
  });

  it("T2-01: empty or whitespace-only vaultName throws validation error", async () => {
    const sdk = await loadAegisSdk();
    const owner = deterministicKeypair("t2-01-owner").publicKey;
    assert.throws(() => sdk.deriveVaultAddresses(owner.toBase58(), ""));
    assert.throws(() => sdk.deriveVaultAddresses(owner.toBase58(), "   "));
  });

  it("T2-02: vaultName of 1 ASCII byte and exact 32 ASCII bytes succeeds deterministically", async () => {
    const sdk = await loadAegisSdk();
    const owner = deterministicKeypair("t2-02-owner").publicKey;

    const v1 = sdk.deriveVaultAddresses(owner.toBase58(), VAULT_NAME_1_BYTE);
    const v32 = sdk.deriveVaultAddresses(owner.toBase58(), VAULT_NAME_32_ASCII);
    assert.ok(v1.vaultPolicy.toBase58().length >= 32);
    assert.ok(v32.vaultPolicy.toBase58().length >= 32);
    assert.notEqual(v1.vaultPolicy.toBase58(), v32.vaultPolicy.toBase58());
  });

  it("T2-03: vaultName of 16 multi-byte UTF-8 chars (32 UTF-8 bytes) succeeds and matches Rust seed bytes", async () => {
    const sdk = await loadAegisSdk();
    const owner = deterministicKeypair("t2-03-owner").publicKey;
    const derived = sdk.deriveVaultAddresses(owner.toBase58(), VAULT_NAME_32_UTF8_MULTIBYTE);

    const [expectedPolicy] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("vault_policy"),
        owner.toBuffer(),
        Buffer.from(VAULT_NAME_32_UTF8_MULTIBYTE, "utf8"),
      ],
      DEFAULT_AEGIS_PROGRAM_ID
    );
    assert.equal(derived.vaultPolicy.toBase58(), expectedPolicy.toBase58());
  });

  it("T2-04: vaultName with .length <= 32 but 33 UTF-8 bytes is rejected", async () => {
    const sdk = await loadAegisSdk();
    const owner = deterministicKeypair("t2-04-owner").publicKey;
    assert.equal(VAULT_NAME_33_UTF8_MULTIBYTE.length, 32);
    assert.throws(() => sdk.deriveVaultAddresses(owner.toBase58(), VAULT_NAME_33_UTF8_MULTIBYTE));
  });

  it("T2-05: deriveReceiptPda rejects wrong-length byte arrays and invalid vaultPolicy", async () => {
    const sdk = await loadAegisSdk();
    const vaultPolicy = deterministicKeypair("t2-05-policy").publicKey.toBase58();

    assert.throws(() => sdk.deriveReceiptPda(vaultPolicy, new Uint8Array(0)));
    assert.throws(() => sdk.deriveReceiptPda(vaultPolicy, new Uint8Array(31)));
    assert.throws(() => sdk.deriveReceiptPda(vaultPolicy, new Uint8Array(33)));
    assert.throws(() => sdk.deriveReceiptPda(vaultPolicy, [1, 2, 3]));
    assert.throws(() => sdk.deriveReceiptPda("not-a-valid-pubkey", sha256Bytes("ok")));
  });

  it("T2-06: deriveQuarantinePda handles 1n, >MAX_SAFE_INTEGER (bigint/string), and u64::MAX losslessly and rejects 0, unsafe numbers, and negative IDs", async () => {
    const sdk = await loadAegisSdk();
    const vaultPolicy = deterministicKeypair("t2-06-policy").publicKey;
    const vpStr = vaultPolicy.toBase58();

    for (const id of [1n, ABOVE_MAX_SAFE_INT, U64_MAX]) {
      const idBuf = Buffer.alloc(8);
      idBuf.writeBigUInt64LE(id, 0);
      const [expectedPda, expectedBump] = PublicKey.findProgramAddressSync(
        [Buffer.from("quarantine"), vaultPolicy.toBuffer(), idBuf],
        DEFAULT_AEGIS_PROGRAM_ID
      );
      const res = sdk.deriveQuarantinePda(vpStr, id);
      assert.equal(res.address.toBase58(), expectedPda.toBase58());
      assert.equal(res.bump, expectedBump);
    }

    assert.throws(() => sdk.deriveQuarantinePda(vpStr, 0));
    assert.throws(() => sdk.deriveQuarantinePda(vpStr, 0n));
    assert.throws(() => sdk.deriveQuarantinePda(vpStr, "0"));
    assert.throws(() => sdk.deriveQuarantinePda(vpStr, Number(ABOVE_MAX_SAFE_INT)));
    assert.throws(() => sdk.deriveQuarantinePda(vpStr, -1));
    assert.throws(() => sdk.deriveQuarantinePda(vpStr, -1n));
    assert.throws(() => sdk.deriveQuarantinePda(vpStr, U64_MAX + 1n));
  });
});
