import * as anchorPkg from "@coral-xyz/anchor";
import { AEGIS402_IDL } from "@aegis402/mcp/idl";
import { Keypair, PublicKey } from "@solana/web3.js";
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
  computeRemainingDailyBudget,
  decodeVaultPolicyAccount,
  decodeWhitelistEntryAccount,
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
const { BN, BorshAccountsCoder, BorshInstructionCoder } = anchor;

describe("Aegis402 Vault Borsh Codec (Byte-for-Byte Anchor IDL Equivalence)", () => {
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

  it("decodes Anchor BorshAccountsCoder VaultPolicy payloads and computes rolling 24h budget", async () => {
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

    // Inside active 24h window -> 25.00 - 7.50 = 17.50 dUSDC
    expect(computeRemainingDailyBudget(decoded, 1_700_000_500n)).toBe(
      17_500_000n,
    );
    // After 86_400s -> full 25.00 dUSDC restored
    expect(computeRemainingDailyBudget(decoded, 1_700_086_400n)).toBe(
      25_000_000n,
    );
  });

  it("rejects invalid policy arguments and formats/parses exact 6-decimal dUSDC units", () => {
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

  it("derives deterministic dUSDC mint & merchant keypairs and parses JSON/base58 secrets", () => {
    const master = Keypair.generate();
    const jsonAssets = loadFaucetRuntimeAssets({
      NODE_ENV: "production",
      AEGIS402_FAUCET_SECRET_KEY: JSON.stringify(Array.from(master.secretKey)),
    });
    const b58Assets = loadFaucetRuntimeAssets({
      NODE_ENV: "production",
      AEGIS402_FAUCET_SECRET_KEY: bs58.encode(master.secretKey),
    });

    expect(jsonAssets).not.toBeNull();
    expect(b58Assets).not.toBeNull();
    expect(jsonAssets!.dusdcMint.toBase58()).toBe(
      b58Assets!.dusdcMint.toBase58(),
    );
    expect(jsonAssets!.demoMerchant.toBase58()).toBe(
      b58Assets!.demoMerchant.toBase58(),
    );
    expect(jsonAssets!.dusdcMint.toBase58()).not.toBe(
      jsonAssets!.demoMerchant.toBase58(),
    );

    const sub1 = deriveDeterministicSubKeypair("tag-a", master.secretKey);
    const sub2 = deriveDeterministicSubKeypair("tag-a", master.secretKey);
    expect(sub1.publicKey.toBase58()).toBe(sub2.publicKey.toBase58());

    const unconfigured = loadFaucetRuntimeAssets({
      NODE_ENV: "production",
      AEGIS402_FAUCET_SECRET_KEY: "",
    });
    expect(unconfigured).toBeNull();
  });

  it("enforces sliding-window rate limits and rejects malformed POST /api/faucet payloads", async () => {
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
  });
});
