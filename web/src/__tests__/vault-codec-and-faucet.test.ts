import * as anchorPkg from "@coral-xyz/anchor";
import { AEGIS402_IDL, ZNR402_IDL } from "@znr402/mcp/idl";
import { deriveVaultAddresses } from "@znr402/mcp/pda";
import { AEGIS402_PROGRAM_ID } from "@znr402/mcp/types";
import {
  Connection,
  Keypair,
  PublicKey,
  SYSVAR_RENT_PUBKEY,
  SystemProgram,
} from "@solana/web3.js";
import bs58 from "bs58";
import { beforeEach, describe, expect, it } from "vitest";
import { POST as faucetPostHandler } from "@/app/api/faucet/route";
import { formatTokenUnits, parseTokenUnits } from "@/lib/format";
import {
  checkFaucetRateLimit,
  deriveDeterministicSubKeypair,
  loadFaucetRuntimeAssets,
  resetFaucetRateLimitsForTests,
} from "@/lib/server/faucet";
import {
  SPL_TOKEN_PROGRAM_ID,
  buildAddWhitelistEntryInstruction,
  buildCloseQuarantineInstruction,
  buildCreateQuarantineRequestInstruction,
  buildExecuteX402PaymentInstruction,
  buildInitializeVaultInstruction,
  buildRemoveWhitelistEntryInstruction,
  buildResolveQuarantineInstruction,
  buildSetFreezeInstruction,
  buildUpdatePolicyInstruction,
  buildWithdrawOwnerInstruction,
  computeRemainingDailyBudget,
  decodeSplTokenAccount,
  decodeVaultPolicyAccount,
  decodeWhitelistEntryAccount,
  deriveQuarantinePdaBrowser,
  deriveReceiptPdaBrowser,
  deriveWhitelistEntryPdaBrowser,
  encodeAddWhitelistEntryData,
  encodeInitializeVaultData,
  encodeRemoveWhitelistEntryData,
  encodeSetFreezeData,
  encodeUpdatePolicyData,
  encodeWithdrawOwnerData,
} from "@/lib/vault-codec";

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

