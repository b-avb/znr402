import * as anchorPkg from "@coral-xyz/anchor";
import { AEGIS402_IDL } from "@znr402/mcp/idl";
import {
  deriveReceiptPda,
  deriveVaultAddresses,
  deriveWhitelistEntryPda,
} from "@znr402/mcp/pda";
import { AEGIS402_PROGRAM_ID } from "@znr402/mcp/types";
import {
  encodeXPaymentHeader,
  decodeXPaymentHeader,
  normalizeInvoiceHash32,
} from "@znr402/mcp/x402";
import { Connection, Keypair, SystemProgram, type PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  PAYMENT_RECEIPT_MIN_BYTES,
  PAYMENT_RECEIPT_SPACE,
  SPL_TOKEN_PROGRAM_ID,
  buildExecuteX402PaymentInstruction,
  decodePaymentReceiptAccount,
  deriveReceiptPdaBrowser,
  deriveWhitelistEntryPdaBrowser,
  encodeExecuteX402PaymentData,
} from "@/lib/vault-codec";
import {
  bytesToHex,
  decodeXPaymentHeaderBrowser,
  encodeXPaymentHeaderBrowser,
  hexToBytes32,
  normalizeInvoiceHash32Browser,
} from "@/lib/x402-browser";

const anchor =
  (Reflect.get(anchorPkg, "default") as typeof anchorPkg | undefined) ??
  anchorPkg;
const { AnchorProvider, BN, BorshAccountsCoder, BorshInstructionCoder, Program } =
  anchor;

