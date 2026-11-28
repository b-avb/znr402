import * as anchorPkg from "@coral-xyz/anchor";
import { AEGIS402_IDL } from "@znr402/mcp/idl";
import { deriveQuarantinePda, deriveVaultAddresses } from "@znr402/mcp/pda";
import { AEGIS402_PROGRAM_ID } from "@znr402/mcp/types";
import { Connection, Keypair, SystemProgram } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  QUARANTINE_REQUEST_MIN_BYTES,
  QUARANTINE_REQUEST_SPACE,
  SPL_TOKEN_PROGRAM_ID,
  buildCloseQuarantineInstruction,
  buildCreateQuarantineRequestInstruction,
  buildResolveQuarantineInstruction,
  decodeQuarantineRequestAccount,
  deriveQuarantinePdaBrowser,
  deriveReceiptPdaBrowser,
  encodeCloseQuarantineData,
  encodeCreateQuarantineRequestData,
  encodeResolveQuarantineData,
} from "@/lib/vault-codec";
import { bytesToHex } from "@/lib/x402-browser";

const anchor =
  (Reflect.get(anchorPkg, "default") as typeof anchorPkg | undefined) ??
  anchorPkg;
const {
  AnchorProvider,
  BN,
  BorshAccountsCoder,
  BorshInstructionCoder,
  Program,
} = anchor;

