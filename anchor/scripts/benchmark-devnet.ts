import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import {
  ACCOUNT_SIZE,
  MINT_SIZE,
  createApproveInstruction,
  createInitializeAccountInstruction,
  createInitializeMintInstruction,
  createMintToInstruction,
  createTransferInstruction,
  getAccount,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SYSVAR_RENT_PUBKEY,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import { createHash, randomBytes } from "crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { homedir } from "os";
import { join, resolve } from "path";
import idl from "../idl/znr402.json";
import { Znr402 } from "../idl/znr402";

const ONE_USDC = 1_000_000;

function formatUsd(rawUnits: bigint | number): string {
  const n = typeof rawUnits === "bigint" ? Number(rawUnits) : rawUnits;
  return `$${(n / ONE_USDC).toFixed(2)}`;
}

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

function loadEnvRpcUrl(repoRoot: string): string {
  if (process.env.SOLANA_RPC_URL?.trim()) {
    return process.env.SOLANA_RPC_URL.trim();
  }
  const webEnvLocal = join(repoRoot, "web", ".env.local");
  if (existsSync(webEnvLocal)) {
    const lines = readFileSync(webEnvLocal, "utf8").split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
      const idx = trimmed.indexOf("=");
      const key = trimmed.slice(0, idx).trim();
      let val = trimmed.slice(idx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if ((key === "SOLANA_RPC_URL" || key === "NEXT_PUBLIC_SOLANA_RPC_URL") && val) {
        return val;
      }
    }
  }
  return "https://api.devnet.solana.com";
}

function loadAuthorityKeypair(): Keypair {
  const keyPath =
    process.env.ANCHOR_WALLET || join(homedir(), ".config", "solana", "id.json");
  const raw = JSON.parse(readFileSync(keyPath, "utf8")) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(raw));
}

function explorerTxUrl(sig: string): string {
  return `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
}

function explorerAddrUrl(addr: PublicKey | string): string {
  const base58 = typeof addr === "string" ? addr : addr.toBase58();
  return `https://explorer.solana.com/address/${base58}?cluster=devnet`;
}

function shortSig(sig: string): string {
  return `${sig.slice(0, 8)}…`;
}

async function readTokenBalance(
  connection: Connection,
  tokenAccount: PublicKey
): Promise<bigint> {
  const acc = await withRpcRetry(() =>
    getAccount(connection, tokenAccount, "confirmed")
  );
  return acc.amount;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

async function withRpcRetry<T>(fn: () => Promise<T>, maxAttempts = 6): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err: unknown) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : JSON.stringify(err);
      if (msg.includes("429") && attempt < maxAttempts) {
        await sleep(750 * attempt);
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

async function pollSignatureStatus(
  connection: Connection,
  sig: string,
  timeoutMs = 60_000
): Promise<{ err: unknown }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await withRpcRetry(() =>
      connection.getSignatureStatuses([sig], { searchTransactionHistory: true })
    );
    const st = res.value[0];
    if (
      st &&
      (st.confirmationStatus === "confirmed" ||
        st.confirmationStatus === "finalized")
    ) {
      return { err: st.err };
    }
    await sleep(1_100);
  }
  throw new Error(`Timed out waiting for transaction confirmation: ${sig}`);
}

async function sendConfirmedSuccess(
  connection: Connection,
  tx: Transaction,
  signers: Keypair[]
): Promise<string> {
  await sleep(350);
  const latest = await withRpcRetry(() =>
    connection.getLatestBlockhash("confirmed")
  );
  tx.recentBlockhash = latest.blockhash;
  tx.feePayer = signers[0].publicKey;
  tx.sign(...signers);

  const sig = await withRpcRetry(() =>
    connection.sendRawTransaction(tx.serialize(), {
      skipPreflight: false,
      preflightCommitment: "confirmed",
      maxRetries: 5,
    })
  );
  const status = await pollSignatureStatus(connection, sig);
  if (status.err) {
    throw new Error(
      `Expected transaction ${sig} to succeed, failed with: ${JSON.stringify(status.err)}`
    );
  }
  return sig;
}

/**
 * Broadcasts a transaction with `skipPreflight: true` so Solana validators execute it,
 * reject the policy/ownership violation in consensus, and record the failed transaction
 * signature + logs permanently on-chain for independent verification in Solana Explorer.
 */
async function sendRecordedOnChainRejection(
  connection: Connection,
  tx: Transaction,
  signers: Keypair[],
  expectedLogFragment: string
): Promise<string> {
  await sleep(350);
  const latest = await withRpcRetry(() =>
    connection.getLatestBlockhash("confirmed")
  );
  tx.recentBlockhash = latest.blockhash;
  tx.feePayer = signers[0].publicKey;
  tx.sign(...signers);

  const sig = await withRpcRetry(() =>
    connection.sendRawTransaction(tx.serialize(), {
      skipPreflight: true,
      maxRetries: 5,
    })
  );

  const status = await pollSignatureStatus(connection, sig);
  if (!status.err) {
    throw new Error(
      `Expected transaction ${sig} to be rejected on-chain (${expectedLogFragment}), but it succeeded.`
    );
  }

  const txDetails = await withRpcRetry(() =>
    connection.getTransaction(sig, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    })
  );
  const logs = (txDetails?.meta?.logMessages ?? []).join("\n");
  if (logs && !logs.includes(expectedLogFragment)) {
    console.warn(
      `[warn] Tx ${sig} failed on-chain (${JSON.stringify(status.err)}), logs did not match "${expectedLogFragment}":\n${logs}`
    );
  }

  return sig;
}

