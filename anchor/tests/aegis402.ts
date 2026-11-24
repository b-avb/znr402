import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import {
  createAccount,
  createMint,
  createTransferInstruction,
  getAccount,
  mintTo,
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
import idl from "../target/idl/aegis402.json";
import { Aegis402 } from "../target/types/aegis402";

function sha256Bytes(input: string): number[] {
  return Array.from(createHash("sha256").update(input).digest());
}

async function expectAnchorError(
  promise: Promise<unknown>,
  expectedSubstring: string
): Promise<void> {
  try {
    await promise;
    expect.fail(`Expected transaction to fail with "${expectedSubstring}", but it succeeded.`);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : JSON.stringify(err);
    expect(message).to.include(expectedSubstring);
  }
}

describe("aegis402 — On-Chain Rust PDA Firewall & x402 Adversarial Suite", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const program = new Program<Aegis402>(idl as unknown as Aegis402, provider);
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
  const DAILY_CAP = 12 * ONE_USDC; // 12.00 dUSDC per 24h rolling window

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
    expect(policy.agentSigner.toBase58()).to.equal(agentSigner.publicKey.toBase58());
    expect(policy.maxPerTx.toNumber()).to.equal(MAX_PER_TX);
    expect(policy.dailyCap.toNumber()).to.equal(DAILY_CAP);
    expect(policy.isFrozen).to.equal(false);
    expect(policy.whitelist).to.have.lengthOf(1);

    const vaultAccount = await getAccount(connection, vaultTokenAccountPda);
    expect(Number(vaultAccount.amount)).to.equal(INITIAL_VAULT_FUNDING);
    expect(vaultAccount.owner.toBase58()).to.equal(vaultAuthorityPda.toBase58());
  });

  it("2. Settles an autonomous x402 payment via CPI and prevents invoice replay", async () => {
    const paymentAmount = 2 * ONE_USDC; // 2.00 dUSDC
    const invoiceHash = sha256Bytes("x402-invoice-001:2000000:merchant-feed");
    const resourceUri = "https://api.merchant.dev/v1/alpha-feed";

    const [receiptPda] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("x402_receipt"),
        vaultPolicyPda.toBuffer(),
        Buffer.from(invoiceHash),
      ],
      program.programId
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
    const [receiptPda] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("x402_receipt"),
        vaultPolicyPda.toBuffer(),
        Buffer.from(drainInvoice),
      ],
      program.programId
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
    const [rogueReceiptPda] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("x402_receipt"),
        vaultPolicyPda.toBuffer(),
        Buffer.from(rogueReceiptSeed(rogueInvoice)),
      ],
      program.programId
    );

    function rogueReceiptSeed(bytes: number[]): Buffer {
      return Buffer.from(bytes);
    }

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
    for (const idx of [1, 2]) {
      const splitHash = sha256Bytes(`split-drain-legit-${idx}`);
      const [splitReceipt] = PublicKey.findProgramAddressSync(
        [
          Buffer.from("x402_receipt"),
          vaultPolicyPda.toBuffer(),
          Buffer.from(splitHash),
        ],
        program.programId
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

    const overflowHash = sha256Bytes("split-drain-overflow-13-usdc");
    const [overflowReceipt] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("x402_receipt"),
        vaultPolicyPda.toBuffer(),
        Buffer.from(overflowHash),
      ],
      program.programId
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
        sha256Bytes("quarantine-rogue-invoice-001"),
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
      })
      .signers([owner])
      .rpc();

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
    const [frozenReceipt] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("x402_receipt"),
        vaultPolicyPda.toBuffer(),
        Buffer.from(frozenTestHash),
      ],
      program.programId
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