describe("ZNR402 Vault Borsh Codec (Byte-for-Byte Anchor IDL Equivalence)", () => {
  const ixCoder = new BorshInstructionCoder(
    AEGIS402_IDL as unknown as anchorPkg.Idl,
  );
  const accountsCoder = new BorshAccountsCoder(
    AEGIS402_IDL as unknown as anchorPkg.Idl,
  );

  it("matches Anchor BorshInstructionCoder byte-for-byte across all 6 owner instructions", async () => {
    const agentSigner = Keypair.generate().publicKey;
    const m1 = Keypair.generate().publicKey;
    const m2 = Keypair.generate().publicKey;

    const initEncoded = encodeInitializeVaultData({
      vaultName: "prod-agent-01",
      agentSigner,
      maxPerTx: 5_000_000n,
      dailyCap: 25_000_000n,
      initialWhitelist: [m1, m2],
    });
    const anchorInit = ixCoder.encode("initialize_vault", {
      vault_name: "prod-agent-01",
      agent_signer: agentSigner,
      max_per_tx: new BN("5000000"),
      daily_cap: new BN("25000000"),
      initial_whitelist: [m1, m2],
    });
    expect(Buffer.from(initEncoded)).toEqual(anchorInit);

    const updateEncoded = encodeUpdatePolicyData({
      newAgentSigner: agentSigner,
      newMaxPerTx: 10_000_000n,
      newDailyCap: 50_000_000n,
      newWhitelist: [m1],
    });
    const anchorUpdate = ixCoder.encode("update_policy", {
      new_agent_signer: agentSigner,
      new_max_per_tx: new BN("10000000"),
      new_daily_cap: new BN("50000000"),
      new_whitelist: [m1],
    });
    expect(Buffer.from(updateEncoded)).toEqual(anchorUpdate);

    expect(Buffer.from(encodeSetFreezeData(true))).toEqual(
      ixCoder.encode("set_freeze", { is_frozen: true }),
    );
    expect(Buffer.from(encodeSetFreezeData(false))).toEqual(
      ixCoder.encode("set_freeze", { is_frozen: false }),
    );

    expect(Buffer.from(encodeWithdrawOwnerData(42_500_000n))).toEqual(
      ixCoder.encode("withdraw_owner", { amount: new BN("42500000") }),
    );

    expect(Buffer.from(encodeAddWhitelistEntryData(m1))).toEqual(
      ixCoder.encode("add_whitelist_entry", { recipient: m1 }),
    );
    expect(Buffer.from(encodeRemoveWhitelistEntryData())).toEqual(
      ixCoder.encode("remove_whitelist_entry", {}),
    );

    const wlEncoded = await accountsCoder.encode("WhitelistEntry", {
      vault_policy: agentSigner,
      recipient: m2,
      added_at: new BN("1764000123"),
      bump: 252,
    });
    const wlDecoded = decodeWhitelistEntryAccount(new Uint8Array(wlEncoded));
    expect(wlDecoded.vaultPolicy.toBase58()).toBe(agentSigner.toBase58());
    expect(wlDecoded.recipient.toBase58()).toBe(m2.toBase58());
    expect(wlDecoded.addedAt).toBe(1764000123n);
    expect(wlDecoded.bump).toBe(252);
  });

  it("matches Anchor Program.methods accountsStrict keys (pubkey, isSigner, isWritable) and data across all 10 instructions (W-01)", async () => {
    const owner = Keypair.generate().publicKey;
    const agentSigner = Keypair.generate().publicKey;
    const tokenMint = Keypair.generate().publicKey;
    const merchant = Keypair.generate().publicKey;
    const ownerTokenAccount = Keypair.generate().publicKey;
    const destinationTokenAccount = Keypair.generate().publicKey;
    const invoiceHash = Uint8Array.from({ length: 32 }, (_, i) => (i + 3) & 0xff);

    const derived = deriveVaultAddresses(
      owner,
      "parity-vault",
      AEGIS402_PROGRAM_ID,
    );
    const [whitelistEntry] = deriveWhitelistEntryPdaBrowser(
      derived.vaultPolicy,
      merchant,
      AEGIS402_PROGRAM_ID,
    );
    const [paymentReceipt] = deriveReceiptPdaBrowser(
      derived.vaultPolicy,
      invoiceHash,
      AEGIS402_PROGRAM_ID,
    );
    const [quarantineRequest] = deriveQuarantinePdaBrowser(
      derived.vaultPolicy,
      1n,
      AEGIS402_PROGRAM_ID,
    );

    const provider = new AnchorProvider(
      new Connection("https://api.devnet.solana.com", "confirmed"),
      {
        publicKey: owner,
        signTransaction: async (tx) => tx,
        signAllTransactions: async (txs) => txs,
      },
      { commitment: "confirmed" },
    );
    const program = new Program(
      ZNR402_IDL as unknown as anchorPkg.Idl,
      provider,
    );

    const assertKeyParity = (
      actual: { keys: Array<{ pubkey: PublicKey; isSigner: boolean; isWritable: boolean }>; data: Buffer },
      expected: { keys: Array<{ pubkey: PublicKey; isSigner: boolean; isWritable: boolean }>; data: Buffer },
    ) => {
      expect(actual.data).toEqual(expected.data);
      expect(actual.keys.length).toBe(expected.keys.length);
      for (let i = 0; i < expected.keys.length; i++) {
        expect(actual.keys[i]!.pubkey.toBase58()).toBe(
          expected.keys[i]!.pubkey.toBase58(),
        );
        expect(actual.keys[i]!.isSigner).toBe(expected.keys[i]!.isSigner);
        expect(actual.keys[i]!.isWritable).toBe(expected.keys[i]!.isWritable);
      }
    };

    // 1. initialize_vault
    assertKeyParity(
      buildInitializeVaultInstruction({
        owner,
        tokenMint,
        vaultName: "parity-vault",
        agentSigner,
        maxPerTx: 5_000_000n,
        dailyCap: 25_000_000n,
        initialWhitelist: [merchant],
        programId: AEGIS402_PROGRAM_ID,
      }),
      await program.methods
        .initializeVault!(
          "parity-vault",
          agentSigner,
          new BN("5000000"),
          new BN("25000000"),
          [merchant],
        )
        .accountsStrict({
          owner,
          tokenMint,
          vaultPolicy: derived.vaultPolicy,
          vaultAuthority: derived.vaultAuthority,
          vaultTokenAccount: derived.vaultTokenAccount,
          tokenProgram: SPL_TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          rent: SYSVAR_RENT_PUBKEY,
        })
        .instruction(),
    );

    // 2. update_policy
    assertKeyParity(
      buildUpdatePolicyInstruction({
        owner,
        vaultPolicy: derived.vaultPolicy,
        newAgentSigner: agentSigner,
        newMaxPerTx: 6_000_000n,
        newDailyCap: 30_000_000n,
        newWhitelist: [merchant],
        programId: AEGIS402_PROGRAM_ID,
      }),
      await program.methods
        .updatePolicy!(
          agentSigner,
          new BN("6000000"),
          new BN("30000000"),
          [merchant],
        )
        .accountsStrict({
          owner,
          vaultPolicy: derived.vaultPolicy,
        })
        .instruction(),
    );

    // 3. set_freeze
    assertKeyParity(
      buildSetFreezeInstruction({
        owner,
        vaultPolicy: derived.vaultPolicy,
        isFrozen: true,
        programId: AEGIS402_PROGRAM_ID,
      }),
      await program.methods
        .setFreeze!(true)
        .accountsStrict({
          owner,
          vaultPolicy: derived.vaultPolicy,
        })
        .instruction(),
    );

    // 4. withdraw_owner
    assertKeyParity(
      buildWithdrawOwnerInstruction({
        owner,
        vaultPolicy: derived.vaultPolicy,
        vaultAuthority: derived.vaultAuthority,
        vaultTokenAccount: derived.vaultTokenAccount,
        ownerTokenAccount,
        amount: 2_000_000n,
        programId: AEGIS402_PROGRAM_ID,
      }),
      await program.methods
        .withdrawOwner!(new BN("2000000"))
        .accountsStrict({
          owner,
          vaultPolicy: derived.vaultPolicy,
          vaultAuthority: derived.vaultAuthority,
          vaultTokenAccount: derived.vaultTokenAccount,
          ownerTokenAccount,
          tokenProgram: SPL_TOKEN_PROGRAM_ID,
        })
        .instruction(),
    );

    // 5. add_whitelist_entry
    assertKeyParity(
      buildAddWhitelistEntryInstruction({
        owner,
        vaultPolicy: derived.vaultPolicy,
        whitelistEntry,
        recipient: merchant,
        programId: AEGIS402_PROGRAM_ID,
      }),
      await program.methods
        .addWhitelistEntry!(merchant)
        .accountsStrict({
          owner,
          vaultPolicy: derived.vaultPolicy,
          whitelistEntry,
          systemProgram: SystemProgram.programId,
        })
        .instruction(),
    );

    // 6. remove_whitelist_entry (W-01: vaultPolicy MUST be isWritable: true)
    const removeIx = buildRemoveWhitelistEntryInstruction({
      owner,
      vaultPolicy: derived.vaultPolicy,
      whitelistEntry,
      programId: AEGIS402_PROGRAM_ID,
    });
    expect(removeIx.keys[1]?.isWritable).toBe(true);
    assertKeyParity(
      removeIx,
      await program.methods
        .removeWhitelistEntry!()
        .accountsStrict({
          owner,
          vaultPolicy: derived.vaultPolicy,
          whitelistEntry,
        })
        .instruction(),
    );

    // 7. execute_x402_payment (None and Some)
    assertKeyParity(
      buildExecuteX402PaymentInstruction({
        agentSigner,
        vaultPolicy: derived.vaultPolicy,
        vaultAuthority: derived.vaultAuthority,
        vaultTokenAccount: derived.vaultTokenAccount,
        recipient: merchant,
        destinationTokenAccount,
        paymentReceipt,
        amount: 2_000_000n,
        invoiceHash,
        resourceUri: "/api/x402/alpha-feed",
        whitelistEntry: null,
        programId: AEGIS402_PROGRAM_ID,
      }),
      await program.methods
        .executeX402Payment!(
          new BN("2000000"),
          Array.from(invoiceHash),
          "/api/x402/alpha-feed",
        )
        .accountsStrict({
          agentSigner,
          vaultPolicy: derived.vaultPolicy,
          vaultAuthority: derived.vaultAuthority,
          vaultTokenAccount: derived.vaultTokenAccount,
          recipient: merchant,
          destinationTokenAccount,
          paymentReceipt,
          tokenProgram: SPL_TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          whitelistEntry: null as unknown as PublicKey,
        })
        .instruction(),
    );

    assertKeyParity(
      buildExecuteX402PaymentInstruction({
        agentSigner,
        vaultPolicy: derived.vaultPolicy,
        vaultAuthority: derived.vaultAuthority,
        vaultTokenAccount: derived.vaultTokenAccount,
        recipient: merchant,
        destinationTokenAccount,
        paymentReceipt,
        amount: 2_000_000n,
        invoiceHash,
        resourceUri: "/api/x402/alpha-feed",
        whitelistEntry,
        programId: AEGIS402_PROGRAM_ID,
      }),
      await program.methods
        .executeX402Payment!(
          new BN("2000000"),
          Array.from(invoiceHash),
          "/api/x402/alpha-feed",
        )
        .accountsStrict({
          agentSigner,
          vaultPolicy: derived.vaultPolicy,
          vaultAuthority: derived.vaultAuthority,
          vaultTokenAccount: derived.vaultTokenAccount,
          recipient: merchant,
          destinationTokenAccount,
          paymentReceipt,
          tokenProgram: SPL_TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          whitelistEntry,
        })
        .instruction(),
    );

    // 8. create_quarantine_request
    assertKeyParity(
      buildCreateQuarantineRequestInstruction({
        agentSigner,
        vaultPolicy: derived.vaultPolicy,
        proposedRecipient: merchant,
        quarantineRequest,
        requestId: 1n,
        amount: 98_000_000n,
        invoiceHash,
        reason: "exceeds cap",
        programId: AEGIS402_PROGRAM_ID,
      }),
      await program.methods
        .createQuarantineRequest!(
          new BN("1"),
          new BN("98000000"),
          Array.from(invoiceHash),
          "exceeds cap",
        )
        .accountsStrict({
          agentSigner,
          vaultPolicy: derived.vaultPolicy,
          proposedRecipient: merchant,
          quarantineRequest,
          systemProgram: SystemProgram.programId,
        })
        .instruction(),
    );

    // 9. resolve_quarantine
    assertKeyParity(
      buildResolveQuarantineInstruction({
        owner,
        vaultPolicy: derived.vaultPolicy,
        vaultAuthority: derived.vaultAuthority,
        vaultTokenAccount: derived.vaultTokenAccount,
        quarantineRequest,
        destinationTokenAccount,
        approve: false,
        freezeAgentOnReject: true,
        invoiceHash,
        programId: AEGIS402_PROGRAM_ID,
      }),
      await program.methods
        .resolveQuarantine!(false, true)
        .accountsStrict({
          owner,
          vaultPolicy: derived.vaultPolicy,
          vaultAuthority: derived.vaultAuthority,
          vaultTokenAccount: derived.vaultTokenAccount,
          quarantineRequest,
          destinationTokenAccount,
          tokenProgram: SPL_TOKEN_PROGRAM_ID,
          paymentReceipt,
          systemProgram: SystemProgram.programId,
        })
        .instruction(),
    );

    // 10. close_quarantine
    assertKeyParity(
      buildCloseQuarantineInstruction({
        owner,
        vaultPolicy: derived.vaultPolicy,
        quarantineRequest,
        programId: AEGIS402_PROGRAM_ID,
      }),
      await program.methods
        .closeQuarantine!()
        .accountsStrict({
          owner,
          vaultPolicy: derived.vaultPolicy,
          quarantineRequest,
        })
        .instruction(),
    );
  });

  it("decodes Anchor BorshAccountsCoder VaultPolicy payloads, enforces fatal UTF-8 & canonical bools (R1-B2), and validates 165-byte SPL Token accounts (R1-B1)", async () => {
    const owner = Keypair.generate().publicKey;
    const agentSigner = Keypair.generate().publicKey;
    const tokenMint = Keypair.generate().publicKey;
    const vaultTokenAccount = Keypair.generate().publicKey;
    const merchant = Keypair.generate().publicKey;

    const encodedBuf = await accountsCoder.encode("VaultPolicy", {
      owner,
      agent_signer: agentSigner,
      token_mint: tokenMint,
      vault_token_account: vaultTokenAccount,
      vault_name: "judge-vault",
      max_per_tx: new BN("5000000"),
      daily_cap: new BN("25000000"),
      spent_in_window: new BN("7500000"),
      window_start_ts: new BN("1700000000"),
      is_frozen: false,
      whitelist: [merchant],
      total_settled: new BN("12500000"),
      quarantine_count: new BN("2"),
      policy_bump: 254,
      authority_bump: 253,
    });

    const decoded = decodeVaultPolicyAccount(new Uint8Array(encodedBuf));
    expect(decoded.owner.toBase58()).toBe(owner.toBase58());
    expect(decoded.agentSigner.toBase58()).toBe(agentSigner.toBase58());
    expect(decoded.tokenMint.toBase58()).toBe(tokenMint.toBase58());
    expect(decoded.vaultTokenAccount.toBase58()).toBe(
      vaultTokenAccount.toBase58(),
    );
    expect(decoded.vaultName).toBe("judge-vault");
    expect(decoded.maxPerTx).toBe(5_000_000n);
    expect(decoded.dailyCap).toBe(25_000_000n);
    expect(decoded.spentInWindow).toBe(7_500_000n);
    expect(decoded.windowStartTs).toBe(1_700_000_000n);
    expect(decoded.isFrozen).toBe(false);
    expect(decoded.whitelist.map((k) => k.toBase58())).toEqual([
      merchant.toBase58(),
    ]);
    expect(decoded.totalSettled).toBe(12_500_000n);
    expect(decoded.quarantineCount).toBe(2n);
    expect(decoded.policyBump).toBe(254);
    expect(decoded.authorityBump).toBe(253);

    // R1-B2: non-canonical boolean byte (2) in is_frozen throws
    const badBoolBuf = new Uint8Array(encodedBuf);
    const isFrozenOffset = 8 + 32 * 4 + 4 + "judge-vault".length + 8 * 4;
    badBoolBuf[isFrozenOffset] = 2;
    expect(() => decodeVaultPolicyAccount(badBoolBuf)).toThrow(
      /invalid boolean byte/i,
    );

    // R1-B2: invalid UTF-8 byte in vault_name throws
    const badUtf8Buf = new Uint8Array(encodedBuf);
    badUtf8Buf[8 + 32 * 4 + 4] = 0xff;
    expect(() => decodeVaultPolicyAccount(badUtf8Buf)).toThrow(/utf-8/i);

    // R1-B1: SPL Token account must be >= 165 bytes and state 1 or 2
    expect(() => decodeSplTokenAccount(new Uint8Array(72))).toThrow(/165/);
    const uninitializedSpl = new Uint8Array(165);
    uninitializedSpl[108] = 0; // AccountState::Uninitialized
    expect(() => decodeSplTokenAccount(uninitializedSpl)).toThrow(
      /invalid spl tokenaccount state/i,
    );

    // Inside active 24h window (including exact 86_400s boundary) -> 25.00 - 7.50 = 17.50 dUSDC
    expect(computeRemainingDailyBudget(decoded, 1_700_000_500n)).toBe(
      17_500_000n,
    );
    expect(computeRemainingDailyBudget(decoded, 1_700_086_400n)).toBe(
      17_500_000n,
    );
    // Strictly > 86_400s (86_401s) -> full 25.00 dUSDC restored
    expect(computeRemainingDailyBudget(decoded, 1_700_086_401n)).toBe(
      25_000_000n,
    );
  });

  it("rejects invalid policy arguments and formats/parses exact 6-decimal dUSDC units including ES/PT comma decimals (R3-UX3)", () => {
    const validAgent = Keypair.generate().publicKey;
    expect(() =>
      encodeInitializeVaultData({
        vaultName: "v1",
        agentSigner: PublicKey.default,
        maxPerTx: 1n,
        dailyCap: 1n,
        initialWhitelist: [],
      }),
    ).toThrow(/default system address/i);

    expect(() =>
      encodeInitializeVaultData({
        vaultName: "v1",
        agentSigner: validAgent,
        maxPerTx: 10_000_000n,
        dailyCap: 5_000_000n,
        initialWhitelist: [],
      }),
    ).toThrow(/greater than or equal/i);

    expect(parseTokenUnits("100", 6)).toBe(100_000_000n);
    expect(parseTokenUnits("5.25", 6)).toBe(5_250_000n);
    expect(parseTokenUnits("2,50", 6)).toBe(2_500_000n);
    expect(parseTokenUnits("12,345", 6)).toBe(12_345_000n);
    expect(parseTokenUnits("2,50,00", 6)).toBeNull();
    expect(parseTokenUnits("5.1234567", 6)).toBeNull();
    expect(parseTokenUnits("-1", 6)).toBeNull();
    expect(formatTokenUnits(100_000_000n, 6, 2)).toBe("100.00");
    expect(formatTokenUnits(5_250_000n, 6, 2)).toBe("5.25");
  });
});

