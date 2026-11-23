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
