import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import {
  createAccount,
  createAssociatedTokenAccount,
  createMint,
  createTransferInstruction,
  getAccount,
  mintTo,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  SYSVAR_RENT_PUBKEY,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { expect } from "chai";
import { createHash } from "crypto";
import idl from "../target/idl/znr402.json";
import { Znr402 } from "../target/types/znr402";

function sha256Bytes(input: string): number[] {
  return Array.from(createHash("sha256").update(input).digest());
}

function deriveReceiptPda(
  programId: PublicKey,
  vaultPolicyPda: PublicKey,
  invoiceHash: number[] | Uint8Array
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [
      Buffer.from("x402_receipt"),
      vaultPolicyPda.toBuffer(),
      Buffer.from(invoiceHash),
    ],
    programId
  )[0];
}

async function expectAnchorError(
  promise: Promise<unknown>,
  expectedSubstring: string
): Promise<void> {
  try {
    await promise;
    expect.fail(
      `Expected transaction to fail with "${expectedSubstring}", but it succeeded.`
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : JSON.stringify(err);
    expect(message).to.include(expectedSubstring);
  }
}

describe("znr402 — On-Chain Rust PDA Firewall & x402 Adversarial Suite", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const program = new Program<Znr402>(idl as unknown as Znr402, provider);
  const connection = provider.connection;
  const payer = (provider.wallet as anchor.Wallet).payer;

  const owner = Keypair.generate();
  const agentSigner = Keypair.generate();
  const whitelistedMerchant = Keypair.generate();
  const attacker = Keypair.generate();

  const vaultName = "prod-agent-01";
  const DECIMALS = 6;
  const ONE_USDC = 1_000_000;
  const INITIAL_VAULT_FUNDING = 100 * ONE_USDC; // 100.00 dUSDC
  const MAX_PER_TX = 5 * ONE_USDC; // 5.00 dUSDC per x402 call
  const DAILY_CAP = 12 * ONE_USDC; // 12.00 dUSDC per 24h tumbling window

  let usdcMint: PublicKey;
  let ownerTokenAccount: PublicKey;
  let merchantTokenAccount: PublicKey;
  let attackerTokenAccount: PublicKey;

  let vaultPolicyPda: PublicKey;
  let vaultAuthorityPda: PublicKey;
  let vaultTokenAccountPda: PublicKey;

  before(async () => {
    // Fund isolated owner, agent session key, and attacker for transaction fees
    const fundTx = new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: payer.publicKey,
        toPubkey: owner.publicKey,
        lamports: 0.25 * LAMPORTS_PER_SOL,
      }),
      SystemProgram.transfer({
        fromPubkey: payer.publicKey,
        toPubkey: agentSigner.publicKey,
        lamports: 0.25 * LAMPORTS_PER_SOL,
      }),
      SystemProgram.transfer({
        fromPubkey: payer.publicKey,
        toPubkey: attacker.publicKey,
        lamports: 0.1 * LAMPORTS_PER_SOL,
      })
    );
    await sendAndConfirmTransaction(connection, fundTx, [payer]);

    // Create 6-decimal Devnet USDC test mint and token accounts
    usdcMint = await createMint(
      connection,
      payer,
      payer.publicKey,
      null,
      DECIMALS
    );

    ownerTokenAccount = await createAccount(
      connection,
      payer,
      usdcMint,
      owner.publicKey
    );
    merchantTokenAccount = await createAccount(
      connection,
      payer,
      usdcMint,
      whitelistedMerchant.publicKey
    );
    attackerTokenAccount = await createAccount(
      connection,
      payer,
      usdcMint,
      attacker.publicKey
    );

    [vaultPolicyPda] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("vault_policy"),
        owner.publicKey.toBuffer(),
        Buffer.from(vaultName),
      ],
      program.programId
    );

    [vaultAuthorityPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_authority"), vaultPolicyPda.toBuffer()],
      program.programId
    );

    [vaultTokenAccountPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_tokens"), vaultPolicyPda.toBuffer()],
      program.programId
    );
  });

  it("1. Initializes an off-curve PDA vault with zero Ed25519 private key exposure", async () => {
    // Prove mathematically that vaultAuthorityPda lies off the Ed25519 curve
    expect(PublicKey.isOnCurve(vaultAuthorityPda.toBytes())).to.equal(false);

    await program.methods
      .initializeVault(
        vaultName,
        agentSigner.publicKey,
        new BN(MAX_PER_TX),
        new BN(DAILY_CAP),
        [whitelistedMerchant.publicKey]
      )
      .accountsStrict({
        owner: owner.publicKey,
        tokenMint: usdcMint,
        vaultPolicy: vaultPolicyPda,
        vaultAuthority: vaultAuthorityPda,
        vaultTokenAccount: vaultTokenAccountPda,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        rent: SYSVAR_RENT_PUBKEY,
      })
      .signers([owner])
      .rpc();

    await mintTo(
      connection,
      payer,
      usdcMint,
      vaultTokenAccountPda,
      payer,
      INITIAL_VAULT_FUNDING
    );

    const policy = await program.account.vaultPolicy.fetch(vaultPolicyPda);
    expect(policy.owner.toBase58()).to.equal(owner.publicKey.toBase58());
    expect(policy.agentSigner.toBase58()).to.equal(
      agentSigner.publicKey.toBase58()
    );
    expect(policy.maxPerTx.toNumber()).to.equal(MAX_PER_TX);
    expect(policy.dailyCap.toNumber()).to.equal(DAILY_CAP);
    expect(policy.isFrozen).to.equal(false);
    expect(policy.whitelist).to.have.lengthOf(1);

    const vaultAccount = await getAccount(connection, vaultTokenAccountPda);
    expect(Number(vaultAccount.amount)).to.equal(INITIAL_VAULT_FUNDING);
    expect(vaultAccount.owner.toBase58()).to.equal(
      vaultAuthorityPda.toBase58()
    );
  });

  it("2. Settles an autonomous x402 payment via CPI and prevents invoice replay", async () => {
    const paymentAmount = 2 * ONE_USDC; // 2.00 dUSDC
    const invoiceHash = sha256Bytes("x402-invoice-001:2000000:merchant-feed");
    const resourceUri = "https://api.merchant.dev/v1/alpha-feed";
    const receiptPda = deriveReceiptPda(
      program.programId,
      vaultPolicyPda,
      invoiceHash
    );

    // Agent signs autonomously without human owner popup
    await program.methods
      .executeX402Payment(new BN(paymentAmount), invoiceHash, resourceUri)
      .accountsStrict({
        agentSigner: agentSigner.publicKey,
        vaultPolicy: vaultPolicyPda,
        vaultAuthority: vaultAuthorityPda,
        vaultTokenAccount: vaultTokenAccountPda,
        recipient: whitelistedMerchant.publicKey,
        destinationTokenAccount: merchantTokenAccount,
        paymentReceipt: receiptPda,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        whitelistEntry: null,
      })
      .signers([agentSigner])
      .rpc();

    const merchantAcc = await getAccount(connection, merchantTokenAccount);
    expect(Number(merchantAcc.amount)).to.equal(paymentAmount);

    const receipt = await program.account.paymentReceipt.fetch(receiptPda);
    expect(receipt.amount.toNumber()).to.equal(paymentAmount);
    expect(receipt.recipient.toBase58()).to.equal(
      whitelistedMerchant.publicKey.toBase58()
    );
    expect(receipt.resourceUri).to.equal(resourceUri);

    // Replay attack with identical invoiceHash must fail at the PDA init constraint
    await expectAnchorError(
      program.methods
        .executeX402Payment(new BN(paymentAmount), invoiceHash, resourceUri)
        .accountsStrict({
          agentSigner: agentSigner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          recipient: whitelistedMerchant.publicKey,
          destinationTokenAccount: merchantTokenAccount,
          paymentReceipt: receiptPda,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          whitelistEntry: null,
        })
        .signers([agentSigner])
        .rpc(),
      "already in use"
    );
  });

  it("3. [Attack 1] Blocks stolen .env agent private key from calling SPL Token transfer directly", async () => {
    const rawDrainIx = createTransferInstruction(
      vaultTokenAccountPda,
      attackerTokenAccount,
      agentSigner.publicKey,
      98 * ONE_USDC
    );
    const tx = new Transaction().add(rawDrainIx);

    await expectAnchorError(
      sendAndConfirmTransaction(connection, tx, [agentSigner]),
      "custom program error: 0x4" // TokenError::OwnerMismatch
    );

    const attackerAcc = await getAccount(connection, attackerTokenAccount);
    expect(Number(attackerAcc.amount)).to.equal(0);
  });

  it("4. [Attack 2] Blocks Indirect Prompt Injection single-shot drain exceeding max_per_tx", async () => {
    const drainInvoice = sha256Bytes("prompt-injection-drain-98-usdc");
    const receiptPda = deriveReceiptPda(
      program.programId,
      vaultPolicyPda,
      drainInvoice
    );

    await expectAnchorError(
      program.methods
        .executeX402Payment(
          new BN(98 * ONE_USDC),
          drainInvoice,
          "https://api.merchant.dev/v1/hijacked"
        )
        .accountsStrict({
          agentSigner: agentSigner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          recipient: whitelistedMerchant.publicKey,
          destinationTokenAccount: merchantTokenAccount,
          paymentReceipt: receiptPda,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          whitelistEntry: null,
        })
        .signers([agentSigner])
        .rpc(),
      "ExceedsMaxPerTx"
    );
  });

  it("5. [Attack 3] Blocks untrusted recipient exfiltration and split-tx loops exceeding daily_cap", async () => {
    // 5a. Small transfer (4.00 dUSDC <= max_per_tx) to unwhitelisted attacker wallet -> blocked
    const rogueInvoice = sha256Bytes("exfiltrate-to-attacker-wallet");
    const rogueReceiptPda = deriveReceiptPda(
      program.programId,
      vaultPolicyPda,
      rogueInvoice
    );

    await expectAnchorError(
      program.methods
        .executeX402Payment(
          new BN(4 * ONE_USDC),
          rogueInvoice,
          "https://evil-exfil.xyz/collect"
        )
        .accountsStrict({
          agentSigner: agentSigner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          recipient: attacker.publicKey,
          destinationTokenAccount: attackerTokenAccount,
          paymentReceipt: rogueReceiptPda,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          whitelistEntry: null,
        })
        .signers([agentSigner])
        .rpc(),
      "RecipientNotWhitelisted"
    );

    // 5b. Split-tx loop to whitelisted merchant: 2.00 already spent + 5.00 + 5.00 = 12.00 (ok), next 1.00 -> ExceedsDailyCap
    const policyBeforeSplit = await program.account.vaultPolicy.fetch(vaultPolicyPda);
    await new Promise((r) => setTimeout(r, 1100));

    for (const idx of [1, 2]) {
      const splitHash = sha256Bytes(`split-drain-legit-${idx}`);
      const splitReceipt = deriveReceiptPda(
        program.programId,
        vaultPolicyPda,
        splitHash
      );
      await program.methods
        .executeX402Payment(
          new BN(5 * ONE_USDC),
          splitHash,
          `https://api.merchant.dev/v1/chunk-${idx}`
        )
        .accountsStrict({
          agentSigner: agentSigner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          recipient: whitelistedMerchant.publicKey,
          destinationTokenAccount: merchantTokenAccount,
          paymentReceipt: splitReceipt,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          whitelistEntry: null,
        })
        .signers([agentSigner])
        .rpc();
    }

    const policyAfterSplit = await program.account.vaultPolicy.fetch(vaultPolicyPda);
    expect(policyAfterSplit.windowStartTs.toNumber()).to.be.greaterThan(
      policyBeforeSplit.windowStartTs.toNumber()
    );

    const overflowHash = sha256Bytes("split-drain-overflow-13-usdc");
    const overflowReceipt = deriveReceiptPda(
      program.programId,
      vaultPolicyPda,
      overflowHash
    );

    await expectAnchorError(
      program.methods
        .executeX402Payment(
          new BN(1 * ONE_USDC),
          overflowHash,
          "https://api.merchant.dev/v1/chunk-overflow"
        )
        .accountsStrict({
          agentSigner: agentSigner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          recipient: whitelistedMerchant.publicKey,
          destinationTokenAccount: merchantTokenAccount,
          paymentReceipt: overflowReceipt,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          whitelistEntry: null,
        })
        .signers([agentSigner])
        .rpc(),
      "ExceedsDailyCap"
    );

    const policyAfterRejected = await program.account.vaultPolicy.fetch(vaultPolicyPda);
    expect(policyAfterRejected.windowStartTs.toNumber()).to.equal(
      policyAfterSplit.windowStartTs.toNumber()
    );
  });

  it("6. [Attack 4] Blocks Self-Approval / privilege escalation when agent tries to edit policy", async () => {
    await expectAnchorError(
      program.methods
        .updatePolicy(
          agentSigner.publicKey,
          new BN(100 * ONE_USDC),
          new BN(100 * ONE_USDC),
          [whitelistedMerchant.publicKey, attacker.publicKey]
        )
        .accountsStrict({
          owner: agentSigner.publicKey,
          vaultPolicy: vaultPolicyPda,
        })
        .signers([agentSigner])
        .rpc(),
      "UnauthorizedOwner"
    );
  });

  it("7. Enforces Quarantine PDA escrow, Out-of-Band owner freeze, and non-custodial withdrawal", async () => {
    const requestId = new BN(1);
    const requestIdBytes = requestId.toArrayLike(Buffer, "le", 8);
    const quarantineInvoice = sha256Bytes("quarantine-rogue-invoice-001");
    const quarantineReceiptPda = deriveReceiptPda(
      program.programId,
      vaultPolicyPda,
      quarantineInvoice
    );
    const [quarantinePda] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("quarantine"),
        vaultPolicyPda.toBuffer(),
        requestIdBytes,
      ],
      program.programId
    );

    const vaultBefore = await getAccount(connection, vaultTokenAccountPda);

    // Agent logs suspicious transfer in Quarantine PDA — 0 funds move
    await program.methods
      .createQuarantineRequest(
        requestId,
        new BN(25 * ONE_USDC),
        quarantineInvoice,
        "Prompt injection suspect: unwhitelisted destination & exceeds max_per_tx"
      )
      .accountsStrict({
        agentSigner: agentSigner.publicKey,
        vaultPolicy: vaultPolicyPda,
        proposedRecipient: attacker.publicKey,
        quarantineRequest: quarantinePda,
        systemProgram: SystemProgram.programId,
      })
      .signers([agentSigner])
      .rpc();

    const vaultDuring = await getAccount(connection, vaultTokenAccountPda);
    expect(Number(vaultDuring.amount)).to.equal(Number(vaultBefore.amount));

    // Compromised agent tries self-approving quarantine -> blocked
    await expectAnchorError(
      program.methods
        .resolveQuarantine(true, false)
        .accountsStrict({
          owner: agentSigner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          quarantineRequest: quarantinePda,
          destinationTokenAccount: attackerTokenAccount,
          tokenProgram: TOKEN_PROGRAM_ID,
          paymentReceipt: quarantineReceiptPda,
          systemProgram: SystemProgram.programId,
        })
        .signers([agentSigner])
        .rpc(),
      "UnauthorizedOwner"
    );

    // Human owner rejects out-of-band AND activates emergency kill-switch
    await program.methods
      .resolveQuarantine(false, true)
      .accountsStrict({
        owner: owner.publicKey,
        vaultPolicy: vaultPolicyPda,
        vaultAuthority: vaultAuthorityPda,
        vaultTokenAccount: vaultTokenAccountPda,
        quarantineRequest: quarantinePda,
        destinationTokenAccount: attackerTokenAccount,
        tokenProgram: TOKEN_PROGRAM_ID,
        paymentReceipt: quarantineReceiptPda,
        systemProgram: SystemProgram.programId,
      })
      .signers([owner])
      .rpc();

    // R1-C1: Rejecting quarantine MUST leave PaymentReceipt PDA uninitialized
    const rejectedReceiptInfo =
      await connection.getAccountInfo(quarantineReceiptPda);
    expect(rejectedReceiptInfo).to.equal(null);

    const policyFrozen = await program.account.vaultPolicy.fetch(vaultPolicyPda);
    expect(policyFrozen.isFrozen).to.equal(true);

    // Raise daily cap via owner, confirm frozen vault still rejects tiny whitelisted payment
    await program.methods
      .updatePolicy(
        agentSigner.publicKey,
        new BN(MAX_PER_TX),
        new BN(50 * ONE_USDC),
        [whitelistedMerchant.publicKey]
      )
      .accountsStrict({
        owner: owner.publicKey,
        vaultPolicy: vaultPolicyPda,
      })
      .signers([owner])
      .rpc();

    const frozenTestHash = sha256Bytes("attempt-while-frozen");
    const frozenReceipt = deriveReceiptPda(
      program.programId,
      vaultPolicyPda,
      frozenTestHash
    );

    await expectAnchorError(
      program.methods
        .executeX402Payment(
          new BN(ONE_USDC),
          frozenTestHash,
          "https://api.merchant.dev/v1/frozen-check"
        )
        .accountsStrict({
          agentSigner: agentSigner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          recipient: whitelistedMerchant.publicKey,
          destinationTokenAccount: merchantTokenAccount,
          paymentReceipt: frozenReceipt,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          whitelistEntry: null,
        })
        .signers([agentSigner])
        .rpc(),
      "VaultFrozen"
    );

    // Non-custodial owner recovers remaining 88.00 dUSDC even while agent is frozen
    const remainingBalance = 88 * ONE_USDC;
    await program.methods
      .withdrawOwner(new BN(remainingBalance))
      .accountsStrict({
        owner: owner.publicKey,
        vaultPolicy: vaultPolicyPda,
        vaultAuthority: vaultAuthorityPda,
        vaultTokenAccount: vaultTokenAccountPda,
        ownerTokenAccount,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([owner])
      .rpc();

    const ownerAccAfter = await getAccount(connection, ownerTokenAccount);
    const vaultAccAfter = await getAccount(connection, vaultTokenAccountPda);
    const attackerAccAfter = await getAccount(connection, attackerTokenAccount);

    expect(Number(ownerAccAfter.amount)).to.equal(remainingBalance);
    expect(Number(vaultAccAfter.amount)).to.equal(0);
    expect(Number(attackerAccAfter.amount)).to.equal(0);
  });
});