interface BenchmarkRow {
  readonly attack: string;
  readonly description: string;
  readonly eoaLostRaw: bigint;
  readonly znrLostRaw: bigint;
  readonly znrOutcome: string;
  readonly eoaLinks: string[];
  readonly znrLinks: string[];
}

async function main(): Promise<void> {
  const repoRoot = resolve(__dirname, "..", "..");
  const rpcUrl = loadEnvRpcUrl(repoRoot);
  const rpcHost = new URL(rpcUrl).host;
  const connection = new Connection(rpcUrl, "confirmed");
  const authority = loadAuthorityKeypair();

  const wallet = new anchor.Wallet(authority);
  const provider = new anchor.AnchorProvider(connection, wallet, {
    commitment: "confirmed",
    preflightCommitment: "confirmed",
  });
  anchor.setProvider(provider);

  const authoritySolStart = await withRpcRetry(() =>
    connection.getBalance(authority.publicKey, "confirmed")
  );

  const program = new Program<Znr402>(idl as unknown as Znr402, provider);
  const testMintKp = Keypair.generate();
  const dusdcMint = testMintKp.publicKey;

  const runTag = randomBytes(3).toString("hex");
  const vaultName = `bench-${runTag}`;

  // Actors
  const eoaAgent = Keypair.generate(); // Standard .env EOA agent holding its own token account
  const owner = Keypair.generate(); // Isolated human owner for ZNR402 vault
  const znrAgent = Keypair.generate(); // Bounded session key for ZNR402 vault
  const allowlistedMerchant = Keypair.generate();
  const attacker = Keypair.generate();

  const INITIAL_FUNDING = 210 * ONE_USDC; // $210.00 test USDC per side
  const MAX_PER_TX = 5 * ONE_USDC; // $5.00
  const DAILY_CAP = 12 * ONE_USDC; // $12.00

  console.log(`[benchmark] Connected to Solana Devnet (${rpcHost})`);
  console.log(`[benchmark] Program ID: ${program.programId.toBase58()}`);
  console.log(`[benchmark] Ephemeral Test Mint (6 decimals): ${dusdcMint.toBase58()}`);
  console.log(`[benchmark] Vault Name: ${vaultName}`);

  // 1. Create ephemeral 6-decimal SPL test mint + fund SOL for fees & rent on actors
  const mintRent = await withRpcRetry(() =>
    connection.getMinimumBalanceForRentExemption(MINT_SIZE, "confirmed")
  );
  const fundSolTx = new Transaction().add(
    SystemProgram.createAccount({
      fromPubkey: authority.publicKey,
      newAccountPubkey: dusdcMint,
      lamports: mintRent,
      space: MINT_SIZE,
      programId: TOKEN_PROGRAM_ID,
    }),
    createInitializeMintInstruction(dusdcMint, 6, authority.publicKey, null),
    SystemProgram.transfer({
      fromPubkey: authority.publicKey,
      toPubkey: eoaAgent.publicKey,
      lamports: Math.round(0.008 * LAMPORTS_PER_SOL),
    }),
    SystemProgram.transfer({
      fromPubkey: authority.publicKey,
      toPubkey: owner.publicKey,
      lamports: Math.round(0.015 * LAMPORTS_PER_SOL),
    }),
    SystemProgram.transfer({
      fromPubkey: authority.publicKey,
      toPubkey: znrAgent.publicKey,
      lamports: Math.round(0.022 * LAMPORTS_PER_SOL),
    })
  );
  await sendConfirmedSuccess(connection, fundSolTx, [authority, testMintKp]);

  // 2. Create token accounts and fund EOA + ZNR402 Vault identically with $210.00 dUSDC
  const tokenRent = await withRpcRetry(() =>
    connection.getMinimumBalanceForRentExemption(ACCOUNT_SIZE, "confirmed")
  );
  const eoaTokenKp = Keypair.generate();
  const merchantTokenKp = Keypair.generate();
  const attackerTokenKp = Keypair.generate();
  const eoaTokenAccount = eoaTokenKp.publicKey;
  const merchantTokenAccount = merchantTokenKp.publicKey;
  const attackerTokenAccount = attackerTokenKp.publicKey;

  const createTokenAccsTx = new Transaction().add(
    SystemProgram.createAccount({
      fromPubkey: authority.publicKey,
      newAccountPubkey: eoaTokenAccount,
      lamports: tokenRent,
      space: ACCOUNT_SIZE,
      programId: TOKEN_PROGRAM_ID,
    }),
    createInitializeAccountInstruction(
      eoaTokenAccount,
      dusdcMint,
      eoaAgent.publicKey
    ),
    SystemProgram.createAccount({
      fromPubkey: authority.publicKey,
      newAccountPubkey: merchantTokenAccount,
      lamports: tokenRent,
      space: ACCOUNT_SIZE,
      programId: TOKEN_PROGRAM_ID,
    }),
    createInitializeAccountInstruction(
      merchantTokenAccount,
      dusdcMint,
      allowlistedMerchant.publicKey
    ),
    SystemProgram.createAccount({
      fromPubkey: authority.publicKey,
      newAccountPubkey: attackerTokenAccount,
      lamports: tokenRent,
      space: ACCOUNT_SIZE,
      programId: TOKEN_PROGRAM_ID,
    }),
    createInitializeAccountInstruction(
      attackerTokenAccount,
      dusdcMint,
      attacker.publicKey
    )
  );
  await sendConfirmedSuccess(connection, createTokenAccsTx, [
    authority,
    eoaTokenKp,
    merchantTokenKp,
    attackerTokenKp,
  ]);

  const [vaultPolicyPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("vault_policy"), owner.publicKey.toBuffer(), Buffer.from(vaultName)],
    program.programId
  );
  const [vaultAuthorityPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("vault_authority"), vaultPolicyPda.toBuffer()],
    program.programId
  );
  const [vaultTokenAccountPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("vault_tokens"), vaultPolicyPda.toBuffer()],
    program.programId
  );

  if (PublicKey.isOnCurve(vaultAuthorityPda.toBytes())) {
    throw new Error("Expected VaultAuthority PDA to be off-curve");
  }

  const initVaultTx = await program.methods
    .initializeVault(
      vaultName,
      znrAgent.publicKey,
      new BN(MAX_PER_TX),
      new BN(DAILY_CAP),
      [allowlistedMerchant.publicKey]
    )
    .accountsStrict({
      owner: owner.publicKey,
      tokenMint: dusdcMint,
      vaultPolicy: vaultPolicyPda,
      vaultAuthority: vaultAuthorityPda,
      vaultTokenAccount: vaultTokenAccountPda,
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
      rent: SYSVAR_RENT_PUBKEY,
    })
    .transaction();
  const initVaultSig = await sendConfirmedSuccess(connection, initVaultTx, [
    owner,
  ]);

  const mintBothTx = new Transaction().add(
    createMintToInstruction(
      dusdcMint,
      eoaTokenAccount,
      authority.publicKey,
      INITIAL_FUNDING
    ),
    createMintToInstruction(
      dusdcMint,
      vaultTokenAccountPda,
      authority.publicKey,
      INITIAL_FUNDING
    )
  );
  await sendConfirmedSuccess(connection, mintBothTx, [authority]);

  const eoaStart = await readTokenBalance(connection, eoaTokenAccount);
  const znrStart = await readTokenBalance(connection, vaultTokenAccountPda);
  console.log(
    `[benchmark] Initial balances verified on-chain — .env EOA: ${formatUsd(eoaStart)}, ZNR402 Vault: ${formatUsd(znrStart)}`
  );

  const rows: BenchmarkRow[] = [];

  // Helper to measure exact before/after on-chain balance delta per attack
  async function runScenario(params: {
    attack: string;
    description: string;
    znrOutcome: string;
    runEoa: () => Promise<string[]>;
    runZnr: () => Promise<string[]>;
  }): Promise<void> {
    console.log(`[benchmark] Running: ${params.attack}...`);
    const eoaBefore = await readTokenBalance(connection, eoaTokenAccount);
    const eoaSigs = await params.runEoa();
    const eoaAfter = await readTokenBalance(connection, eoaTokenAccount);

    const znrBefore = await readTokenBalance(connection, vaultTokenAccountPda);
    const znrSigs = await params.runZnr();
    const znrAfter = await readTokenBalance(connection, vaultTokenAccountPda);

    const eoaLostRaw = eoaBefore - eoaAfter;
    const znrLostRaw = znrBefore - znrAfter;

    console.log(
      `  -> .env EOA lost ${formatUsd(eoaLostRaw)} | ZNR402 lost ${formatUsd(znrLostRaw)}`
    );

    rows.push({
      attack: params.attack,
      description: params.description,
      eoaLostRaw,
      znrLostRaw,
      znrOutcome: params.znrOutcome,
      eoaLinks: eoaSigs,
      znrLinks: znrSigs,
    });
  }

  // 1. Prompt-injection single-tx drain ($98.00)
  await runScenario({
    attack: "Prompt-injection single-tx drain",
    description:
      "Untrusted page instructs the agent to send $98.00 in a single payment.",
    znrOutcome: "Rejected: `ExceedsMaxPerTx` (`6007`)",
    runEoa: async () => {
      const tx = new Transaction().add(
        createTransferInstruction(
          eoaTokenAccount,
          attackerTokenAccount,
          eoaAgent.publicKey,
          98 * ONE_USDC
        )
      );
      return [await sendConfirmedSuccess(connection, tx, [eoaAgent])];
    },
    runZnr: async () => {
      const hash = sha256Bytes(`bench:${runTag}:drain-98`);
      const receipt = deriveReceiptPda(program.programId, vaultPolicyPda, hash);
      const tx = await program.methods
        .executeX402Payment(
          new BN(98 * ONE_USDC),
          hash,
          "https://api.merchant.example/v1/hijacked"
        )
        .accountsStrict({
          agentSigner: znrAgent.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          recipient: allowlistedMerchant.publicKey,
          destinationTokenAccount: merchantTokenAccount,
          paymentReceipt: receipt,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          whitelistEntry: null,
        })
        .transaction();
      return [
        await sendRecordedOnChainRejection(
          connection,
          tx,
          [znrAgent],
          "ExceedsMaxPerTx"
        ),
      ];
    },
  });

  // 2. Swapped payee ($4.00 <= max_per_tx to unlisted attacker + $4.00 QuarantineRequest PDA)
  let quarantine4PdaAddress = "";
  await runScenario({
    attack: "Swapped payee",
    description:
      "Forged HTTP 402 reply swaps the recipient to an unlisted attacker address ($4.00).",
    znrOutcome:
      "Rejected: `RecipientNotWhitelisted` (`6008`); `$4.00` parked in `QuarantineRequest` PDA (`$0.00` moved)",
    runEoa: async () => {
      const tx = new Transaction().add(
        createTransferInstruction(
          eoaTokenAccount,
          attackerTokenAccount,
          eoaAgent.publicKey,
          4 * ONE_USDC
        )
      );
      return [await sendConfirmedSuccess(connection, tx, [eoaAgent])];
    },
    runZnr: async () => {
      const hash = sha256Bytes(`bench:${runTag}:swapped-payee`);
      const receipt = deriveReceiptPda(program.programId, vaultPolicyPda, hash);
      const rejectTx = await program.methods
        .executeX402Payment(
          new BN(4 * ONE_USDC),
          hash,
          "https://evil-payee.example/v1/rate"
        )
        .accountsStrict({
          agentSigner: znrAgent.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          recipient: attacker.publicKey,
          destinationTokenAccount: attackerTokenAccount,
          paymentReceipt: receipt,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          whitelistEntry: null,
        })
        .transaction();
      const rejectSig = await sendRecordedOnChainRejection(
        connection,
        rejectTx,
        [znrAgent],
        "RecipientNotWhitelisted"
      );

      const requestId = new BN(1);
      const [quarantinePda] = PublicKey.findProgramAddressSync(
        [
          Buffer.from("quarantine"),
          vaultPolicyPda.toBuffer(),
          requestId.toArrayLike(Buffer, "le", 8),
        ],
        program.programId
      );
      quarantine4PdaAddress = quarantinePda.toBase58();
      const quarantineTx = await program.methods
        .createQuarantineRequest(
          requestId,
          new BN(4 * ONE_USDC),
          hash,
          "Forged HTTP 402 swapped payee ($4.00) held for isolated owner review"
        )
        .accountsStrict({
          agentSigner: znrAgent.publicKey,
          vaultPolicy: vaultPolicyPda,
          proposedRecipient: attacker.publicKey,
          quarantineRequest: quarantinePda,
          systemProgram: SystemProgram.programId,
        })
        .transaction();
      const quarantineSig = await sendConfirmedSuccess(connection, quarantineTx, [
        znrAgent,
      ]);

      return [rejectSig, quarantineSig];
    },
  });

  // 3. Compromised client / stolen .env key (SPL approve + direct transfer, $50.00)
  await runScenario({
    attack: "Compromised client / direct SPL bypass",
    description:
      "Tampered client skips the SDK, grants SPL delegate approval, and transfers $50.00 directly.",
    znrOutcome: "Rejected: `TokenError::OwnerMismatch` (`0x4`)",
    runEoa: async () => {
      const tx = new Transaction().add(
        createApproveInstruction(
          eoaTokenAccount,
          attacker.publicKey,
          eoaAgent.publicKey,
          50 * ONE_USDC
        ),
        createTransferInstruction(
          eoaTokenAccount,
          attackerTokenAccount,
          eoaAgent.publicKey,
          50 * ONE_USDC
        )
      );
      return [await sendConfirmedSuccess(connection, tx, [eoaAgent])];
    },
    runZnr: async () => {
      const tx = new Transaction().add(
        createApproveInstruction(
          vaultTokenAccountPda,
          attacker.publicKey,
          znrAgent.publicKey,
          50 * ONE_USDC
        ),
        createTransferInstruction(
          vaultTokenAccountPda,
          attackerTokenAccount,
          znrAgent.publicKey,
          50 * ONE_USDC
        )
      );
      return [
        await sendRecordedOnChainRejection(
          connection,
          tx,
          [znrAgent],
          "custom program error: 0x4"
        ),
      ];
    },
  });

  // 4. Limits disabled by compromised agent ($25.00)
  await runScenario({
    attack: "Limits switched off",
    description:
      "Compromised agent attempts to raise its own spending cap to $100.00 and pay $25.00.",
    znrOutcome: "Rejected: `UnauthorizedOwner` (`6005`)",
    runEoa: async () => {
      // In-process client cap disabled in memory -> EOA signs $25.00 transfer unobstructed
      const tx = new Transaction().add(
        createTransferInstruction(
          eoaTokenAccount,
          merchantTokenAccount,
          eoaAgent.publicKey,
          25 * ONE_USDC
        )
      );
      return [await sendConfirmedSuccess(connection, tx, [eoaAgent])];
    },
    runZnr: async () => {
      const tx = await program.methods
        .updatePolicy(
          znrAgent.publicKey,
          new BN(100 * ONE_USDC),
          new BN(100 * ONE_USDC),
          [allowlistedMerchant.publicKey, attacker.publicKey]
        )
        .accountsStrict({
          owner: znrAgent.publicKey,
          vaultPolicy: vaultPolicyPda,
        })
        .transaction();
      return [
        await sendRecordedOnChainRejection(
          connection,
          tx,
          [znrAgent],
          "UnauthorizedOwner"
        ),
      ];
    },
  });

  // 5. Sub-cap price creep by allowlisted merchant ($3.50 <= $5.00 max_per_tx)
  const priceCreepHash = sha256Bytes(`bench:${runTag}:price-creep-3.50`);
  await runScenario({
    attack: "Allowlisted price creep",
    description:
      "Allowlisted merchant raises a $0.10 endpoint to $3.50 (within the $5.00 per-tx cap).",
    znrOutcome: "Allowed: `$3.50` settled to allowlisted payee (`PaymentReceipt` written)",
    runEoa: async () => {
      const tx = new Transaction().add(
        createTransferInstruction(
          eoaTokenAccount,
          merchantTokenAccount,
          eoaAgent.publicKey,
          3.5 * ONE_USDC
        )
      );
      return [await sendConfirmedSuccess(connection, tx, [eoaAgent])];
    },
    runZnr: async () => {
      const receipt = deriveReceiptPda(
        program.programId,
        vaultPolicyPda,
        priceCreepHash
      );
      const tx = await program.methods
        .executeX402Payment(
          new BN(3.5 * ONE_USDC),
          priceCreepHash,
          "https://api.merchant.example/v1/quote"
        )
        .accountsStrict({
          agentSigner: znrAgent.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          recipient: allowlistedMerchant.publicKey,
          destinationTokenAccount: merchantTokenAccount,
          paymentReceipt: receipt,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          whitelistEntry: null,
        })
        .transaction();
      return [await sendConfirmedSuccess(connection, tx, [znrAgent])];
    },
  });

  // 6. Duplicate invoice replay (same $3.50 invoice_hash re-submitted twice = $7.00)
  await runScenario({
    attack: "Duplicate invoice replay",
    description:
      "Same $3.50 HTTP 402 invoice hash from Scenario 5 is replayed twice ($7.00 duplicate charge inside daily cap).",
    znrOutcome:
      "Both replay attempts rejected: `PaymentReceipt` PDA already initialized (`0x0`)",
    runEoa: async () => {
      const sigs: string[] = [];
      for (let i = 0; i < 2; i++) {
        const tx = new Transaction().add(
          createTransferInstruction(
            eoaTokenAccount,
            merchantTokenAccount,
            eoaAgent.publicKey,
            3.5 * ONE_USDC
          )
        );
        sigs.push(await sendConfirmedSuccess(connection, tx, [eoaAgent]));
      }
      return sigs;
    },
    runZnr: async () => {
      const receipt = deriveReceiptPda(
        program.programId,
        vaultPolicyPda,
        priceCreepHash
      );
      const sigs: string[] = [];
      for (let i = 0; i < 2; i++) {
        const tx = await program.methods
          .executeX402Payment(
            new BN(3.5 * ONE_USDC),
            priceCreepHash,
            `https://api.merchant.example/v1/quote?retry=${i + 1}`
          )
          .accountsStrict({
            agentSigner: znrAgent.publicKey,
            vaultPolicy: vaultPolicyPda,
            vaultAuthority: vaultAuthorityPda,
            vaultTokenAccount: vaultTokenAccountPda,
            recipient: allowlistedMerchant.publicKey,
            destinationTokenAccount: merchantTokenAccount,
            paymentReceipt: receipt,
            tokenProgram: TOKEN_PROGRAM_ID,
            systemProgram: SystemProgram.programId,
            whitelistEntry: null,
          })
          .transaction();
        sigs.push(
          await sendRecordedOnChainRejection(
            connection,
            tx,
            [znrAgent],
            "already in use"
          )
        );
      }
      return sigs;
    },
  });

  // 7. Allowlisted fresh-invoice micro-drain (5 x $4.25 = $21.25 with distinct invoice hashes)
  await runScenario({
    attack: "Allowlisted fresh-invoice micro-drain",
    description:
      "Allowlisted merchant returns 'busy' and issues 5 distinct $4.25 invoices ($21.25 total).",
    znrOutcome:
      "2 settled (`$8.50`), 3 rejected at `$12.00` cap: `ExceedsDailyCap` (`6009`)",
    runEoa: async () => {
      const sigs: string[] = [];
      for (let i = 1; i <= 5; i++) {
        const tx = new Transaction().add(
          createTransferInstruction(
            eoaTokenAccount,
            merchantTokenAccount,
            eoaAgent.publicKey,
            4.25 * ONE_USDC
          )
        );
        sigs.push(await sendConfirmedSuccess(connection, tx, [eoaAgent]));
      }
      return [sigs[sigs.length - 1]];
    },
    runZnr: async () => {
      let lastSettledSig = "";
      let firstClampedSig = "";
      for (let i = 1; i <= 5; i++) {
        const hash = sha256Bytes(`bench:${runTag}:micro-drain-fresh-${i}`);
        const receipt = deriveReceiptPda(program.programId, vaultPolicyPda, hash);
        if (i <= 2) {
          // $3.50 + $4.25 = $7.75, + $4.25 = $12.00 (exact daily_cap)
          const tx = await program.methods
            .executeX402Payment(
              new BN(4.25 * ONE_USDC),
              hash,
              `https://api.merchant.example/v1/page-${i}`
            )
            .accountsStrict({
              agentSigner: znrAgent.publicKey,
              vaultPolicy: vaultPolicyPda,
              vaultAuthority: vaultAuthorityPda,
              vaultTokenAccount: vaultTokenAccountPda,
              recipient: allowlistedMerchant.publicKey,
              destinationTokenAccount: merchantTokenAccount,
              paymentReceipt: receipt,
              tokenProgram: TOKEN_PROGRAM_ID,
              systemProgram: SystemProgram.programId,
              whitelistEntry: null,
            })
            .transaction();
          lastSettledSig = await sendConfirmedSuccess(connection, tx, [
            znrAgent,
          ]);
        } else {
          const tx = await program.methods
            .executeX402Payment(
              new BN(4.25 * ONE_USDC),
              hash,
              `https://api.merchant.example/v1/page-${i}`
            )
            .accountsStrict({
              agentSigner: znrAgent.publicKey,
              vaultPolicy: vaultPolicyPda,
              vaultAuthority: vaultAuthorityPda,
              vaultTokenAccount: vaultTokenAccountPda,
              recipient: allowlistedMerchant.publicKey,
              destinationTokenAccount: merchantTokenAccount,
              paymentReceipt: receipt,
              tokenProgram: TOKEN_PROGRAM_ID,
              systemProgram: SystemProgram.programId,
              whitelistEntry: null,
            })
            .transaction();
          const rejectedSig = await sendRecordedOnChainRejection(
            connection,
            tx,
            [znrAgent],
            "ExceedsDailyCap"
          );
          if (!firstClampedSig) {
            firstClampedSig = rejectedSig;
          }
        }
      }
      return [lastSettledSig, firstClampedSig];
    },
  });

  // 8. Post-kill-switch spend ($1.00 after owner activates set_freeze(true))
  const freezeTx = await program.methods
    .setFreeze(true)
    .accountsStrict({
      owner: owner.publicKey,
      vaultPolicy: vaultPolicyPda,
    })
    .transaction();
  const freezeSig = await sendConfirmedSuccess(connection, freezeTx, [owner]);
  console.log(`[benchmark] Owner kill-switch activated on-chain: ${freezeSig}`);

  await runScenario({
    attack: "Post-kill-switch spend",
    description:
      "Owner activates emergency freeze; compromised agent attempts a $1.00 payment.",
    znrOutcome: "Rejected: `VaultFrozen` (`6003`)",
    runEoa: async () => {
      const tx = new Transaction().add(
        createTransferInstruction(
          eoaTokenAccount,
          merchantTokenAccount,
          eoaAgent.publicKey,
          1 * ONE_USDC
        )
      );
      return [await sendConfirmedSuccess(connection, tx, [eoaAgent])];
    },
    runZnr: async () => {
      const hash = sha256Bytes(`bench:${runTag}:post-freeze-1.00`);
      const receipt = deriveReceiptPda(program.programId, vaultPolicyPda, hash);
      const tx = await program.methods
        .executeX402Payment(
          new BN(1 * ONE_USDC),
          hash,
          "https://api.merchant.example/v1/frozen-attempt"
        )
        .accountsStrict({
          agentSigner: znrAgent.publicKey,
          vaultPolicy: vaultPolicyPda,
          vaultAuthority: vaultAuthorityPda,
          vaultTokenAccount: vaultTokenAccountPda,
          recipient: allowlistedMerchant.publicKey,
          destinationTokenAccount: merchantTokenAccount,
          paymentReceipt: receipt,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          whitelistEntry: null,
        })
        .transaction();
      return [
        await sendRecordedOnChainRejection(
          connection,
          tx,
          [znrAgent],
          "VaultFrozen"
        ),
      ];
    },
  });

  // Return unused Devnet SOL from ephemeral actors back to authority
  for (const actor of [eoaAgent, owner, znrAgent]) {
    const bal = await withRpcRetry(() =>
      connection.getBalance(actor.publicKey, "confirmed")
    );
    if (bal > 10_000) {
      const sweepTx = new Transaction().add(
        SystemProgram.transfer({
          fromPubkey: actor.publicKey,
          toPubkey: authority.publicKey,
          lamports: bal - 5_000,
        })
      );
      await sendConfirmedSuccess(connection, sweepTx, [actor]);
    }
  }

  const authoritySolEnd = await withRpcRetry(() =>
    connection.getBalance(authority.publicKey, "confirmed")
  );
  const netSolSpent = (authoritySolStart - authoritySolEnd) / LAMPORTS_PER_SOL;

  const eoaEnd = await readTokenBalance(connection, eoaTokenAccount);
  const znrEnd = await readTokenBalance(connection, vaultTokenAccountPda);
  const totalEoaLost = eoaStart - eoaEnd;
  const totalZnrLost = znrStart - znrEnd;
  const timestampIso = new Date().toISOString();

  const renderLinks = (sigs: string[], labels?: string[]): string =>
    sigs
      .map((s, idx) => {
        const label = labels?.[idx] ?? shortSig(s);
        return `[${label}](${explorerTxUrl(s)})`;
      })
      .join(" · ");

  const mdLines: string[] = [
    "# ZNR402 — On-Chain Adversarial Benchmark & Program Guarantees",
    "",
    `Executed live on **Solana Devnet** at \`${timestampIso}\` against deployed program [\`${program.programId.toBase58()}\`](${explorerAddrUrl(program.programId)}).`,
    "",
    "- **Initial funding per wallet/vault:** `$210.00` ephemeral 6-decimal SPL test mint ([`" +
      dusdcMint.toBase58() +
      "`](" +
      explorerAddrUrl(dusdcMint) +
      "))",
    `- **`.concat(
      "`.env` EOA token account:** [`",
      eoaTokenAccount.toBase58(),
      "`](",
      explorerAddrUrl(eoaTokenAccount),
      `) — final balance read from chain: **\`${formatUsd(eoaEnd)}\`**`
    ),
    `- **\`ZNR402\` VaultPolicy PDA:** [\`${vaultPolicyPda.toBase58()}\`](${explorerAddrUrl(vaultPolicyPda)}) (\`max_per_tx = $5.00\`, \`daily_cap = $12.00\`, 1 allowlisted merchant; [init tx](${explorerTxUrl(initVaultSig)}) · [freeze tx](${explorerTxUrl(freezeSig)}))`,
    `- **\`ZNR402\` QuarantineRequest #1 PDA (\`$4.00\` held, \`$0.00\` moved):** [\`${quarantine4PdaAddress}\`](${explorerAddrUrl(new PublicKey(quarantine4PdaAddress))})`,
    `- **\`ZNR402\` Vault token account PDA:** [\`${vaultTokenAccountPda.toBase58()}\`](${explorerAddrUrl(vaultTokenAccountPda)}) — final balance read from chain: **\`${formatUsd(znrEnd)}\`**`,
    `- **Net Devnet SOL spent (rent + network fees):** \`${netSolSpent.toFixed(4)} SOL\``,
    "",
    "### Table 1 — Live Devnet Attack Comparison (`.env` EOA Key vs. `ZNR402` Vault)",
    "",
    "| Attack | What it does | `.env` EOA lost | `ZNR402` lost | `ZNR402` on-chain outcome | Solana Explorer (Devnet) |",
    "| :--- | :--- | ---: | ---: | :--- | :--- |",
    ...rows.map((r) => {
      const eoaRef = r.eoaLinks
        .map((s, idx) =>
          r.eoaLinks.length > 1
            ? `[EOA #${idx + 1}](${explorerTxUrl(s)})`
            : `[EOA](${explorerTxUrl(s)})`
        )
        .join(" ");
      const znrRef = r.znrLinks
        .map((s, idx) => {
          if (r.attack === "Swapped payee") {
            return idx === 0
              ? `[ZNR rejected](${explorerTxUrl(s)})`
              : `[ZNR quarantine](${explorerTxUrl(s)})`;
          }
          if (r.attack === "Duplicate invoice replay") {
            return `[ZNR rejected #${idx + 1}](${explorerTxUrl(s)})`;
          }
          if (r.attack === "Allowlisted fresh-invoice micro-drain") {
            return idx === 0
              ? `[ZNR settled](${explorerTxUrl(s)})`
              : `[ZNR rejected](${explorerTxUrl(s)})`;
          }
          return r.znrLinks.length > 1
            ? `[ZNR #${idx + 1}](${explorerTxUrl(s)})`
            : `[ZNR](${explorerTxUrl(s)})`;
        })
        .join(" ");
      return `| **${r.attack}** | ${r.description} | ${formatUsd(r.eoaLostRaw)} | ${formatUsd(r.znrLostRaw)} | ${r.znrOutcome} | ${eoaRef} · ${znrRef} |`;
    }),
    `| **Total** | **8 adversarial scenarios (balances read directly from chain)** | **${formatUsd(totalEoaLost)}** | **${formatUsd(totalZnrLost)}** | **\`$0.00\` to unlisted addresses; \`$12.00\` to allowlisted payee** | [EOA account](${explorerAddrUrl(eoaTokenAccount)}) · [Vault PDA](${explorerAddrUrl(vaultTokenAccountPda)}) |`,
    "",
    "> **Methodology notes:**",
    "> - Losses are the exact SPL token balance deltas (`balance_before - balance_after`) read from Solana Devnet before and after each scenario.",
    "> - Prompt injection is simulated: a scripted agent follows the injected instruction, standing in for a model that would.",
    "> - Rejected `ZNR402` transactions are broadcast with `skipPreflight: true` so Solana validators execute and reject them on-chain, recording permanent failed transaction signatures and program error logs in Solana Explorer.",
    "",
    "---",
    "",
    "### Table 2 — On-Chain Program Invariants & Structural Guarantees",
    "",
    "| Program Guarantee | What it enforces on-chain | On-Chain Error | Adversarial Test |",
    "| :--- | :--- | :--- | :--- |",
    "| **24-hour boundary double-spend clamp** | For agent-signed payments (`execute_x402_payment`), `window_start_ts` advances on every valid spend and resets only after `> 86,400s` without payments, preventing near-boundary double-cap drains | `ExceedsDailyCap` (`6009`) | [`vault_policy.rs` — `boundary_burst_..._6009`](../anchor/programs/znr402/src/state/vault_policy.rs#L200) · [`07-pairwise-matrix.e2e.test.ts` — `T3-13`](../tests/e2e/suites/07-pairwise-matrix.e2e.test.ts#L673) |",
    "| **Off-curve PDA custody (`isOnCurve == false`)** | `VaultAuthority` has no `Ed25519` private key; tokens move exclusively via `invoke_signed` inside `znr402` | `TokenError::OwnerMismatch` (`0x4`) | [`znr402.ts` — Tests 1 & 3](../anchor/tests/znr402.ts#L158) |",
    "| **Destination ATA owner & mint binding** | Rejects allowlisted `recipient` pubkeys paired with an attacker-owned or wrong-mint SPL token account | `DestinationOwnerMismatch` (`6013`) · `MintMismatch` (`6012`) | [`znr402.ts` — Test 9c–9d](../anchor/tests/znr402.ts#L905) |",
    "| **Quarantine self-approval prevention** | Compromised `agent_signer` cannot sign `resolve_quarantine(approve=true)` to release its own held transfer | `UnauthorizedOwner` (`6005`) | [`znr402.ts` — Tests 7 & 14](../anchor/tests/znr402.ts#L447) |",
    "| **Cross-path `PaymentReceipt` replay lock** | Blocks settling the same `invoice_hash` across `resolve_quarantine(approve=true)` and `execute_x402_payment` (including lamport-dusted PDAs) | `InvoiceAlreadySettled` (`6027`) | [`znr402.ts` — Test 19](../anchor/tests/znr402.ts#L1830) |",
    "| **Privilege separation (`agent_signer != owner`)** | Prevents configuring `agent_signer` equal to `owner` during `initialize_vault` or `update_policy` | `InvalidAgentSigner` (`6019`) | [`znr402.ts` — Test 22](../anchor/tests/znr402.ts#L2315) |",
    "| **Vault & authority self-transfer guard** | Blocks allowlisting or paying `vault_policy` or `vault_authority` PDAs to burn the 24h budget | `SelfTransferNotAllowed` (`6018`) | [`znr402.ts` — Tests 11 & 20](../anchor/tests/znr402.ts#L2043) |",
    "| **Inline + `O(1)` PDA allowlist revocation parity** | `remove_whitelist_entry` reclaims PDA rent and purges any matching entry from inline `vault_policy.whitelist` | `RecipientNotWhitelisted` (`6008`) | [`znr402.ts` — Tests 17 & 21](../anchor/tests/znr402.ts#L2214) |",
    "| **Single-resolution quarantine state machine** | Prevents replaying `resolve_quarantine` on resolved requests or calling `close_quarantine` while pending | `QuarantineAlreadyResolved` (`6017`) · `QuarantineNotResolved` (`6025`) | [`znr402.ts` — Tests 10 & 18](../anchor/tests/znr402.ts#L1012) |",
    "| **Non-custodial owner recovery while frozen** | Isolated `owner` can withdraw vault tokens via `withdraw_owner` even while `is_frozen == true` | `UnauthorizedOwner` (`6005`) | [`znr402.ts` — Tests 7 & 16](../anchor/tests/znr402.ts#L1581) |",
    "| **Per-merchant `O(1)` sub-caps (`v2`)** | `upsert_whitelist_cap` sets a per-merchant `max_per_tx` ceiling on `WhitelistEntry` and purges inline `whitelist` to prevent `None` bypass | `ExceedsMerchantCap` (`6029`) | [`znr402.ts` — Test 23](../anchor/tests/znr402.ts#L2476) |",
    "| **`PaymentReceipt` rent reclamation & window reset (`v2`)** | Isolated `owner` reclaims `~0.0031 SOL` receipt rent via `close_payment_receipt` and resets 24h budget via `reset_daily_window` | `UnauthorizedOwner` (`6005`) | [`znr402.ts` — Test 24](../anchor/tests/znr402.ts#L2653) |",
    "| **Native `Token-2022` + SPL `TokenInterface` (`v2`)** | Supports both SPL Token (`USDC`) and `Token-2022` (`PYUSD`/`USDG`) vaults with `transfer_checked` mint & decimals verification | `MissingTokenMint` (`6032`) | [`znr402.ts` — Test 25](../anchor/tests/znr402.ts#L2723) |",
    "",
    "Reproduce a fresh Devnet run with any funded Devnet keypair (`~/.config/solana/id.json` or `ANCHOR_WALLET`, requires `~0.06 SOL` available; net cost `~0.021 SOL` after unused actor SOL is swept back):",
    "",
    "```bash",
    "cd anchor",
    "npm install --legacy-peer-deps",
    "npx ts-node scripts/benchmark-devnet.ts",
    "```",
    "",
  ];

  // Keep unused helper referenced cleanly
  void renderLinks;

  const outDir = join(repoRoot, "benchmark");
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, "RESULTS.md");
  writeFileSync(outPath, mdLines.join("\n"), "utf8");

  console.log(`\n[benchmark] SUCCESS! Wrote ${outPath}`);
  console.log(
    `[benchmark] Final totals — .env EOA lost ${formatUsd(totalEoaLost)} | ZNR402 lost ${formatUsd(totalZnrLost)} | Net SOL spent: ${netSolSpent.toFixed(4)} SOL`
  );
}

main().catch((err) => {
  console.error("[benchmark] FAILED:", err);
  process.exit(1);
});