describe("Slice 3.3 Low-Level Browser Borsh Codec vs Anchor IDL", () => {
  const ixCoder = new BorshInstructionCoder(
    AEGIS402_IDL as unknown as anchorPkg.Idl,
  );
  const accountsCoder = new BorshAccountsCoder(
    AEGIS402_IDL as unknown as anchorPkg.Idl,
  );

  it("matches Anchor BorshInstructionCoder byte-for-byte for execute_x402_payment across empty, ASCII, and UTF-8 URIs", () => {
    const invoiceHash = Uint8Array.from({ length: 32 }, (_, idx) => idx + 1);
    const uris = [
      "",
      "/api/x402/alpha-feed",
      "/api/α/feed-🚀",
    ];

    for (const resourceUri of uris) {
      const browserBytes = encodeExecuteX402PaymentData({
        amount: 2_000_000n,
        invoiceHash,
        resourceUri,
      });
      const anchorBytes = ixCoder.encode("execute_x402_payment", {
        amount: new BN("2000000"),
        invoice_hash: Array.from(invoiceHash),
        resource_uri: resourceUri,
      });

      expect(Buffer.from(browserBytes)).toEqual(anchorBytes);
    }
  });

  it("matches Anchor Program.methods.executeX402Payment accountsStrict keys and data for whitelistEntry null and Some", async () => {
    const owner = Keypair.generate().publicKey;
    const agentSigner = Keypair.generate().publicKey;
    const recipient = Keypair.generate().publicKey;
    const destinationTokenAccount = Keypair.generate().publicKey;
    const invoiceHash = Uint8Array.from({ length: 32 }, (_, idx) => 255 - idx);
    const resourceUri = "/api/x402/alpha-feed";

    const derived = deriveVaultAddresses(
      owner,
      "borsh-check",
      AEGIS402_PROGRAM_ID,
    );
    const [receiptPda] = deriveReceiptPdaBrowser(
      derived.vaultPolicy,
      invoiceHash,
      AEGIS402_PROGRAM_ID,
    );
    const mcpReceiptPda = deriveReceiptPda(
      derived.vaultPolicy,
      invoiceHash,
      AEGIS402_PROGRAM_ID,
    ).address;
    expect(receiptPda.toBase58()).toBe(mcpReceiptPda.toBase58());

    const [whitelistEntryPda] = deriveWhitelistEntryPdaBrowser(
      derived.vaultPolicy,
      recipient,
      AEGIS402_PROGRAM_ID,
    );
    const mcpWhitelistPda = deriveWhitelistEntryPda(
      derived.vaultPolicy,
      recipient,
      AEGIS402_PROGRAM_ID,
    ).address;
    expect(whitelistEntryPda.toBase58()).toBe(mcpWhitelistPda.toBase58());

    const dummyProvider = new AnchorProvider(
      new Connection("https://api.devnet.solana.com", "confirmed"),
      {
        publicKey: owner,
        signTransaction: async (tx) => tx,
        signAllTransactions: async (txs) => txs,
      },
      { commitment: "confirmed" },
    );
    const program = new Program(
      AEGIS402_IDL as unknown as anchorPkg.Idl,
      dummyProvider,
    );
    const executeMethod = program.methods.executeX402Payment;
    expect(executeMethod).toBeDefined();

    const anchorNoneIx = await executeMethod!(
      new BN("2000000"),
      Array.from(invoiceHash),
      resourceUri,
    )
      .accountsStrict({
        agentSigner,
        vaultPolicy: derived.vaultPolicy,
        vaultAuthority: derived.vaultAuthority,
        vaultTokenAccount: derived.vaultTokenAccount,
        recipient,
        destinationTokenAccount,
        paymentReceipt: receiptPda,
        tokenProgram: SPL_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        whitelistEntry: null as unknown as PublicKey,
      })
      .instruction();

    const browserNoneIx = buildExecuteX402PaymentInstruction({
      agentSigner,
      vaultPolicy: derived.vaultPolicy,
      vaultAuthority: derived.vaultAuthority,
      vaultTokenAccount: derived.vaultTokenAccount,
      recipient,
      destinationTokenAccount,
      paymentReceipt: receiptPda,
      amount: 2_000_000n,
      invoiceHash,
      resourceUri,
      whitelistEntry: null,
      programId: AEGIS402_PROGRAM_ID,
    });

    expect(browserNoneIx.programId.toBase58()).toBe(
      anchorNoneIx.programId.toBase58(),
    );
    expect(browserNoneIx.data).toEqual(anchorNoneIx.data);
    expect(browserNoneIx.keys).toEqual(anchorNoneIx.keys);
    expect(browserNoneIx.keys[9]?.pubkey.toBase58()).toBe(
      AEGIS402_PROGRAM_ID.toBase58(),
    );

    const anchorSomeIx = await executeMethod!(
      new BN("2000000"),
      Array.from(invoiceHash),
      resourceUri,
    )
      .accountsStrict({
        agentSigner,
        vaultPolicy: derived.vaultPolicy,
        vaultAuthority: derived.vaultAuthority,
        vaultTokenAccount: derived.vaultTokenAccount,
        recipient,
        destinationTokenAccount,
        paymentReceipt: receiptPda,
        tokenProgram: SPL_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        whitelistEntry: whitelistEntryPda,
      })
      .instruction();

    const browserSomeIx = buildExecuteX402PaymentInstruction({
      agentSigner,
      vaultPolicy: derived.vaultPolicy,
      vaultAuthority: derived.vaultAuthority,
      vaultTokenAccount: derived.vaultTokenAccount,
      recipient,
      destinationTokenAccount,
      paymentReceipt: receiptPda,
      amount: 2_000_000n,
      invoiceHash,
      resourceUri,
      whitelistEntry: whitelistEntryPda,
      programId: AEGIS402_PROGRAM_ID,
    });

    expect(browserSomeIx.data).toEqual(anchorSomeIx.data);
    expect(browserSomeIx.keys).toEqual(anchorSomeIx.keys);
    expect(browserSomeIx.keys[9]?.pubkey.toBase58()).toBe(
      whitelistEntryPda.toBase58(),
    );
  });

  it("decodes both compact Anchor PaymentReceipt and full 317-byte SPACE-padded Devnet accounts", async () => {
    const vaultPolicy = Keypair.generate().publicKey;
    const agentSigner = Keypair.generate().publicKey;
    const recipient = Keypair.generate().publicKey;
    const tokenMint = Keypair.generate().publicKey;
    const invoiceHash = Uint8Array.from({ length: 32 }, (_, idx) => (idx * 7) & 0xff);
    const resourceUri = "/api/x402/alpha-feed";

    const compactBuf = await accountsCoder.encode("PaymentReceipt", {
      vault_policy: vaultPolicy,
      agent_signer: agentSigner,
      recipient,
      token_mint: tokenMint,
      amount: new BN("2000000"),
      invoice_hash: Array.from(invoiceHash),
      resource_uri: resourceUri,
      paid_at: new BN("1764000000"),
      bump: 251,
    });

    expect(compactBuf.byteLength).toBe(
      PAYMENT_RECEIPT_MIN_BYTES + Buffer.byteLength(resourceUri, "utf8"),
    );

    const padded317 = new Uint8Array(PAYMENT_RECEIPT_SPACE);
    padded317.set(compactBuf, 0);

    for (const candidate of [new Uint8Array(compactBuf), padded317]) {
      const decoded = decodePaymentReceiptAccount(candidate);
      expect(decoded.vaultPolicy.toBase58()).toBe(vaultPolicy.toBase58());
      expect(decoded.agentSigner.toBase58()).toBe(agentSigner.toBase58());
      expect(decoded.recipient.toBase58()).toBe(recipient.toBase58());
      expect(decoded.tokenMint.toBase58()).toBe(tokenMint.toBase58());
      expect(decoded.amount).toBe(2_000_000n);
      expect(decoded.invoiceHashHex).toBe(bytesToHex(invoiceHash));
      expect(decoded.resourceUri).toBe(resourceUri);
      expect(decoded.paidAt).toBe(1_764_000_000n);
      expect(decoded.bump).toBe(251);
    }
  });

  it("matches @znr402/mcp X-PAYMENT base64 encoding/decoding and SHA-256 invoice normalization byte-for-byte", () => {
    const proof = {
      signature: "5".repeat(88),
      receiptPda: Keypair.generate().publicKey.toBase58(),
      invoiceHash: "ab".repeat(32),
      vaultPolicy: Keypair.generate().publicKey.toBase58(),
      amount: "2000000",
      recipient: Keypair.generate().publicKey.toBase58(),
      mint: Keypair.generate().publicKey.toBase58(),
    };

    const browserEncoded = encodeXPaymentHeaderBrowser(proof);
    const mcpEncoded = encodeXPaymentHeader(proof);
    expect(browserEncoded).toBe(mcpEncoded);
    expect(decodeXPaymentHeaderBrowser(mcpEncoded)).toEqual(proof);
    expect(decodeXPaymentHeader(browserEncoded)).toEqual(proof);

    for (const sample of [
      "ab".repeat(32),
      `0x${"cd".repeat(32)}`,
      "znr402:redteam:drain-98:1",
      "invoice-utf8-Zéner-402-🚀",
    ]) {
      expect(bytesToHex(normalizeInvoiceHash32Browser(sample))).toBe(
        bytesToHex(normalizeInvoiceHash32(sample)),
      );
    }

    const parsedHex = hexToBytes32(`0x${"cd".repeat(32)}`);
    expect(bytesToHex(parsedHex)).toBe("cd".repeat(32));

    expect(() =>
      encodeExecuteX402PaymentData({
        amount: 0n,
        invoiceHash: new Uint8Array(32),
        resourceUri: "/ok",
      }),
    ).toThrow(/greater than zero/i);

    expect(() =>
      encodeExecuteX402PaymentData({
        amount: 100n,
        invoiceHash: new Uint8Array(31),
        resourceUri: "/ok",
      }),
    ).toThrow(/32 bytes/i);

    expect(() =>
      encodeExecuteX402PaymentData({
        amount: 100n,
        invoiceHash: new Uint8Array(32),
        resourceUri: "a".repeat(129),
      }),
    ).toThrow(/128/);

    expect(() => decodePaymentReceiptAccount(new Uint8Array(100))).toThrow(
      /too short/i,
    );
    expect(() =>
      decodePaymentReceiptAccount(new Uint8Array(PAYMENT_RECEIPT_SPACE)),
    ).toThrow(/discriminator/i);
  });
});