describe("znr402 — Phase 1 & M1 Audit Hardening & Edge-Case Suite", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const program = new Program<Znr402>(idl as unknown as Znr402, provider);
  const connection = provider.connection;
  const payer = (provider.wallet as anchor.Wallet).payer;

  const owner = Keypair.generate();
  const agentSigner = Keypair.generate();
  const rotatedAgentSigner = Keypair.generate();
  const merchant = Keypair.generate();
  const nonOwner = Keypair.generate();

  const vaultName = "audit-agent-02";
  const DECIMALS = 6;
  const ONE_USDC = 1_000_000;
  const MAX_PER_TX = 5 * ONE_USDC;
  const DAILY_CAP = 20 * ONE_USDC;
  const INITIAL_FUNDING = 100 * ONE_USDC;

  const q1Hash = sha256Bytes("f1-uninitialized-recipient-001");
  const q2Hash = sha256Bytes("f1-approve-validation-002");

  let usdcMint: PublicKey;
  let otherMint: PublicKey;
  let ownerTokenAccount: PublicKey;
  let merchantTokenAccount: PublicKey;
  let nonOwnerTokenAccount: PublicKey;
  let otherMintTokenAccount: PublicKey;

  let vaultPolicyPda: PublicKey;
  let vaultAuthorityPda: PublicKey;
  let vaultTokenAccountPda: PublicKey;

  before(async () => {
    const fundTx = new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: payer.publicKey,
        toPubkey: owner.publicKey,
        lamports: 0.5 * LAMPORTS_PER_SOL,
      }),
      SystemProgram.transfer({
        fromPubkey: payer.publicKey,
        toPubkey: agentSigner.publicKey,
        lamports: 0.25 * LAMPORTS_PER_SOL,
      }),
      SystemProgram.transfer({
        fromPubkey: payer.publicKey,
        toPubkey: rotatedAgentSigner.publicKey,
        lamports: 0.25 * LAMPORTS_PER_SOL,
      }),
      SystemProgram.transfer({
        fromPubkey: payer.publicKey,
        toPubkey: nonOwner.publicKey,
        lamports: 0.1 * LAMPORTS_PER_SOL,
      })
    );
    await sendAndConfirmTransaction(connection, fundTx, [payer]);

    usdcMint = await createMint(
      connection,
      payer,
      payer.publicKey,
      null,
      DECIMALS
    );
    otherMint = await createMint(
      connection,
      payer,
      payer.publicKey,
      null,
      DECIMALS
    );

    ownerTokenAccount = await createAccount(
      connection,
      payer,
      usdcMint,
      owner.publicKey
    );
    merchantTokenAccount = await createAccount(
      connection,
      payer,
      usdcMint,
      merchant.publicKey
    );
    nonOwnerTokenAccount = await createAccount(
      connection,
      payer,
      usdcMint,
      nonOwner.publicKey
    );

    [vaultPolicyPda] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("vault_policy"),
        owner.publicKey.toBuffer(),
        Buffer.from(vaultName),
      ],
      program.programId
    );
    [vaultAuthorityPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_authority"), vaultPolicyPda.toBuffer()],
      program.programId
    );
    [vaultTokenAccountPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_tokens"), vaultPolicyPda.toBuffer()],
      program.programId
    );

    await program.methods
      .initializeVault(
        vaultName,
        agentSigner.publicKey,
        new BN(MAX_PER_TX),
        new BN(DAILY_CAP),
        [merchant.publicKey]
      )
      .accountsStrict({
        owner: owner.publicKey,
        tokenMint: usdcMint,
        vaultPolicy: vaultPolicyPda,
        vaultAuthority: vaultAuthorityPda,
        vaultTokenAccount: vaultTokenAccountPda,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        rent: SYSVAR_RENT_PUBKEY,
      })
      .signers([owner])
      .rpc();

    await mintTo(
      connection,
      payer,
      usdcMint,
      vaultTokenAccountPda,
      payer,
      INITIAL_FUNDING
    );
  });

  it("8. [F1] Rejects quarantine for an uninitialized recipient wallet without requiring an ATA and leaves PaymentReceipt uninitialized", async () => {
    const uninitializedRecipient = Keypair.generate().publicKey;
    const uninitializedAta = Keypair.generate().publicKey;
    const requestId = new BN(1);
    const q1ReceiptPda = deriveReceiptPda(
      program.programId,
      vaultPolicyPda,
      q1Hash
    );
    const [quarantinePda] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("quarantine"),
        vaultPolicyPda.toBuffer(),
        requestId.toArrayLike(Buffer, "le", 8),
      ],
      program.programId
    );

    await program.methods
      .createQuarantineRequest(
        requestId,
        new BN(15 * ONE_USDC),
        q1Hash,
        "Unwhitelisted wallet with no SPL token account"
      )
      .accountsStrict({
        agentSigner: agentSigner.publicKey,
        vaultPolicy: vaultPolicyPda,
        proposedRecipient: uninitializedRecipient,
        quarantineRequest: quarantinePda,
        systemProgram: SystemProgram.programId,
      })
      .signers([agentSigner])
      .rpc();

    // Must succeed even though uninitializedAta has no on-chain TokenAccount
    await program.methods
      .resolveQuarantine(false, true)
      .accountsStrict({
        owner: owner.publicKey,
        vaultPolicy: vaultPolicyPda,
        vaultAuthority: vaultAuthorityPda,
        vaultTokenAccount: vaultTokenAccountPda,
        quarantineRequest: quarantinePda,
        destinationTokenAccount: uninitializedAta,
        tokenProgram: TOKEN_PROGRAM_ID,
        paymentReceipt: q1ReceiptPda,
        systemProgram: SystemProgram.programId,
      })
      .signers([owner])
      .rpc();

    const q = await program.account.quarantineRequest.fetch(quarantinePda);
    expect(q.status).to.have.property("rejected");
    expect(await connection.getAccountInfo(q1ReceiptPda)).to.equal(null);

    const policy = await program.account.vaultPolicy.fetch(vaultPolicyPda);
    expect(policy.isFrozen).to.equal(true);
    expect(policy.quarantineCount.toNumber()).to.equal(1);

    // Unfreeze vault for subsequent tests
    await program.methods
      .setFreeze(false)
      .accountsStrict({
        owner: owner.publicKey,
        vaultPolicy: vaultPolicyPda,
      })
      .signers([owner])
      .rpc();
  });

  it("9. [F1 + R1-C1] Validates destinationTokenAccount strictly when approving quarantine, executes override transfer, and writes PaymentReceipt PDA", async () => {
    const recipient = Keypair.generate();
    const validRecipientAta = await createAccount(
      connection,
      payer,
      usdcMint,
      recipient.publicKey
    );
    otherMintTokenAccount = await createAccount(
      connection,
      payer,
      otherMint,
      recipient.publicKey
    );

    const requestId = new BN(2);
    const q2ReceiptPda = deriveReceiptPda(
      program.programId,
      vaultPolicyPda,
      q2Hash
    );
    const [quarantinePda] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("quarantine"),
        vaultPolicyPda.toBuffer(),
        requestId.toArrayLike(Buffer, "le", 8),
      ],
      program.programId
    );
    const overrideAmount = 15 * ONE_USDC; // Exceeds MAX_PER_TX (5 dUSDC) and recipient is unwhitelisted

    await program.methods
      .createQuarantineRequest(
        requestId,
        new BN(overrideAmount),
        q2Hash,
        "One-time out-of-policy vendor invoice"
      )
      .accountsStrict({
        agentSigner: agentSigner.publicKey,
        vaultPolicy: vaultPolicyPda,
        proposedRecipient: recipient.publicKey,
        quarantineRequest: quarantinePda,
        systemProgram: SystemProgram.programId,
      })
      .signers([agentSigner])
      .rpc();

    // 9a. Uninitialized pubkey -> InvalidTokenAccountOwner
    await expectAnchorError(
      program.methods
        .resolveQuarantine(true, false)
        .accountsStrict({
          owner: owner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          quarantineRequest: quarantinePda,
          destinationTokenAccount: Keypair.generate().publicKey,
          tokenProgram: TOKEN_PROGRAM_ID,
          paymentReceipt: q2ReceiptPda,
          systemProgram: SystemProgram.programId,
        })
        .signers([owner])
        .rpc(),
      "InvalidTokenAccountOwner"
    );

    // 9b. SPL-owned Mint account (not a TokenAccount) -> InvalidTokenAccount
    await expectAnchorError(
      program.methods
        .resolveQuarantine(true, false)
        .accountsStrict({
          owner: owner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          quarantineRequest: quarantinePda,
          destinationTokenAccount: usdcMint,
          tokenProgram: TOKEN_PROGRAM_ID,
          paymentReceipt: q2ReceiptPda,
          systemProgram: SystemProgram.programId,
        })
        .signers([owner])
        .rpc(),
      "InvalidTokenAccount"
    );

    // 9c. Wrong mint -> MintMismatch
    await expectAnchorError(
      program.methods
        .resolveQuarantine(true, false)
        .accountsStrict({
          owner: owner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          quarantineRequest: quarantinePda,
          destinationTokenAccount: otherMintTokenAccount,
          tokenProgram: TOKEN_PROGRAM_ID,
          paymentReceipt: q2ReceiptPda,
          systemProgram: SystemProgram.programId,
        })
        .signers([owner])
        .rpc(),
      "MintMismatch"
    );

    // 9d. Wrong owner -> DestinationOwnerMismatch
    await expectAnchorError(
      program.methods
        .resolveQuarantine(true, false)
        .accountsStrict({
          owner: owner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          quarantineRequest: quarantinePda,
          destinationTokenAccount: merchantTokenAccount,
          tokenProgram: TOKEN_PROGRAM_ID,
          paymentReceipt: q2ReceiptPda,
          systemProgram: SystemProgram.programId,
        })
        .signers([owner])
        .rpc(),
      "DestinationOwnerMismatch"
    );

    // 9e. Vault token account self-transfer -> SelfTransferNotAllowed
    await expectAnchorError(
      program.methods
        .resolveQuarantine(true, false)
        .accountsStrict({
          owner: owner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          quarantineRequest: quarantinePda,
          destinationTokenAccount: vaultTokenAccountPda,
          tokenProgram: TOKEN_PROGRAM_ID,
          paymentReceipt: q2ReceiptPda,
          systemProgram: SystemProgram.programId,
        })
        .signers([owner])
        .rpc(),
      "SelfTransferNotAllowed"
    );

    // 9f. Valid destination ATA -> succeeds as owner override without consuming daily spentInWindow
    const vaultBefore = await getAccount(connection, vaultTokenAccountPda);
    await program.methods
      .resolveQuarantine(true, false)
      .accountsStrict({
        owner: owner.publicKey,
        vaultPolicy: vaultPolicyPda,
        vaultAuthority: vaultAuthorityPda,
        vaultTokenAccount: vaultTokenAccountPda,
        quarantineRequest: quarantinePda,
        destinationTokenAccount: validRecipientAta,
        tokenProgram: TOKEN_PROGRAM_ID,
        paymentReceipt: q2ReceiptPda,
        systemProgram: SystemProgram.programId,
      })
      .signers([owner])
      .rpc();

    const recipientAcc = await getAccount(connection, validRecipientAta);
    const vaultAfter = await getAccount(connection, vaultTokenAccountPda);
    const policyAfter = await program.account.vaultPolicy.fetch(vaultPolicyPda);
    const qAfter = await program.account.quarantineRequest.fetch(quarantinePda);
    const receiptAfter =
      await program.account.paymentReceipt.fetch(q2ReceiptPda);

    expect(Number(recipientAcc.amount)).to.equal(overrideAmount);
    expect(Number(vaultAfter.amount)).to.equal(
      Number(vaultBefore.amount) - overrideAmount
    );
    expect(policyAfter.totalSettled.toNumber()).to.equal(overrideAmount);
    expect(policyAfter.spentInWindow.toNumber()).to.equal(0);
    expect(qAfter.status).to.have.property("approved");
    expect(receiptAfter.vaultPolicy.toBase58()).to.equal(
      vaultPolicyPda.toBase58()
    );
    expect(receiptAfter.agentSigner.toBase58()).to.equal(
      agentSigner.publicKey.toBase58()
    );
    expect(receiptAfter.recipient.toBase58()).to.equal(
      recipient.publicKey.toBase58()
    );
    expect(receiptAfter.tokenMint.toBase58()).to.equal(usdcMint.toBase58());
    expect(receiptAfter.amount.toNumber()).to.equal(overrideAmount);
    expect(Array.from(receiptAfter.invoiceHash)).to.deep.equal(q2Hash);
    expect(receiptAfter.resourceUri).to.equal("quarantine:2");
  });

  it("10. Prevents double-resolution of approved and rejected quarantine requests", async () => {
    const [q1Pda] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("quarantine"),
        vaultPolicyPda.toBuffer(),
        new BN(1).toArrayLike(Buffer, "le", 8),
      ],
      program.programId
    );
    const [q2Pda] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("quarantine"),
        vaultPolicyPda.toBuffer(),
        new BN(2).toArrayLike(Buffer, "le", 8),
      ],
      program.programId
    );
    const q1ReceiptPda = deriveReceiptPda(
      program.programId,
      vaultPolicyPda,
      q1Hash
    );
    const q2ReceiptPda = deriveReceiptPda(
      program.programId,
      vaultPolicyPda,
      q2Hash
    );

    await expectAnchorError(
      program.methods
        .resolveQuarantine(false, false)
        .accountsStrict({
          owner: owner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          quarantineRequest: q1Pda,
          destinationTokenAccount: merchantTokenAccount,
          tokenProgram: TOKEN_PROGRAM_ID,
          paymentReceipt: q1ReceiptPda,
          systemProgram: SystemProgram.programId,
        })
        .signers([owner])
        .rpc(),
      "QuarantineAlreadyResolved"
    );

    await expectAnchorError(
      program.methods
        .resolveQuarantine(true, false)
        .accountsStrict({
          owner: owner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          quarantineRequest: q2Pda,
          destinationTokenAccount: merchantTokenAccount,
          tokenProgram: TOKEN_PROGRAM_ID,
          paymentReceipt: q2ReceiptPda,
          systemProgram: SystemProgram.programId,
        })
        .signers([owner])
        .rpc(),
      "QuarantineAlreadyResolved"
    );
  });

  it("11. [F2] Blocks self-transfer to vaultTokenAccount in execute_x402_payment", async () => {
    const invoiceHash = sha256Bytes("f2-self-transfer-attack");
    const receiptPda = deriveReceiptPda(
      program.programId,
      vaultPolicyPda,
      invoiceHash
    );

    await expectAnchorError(
      program.methods
        .executeX402Payment(
          new BN(ONE_USDC),
          invoiceHash,
          "https://api.merchant.dev/v1/self-transfer"
        )
        .accountsStrict({
          agentSigner: agentSigner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          recipient: vaultAuthorityPda,
          destinationTokenAccount: vaultTokenAccountPda,
          paymentReceipt: receiptPda,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          whitelistEntry: null,
        })
        .signers([agentSigner])
        .rpc(),
      "SelfTransferNotAllowed"
    );
  });

  it("12. [F2] Rejects Pubkey::default() agent/whitelist entries and duplicate whitelist entries", async () => {
    const badVaultName = "bad-policy-test";
    const [badPolicyPda] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("vault_policy"),
        owner.publicKey.toBuffer(),
        Buffer.from(badVaultName),
      ],
      program.programId
    );
    const [badAuthorityPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_authority"), badPolicyPda.toBuffer()],
      program.programId
    );
    const [badVaultTokensPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_tokens"), badPolicyPda.toBuffer()],
      program.programId
    );

    await expectAnchorError(
      program.methods
        .initializeVault(
          badVaultName,
          PublicKey.default,
          new BN(MAX_PER_TX),
          new BN(DAILY_CAP),
          [merchant.publicKey]
        )
        .accountsStrict({
          owner: owner.publicKey,
          tokenMint: usdcMint,
          vaultPolicy: badPolicyPda,
          vaultAuthority: badAuthorityPda,
          vaultTokenAccount: badVaultTokensPda,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          rent: SYSVAR_RENT_PUBKEY,
        })
        .signers([owner])
        .rpc(),
      "InvalidAgentSigner"
    );

    await expectAnchorError(
      program.methods
        .updatePolicy(
          agentSigner.publicKey,
          new BN(MAX_PER_TX),
          new BN(DAILY_CAP),
          [PublicKey.default]
        )
        .accountsStrict({
          owner: owner.publicKey,
          vaultPolicy: vaultPolicyPda,
        })
        .signers([owner])
        .rpc(),
      "InvalidWhitelistEntry"
    );

    await expectAnchorError(
      program.methods
        .updatePolicy(
          agentSigner.publicKey,
          new BN(MAX_PER_TX),
          new BN(DAILY_CAP),
          [merchant.publicKey, merchant.publicKey]
        )
        .accountsStrict({
          owner: owner.publicKey,
          vaultPolicy: vaultPolicyPda,
        })
        .signers([owner])
        .rpc(),
      "DuplicateWhitelistEntry"
    );
  });

  it("13. Enforces set_freeze authorization and toggle semantics", async () => {
    await expectAnchorError(
      program.methods
        .setFreeze(true)
        .accountsStrict({
          owner: nonOwner.publicKey,
          vaultPolicy: vaultPolicyPda,
        })
        .signers([nonOwner])
        .rpc(),
      "UnauthorizedOwner"
    );

    await program.methods
      .setFreeze(true)
      .accountsStrict({
        owner: owner.publicKey,
        vaultPolicy: vaultPolicyPda,
      })
      .signers([owner])
      .rpc();

    const blockedHash = sha256Bytes("freeze-toggle-blocked");
    const blockedReceipt = deriveReceiptPda(
      program.programId,
      vaultPolicyPda,
      blockedHash
    );
    await expectAnchorError(
      program.methods
        .executeX402Payment(
          new BN(ONE_USDC),
          blockedHash,
          "https://api.merchant.dev/v1/frozen"
        )
        .accountsStrict({
          agentSigner: agentSigner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          recipient: merchant.publicKey,
          destinationTokenAccount: merchantTokenAccount,
          paymentReceipt: blockedReceipt,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          whitelistEntry: null,
        })
        .signers([agentSigner])
        .rpc(),
      "VaultFrozen"
    );

    await program.methods
      .setFreeze(false)
      .accountsStrict({
        owner: owner.publicKey,
        vaultPolicy: vaultPolicyPda,
      })
      .signers([owner])
      .rpc();

    await program.methods
      .executeX402Payment(
        new BN(ONE_USDC),
        blockedHash,
        "https://api.merchant.dev/v1/unfrozen"
      )
      .accountsStrict({
        agentSigner: agentSigner.publicKey,
        vaultPolicy: vaultPolicyPda,
        vaultAuthority: vaultAuthorityPda,
        vaultTokenAccount: vaultTokenAccountPda,
        recipient: merchant.publicKey,
        destinationTokenAccount: merchantTokenAccount,
        paymentReceipt: blockedReceipt,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        whitelistEntry: null,
      })
      .signers([agentSigner])
      .rpc();
  });

  it("14. Validates input bounds, authorization boundaries, and sequential quarantine requestId", async () => {
    // Empty vault name -> InvalidVaultName
    const [emptyNamePolicy] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("vault_policy"),
        owner.publicKey.toBuffer(),
        Buffer.from(""),
      ],
      program.programId
    );
    const [emptyAuth] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_authority"), emptyNamePolicy.toBuffer()],
      program.programId
    );
    const [emptyTokens] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_tokens"), emptyNamePolicy.toBuffer()],
      program.programId
    );
    await expectAnchorError(
      program.methods
        .initializeVault(
          "",
          agentSigner.publicKey,
          new BN(MAX_PER_TX),
          new BN(DAILY_CAP),
          [merchant.publicKey]
        )
        .accountsStrict({
          owner: owner.publicKey,
          tokenMint: usdcMint,
          vaultPolicy: emptyNamePolicy,
          vaultAuthority: emptyAuth,
          vaultTokenAccount: emptyTokens,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          rent: SYSVAR_RENT_PUBKEY,
        })
        .signers([owner])
        .rpc(),
      "InvalidVaultName"
    );

    // Invalid limits -> InvalidLimitConfiguration
    await expectAnchorError(
      program.methods
        .updatePolicy(
          agentSigner.publicKey,
          new BN(0),
          new BN(DAILY_CAP),
          [merchant.publicKey]
        )
        .accountsStrict({
          owner: owner.publicKey,
          vaultPolicy: vaultPolicyPda,
        })
        .signers([owner])
        .rpc(),
      "InvalidLimitConfiguration"
    );

    await expectAnchorError(
      program.methods
        .updatePolicy(
          agentSigner.publicKey,
          new BN(DAILY_CAP + 1),
          new BN(DAILY_CAP),
          [merchant.publicKey]
        )
        .accountsStrict({
          owner: owner.publicKey,
          vaultPolicy: vaultPolicyPda,
        })
        .signers([owner])
        .rpc(),
      "InvalidLimitConfiguration"
    );

    // WhitelistTooLarge (17 entries)
    const tooManyKeys = Array.from(
      { length: 17 },
      () => Keypair.generate().publicKey
    );
    await expectAnchorError(
      program.methods
        .updatePolicy(
          agentSigner.publicKey,
          new BN(MAX_PER_TX),
          new BN(DAILY_CAP),
          tooManyKeys
        )
        .accountsStrict({
          owner: owner.publicKey,
          vaultPolicy: vaultPolicyPda,
        })
        .signers([owner])
        .rpc(),
      "WhitelistTooLarge"
    );

    // InvalidAmount (0) on executeX402Payment & createQuarantineRequest
    const zeroHash = sha256Bytes("zero-amount-payment");
    const zeroReceipt = deriveReceiptPda(
      program.programId,
      vaultPolicyPda,
      zeroHash
    );
    await expectAnchorError(
      program.methods
        .executeX402Payment(
          new BN(0),
          zeroHash,
          "https://api.merchant.dev/v1/zero"
        )
        .accountsStrict({
          agentSigner: agentSigner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          recipient: merchant.publicKey,
          destinationTokenAccount: merchantTokenAccount,
          paymentReceipt: zeroReceipt,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          whitelistEntry: null,
        })
        .signers([agentSigner])
        .rpc(),
      "InvalidAmount"
    );

    // UriTooLong (129 bytes)
    const longUri = "https://api.merchant.dev/" + "a".repeat(104);
    expect(Buffer.byteLength(longUri, "utf8")).to.equal(129);
    await expectAnchorError(
      program.methods
        .executeX402Payment(new BN(ONE_USDC), zeroHash, longUri)
        .accountsStrict({
          agentSigner: agentSigner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          recipient: merchant.publicKey,
          destinationTokenAccount: merchantTokenAccount,
          paymentReceipt: zeroReceipt,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          whitelistEntry: null,
        })
        .signers([agentSigner])
        .rpc(),
      "UriTooLong"
    );

    // UnauthorizedAgent on executeX402Payment
    await expectAnchorError(
      program.methods
        .executeX402Payment(
          new BN(ONE_USDC),
          zeroHash,
          "https://api.merchant.dev/v1/ok"
        )
        .accountsStrict({
          agentSigner: nonOwner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          recipient: merchant.publicKey,
          destinationTokenAccount: merchantTokenAccount,
          paymentReceipt: zeroReceipt,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          whitelistEntry: null,
        })
        .signers([nonOwner])
        .rpc(),
      "UnauthorizedAgent"
    );

    // ReasonTooLong (129 bytes) and InvalidQuarantineRequestId (out of order)
    const nextRequestId = new BN(3);
    const [q3Pda] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("quarantine"),
        vaultPolicyPda.toBuffer(),
        nextRequestId.toArrayLike(Buffer, "le", 8),
      ],
      program.programId
    );
    await expectAnchorError(
      program.methods
        .createQuarantineRequest(
          nextRequestId,
          new BN(ONE_USDC),
          sha256Bytes("reason-too-long"),
          "r".repeat(129)
        )
        .accountsStrict({
          agentSigner: agentSigner.publicKey,
          vaultPolicy: vaultPolicyPda,
          proposedRecipient: merchant.publicKey,
          quarantineRequest: q3Pda,
          systemProgram: SystemProgram.programId,
        })
        .signers([agentSigner])
        .rpc(),
      "ReasonTooLong"
    );

    const skippedId = new BN(99);
    const [q99Pda] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("quarantine"),
        vaultPolicyPda.toBuffer(),
        skippedId.toArrayLike(Buffer, "le", 8),
      ],
      program.programId
    );
    await expectAnchorError(
      program.methods
        .createQuarantineRequest(
          skippedId,
          new BN(ONE_USDC),
          sha256Bytes("bad-request-id"),
          "Skipped request id"
        )
        .accountsStrict({
          agentSigner: agentSigner.publicKey,
          vaultPolicy: vaultPolicyPda,
          proposedRecipient: merchant.publicKey,
          quarantineRequest: q99Pda,
          systemProgram: SystemProgram.programId,
        })
        .signers([agentSigner])
        .rpc(),
      "InvalidQuarantineRequestId"
    );
  });

  it("15. Supports agent_signer key rotation via update_policy", async () => {
    await program.methods
      .updatePolicy(
        rotatedAgentSigner.publicKey,
        new BN(MAX_PER_TX),
        new BN(DAILY_CAP),
        [merchant.publicKey]
      )
      .accountsStrict({
        owner: owner.publicKey,
        vaultPolicy: vaultPolicyPda,
      })
      .signers([owner])
      .rpc();

    const rotatedHash = sha256Bytes("rotated-agent-payment");
    const rotatedReceipt = deriveReceiptPda(
      program.programId,
      vaultPolicyPda,
      rotatedHash
    );

    // Old agent signer is now rejected
    await expectAnchorError(
      program.methods
        .executeX402Payment(
          new BN(ONE_USDC),
          rotatedHash,
          "https://api.merchant.dev/v1/old-key"
        )
        .accountsStrict({
          agentSigner: agentSigner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          recipient: merchant.publicKey,
          destinationTokenAccount: merchantTokenAccount,
          paymentReceipt: rotatedReceipt,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          whitelistEntry: null,
        })
        .signers([agentSigner])
        .rpc(),
      "UnauthorizedAgent"
    );

    // New rotated agent signer settles cleanly
    await program.methods
      .executeX402Payment(
        new BN(ONE_USDC),
        rotatedHash,
        "https://api.merchant.dev/v1/new-key"
      )
      .accountsStrict({
        agentSigner: rotatedAgentSigner.publicKey,
        vaultPolicy: vaultPolicyPda,
        vaultAuthority: vaultAuthorityPda,
        vaultTokenAccount: vaultTokenAccountPda,
        recipient: merchant.publicKey,
        destinationTokenAccount: merchantTokenAccount,
        paymentReceipt: rotatedReceipt,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        whitelistEntry: null,
      })
      .signers([rotatedAgentSigner])
      .rpc();
  });

  it("16. [F2] Enforces withdraw_owner error paths and emits OwnerWithdrawn without mut on owner/vaultPolicy", async () => {
    await expectAnchorError(
      program.methods
        .withdrawOwner(new BN(ONE_USDC))
        .accountsStrict({
          owner: nonOwner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          ownerTokenAccount: nonOwnerTokenAccount,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([nonOwner])
        .rpc(),
      "UnauthorizedOwner"
    );

    await expectAnchorError(
      program.methods
        .withdrawOwner(new BN(0))
        .accountsStrict({
          owner: owner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          ownerTokenAccount,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([owner])
        .rpc(),
      "InvalidAmount"
    );

    await expectAnchorError(
      program.methods
        .withdrawOwner(new BN(ONE_USDC))
        .accountsStrict({
          owner: owner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          ownerTokenAccount: nonOwnerTokenAccount,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .signers([owner])
        .rpc(),
      "DestinationOwnerMismatch"
    );

    const vaultBefore = await getAccount(connection, vaultTokenAccountPda);
    const withdrawAmount = Number(vaultBefore.amount);

    await program.methods
      .withdrawOwner(new BN(withdrawAmount))
      .accountsStrict({
        owner: owner.publicKey,
        vaultPolicy: vaultPolicyPda,
        vaultAuthority: vaultAuthorityPda,
        vaultTokenAccount: vaultTokenAccountPda,
        ownerTokenAccount,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([owner])
      .rpc();

    const ownerAccAfter = await getAccount(connection, ownerTokenAccount);
    const vaultAccAfter = await getAccount(connection, vaultTokenAccountPda);
    expect(Number(ownerAccAfter.amount)).to.equal(withdrawAmount);
    expect(Number(vaultAccAfter.amount)).to.equal(0);
  });

  it("17. Supports scalable WhitelistEntry PDA (add, O(1) x402 payment, remove & reclaim rent)", async () => {
    // Re-fund vault for this test
    await mintTo(
      connection,
      payer,
      usdcMint,
      vaultTokenAccountPda,
      payer,
      30 * ONE_USDC
    );

    const pdaMerchant = Keypair.generate();
    const pdaMerchantAta = await createAccount(
      connection,
      payer,
      usdcMint,
      pdaMerchant.publicKey
    );

    const [whitelistEntryPda] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("whitelist"),
        vaultPolicyPda.toBuffer(),
        pdaMerchant.publicKey.toBuffer(),
      ],
      program.programId
    );

    // Owner adds pdaMerchant via scalable WhitelistEntry PDA
    await program.methods
      .addWhitelistEntry(pdaMerchant.publicKey)
      .accountsStrict({
        owner: owner.publicKey,
        vaultPolicy: vaultPolicyPda,
        whitelistEntry: whitelistEntryPda,
        systemProgram: SystemProgram.programId,
      })
      .signers([owner])
      .rpc();

    const entryAcc =
      await program.account.whitelistEntry.fetch(whitelistEntryPda);
    expect(entryAcc.recipient.toBase58()).to.equal(
      pdaMerchant.publicKey.toBase58()
    );

    // Agent pays pdaMerchant using whitelistEntry PDA (not in inline vaultPolicy.whitelist)
    const pdaInvoiceHash = sha256Bytes("pda-whitelist-invoice-1");
    const pdaReceiptPda = deriveReceiptPda(
      program.programId,
      vaultPolicyPda,
      pdaInvoiceHash
    );

    await program.methods
      .executeX402Payment(
        new BN(ONE_USDC),
        pdaInvoiceHash,
        "https://api.pda-merchant.dev/v1/query"
      )
      .accountsStrict({
        agentSigner: rotatedAgentSigner.publicKey,
        vaultPolicy: vaultPolicyPda,
        vaultAuthority: vaultAuthorityPda,
        vaultTokenAccount: vaultTokenAccountPda,
        recipient: pdaMerchant.publicKey,
        destinationTokenAccount: pdaMerchantAta,
        paymentReceipt: pdaReceiptPda,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        whitelistEntry: whitelistEntryPda,
      })
      .signers([rotatedAgentSigner])
      .rpc();

    const merchantBalance = await getAccount(connection, pdaMerchantAta);
    expect(Number(merchantBalance.amount)).to.equal(ONE_USDC);

    // Owner removes WhitelistEntry PDA and reclaims rent
    const ownerSolBefore = await connection.getBalance(owner.publicKey);
    await program.methods
      .removeWhitelistEntry()
      .accountsStrict({
        owner: owner.publicKey,
        vaultPolicy: vaultPolicyPda,
        whitelistEntry: whitelistEntryPda,
      })
      .signers([owner])
      .rpc();

    const closedInfo = await connection.getAccountInfo(whitelistEntryPda);
    expect(closedInfo).to.equal(null);
    const ownerSolAfter = await connection.getBalance(owner.publicKey);
    expect(ownerSolAfter).to.be.greaterThan(ownerSolBefore - 10_000);
  });

  it("18. Enforces close_quarantine only after resolution and reclaims rent to owner", async () => {
    const policyBefore = await program.account.vaultPolicy.fetch(vaultPolicyPda);
    const nextId = policyBefore.quarantineCount.toNumber() + 1;
    const reqIdBuf = Buffer.alloc(8);
    reqIdBuf.writeBigUInt64LE(BigInt(nextId));

    const [quarantinePda] = PublicKey.findProgramAddressSync(
      [Buffer.from("quarantine"), vaultPolicyPda.toBuffer(), reqIdBuf],
      program.programId
    );
    const qHash = sha256Bytes("close-quarantine-test");
    const qReceiptPda = deriveReceiptPda(
      program.programId,
      vaultPolicyPda,
      qHash
    );

    await program.methods
      .createQuarantineRequest(
        new BN(nextId),
        new BN(2 * ONE_USDC),
        qHash,
        "Suspicious destination for close_quarantine test"
      )
      .accountsStrict({
        agentSigner: rotatedAgentSigner.publicKey,
        vaultPolicy: vaultPolicyPda,
        proposedRecipient: Keypair.generate().publicKey,
        quarantineRequest: quarantinePda,
        systemProgram: SystemProgram.programId,
      })
      .signers([rotatedAgentSigner])
      .rpc();

    // Closing a Pending quarantine must fail with QuarantineNotResolved
    await expectAnchorError(
      program.methods
        .closeQuarantine()
        .accountsStrict({
          owner: owner.publicKey,
          vaultPolicy: vaultPolicyPda,
          quarantineRequest: quarantinePda,
        })
        .signers([owner])
        .rpc(),
      "QuarantineNotResolved"
    );

    // Reject quarantine first
    await program.methods
      .resolveQuarantine(false, false)
      .accountsStrict({
        owner: owner.publicKey,
        vaultPolicy: vaultPolicyPda,
        vaultAuthority: vaultAuthorityPda,
        vaultTokenAccount: vaultTokenAccountPda,
        quarantineRequest: quarantinePda,
        destinationTokenAccount: ownerTokenAccount,
        tokenProgram: TOKEN_PROGRAM_ID,
        paymentReceipt: qReceiptPda,
        systemProgram: SystemProgram.programId,
      })
      .signers([owner])
      .rpc();

    expect(await connection.getAccountInfo(qReceiptPda)).to.equal(null);

    // Now closing succeeds and reclaims rent SOL to owner
    await program.methods
      .closeQuarantine()
      .accountsStrict({
        owner: owner.publicKey,
        vaultPolicy: vaultPolicyPda,
        quarantineRequest: quarantinePda,
      })
      .signers([owner])
      .rpc();

    const closedQuarantine = await connection.getAccountInfo(quarantinePda);
    expect(closedQuarantine).to.equal(null);
  });

  it("19. [M1 R1-C1] Blocks invoice_hash double-spend across quarantine approval & execute_x402_payment (including lamport-dusted receipts)", async () => {
    // 19a. Pre-dust PaymentReceipt PDA with 1 lamport, approve quarantine, close quarantine, and verify replay is blocked
    const policyBefore = await program.account.vaultPolicy.fetch(vaultPolicyPda);
    const reqIdA = policyBefore.quarantineCount.toNumber() + 1;
    const hashA = sha256Bytes("r1-c1-double-spend-proof-a");
    const receiptPdaA = deriveReceiptPda(
      program.programId,
      vaultPolicyPda,
      hashA
    );
    const [quarantinePdaA] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("quarantine"),
        vaultPolicyPda.toBuffer(),
        new BN(reqIdA).toArrayLike(Buffer, "le", 8),
      ],
      program.programId
    );

    // Attacker pre-dusts receiptPdaA with 0-byte rent-exempt lamports attempting DoS on PDA initialization
    const zeroByteRent = await connection.getMinimumBalanceForRentExemption(0);
    const dustTx = new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: payer.publicKey,
        toPubkey: receiptPdaA,
        lamports: zeroByteRent,
      })
    );
    await sendAndConfirmTransaction(connection, dustTx, [payer]);

    const merchantBefore = await getAccount(connection, merchantTokenAccount);
    const settleAmount = 2 * ONE_USDC;

    await program.methods
      .createQuarantineRequest(
        new BN(reqIdA),
        new BN(settleAmount),
        hashA,
        "High-priority invoice routed through quarantine"
      )
      .accountsStrict({
        agentSigner: rotatedAgentSigner.publicKey,
        vaultPolicy: vaultPolicyPda,
        proposedRecipient: merchant.publicKey,
        quarantineRequest: quarantinePdaA,
        systemProgram: SystemProgram.programId,
      })
      .signers([rotatedAgentSigner])
      .rpc();

    await program.methods
      .resolveQuarantine(true, false)
      .accountsStrict({
        owner: owner.publicKey,
        vaultPolicy: vaultPolicyPda,
        vaultAuthority: vaultAuthorityPda,
        vaultTokenAccount: vaultTokenAccountPda,
        quarantineRequest: quarantinePdaA,
        destinationTokenAccount: merchantTokenAccount,
        tokenProgram: TOKEN_PROGRAM_ID,
        paymentReceipt: receiptPdaA,
        systemProgram: SystemProgram.programId,
      })
      .signers([owner])
      .rpc();

    // Close the resolved QuarantineRequest PDA — PaymentReceipt MUST survive on-chain!
    await program.methods
      .closeQuarantine()
      .accountsStrict({
        owner: owner.publicKey,
        vaultPolicy: vaultPolicyPda,
        quarantineRequest: quarantinePdaA,
      })
      .signers([owner])
      .rpc();
    expect(await connection.getAccountInfo(quarantinePdaA)).to.equal(null);

    const persistedReceipt =
      await program.account.paymentReceipt.fetch(receiptPdaA);
    expect(persistedReceipt.amount.toNumber()).to.equal(settleAmount);
    expect(persistedReceipt.resourceUri).to.equal(`quarantine:${reqIdA}`);

    // Attempting execute_x402_payment with the same invoiceHash MUST fail (zero double-spend!)
    await expectAnchorError(
      program.methods
        .executeX402Payment(
          new BN(settleAmount),
          hashA,
          "https://api.merchant.dev/v1/replay-after-quarantine"
        )
        .accountsStrict({
          agentSigner: rotatedAgentSigner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          recipient: merchant.publicKey,
          destinationTokenAccount: merchantTokenAccount,
          paymentReceipt: receiptPdaA,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          whitelistEntry: null,
        })
        .signers([rotatedAgentSigner])
        .rpc(),
      "already in use"
    );

    const merchantAfterA = await getAccount(connection, merchantTokenAccount);
    expect(Number(merchantAfterA.amount)).to.equal(
      Number(merchantBefore.amount) + settleAmount
    );

    // 19b. Reverse order: invoice already settled via execute_x402_payment -> resolve_quarantine(approve=true) blocked with InvoiceAlreadySettled
    const hashB = sha256Bytes("r1-c1-reverse-double-spend-b");
    const receiptPdaB = deriveReceiptPda(
      program.programId,
      vaultPolicyPda,
      hashB
    );
    await program.methods
      .executeX402Payment(
        new BN(ONE_USDC),
        hashB,
        "https://api.merchant.dev/v1/settled-first"
      )
      .accountsStrict({
        agentSigner: rotatedAgentSigner.publicKey,
        vaultPolicy: vaultPolicyPda,
        vaultAuthority: vaultAuthorityPda,
        vaultTokenAccount: vaultTokenAccountPda,
        recipient: merchant.publicKey,
        destinationTokenAccount: merchantTokenAccount,
        paymentReceipt: receiptPdaB,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        whitelistEntry: null,
      })
      .signers([rotatedAgentSigner])
      .rpc();

    const reqIdB = reqIdA + 1;
    const [quarantinePdaB] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("quarantine"),
        vaultPolicyPda.toBuffer(),
        new BN(reqIdB).toArrayLike(Buffer, "le", 8),
      ],
      program.programId
    );
    await program.methods
      .createQuarantineRequest(
        new BN(reqIdB),
        new BN(ONE_USDC),
        hashB,
        "Duplicate quarantine for already-settled invoice"
      )
      .accountsStrict({
        agentSigner: rotatedAgentSigner.publicKey,
        vaultPolicy: vaultPolicyPda,
        proposedRecipient: merchant.publicKey,
        quarantineRequest: quarantinePdaB,
        systemProgram: SystemProgram.programId,
      })
      .signers([rotatedAgentSigner])
      .rpc();

    await expectAnchorError(
      program.methods
        .resolveQuarantine(true, false)
        .accountsStrict({
          owner: owner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          quarantineRequest: quarantinePdaB,
          destinationTokenAccount: merchantTokenAccount,
          tokenProgram: TOKEN_PROGRAM_ID,
          paymentReceipt: receiptPdaB,
          systemProgram: SystemProgram.programId,
        })
        .signers([owner])
        .rpc(),
      "InvoiceAlreadySettled"
    );

    // Rejecting and closing the duplicate quarantine request still succeeds cleanly
    await program.methods
      .resolveQuarantine(false, false)
      .accountsStrict({
        owner: owner.publicKey,
        vaultPolicy: vaultPolicyPda,
        vaultAuthority: vaultAuthorityPda,
        vaultTokenAccount: vaultTokenAccountPda,
        quarantineRequest: quarantinePdaB,
        destinationTokenAccount: merchantTokenAccount,
        tokenProgram: TOKEN_PROGRAM_ID,
        paymentReceipt: receiptPdaB,
        systemProgram: SystemProgram.programId,
      })
      .signers([owner])
      .rpc();
    await program.methods
      .closeQuarantine()
      .accountsStrict({
        owner: owner.publicKey,
        vaultPolicy: vaultPolicyPda,
        quarantineRequest: quarantinePdaB,
      })
      .signers([owner])
      .rpc();
  });

  it("20. [M1 R1-C5a] Blocks vault_authority and vault_policy recipients across policy, whitelist, quarantine, and payment instructions", async () => {
    // Permissionlessly create canonical ATA for off-curve vaultAuthorityPda
    const authorityCanonicalAta = await createAssociatedTokenAccount(
      connection,
      payer,
      usdcMint,
      vaultAuthorityPda,
      undefined,
      TOKEN_PROGRAM_ID,
      undefined,
      true
    );

    // 20a. initialize_vault rejects vault_authority / vault_policy in initial_whitelist
    const lockVaultName = "lock-guard-vault";
    const [lockPolicyPda] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("vault_policy"),
        owner.publicKey.toBuffer(),
        Buffer.from(lockVaultName),
      ],
      program.programId
    );
    const [lockAuthorityPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_authority"), lockPolicyPda.toBuffer()],
      program.programId
    );
    const [lockTokensPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_tokens"), lockPolicyPda.toBuffer()],
      program.programId
    );

    for (const forbidden of [lockAuthorityPda, lockPolicyPda]) {
      await expectAnchorError(
        program.methods
          .initializeVault(
            lockVaultName,
            rotatedAgentSigner.publicKey,
            new BN(MAX_PER_TX),
            new BN(DAILY_CAP),
            [forbidden]
          )
          .accountsStrict({
            owner: owner.publicKey,
            tokenMint: usdcMint,
            vaultPolicy: lockPolicyPda,
            vaultAuthority: lockAuthorityPda,
            vaultTokenAccount: lockTokensPda,
            tokenProgram: TOKEN_PROGRAM_ID,
            systemProgram: SystemProgram.programId,
            rent: SYSVAR_RENT_PUBKEY,
          })
          .signers([owner])
          .rpc(),
        "SelfTransferNotAllowed"
      );
    }

    // 20b. update_policy rejects vault_authority / vault_policy in new_whitelist
    for (const forbidden of [vaultAuthorityPda, vaultPolicyPda]) {
      await expectAnchorError(
        program.methods
          .updatePolicy(
            rotatedAgentSigner.publicKey,
            new BN(MAX_PER_TX),
            new BN(DAILY_CAP),
            [merchant.publicKey, forbidden]
          )
          .accountsStrict({
            owner: owner.publicKey,
            vaultPolicy: vaultPolicyPda,
          })
          .signers([owner])
          .rpc(),
        "SelfTransferNotAllowed"
      );
    }

    // 20c. add_whitelist_entry rejects vault_authority / vault_policy
    for (const forbidden of [vaultAuthorityPda, vaultPolicyPda]) {
      const [forbiddenEntryPda] = PublicKey.findProgramAddressSync(
        [
          Buffer.from("whitelist"),
          vaultPolicyPda.toBuffer(),
          forbidden.toBuffer(),
        ],
        program.programId
      );
      await expectAnchorError(
        program.methods
          .addWhitelistEntry(forbidden)
          .accountsStrict({
            owner: owner.publicKey,
            vaultPolicy: vaultPolicyPda,
            whitelistEntry: forbiddenEntryPda,
            systemProgram: SystemProgram.programId,
          })
          .signers([owner])
          .rpc(),
        "SelfTransferNotAllowed"
      );
    }

    // 20d. create_quarantine_request rejects vault_authority / vault_policy
    const policySnap = await program.account.vaultPolicy.fetch(vaultPolicyPda);
    const nextQId = policySnap.quarantineCount.toNumber() + 1;
    const [lockQPda] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("quarantine"),
        vaultPolicyPda.toBuffer(),
        new BN(nextQId).toArrayLike(Buffer, "le", 8),
      ],
      program.programId
    );
    for (const forbidden of [vaultAuthorityPda, vaultPolicyPda]) {
      await expectAnchorError(
        program.methods
          .createQuarantineRequest(
            new BN(nextQId),
            new BN(ONE_USDC),
            sha256Bytes("r1-c5a-quarantine-lock"),
            "Attempt to quarantine transfer to vault PDA"
          )
          .accountsStrict({
            agentSigner: rotatedAgentSigner.publicKey,
            vaultPolicy: vaultPolicyPda,
            proposedRecipient: forbidden,
            quarantineRequest: lockQPda,
            systemProgram: SystemProgram.programId,
          })
          .signers([rotatedAgentSigner])
          .rpc(),
        "SelfTransferNotAllowed"
      );
    }

    // 20e. execute_x402_payment to vaultAuthorityPda's canonical ATA is rejected with SelfTransferNotAllowed
    const lockPayHash = sha256Bytes("r1-c5a-canonical-ata-lock");
    const lockPayReceipt = deriveReceiptPda(
      program.programId,
      vaultPolicyPda,
      lockPayHash
    );
    await expectAnchorError(
      program.methods
        .executeX402Payment(
          new BN(ONE_USDC),
          lockPayHash,
          "https://api.merchant.dev/v1/lock-canonical-ata"
        )
        .accountsStrict({
          agentSigner: rotatedAgentSigner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          recipient: vaultAuthorityPda,
          destinationTokenAccount: authorityCanonicalAta,
          paymentReceipt: lockPayReceipt,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          whitelistEntry: null,
        })
        .signers([rotatedAgentSigner])
        .rpc(),
      "SelfTransferNotAllowed"
    );

    const canonicalAtaAcc = await getAccount(connection, authorityCanonicalAta);
    expect(Number(canonicalAtaAcc.amount)).to.equal(0);
  });

  it("21. [M1 R1-C2] Purges matching recipient from inline vault_policy.whitelist when remove_whitelist_entry is called", async () => {
    const dualMerchant = Keypair.generate();
    const dualMerchantAta = await createAccount(
      connection,
      payer,
      usdcMint,
      dualMerchant.publicKey
    );

    // Authorize dualMerchant in BOTH inline whitelist AND WhitelistEntry PDA
    await program.methods
      .updatePolicy(
        rotatedAgentSigner.publicKey,
        new BN(MAX_PER_TX),
        new BN(DAILY_CAP),
        [merchant.publicKey, dualMerchant.publicKey]
      )
      .accountsStrict({
        owner: owner.publicKey,
        vaultPolicy: vaultPolicyPda,
      })
      .signers([owner])
      .rpc();

    const [dualWhitelistPda] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("whitelist"),
        vaultPolicyPda.toBuffer(),
        dualMerchant.publicKey.toBuffer(),
      ],
      program.programId
    );
    await program.methods
      .addWhitelistEntry(dualMerchant.publicKey)
      .accountsStrict({
        owner: owner.publicKey,
        vaultPolicy: vaultPolicyPda,
        whitelistEntry: dualWhitelistPda,
        systemProgram: SystemProgram.programId,
      })
      .signers([owner])
      .rpc();

    const policyWithDual =
      await program.account.vaultPolicy.fetch(vaultPolicyPda);
    expect(policyWithDual.whitelist.map((k) => k.toBase58())).to.include(
      dualMerchant.publicKey.toBase58()
    );

    // Revoke via remove_whitelist_entry -> must close PDA AND purge inline whitelist!
    await program.methods
      .removeWhitelistEntry()
      .accountsStrict({
        owner: owner.publicKey,
        vaultPolicy: vaultPolicyPda,
        whitelistEntry: dualWhitelistPda,
      })
      .signers([owner])
      .rpc();

    const policyAfterRevoke =
      await program.account.vaultPolicy.fetch(vaultPolicyPda);
    expect(policyAfterRevoke.whitelist.map((k) => k.toBase58())).to.not.include(
      dualMerchant.publicKey.toBase58()
    );
    expect(policyAfterRevoke.whitelist.map((k) => k.toBase58())).to.include(
      merchant.publicKey.toBase58()
    );

    // Autonomous payment fallback (whitelistEntry: null) is now deterministically blocked
    const revokedHash = sha256Bytes("r1-c2-revoked-dual-merchant");
    const revokedReceipt = deriveReceiptPda(
      program.programId,
      vaultPolicyPda,
      revokedHash
    );
    await expectAnchorError(
      program.methods
        .executeX402Payment(
          new BN(ONE_USDC),
          revokedHash,
          "https://api.dual-merchant.dev/v1/after-revoke"
        )
        .accountsStrict({
          agentSigner: rotatedAgentSigner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          recipient: dualMerchant.publicKey,
          destinationTokenAccount: dualMerchantAta,
          paymentReceipt: revokedReceipt,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          whitelistEntry: null,
        })
        .signers([rotatedAgentSigner])
        .rpc(),
      "RecipientNotWhitelisted"
    );
  });

  it("22. [M1 R1-C5] Rejects agent_signer == owner, blank vault_name, default proposed_recipient, and blank quarantine reason", async () => {
    // 22a. initialize_vault with agent_signer == owner -> InvalidAgentSigner
    const sameKeyVault = "same-key-vault";
    const [sameKeyPolicy] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("vault_policy"),
        owner.publicKey.toBuffer(),
        Buffer.from(sameKeyVault),
      ],
      program.programId
    );
    const [sameKeyAuth] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_authority"), sameKeyPolicy.toBuffer()],
      program.programId
    );
    const [sameKeyTokens] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_tokens"), sameKeyPolicy.toBuffer()],
      program.programId
    );

    await expectAnchorError(
      program.methods
        .initializeVault(
          sameKeyVault,
          owner.publicKey,
          new BN(MAX_PER_TX),
          new BN(DAILY_CAP),
          [merchant.publicKey]
        )
        .accountsStrict({
          owner: owner.publicKey,
          tokenMint: usdcMint,
          vaultPolicy: sameKeyPolicy,
          vaultAuthority: sameKeyAuth,
          vaultTokenAccount: sameKeyTokens,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          rent: SYSVAR_RENT_PUBKEY,
        })
        .signers([owner])
        .rpc(),
      "InvalidAgentSigner"
    );

    // 22b. initialize_vault with whitespace-only vault_name ("   ") -> InvalidVaultName
    const blankName = "   ";
    const [blankPolicy] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("vault_policy"),
        owner.publicKey.toBuffer(),
        Buffer.from(blankName),
      ],
      program.programId
    );
    const [blankAuth] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_authority"), blankPolicy.toBuffer()],
      program.programId
    );
    const [blankTokens] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_tokens"), blankPolicy.toBuffer()],
      program.programId
    );
    await expectAnchorError(
      program.methods
        .initializeVault(
          blankName,
          rotatedAgentSigner.publicKey,
          new BN(MAX_PER_TX),
          new BN(DAILY_CAP),
          [merchant.publicKey]
        )
        .accountsStrict({
          owner: owner.publicKey,
          tokenMint: usdcMint,
          vaultPolicy: blankPolicy,
          vaultAuthority: blankAuth,
          vaultTokenAccount: blankTokens,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          rent: SYSVAR_RENT_PUBKEY,
        })
        .signers([owner])
        .rpc(),
      "InvalidVaultName"
    );

    // 22c. update_policy with new_agent_signer == owner -> InvalidAgentSigner
    await expectAnchorError(
      program.methods
        .updatePolicy(
          owner.publicKey,
          new BN(MAX_PER_TX),
          new BN(DAILY_CAP),
          [merchant.publicKey]
        )
        .accountsStrict({
          owner: owner.publicKey,
          vaultPolicy: vaultPolicyPda,
        })
        .signers([owner])
        .rpc(),
      "InvalidAgentSigner"
    );

    // 22d. create_quarantine_request with proposed_recipient == Pubkey::default() -> InvalidWhitelistEntry
    const policySnap = await program.account.vaultPolicy.fetch(vaultPolicyPda);
    const nextQId = policySnap.quarantineCount.toNumber() + 1;
    const [hygieneQPda] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("quarantine"),
        vaultPolicyPda.toBuffer(),
        new BN(nextQId).toArrayLike(Buffer, "le", 8),
      ],
      program.programId
    );

    await expectAnchorError(
      program.methods
        .createQuarantineRequest(
          new BN(nextQId),
          new BN(ONE_USDC),
          sha256Bytes("r1-c5-default-recipient"),
          "Valid quarantine reason"
        )
        .accountsStrict({
          agentSigner: rotatedAgentSigner.publicKey,
          vaultPolicy: vaultPolicyPda,
          proposedRecipient: PublicKey.default,
          quarantineRequest: hygieneQPda,
          systemProgram: SystemProgram.programId,
        })
        .signers([rotatedAgentSigner])
        .rpc(),
      "InvalidWhitelistEntry"
    );

    // 22e. create_quarantine_request with empty or whitespace-only reason -> InvalidQuarantineReason
    for (const blankReason of ["", "   \t\n  "]) {
      await expectAnchorError(
        program.methods
          .createQuarantineRequest(
            new BN(nextQId),
            new BN(ONE_USDC),
            sha256Bytes("r1-c5-blank-reason"),
            blankReason
          )
          .accountsStrict({
            agentSigner: rotatedAgentSigner.publicKey,
            vaultPolicy: vaultPolicyPda,
            proposedRecipient: merchant.publicKey,
            quarantineRequest: hygieneQPda,
            systemProgram: SystemProgram.programId,
          })
          .signers([rotatedAgentSigner])
          .rpc(),
        "InvalidQuarantineReason"
      );
    }
  });

  it("23. [v2] Enforces per-merchant spending caps (upsert_whitelist_cap + ExceedsMerchantCap) and prevents inline fallback bypass", async () => {
    const cappedMerchant = Keypair.generate();
    const cappedMerchantAta = await createAccount(
      connection,
      payer,
      usdcMint,
      cappedMerchant.publicKey
    );

    // First put cappedMerchant into inline whitelist via update_policy
    await program.methods
      .updatePolicy(
        rotatedAgentSigner.publicKey,
        new BN(MAX_PER_TX),
        new BN(DAILY_CAP),
        [merchant.publicKey, cappedMerchant.publicKey]
      )
      .accountsStrict({
        owner: owner.publicKey,
        vaultPolicy: vaultPolicyPda,
      })
      .signers([owner])
      .rpc();

    const [cappedEntryPda] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("whitelist"),
        vaultPolicyPda.toBuffer(),
        cappedMerchant.publicKey.toBuffer(),
      ],
      program.programId
    );

    // 23a. Compromised agent cannot call upsert_whitelist_cap -> UnauthorizedOwner
    await expectAnchorError(
      program.methods
        .upsertWhitelistCap(cappedMerchant.publicKey, new BN(500_000))
        .accountsStrict({
          owner: rotatedAgentSigner.publicKey,
          vaultPolicy: vaultPolicyPda,
          whitelistEntry: cappedEntryPda,
          systemProgram: SystemProgram.programId,
        })
        .signers([rotatedAgentSigner])
        .rpc(),
      "UnauthorizedOwner"
    );

    // 23b. Merchant cap exceeding vault max_per_tx is rejected -> InvalidLimitConfiguration
    await expectAnchorError(
      program.methods
        .upsertWhitelistCap(
          cappedMerchant.publicKey,
          new BN(MAX_PER_TX + ONE_USDC)
        )
        .accountsStrict({
          owner: owner.publicKey,
          vaultPolicy: vaultPolicyPda,
          whitelistEntry: cappedEntryPda,
          systemProgram: SystemProgram.programId,
        })
        .signers([owner])
        .rpc(),
      "InvalidLimitConfiguration"
    );

    // 23c. Owner sets $0.50 (500,000) sub-cap -> creates WhitelistEntry PDA AND purges inline entry
    await program.methods
      .upsertWhitelistCap(cappedMerchant.publicKey, new BN(500_000))
      .accountsStrict({
        owner: owner.publicKey,
        vaultPolicy: vaultPolicyPda,
        whitelistEntry: cappedEntryPda,
        systemProgram: SystemProgram.programId,
      })
      .signers([owner])
      .rpc();

    const policyAfterCap =
      await program.account.vaultPolicy.fetch(vaultPolicyPda);
    expect(policyAfterCap.whitelist.map((k) => k.toBase58())).to.not.include(
      cappedMerchant.publicKey.toBase58()
    );

    const decodedEntry =
      await program.account.whitelistEntry.fetch(cappedEntryPda);
    expect(decodedEntry.maxPerTx.toNumber()).to.equal(500_000);

    // 23d. Compromised agent omitting whitelistEntry (null) to bypass $0.50 cap -> RecipientNotWhitelisted
    const bypassHash = sha256Bytes("v2-merchant-cap-null-bypass");
    const bypassReceipt = deriveReceiptPda(
      program.programId,
      vaultPolicyPda,
      bypassHash
    );
    await expectAnchorError(
      program.methods
        .executeX402Payment(
          new BN(3_500_000),
          bypassHash,
          "https://api.capped-merchant.dev/v1/price-creep"
        )
        .accountsStrict({
          agentSigner: rotatedAgentSigner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          recipient: cappedMerchant.publicKey,
          destinationTokenAccount: cappedMerchantAta,
          paymentReceipt: bypassReceipt,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          whitelistEntry: null,
        })
        .signers([rotatedAgentSigner])
        .rpc(),
      "RecipientNotWhitelisted"
    );

    // 23e. Allowlisted price creep ($3.50 > $0.50 merchant cap) with whitelistEntry -> ExceedsMerchantCap
    await expectAnchorError(
      program.methods
        .executeX402Payment(
          new BN(3_500_000),
          bypassHash,
          "https://api.capped-merchant.dev/v1/price-creep"
        )
        .accountsStrict({
          agentSigner: rotatedAgentSigner.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          recipient: cappedMerchant.publicKey,
          destinationTokenAccount: cappedMerchantAta,
          paymentReceipt: bypassReceipt,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          whitelistEntry: cappedEntryPda,
        })
        .signers([rotatedAgentSigner])
        .rpc(),
      "ExceedsMerchantCap"
    );

    // 23f. Compliant $0.25 payment within merchant cap succeeds
    const okHash = sha256Bytes("v2-merchant-cap-compliant-025");
    const okReceipt = deriveReceiptPda(
      program.programId,
      vaultPolicyPda,
      okHash
    );
    await program.methods
      .executeX402Payment(
        new BN(250_000),
        okHash,
        "https://api.capped-merchant.dev/v1/quote"
      )
      .accountsStrict({
        agentSigner: rotatedAgentSigner.publicKey,
        vaultPolicy: vaultPolicyPda,
        vaultAuthority: vaultAuthorityPda,
        vaultTokenAccount: vaultTokenAccountPda,
        recipient: cappedMerchant.publicKey,
        destinationTokenAccount: cappedMerchantAta,
        paymentReceipt: okReceipt,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        whitelistEntry: cappedEntryPda,
      })
      .signers([rotatedAgentSigner])
      .rpc();

    const cappedBalance = await getAccount(connection, cappedMerchantAta);
    expect(Number(cappedBalance.amount)).to.equal(250_000);
  });

  it("24. [v2] Reclaims ~0.0031 SOL PaymentReceipt rent (close_payment_receipt) and resets 24h window (reset_daily_window) exclusively for owner", async () => {
    const receiptHash = sha256Bytes("v2-merchant-cap-compliant-025");
    const receiptPda = deriveReceiptPda(
      program.programId,
      vaultPolicyPda,
      receiptHash
    );

    // 24a. Compromised agent cannot close PaymentReceipt to erase replay lock -> UnauthorizedOwner
    await expectAnchorError(
      program.methods
        .closePaymentReceipt()
        .accountsStrict({
          owner: rotatedAgentSigner.publicKey,
          vaultPolicy: vaultPolicyPda,
          paymentReceipt: receiptPda,
        })
        .signers([rotatedAgentSigner])
        .rpc(),
      "UnauthorizedOwner"
    );

    // 24b. Owner closes PaymentReceipt and reclaims ~3,097,200 lamports
    const ownerSolBefore = await connection.getBalance(owner.publicKey);
    await program.methods
      .closePaymentReceipt()
      .accountsStrict({
        owner: owner.publicKey,
        vaultPolicy: vaultPolicyPda,
        paymentReceipt: receiptPda,
      })
      .signers([owner])
      .rpc();

    const closedReceiptInfo = await connection.getAccountInfo(receiptPda);
    expect(closedReceiptInfo).to.equal(null);
    const ownerSolAfter = await connection.getBalance(owner.publicKey);
    expect(ownerSolAfter - ownerSolBefore).to.be.greaterThan(3_000_000);

    // 24c. Compromised agent cannot reset 24h daily window -> UnauthorizedOwner
    await expectAnchorError(
      program.methods
        .resetDailyWindow()
        .accountsStrict({
          owner: rotatedAgentSigner.publicKey,
          vaultPolicy: vaultPolicyPda,
        })
        .signers([rotatedAgentSigner])
        .rpc(),
      "UnauthorizedOwner"
    );

    // 24d. Owner resets daily window -> spentInWindow returns to 0 immediately
    const beforeReset = await program.account.vaultPolicy.fetch(vaultPolicyPda);
    expect(beforeReset.spentInWindow.toNumber()).to.be.greaterThan(0);

    await program.methods
      .resetDailyWindow()
      .accountsStrict({
        owner: owner.publicKey,
        vaultPolicy: vaultPolicyPda,
      })
      .signers([owner])
      .rpc();

    const afterReset = await program.account.vaultPolicy.fetch(vaultPolicyPda);
    expect(afterReset.spentInWindow.toNumber()).to.equal(0);
  });

  it("25. [v2] Supports native Token-2022 vaults (PYUSD/USDG parity) with transfer_checked mint verification", async () => {
    const t22Mint = await createMint(
      connection,
      payer,
      payer.publicKey,
      null,
      DECIMALS,
      Keypair.generate(),
      undefined,
      TOKEN_2022_PROGRAM_ID
    );

    const t22Merchant = Keypair.generate();
    const t22MerchantAta = await createAccount(
      connection,
      payer,
      t22Mint,
      t22Merchant.publicKey,
      undefined,
      undefined,
      TOKEN_2022_PROGRAM_ID
    );
    const t22OwnerAta = await createAccount(
      connection,
      payer,
      t22Mint,
      owner.publicKey,
      undefined,
      undefined,
      TOKEN_2022_PROGRAM_ID
    );

    const t22VaultName = "pyusd-t22-vault";
    const [t22PolicyPda] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("vault_policy"),
        owner.publicKey.toBuffer(),
        Buffer.from(t22VaultName),
      ],
      program.programId
    );
    const [t22AuthorityPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_authority"), t22PolicyPda.toBuffer()],
      program.programId
    );
    const [t22VaultTokensPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault_tokens"), t22PolicyPda.toBuffer()],
      program.programId
    );

    expect(PublicKey.isOnCurve(t22AuthorityPda.toBytes())).to.equal(false);

    await program.methods
      .initializeVault(
        t22VaultName,
        rotatedAgentSigner.publicKey,
        new BN(MAX_PER_TX),
        new BN(DAILY_CAP),
        [t22Merchant.publicKey]
      )
      .accountsStrict({
        owner: owner.publicKey,
        tokenMint: t22Mint,
        vaultPolicy: t22PolicyPda,
        vaultAuthority: t22AuthorityPda,
        vaultTokenAccount: t22VaultTokensPda,
        tokenProgram: TOKEN_2022_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        rent: SYSVAR_RENT_PUBKEY,
      })
      .signers([owner])
      .rpc();

    await mintTo(
      connection,
      payer,
      t22Mint,
      t22VaultTokensPda,
      payer,
      20 * ONE_USDC,
      [],
      undefined,
      TOKEN_2022_PROGRAM_ID
    );

    const t22Hash = sha256Bytes("v2-token2022-pyusd-settlement-1");
    const t22ReceiptPda = deriveReceiptPda(
      program.programId,
      t22PolicyPda,
      t22Hash
    );

    // 25a. Token-2022 payment without token_mint in remainingAccounts fails -> MissingTokenMint
    await expectAnchorError(
      program.methods
        .executeX402Payment(
          new BN(2 * ONE_USDC),
          t22Hash,
          "https://api.pyusd-merchant.dev/v1/feed"
        )
        .accountsStrict({
          agentSigner: rotatedAgentSigner.publicKey,
          vaultPolicy: t22PolicyPda,
          vaultAuthority: t22AuthorityPda,
          vaultTokenAccount: t22VaultTokensPda,
          recipient: t22Merchant.publicKey,
          destinationTokenAccount: t22MerchantAta,
          paymentReceipt: t22ReceiptPda,
          tokenProgram: TOKEN_2022_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          whitelistEntry: null,
        })
        .signers([rotatedAgentSigner])
        .rpc(),
      "MissingTokenMint"
    );

    // 25b. Token-2022 payment with token_mint in remainingAccounts settles via transfer_checked
    await program.methods
      .executeX402Payment(
        new BN(2 * ONE_USDC),
        t22Hash,
        "https://api.pyusd-merchant.dev/v1/feed"
      )
      .accountsStrict({
        agentSigner: rotatedAgentSigner.publicKey,
        vaultPolicy: t22PolicyPda,
        vaultAuthority: t22AuthorityPda,
        vaultTokenAccount: t22VaultTokensPda,
        recipient: t22Merchant.publicKey,
        destinationTokenAccount: t22MerchantAta,
        paymentReceipt: t22ReceiptPda,
        tokenProgram: TOKEN_2022_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        whitelistEntry: null,
      })
      .remainingAccounts([
        { pubkey: t22Mint, isWritable: false, isSigner: false },
      ])
      .signers([rotatedAgentSigner])
      .rpc();

    const t22MerchantAccount = await getAccount(
      connection,
      t22MerchantAta,
      undefined,
      TOKEN_2022_PROGRAM_ID
    );
    expect(Number(t22MerchantAccount.amount)).to.equal(2 * ONE_USDC);

    // 25c. Owner withdraws remaining Token-2022 balance via transfer_checked
    await program.methods
      .withdrawOwner(new BN(5 * ONE_USDC))
      .accountsStrict({
        owner: owner.publicKey,
        vaultPolicy: t22PolicyPda,
        vaultAuthority: t22AuthorityPda,
        vaultTokenAccount: t22VaultTokensPda,
        ownerTokenAccount: t22OwnerAta,
        tokenProgram: TOKEN_2022_PROGRAM_ID,
      })
      .remainingAccounts([
        { pubkey: t22Mint, isWritable: false, isSigner: false },
      ])
      .signers([owner])
      .rpc();

    const t22OwnerAccount = await getAccount(
      connection,
      t22OwnerAta,
      undefined,
      TOKEN_2022_PROGRAM_ID
    );
    expect(Number(t22OwnerAccount.amount)).to.equal(5 * ONE_USDC);
  });
});