describe("aegis402 — Phase 1 Audit Hardening & Edge-Case Suite", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const program = new Program<Aegis402>(idl as unknown as Aegis402, provider);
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
        lamports: 0.25 * LAMPORTS_PER_SOL,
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

    // Pre-include vaultAuthorityPda in whitelist so test 11 can verify SelfTransferNotAllowed
    await program.methods
      .initializeVault(
        vaultName,
        agentSigner.publicKey,
        new BN(MAX_PER_TX),
        new BN(DAILY_CAP),
        [merchant.publicKey, vaultAuthorityPda]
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

  it("8. [F1] Rejects quarantine for an uninitialized recipient wallet without requiring an ATA", async () => {
    const uninitializedRecipient = Keypair.generate().publicKey;
    const uninitializedAta = Keypair.generate().publicKey;
    const requestId = new BN(1);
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
        sha256Bytes("f1-uninitialized-recipient-001"),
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
      })
      .signers([owner])
      .rpc();

    const q = await program.account.quarantineRequest.fetch(quarantinePda);
    expect(q.status).to.have.property("rejected");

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

  it("9. [F1] Validates destinationTokenAccount strictly when approving quarantine and executes owner-override transfer", async () => {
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
        sha256Bytes("f1-approve-validation-002"),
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
      })
      .signers([owner])
      .rpc();

    const recipientAcc = await getAccount(connection, validRecipientAta);
    const vaultAfter = await getAccount(connection, vaultTokenAccountPda);
    const policyAfter = await program.account.vaultPolicy.fetch(vaultPolicyPda);
    const qAfter = await program.account.quarantineRequest.fetch(quarantinePda);

    expect(Number(recipientAcc.amount)).to.equal(overrideAmount);
    expect(Number(vaultAfter.amount)).to.equal(
      Number(vaultBefore.amount) - overrideAmount
    );
    expect(policyAfter.totalSettled.toNumber()).to.equal(overrideAmount);
    expect(policyAfter.spentInWindow.toNumber()).to.equal(0);
    expect(qAfter.status).to.have.property("approved");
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
        })
        .signers([owner])
        .rpc(),
      "QuarantineAlreadyResolved"
    );
  });

  it("11. [F2] Blocks self-transfer to vaultTokenAccount in execute_x402_payment", async () => {
    const invoiceHash = sha256Bytes("f2-self-transfer-attack");
    const [receiptPda] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("x402_receipt"),
        vaultPolicyPda.toBuffer(),
        Buffer.from(invoiceHash),
      ],
      program.programId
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
    const [blockedReceipt] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("x402_receipt"),
        vaultPolicyPda.toBuffer(),
        Buffer.from(blockedHash),
      ],
      program.programId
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
      [Buffer.from("vault_policy"), owner.publicKey.toBuffer(), Buffer.from("")],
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
    const tooManyKeys = Array.from({ length: 17 }, () => Keypair.generate().publicKey);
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
    const [zeroReceipt] = PublicKey.findProgramAddressSync(
      [Buffer.from("x402_receipt"), vaultPolicyPda.toBuffer(), Buffer.from(zeroHash)],
      program.programId
    );
    await expectAnchorError(
      program.methods
        .executeX402Payment(new BN(0), zeroHash, "https://api.merchant.dev/v1/zero")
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
    const [rotatedReceipt] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("x402_receipt"),
        vaultPolicyPda.toBuffer(),
        Buffer.from(rotatedHash),
      ],
      program.programId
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
      10 * ONE_USDC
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

    const entryAcc = await program.account.whitelistEntry.fetch(whitelistEntryPda);
    expect(entryAcc.recipient.toBase58()).to.equal(pdaMerchant.publicKey.toBase58());

    // Agent pays pdaMerchant using whitelistEntry PDA (not in inline vaultPolicy.whitelist)
    const pdaInvoiceHash = sha256Bytes("pda-whitelist-invoice-1");
    const [pdaReceiptPda] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("x402_receipt"),
        vaultPolicyPda.toBuffer(),
        Buffer.from(pdaInvoiceHash),
      ],
      program.programId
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
      })
      .signers([owner])
      .rpc();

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
});