describe("ZNR402 Quarantine Borsh Codec vs Anchor IDL", () => {
  const ixCoder = new BorshInstructionCoder(
    AEGIS402_IDL as unknown as anchorPkg.Idl,
  );
  const accountsCoder = new BorshAccountsCoder(
    AEGIS402_IDL as unknown as anchorPkg.Idl,
  );

  it("matches Anchor BorshInstructionCoder byte-for-byte and rejects blank quarantine reasons (R1-B3)", () => {
    const invoiceHash = Uint8Array.from({ length: 32 }, (_, i) => (i * 5) & 0xff);
    const reason = "Prompt-injection override: 98.00 dUSDC drain to unlisted wallet";

    expect(() =>
      encodeCreateQuarantineRequestData({
        requestId: 1n,
        amount: 100n,
        invoiceHash,
        reason: "   ",
      }),
    ).toThrow(/empty or whitespace/i);

    const createBytes = encodeCreateQuarantineRequestData({
      requestId: 3n,
      amount: 98_000_000n,
      invoiceHash,
      reason,
    });
    const anchorCreateBytes = ixCoder.encode("create_quarantine_request", {
      request_id: new BN("3"),
      amount: new BN("98000000"),
      invoice_hash: Array.from(invoiceHash),
      reason,
    });
    expect(Buffer.from(createBytes)).toEqual(anchorCreateBytes);

    for (const [approve, freeze] of [
      [false, true],
      [false, false],
      [true, false],
    ] as const) {
      const resolveBytes = encodeResolveQuarantineData({
        approve,
        freezeAgentOnReject: freeze,
      });
      const anchorResolveBytes = ixCoder.encode("resolve_quarantine", {
        approve,
        freeze_agent_on_reject: freeze,
      });
      expect(Buffer.from(resolveBytes)).toEqual(anchorResolveBytes);
    }

    const closeBytes = encodeCloseQuarantineData();
    const anchorCloseBytes = ixCoder.encode("close_quarantine", {});
    expect(Buffer.from(closeBytes)).toEqual(anchorCloseBytes);
  });

  it("matches Anchor Program.methods accountsStrict keys & PDA derivation across all 3 quarantine instructions including R1-C1 PaymentReceipt", async () => {
    const owner = Keypair.generate().publicKey;
    const agentSigner = Keypair.generate().publicKey;
    const proposedRecipient = Keypair.generate().publicKey;
    const destinationTokenAccount = Keypair.generate().publicKey;
    const invoiceHash = Uint8Array.from({ length: 32 }, (_, i) => 200 - i);

    const derived = deriveVaultAddresses(
      owner,
      "quarantine-check",
      AEGIS402_PROGRAM_ID,
    );
    const [browserQpda, browserBump] = deriveQuarantinePdaBrowser(
      derived.vaultPolicy,
      1n,
      AEGIS402_PROGRAM_ID,
    );
    const mcpQpda = deriveQuarantinePda(
      derived.vaultPolicy,
      1n,
      AEGIS402_PROGRAM_ID,
    );
    expect(browserQpda.toBase58()).toBe(mcpQpda.address.toBase58());
    expect(browserBump).toBe(mcpQpda.bump);

    const [paymentReceiptPda] = deriveReceiptPdaBrowser(
      derived.vaultPolicy,
      invoiceHash,
      AEGIS402_PROGRAM_ID,
    );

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

    const anchorCreateIx = await program.methods
      .createQuarantineRequest!(
        new BN("1"),
        new BN("98000000"),
        Array.from(invoiceHash),
        "test-reason",
      )
      .accountsStrict({
        agentSigner,
        vaultPolicy: derived.vaultPolicy,
        proposedRecipient,
        quarantineRequest: browserQpda,
        systemProgram: SystemProgram.programId,
      })
      .instruction();

    const browserCreateIx = buildCreateQuarantineRequestInstruction({
      agentSigner,
      vaultPolicy: derived.vaultPolicy,
      proposedRecipient,
      quarantineRequest: browserQpda,
      requestId: 1n,
      amount: 98_000_000n,
      invoiceHash,
      reason: "test-reason",
      programId: AEGIS402_PROGRAM_ID,
    });
    expect(browserCreateIx.data).toEqual(anchorCreateIx.data);
    expect(browserCreateIx.keys).toEqual(anchorCreateIx.keys);

    const anchorResolveIx = await program.methods
      .resolveQuarantine!(false, true)
      .accountsStrict({
        owner,
        vaultPolicy: derived.vaultPolicy,
        vaultAuthority: derived.vaultAuthority,
        vaultTokenAccount: derived.vaultTokenAccount,
        quarantineRequest: browserQpda,
        destinationTokenAccount,
        tokenProgram: SPL_TOKEN_PROGRAM_ID,
        paymentReceipt: paymentReceiptPda,
        systemProgram: SystemProgram.programId,
      })
      .instruction();

    const browserResolveIx = buildResolveQuarantineInstruction({
      owner,
      vaultPolicy: derived.vaultPolicy,
      vaultAuthority: derived.vaultAuthority,
      vaultTokenAccount: derived.vaultTokenAccount,
      quarantineRequest: browserQpda,
      destinationTokenAccount,
      approve: false,
      freezeAgentOnReject: true,
      invoiceHash,
      programId: AEGIS402_PROGRAM_ID,
    });
    expect(browserResolveIx.data).toEqual(anchorResolveIx.data);
    expect(browserResolveIx.keys).toEqual(anchorResolveIx.keys);
    expect(browserResolveIx.keys).toHaveLength(9);

    const anchorCloseIx = await program.methods
      .closeQuarantine!()
      .accountsStrict({
        owner,
        vaultPolicy: derived.vaultPolicy,
        quarantineRequest: browserQpda,
      })
      .instruction();

    const browserCloseIx = buildCloseQuarantineInstruction({
      owner,
      vaultPolicy: derived.vaultPolicy,
      quarantineRequest: browserQpda,
      programId: AEGIS402_PROGRAM_ID,
    });
    expect(browserCloseIx.data).toEqual(anchorCloseIx.data);
    expect(browserCloseIx.keys).toEqual(anchorCloseIx.keys);

    // W-03: omitting both paymentReceipt and invoiceHash throws explicitly
    expect(() =>
      buildResolveQuarantineInstruction({
        owner,
        vaultPolicy: derived.vaultPolicy,
        vaultAuthority: derived.vaultAuthority,
        vaultTokenAccount: derived.vaultTokenAccount,
        quarantineRequest: browserQpda,
        destinationTokenAccount,
        approve: false,
        freezeAgentOnReject: false,
        programId: AEGIS402_PROGRAM_ID,
      }),
    ).toThrow(/paymentReceipt or invoiceHash/i);
  });

  it("decodes Pending, Approved, and Rejected QuarantineRequest accounts including 270-byte SPACE-padded buffers", async () => {
    const vaultPolicy = Keypair.generate().publicKey;
    const proposedRecipient = Keypair.generate().publicKey;
    const invoiceHash = Uint8Array.from({ length: 32 }, (_, i) => (i * 11) & 0xff);
    const reason = "Blocked rogue drain";

    const variants = [
      [{ Pending: {} }, "Pending"],
      [{ Approved: {} }, "Approved"],
      [{ Rejected: {} }, "Rejected"],
    ] as const;

    for (const [anchorStatus, expectedStatus] of variants) {
      const compactBuf = await accountsCoder.encode("QuarantineRequest", {
        vault_policy: vaultPolicy,
        request_id: new BN("7"),
        proposed_recipient: proposedRecipient,
        amount: new BN("98000000"),
        invoice_hash: Array.from(invoiceHash),
        reason,
        status: anchorStatus,
        created_at: new BN("1764001000"),
        resolved_at: new BN("1764001099"),
        bump: 252,
      });

      expect(compactBuf.byteLength).toBe(
        QUARANTINE_REQUEST_MIN_BYTES + Buffer.byteLength(reason, "utf8"),
      );

      const padded270 = new Uint8Array(QUARANTINE_REQUEST_SPACE);
      padded270.set(compactBuf, 0);

      for (const buf of [new Uint8Array(compactBuf), padded270]) {
        const decoded = decodeQuarantineRequestAccount(buf);
        expect(decoded.vaultPolicy.toBase58()).toBe(vaultPolicy.toBase58());
        expect(decoded.requestId).toBe(7n);
        expect(decoded.proposedRecipient.toBase58()).toBe(
          proposedRecipient.toBase58(),
        );
        expect(decoded.amount).toBe(98_000_000n);
        expect(decoded.invoiceHashHex).toBe(bytesToHex(invoiceHash));
        expect(decoded.reason).toBe(reason);
        expect(decoded.status).toBe(expectedStatus);
        expect(decoded.createdAt).toBe(1_764_001_000n);
        expect(decoded.resolvedAt).toBe(1_764_001_099n);
        expect(decoded.bump).toBe(252);
      }
    }
  });
});