describe("Judge Devnet Faucet Server Security & Validation", () => {
  beforeEach(() => {
    resetFaucetRateLimitsForTests();
  });

  it("derives deterministic dUSDC mint & merchant keypairs from ZNR402_FAUCET_SECRET_KEY or AEGIS402_FAUCET_SECRET_KEY fallback", () => {
    const master = Keypair.generate();
    const znrAssets = loadFaucetRuntimeAssets({
      NODE_ENV: "production",
      ZNR402_FAUCET_SECRET_KEY: JSON.stringify(Array.from(master.secretKey)),
    });
    const b58Assets = loadFaucetRuntimeAssets({
      NODE_ENV: "production",
      AEGIS402_FAUCET_SECRET_KEY: bs58.encode(master.secretKey),
    });

    expect(znrAssets).not.toBeNull();
    expect(b58Assets).not.toBeNull();
    expect(znrAssets!.dusdcMint.toBase58()).toBe(
      b58Assets!.dusdcMint.toBase58(),
    );
    expect(znrAssets!.demoMerchant.toBase58()).toBe(
      b58Assets!.demoMerchant.toBase58(),
    );
    expect(znrAssets!.dusdcMint.toBase58()).not.toBe(
      znrAssets!.demoMerchant.toBase58(),
    );

    const sub1 = deriveDeterministicSubKeypair("tag-a", master.secretKey);
    const sub2 = deriveDeterministicSubKeypair("tag-a", master.secretKey);
    expect(sub1.publicKey.toBase58()).toBe(sub2.publicKey.toBase58());

    const unconfigured = loadFaucetRuntimeAssets({
      NODE_ENV: "production",
      ZNR402_FAUCET_SECRET_KEY: "",
      AEGIS402_FAUCET_SECRET_KEY: "",
    });
    expect(unconfigured).toBeNull();
  });

  it("enforces sliding-window rate limits and rejects malformed or whitespace POST /api/faucet payloads (GC2-F1)", async () => {
    expect(checkFaucetRateLimit("ip:owner:mint", 2, 60_000, 1_000).allowed).toBe(
      true,
    );
    expect(checkFaucetRateLimit("ip:owner:mint", 2, 60_000, 2_000).allowed).toBe(
      true,
    );
    const blocked = checkFaucetRateLimit("ip:owner:mint", 2, 60_000, 3_000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);

    const badJsonReq = new Request("http://localhost:3402/api/faucet", {
      method: "POST",
      body: "{bad-json",
    });
    const badJsonRes = await faucetPostHandler(badJsonReq);
    expect(badJsonRes.status).toBe(400);

    const badPubkeyReq = new Request("http://localhost:3402/api/faucet", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "mint-dusdc",
        ownerAddress: "not-a-pubkey",
        vaultName: "prod-agent-01",
      }),
    });
    const badPubkeyRes = await faucetPostHandler(badPubkeyReq);
    expect(badPubkeyRes.status).toBe(400);

    const whitespaceVaultReq = new Request("http://localhost:3402/api/faucet", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "mint-dusdc",
        ownerAddress: Keypair.generate().publicKey.toBase58(),
        vaultName: "   ",
      }),
    });
    expect((await faucetPostHandler(whitespaceVaultReq)).status).toBe(400);
  });
});
