import * as anchorPkg from "@coral-xyz/anchor";
import { AEGIS402_IDL } from "@znr402/mcp/idl";
import { AEGIS402_PROGRAM_ID, type X402PaymentProof } from "@znr402/mcp/types";
import { encodeXPaymentHeader, parseX402Challenge } from "@znr402/mcp/x402";
import { Keypair, PublicKey, SystemProgram, type AccountInfo, type Connection } from "@solana/web3.js";
import bs58 from "bs58";
import { beforeEach, describe, expect, it } from "vitest";
import {
  deriveDeterministicSubKeypair,
  getServerSolanaRpcUrl,
  loadFaucetRuntimeAssets,
  type FaucetRuntimeAssets,
} from "@/lib/server/faucet";
import {
  PAYMENT_RECEIPT_SPACE,
  deriveReceiptPdaBrowser,
} from "@/lib/vault-codec";
import {
  ALPHA_FEED_AMOUNT_RAW,
  ALPHA_FEED_RESOURCE_URI,
  CHALLENGE_TTL_SEC,
  createGlobalReplayStore,
  handleAlphaFeedRequest,
  issueChallengeInvoiceHash,
  resetX402MerchantStateForTests,
  type AlphaFeedHandlerDeps,
} from "@/lib/server/x402-merchant";
import { hexToBytes32 } from "@/lib/x402-browser";

const anchor =
  (Reflect.get(anchorPkg, "default") as typeof anchorPkg | undefined) ??
  anchorPkg;
const { BN, BorshAccountsCoder } = anchor;

const accountsCoder = new BorshAccountsCoder(
  AEGIS402_IDL as unknown as anchorPkg.Idl,
);

function buildTestAssets(): FaucetRuntimeAssets {
  const authority = Keypair.generate();
  const dusdcMintKeypair = deriveDeterministicSubKeypair(
    "aegis402:devnet:dusdc-mint:v1",
    authority.secretKey,
  );
  const demoMerchantKeypair = deriveDeterministicSubKeypair(
    "aegis402:devnet:demo-merchant:v1",
    authority.secretKey,
  );
  return {
    authority,
    dusdcMintKeypair,
    dusdcMint: dusdcMintKeypair.publicKey,
    demoMerchantKeypair,
    demoMerchant: demoMerchantKeypair.publicKey,
  };
}

interface MockSettlementTxSpec {
  readonly signer: PublicKey;
  readonly writableReceipt: PublicKey;
  readonly programId: PublicKey;
  readonly failed?: boolean;
}

function mockConnectionForAccount(
  accountMap: Map<string, AccountInfo<Buffer> | null>,
  delayMs = 0,
  txMap: Map<string, MockSettlementTxSpec | null> = new Map(),
): Connection {
  return {
    rpcEndpoint: "https://mock.devnet.solana.com",
    getAccountInfo: async (pubkey: PublicKey) => {
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      return accountMap.get(pubkey.toBase58()) ?? null;
    },
    getTransaction: async (signature: string) => {
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      const spec = txMap.get(signature);
      if (!spec) {
        return null;
      }
      return {
        meta: {
          err: spec.failed ? { InstructionError: [0, "Custom"] } : null,
          loadedAddresses: { writable: [], readonly: [] },
        },
        transaction: {
          message: {
            header: {
              numRequiredSignatures: 1,
              numReadonlySignedAccounts: 0,
              numReadonlyUnsignedAccounts: 1,
            },
            staticAccountKeys: [
              spec.signer,
              spec.writableReceipt,
              spec.programId,
            ],
            compiledInstructions: [
              {
                programIdIndex: 2,
                accountKeyIndexes: [0, 1],
                data: new Uint8Array([1]),
              },
            ],
          },
        },
      };
    },
  } as unknown as Connection;
}

async function encodePaddedReceiptData(params: {
  vaultPolicy: PublicKey;
  agentSigner: PublicKey;
  recipient: PublicKey;
  tokenMint: PublicKey;
  amount: bigint;
  invoiceHash: Uint8Array;
  resourceUri: string;
  paidAt: bigint;
  bump: number;
}): Promise<Buffer> {
  const compact = await accountsCoder.encode("PaymentReceipt", {
    vault_policy: params.vaultPolicy,
    agent_signer: params.agentSigner,
    recipient: params.recipient,
    token_mint: params.tokenMint,
    amount: new BN(params.amount.toString()),
    invoice_hash: Array.from(params.invoiceHash),
    resource_uri: params.resourceUri,
    paid_at: new BN(params.paidAt.toString()),
    bump: params.bump,
  });
  const padded = Buffer.alloc(PAYMENT_RECEIPT_SPACE);
  compact.copy(padded, 0);
  return padded;
}

function assertNoSecretLeaks(serialized: string, assets: FaucetRuntimeAssets): void {
  // No 64-byte numeric JSON arrays
  expect(serialized).not.toMatch(/\[\s*\d+(?:\s*,\s*\d+){63}\s*\]/);
  // No base58-encoded 64-byte secret keys from faucet/mint/merchant
  expect(serialized).not.toContain(bs58.encode(assets.authority.secretKey));
  expect(serialized).not.toContain(bs58.encode(assets.dusdcMintKeypair.secretKey));
  expect(serialized).not.toContain(bs58.encode(assets.demoMerchantKeypair.secretKey));
  expect(serialized).not.toContain("PRIVATE_QUICKNODE_SECRET");
}

describe("ZNR402 /api/x402/alpha-feed Adversarial Security & Secret-Leak Suite", () => {
  let assets: FaucetRuntimeAssets;
  let nowSec: number;

  beforeEach(() => {
    resetX402MerchantStateForTests();
    assets = buildTestAssets();
    nowSec = 1_764_000_500;
  });

  function makeDeps(
    accountMap: Map<string, AccountInfo<Buffer> | null>,
    delayMs = 0,
    txMap: Map<string, MockSettlementTxSpec | null> = new Map(),
  ): AlphaFeedHandlerDeps {
    return {
      assets,
      connection: mockConnectionForAccount(accountMap, delayMs, txMap),
      nowSec: () => nowSec,
      replayStore: createGlobalReplayStore(),
      ensureAssets: async () => {},
    };
  }

  async function createValidSettledScenario(overrides?: {
    receiptAmount?: bigint;
    receiptMint?: PublicKey;
    receiptRecipient?: PublicKey;
    receiptVaultPolicy?: PublicKey;
    receiptResourceUri?: string;
    accountOwner?: PublicKey;
    issuedAtOffsetSec?: number;
    delayMs?: number;
    txSpecOverride?: MockSettlementTxSpec | null;
  }) {
    const vaultPolicy = Keypair.generate().publicKey;
    const agentSigner = Keypair.generate().publicKey;
    const issued = issueChallengeInvoiceHash({
      assets,
      nowSec: nowSec + (overrides?.issuedAtOffsetSec ?? 0),
    });
    const [receiptPda, bump] = deriveReceiptPdaBrowser(
      vaultPolicy,
      issued.invoiceHashBytes,
      AEGIS402_PROGRAM_ID,
    );

    const receiptData = await encodePaddedReceiptData({
      vaultPolicy: overrides?.receiptVaultPolicy ?? vaultPolicy,
      agentSigner,
      recipient: overrides?.receiptRecipient ?? assets.demoMerchant,
      tokenMint: overrides?.receiptMint ?? assets.dusdcMint,
      amount: overrides?.receiptAmount ?? ALPHA_FEED_AMOUNT_RAW,
      invoiceHash: issued.invoiceHashBytes,
      resourceUri: overrides?.receiptResourceUri ?? "/api/x402/alpha-feed",
      paidAt: BigInt(nowSec),
      bump,
    });

    const accountMap = new Map<string, AccountInfo<Buffer> | null>();
    accountMap.set(receiptPda.toBase58(), {
      data: receiptData,
      executable: false,
      lamports: 3_100_000,
      owner: overrides?.accountOwner ?? AEGIS402_PROGRAM_ID,
      rentEpoch: 0,
    });

    const signature = bs58.encode(Buffer.alloc(64, 7));
    const txMap = new Map<string, MockSettlementTxSpec | null>();
    txMap.set(
      signature,
      overrides?.txSpecOverride !== undefined
        ? overrides.txSpecOverride
        : {
            signer: agentSigner,
            writableReceipt: receiptPda,
            programId: AEGIS402_PROGRAM_ID,
          },
    );

    const proof: X402PaymentProof = {
      signature,
      receiptPda: receiptPda.toBase58(),
      invoiceHash: issued.invoiceHashHex,
      vaultPolicy: vaultPolicy.toBase58(),
      amount: (overrides?.receiptAmount ?? ALPHA_FEED_AMOUNT_RAW).toString(),
      recipient: assets.demoMerchant.toBase58(),
      mint: assets.dusdcMint.toBase58(),
    };

    return {
      vaultPolicy,
      agentSigner,
      receiptPda,
      issued,
      proof,
      deps: makeDeps(accountMap, overrides?.delayMs ?? 0, txMap),
    };
  }

  it("issues 402 challenge with Cache-Control: no-store and full @aegis402/mcp parseX402Challenge compatibility on GET and POST", async () => {
    const deps = makeDeps(new Map());
    for (const method of ["GET", "POST"] as const) {
      const req = new Request("http://127.0.0.1:3402/api/x402/alpha-feed", {
        method,
      });
      const res = await handleAlphaFeedRequest(req, deps);
      expect(res.status).toBe(402);
      expect(res.headers.get("cache-control")).toBe("no-store, max-age=0");
      expect(res.headers.get("x-payment-amount")).toBe("2000000");
      expect(res.headers.get("x-payment-recipient")).toBe(
        assets.demoMerchant.toBase58(),
      );
      expect(res.headers.get("x-payment-mint")).toBe(assets.dusdcMint.toBase58());
      expect(res.headers.get("x-payment-invoice-hash")).toMatch(/^[0-9a-f]{64}$/);
      expect(res.headers.get("x-payment-resource-uri")).toBe(
        "/api/x402/alpha-feed",
      );

      const cloned = res.clone();
      const bodyText = await res.text();
      assertNoSecretLeaks(bodyText, assets);

      const parsed = await parseX402Challenge(
        cloned,
        "http://127.0.0.1:3402/api/x402/alpha-feed",
      );
      expect(parsed.amount).toBe(2_000_000n);
      expect(parsed.recipient.toBase58()).toBe(assets.demoMerchant.toBase58());
      expect(parsed.mint.toBase58()).toBe(assets.dusdcMint.toBase58());
      expect(parsed.resourceUri).toBe("/api/x402/alpha-feed");
      expect(parsed.invoiceHashHex).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("Vector (1): rejects malformed, non-base64, oversized, or invalid-schema X-PAYMENT headers with 400", async () => {
    const deps = makeDeps(new Map());
    const badHeaders = [
      "",
      "!!!not-base64!!!",
      "abc",
      Buffer.from("{not-json", "utf8").toString("base64"),
      encodeXPaymentHeader({
        signature: "short",
        receiptPda: Keypair.generate().publicKey.toBase58(),
        invoiceHash: "aa".repeat(32),
        vaultPolicy: Keypair.generate().publicKey.toBase58(),
        amount: "2000000",
        recipient: assets.demoMerchant.toBase58(),
        mint: assets.dusdcMint.toBase58(),
      }),
      encodeXPaymentHeader({
        signature: bs58.encode(Buffer.alloc(64, 1)),
        receiptPda: "bad-pubkey",
        invoiceHash: "aa".repeat(32),
        vaultPolicy: Keypair.generate().publicKey.toBase58(),
        amount: "2000000",
        recipient: assets.demoMerchant.toBase58(),
        mint: assets.dusdcMint.toBase58(),
      }),
      encodeXPaymentHeader({
        signature: bs58.encode(Buffer.alloc(64, 1)),
        receiptPda: Keypair.generate().publicKey.toBase58(),
        invoiceHash: "aa".repeat(32),
        vaultPolicy: Keypair.generate().publicKey.toBase58(),
        amount: "0",
        recipient: assets.demoMerchant.toBase58(),
        mint: assets.dusdcMint.toBase58(),
      }),
    ];

    for (const bad of badHeaders) {
      const req = new Request("http://127.0.0.1:3402/api/x402/alpha-feed", {
        headers: { "X-PAYMENT": bad },
      });
      const res = await handleAlphaFeedRequest(req, deps);
      expect(res.status).toBe(400);
      expect(res.headers.get("cache-control")).toBe("no-store, max-age=0");
      assertNoSecretLeaks(await res.text(), assets);
    }
  });

  it("Vector (2): rejects proof pointing to a non-existent on-chain PaymentReceipt PDA with 402", async () => {
    const scenario = await createValidSettledScenario();
    const emptyDeps = makeDeps(new Map());
    const req = new Request("http://127.0.0.1:3402/api/x402/alpha-feed", {
      headers: { "X-PAYMENT": encodeXPaymentHeader(scenario.proof) },
    });
    const res = await handleAlphaFeedRequest(req, emptyDeps);
    expect(res.status).toBe(402);
    const json = (await res.json()) as { code: string };
    expect(json.code).toBe("PAYMENT_RECEIPT_NOT_FOUND");
  });

  it("Vector (3): defeats spoofed account owner (SystemProgram or rogue program) containing valid PaymentReceipt bytes with 403", async () => {
    for (const rogueOwner of [
      SystemProgram.programId,
      Keypair.generate().publicKey,
    ]) {
      const scenario = await createValidSettledScenario({
        accountOwner: rogueOwner,
      });
      const req = new Request("http://127.0.0.1:3402/api/x402/alpha-feed", {
        headers: { "X-PAYMENT": encodeXPaymentHeader(scenario.proof) },
      });
      const res = await handleAlphaFeedRequest(req, scenario.deps);
      expect(res.status).toBe(403);
      const json = (await res.json()) as { code: string };
      expect(json.code).toBe("INVALID_RECEIPT_OWNER");
    }
  });

  it("Vector (4): defeats Aegis402-owned non-receipt accounts (discriminator confusion) and truncated accounts with 403", async () => {
    const scenario = await createValidSettledScenario();
    const accountMap = new Map<string, AccountInfo<Buffer> | null>();

    // VaultPolicy discriminator bytes instead of PaymentReceipt discriminator
    const fakePolicyData = Buffer.alloc(317);
    fakePolicyData.set([114, 95, 33, 99, 228, 82, 116, 98], 0);
    accountMap.set(scenario.receiptPda.toBase58(), {
      data: fakePolicyData,
      executable: false,
      lamports: 3_100_000,
      owner: AEGIS402_PROGRAM_ID,
      rentEpoch: 0,
    });

    const discRes = await handleAlphaFeedRequest(
      new Request("http://127.0.0.1:3402/api/x402/alpha-feed", {
        headers: { "X-PAYMENT": encodeXPaymentHeader(scenario.proof) },
      }),
      makeDeps(accountMap),
    );
    expect(discRes.status).toBe(403);
    expect(((await discRes.json()) as { code: string }).code).toBe(
      "INVALID_RECEIPT_DISCRIMINATOR",
    );

    // Truncated account owned by AEGIS402_PROGRAM_ID
    accountMap.set(scenario.receiptPda.toBase58(), {
      data: Buffer.alloc(120),
      executable: false,
      lamports: 2_000_000,
      owner: AEGIS402_PROGRAM_ID,
      rentEpoch: 0,
    });
    const shortRes = await handleAlphaFeedRequest(
      new Request("http://127.0.0.1:3402/api/x402/alpha-feed", {
        headers: { "X-PAYMENT": encodeXPaymentHeader(scenario.proof) },
      }),
      makeDeps(accountMap),
    );
    expect(shortRes.status).toBe(403);
  });

  it("Vector (5): rejects wrong mint (FakeUSDC), wrong recipient, underpayment (< 2_000_000), vault mismatch, and wrong resource_uri", async () => {
    const fakeMint = Keypair.generate().publicKey;
    const fakeMintScenario = await createValidSettledScenario({
      receiptMint: fakeMint,
    });
    const fakeMintRes = await handleAlphaFeedRequest(
      new Request("http://127.0.0.1:3402/api/x402/alpha-feed", {
        headers: { "X-PAYMENT": encodeXPaymentHeader(fakeMintScenario.proof) },
      }),
      fakeMintScenario.deps,
    );
    expect(fakeMintRes.status).toBe(402);

    const wrongRecipientScenario = await createValidSettledScenario({
      receiptRecipient: Keypair.generate().publicKey,
    });
    const wrongRecipientRes = await handleAlphaFeedRequest(
      new Request("http://127.0.0.1:3402/api/x402/alpha-feed", {
        headers: {
          "X-PAYMENT": encodeXPaymentHeader(wrongRecipientScenario.proof),
        },
      }),
      wrongRecipientScenario.deps,
    );
    expect(wrongRecipientRes.status).toBe(402);

    const underpaidScenario = await createValidSettledScenario({
      receiptAmount: 1_999_999n,
    });
    const underpaidRes = await handleAlphaFeedRequest(
      new Request("http://127.0.0.1:3402/api/x402/alpha-feed", {
        headers: { "X-PAYMENT": encodeXPaymentHeader(underpaidScenario.proof) },
      }),
      underpaidScenario.deps,
    );
    expect(underpaidRes.status).toBe(402);

    const wrongVaultScenario = await createValidSettledScenario({
      receiptVaultPolicy: Keypair.generate().publicKey,
    });
    const wrongVaultRes = await handleAlphaFeedRequest(
      new Request("http://127.0.0.1:3402/api/x402/alpha-feed", {
        headers: {
          "X-PAYMENT": encodeXPaymentHeader(wrongVaultScenario.proof),
        },
      }),
      wrongVaultScenario.deps,
    );
    expect(wrongVaultRes.status).toBe(403);

    const wrongUriScenario = await createValidSettledScenario({
      receiptResourceUri: "/api/other/feed",
    });
    const wrongUriRes = await handleAlphaFeedRequest(
      new Request("http://127.0.0.1:3402/api/x402/alpha-feed", {
        headers: { "X-PAYMENT": encodeXPaymentHeader(wrongUriScenario.proof) },
      }),
      wrongUriScenario.deps,
    );
    expect(wrongUriRes.status).toBe(402);
  });

  it("Vector (6): rejects forged invoiceHash, tampered HMAC, expired challenge (> 300s), and mismatched receiptPda", async () => {
    const scenario = await createValidSettledScenario();

    // Forged invoiceHash
    const forgedRes = await handleAlphaFeedRequest(
      new Request("http://127.0.0.1:3402/api/x402/alpha-feed", {
        headers: {
          "X-PAYMENT": encodeXPaymentHeader({
            ...scenario.proof,
            invoiceHash: "ff".repeat(32),
          }),
        },
      }),
      scenario.deps,
    );
    expect(forgedRes.status).toBe(403);

    // Tampered last byte of issued invoiceHash
    const tamperedBytes = hexToBytes32(scenario.issued.invoiceHashHex);
    tamperedBytes[31] = (tamperedBytes[31]! ^ 0x01) & 0xff;
    const tamperedHex = Buffer.from(tamperedBytes).toString("hex");
    const tamperedRes = await handleAlphaFeedRequest(
      new Request("http://127.0.0.1:3402/api/x402/alpha-feed", {
        headers: {
          "X-PAYMENT": encodeXPaymentHeader({
            ...scenario.proof,
            invoiceHash: tamperedHex,
          }),
        },
      }),
      scenario.deps,
    );
    expect(tamperedRes.status).toBe(403);

    // Expired challenge (> 300s)
    const expiredScenario = await createValidSettledScenario({
      issuedAtOffsetSec: -(CHALLENGE_TTL_SEC + 1),
    });
    const expiredRes = await handleAlphaFeedRequest(
      new Request("http://127.0.0.1:3402/api/x402/alpha-feed", {
        headers: { "X-PAYMENT": encodeXPaymentHeader(expiredScenario.proof) },
      }),
      expiredScenario.deps,
    );
    expect(expiredRes.status).toBe(402);
    expect(((await expiredRes.json()) as { code: string }).code).toBe(
      "EXPIRED_INVOICE_HASH",
    );

    // Mismatched receiptPda derivation
    const mismatchRes = await handleAlphaFeedRequest(
      new Request("http://127.0.0.1:3402/api/x402/alpha-feed", {
        headers: {
          "X-PAYMENT": encodeXPaymentHeader({
            ...scenario.proof,
            receiptPda: Keypair.generate().publicKey.toBase58(),
          }),
        },
      }),
      scenario.deps,
    );
    expect(mismatchRes.status).toBe(403);
    expect(((await mismatchRes.json()) as { code: string }).code).toBe(
      "RECEIPT_PDA_MISMATCH",
    );
  });

  it("Vector (7): settles 200 OK once, rejects sequential replay (409), and defeats concurrent TOCTOU race with one 200 and one 409", async () => {
    // 1. Sequential replay test
    const seqScenario = await createValidSettledScenario();
    const header = encodeXPaymentHeader(seqScenario.proof);
    const firstRes = await handleAlphaFeedRequest(
      new Request("http://127.0.0.1:3402/api/x402/alpha-feed", {
        headers: { "X-PAYMENT": header },
      }),
      seqScenario.deps,
    );
    expect(firstRes.status).toBe(200);
    expect(firstRes.headers.get("cache-control")).toBe("no-store, max-age=0");
    const firstText = await firstRes.text();
    assertNoSecretLeaks(firstText, assets);
    const firstJson = JSON.parse(firstText) as {
      ok: boolean;
      verifiedOnChain: boolean;
      settlement: { receiptPda: string };
    };
    expect(firstJson.ok).toBe(true);
    expect(firstJson.verifiedOnChain).toBe(true);
    expect(firstJson.settlement.receiptPda).toBe(
      seqScenario.receiptPda.toBase58(),
    );

    const replayRes = await handleAlphaFeedRequest(
      new Request("http://127.0.0.1:3402/api/x402/alpha-feed", {
        headers: { "X-PAYMENT": header },
      }),
      seqScenario.deps,
    );
    expect(replayRes.status).toBe(409);

    // 2. Concurrent Promise.all TOCTOU race test with simulated async RPC latency
    resetX402MerchantStateForTests();
    const raceScenario = await createValidSettledScenario({ delayMs: 25 });
    const raceHeader = encodeXPaymentHeader(raceScenario.proof);
    const [r1, r2] = await Promise.all([
      handleAlphaFeedRequest(
        new Request("http://127.0.0.1:3402/api/x402/alpha-feed", {
          headers: { "X-PAYMENT": raceHeader },
        }),
        raceScenario.deps,
      ),
      handleAlphaFeedRequest(
        new Request("http://127.0.0.1:3402/api/x402/alpha-feed", {
          headers: { "X-PAYMENT": raceHeader },
        }),
        raceScenario.deps,
      ),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
  });

  it("isolates server SOLANA_RPC_URL from public config and keeps runtime assets null in production without secret", () => {
    expect(
      getServerSolanaRpcUrl({
        NODE_ENV: "test",
        SOLANA_RPC_URL:
          "https://private-rpc.example.com/?api-key=PRIVATE_QUICKNODE_SECRET",
      }),
    ).toBe("https://private-rpc.example.com/?api-key=PRIVATE_QUICKNODE_SECRET");
    expect(getServerSolanaRpcUrl({ NODE_ENV: "test" })).toContain("http");
    expect(
      loadFaucetRuntimeAssets({
        NODE_ENV: "production",
        AEGIS402_FAUCET_SECRET_KEY: "",
      }),
    ).toBeNull();
    expect(ALPHA_FEED_RESOURCE_URI).toBe("/api/x402/alpha-feed");
  });

  it("Vector (8) (R3-H1): blocks PaymentReceipt front-running with dummy/unconfirmed signature or unauthorized transaction signer", async () => {
    // 1. Dummy signature not found on-chain -> 403 INVALID_SETTLEMENT_SIGNATURE
    const missingTxScenario = await createValidSettledScenario({
      txSpecOverride: null,
    });
    const missingTxRes = await handleAlphaFeedRequest(
      new Request("http://127.0.0.1:3402/api/x402/alpha-feed", {
        headers: { "X-PAYMENT": encodeXPaymentHeader(missingTxScenario.proof) },
      }),
      missingTxScenario.deps,
    );
    expect(missingTxRes.status).toBe(403);
    expect(((await missingTxRes.json()) as { code: string }).code).toBe(
      "INVALID_SETTLEMENT_SIGNATURE",
    );

    // 2. Front-runner submits their own unrelated tx signature signed by rogue key -> 403 INVALID_SETTLEMENT_SIGNATURE
    const rogueSignerScenario = await createValidSettledScenario({
      txSpecOverride: {
        signer: Keypair.generate().publicKey,
        writableReceipt: Keypair.generate().publicKey,
        programId: AEGIS402_PROGRAM_ID,
      },
    });
    const rogueSignerRes = await handleAlphaFeedRequest(
      new Request("http://127.0.0.1:3402/api/x402/alpha-feed", {
        headers: {
          "X-PAYMENT": encodeXPaymentHeader(rogueSignerScenario.proof),
        },
      }),
      rogueSignerScenario.deps,
    );
    expect(rogueSignerRes.status).toBe(403);
    expect(((await rogueSignerRes.json()) as { code: string }).code).toBe(
      "INVALID_SETTLEMENT_SIGNATURE",
    );

    // 3. Agent signed an unrelated tx that did not write to receiptPda -> 403 INVALID_SETTLEMENT_SIGNATURE
    const unrelatedTxScenario = await createValidSettledScenario();
    const [, canonicalBump] = deriveReceiptPdaBrowser(
      unrelatedTxScenario.vaultPolicy,
      unrelatedTxScenario.issued.invoiceHashBytes,
      AEGIS402_PROGRAM_ID,
    );
    const unrelatedDeps = makeDeps(
      new Map([
        [
          unrelatedTxScenario.receiptPda.toBase58(),
          {
            data: await encodePaddedReceiptData({
              vaultPolicy: unrelatedTxScenario.vaultPolicy,
              agentSigner: unrelatedTxScenario.agentSigner,
              recipient: assets.demoMerchant,
              tokenMint: assets.dusdcMint,
              amount: ALPHA_FEED_AMOUNT_RAW,
              invoiceHash: unrelatedTxScenario.issued.invoiceHashBytes,
              resourceUri: "/api/x402/alpha-feed",
              paidAt: BigInt(nowSec),
              bump: canonicalBump,
            }),
            executable: false,
            lamports: 3_100_000,
            owner: AEGIS402_PROGRAM_ID,
            rentEpoch: 0,
          },
        ],
      ]),
      0,
      new Map([
        [
          unrelatedTxScenario.proof.signature,
          {
            signer: unrelatedTxScenario.agentSigner,
            writableReceipt: Keypair.generate().publicKey,
            programId: AEGIS402_PROGRAM_ID,
          },
        ],
      ]),
    );
    const unrelatedRes = await handleAlphaFeedRequest(
      new Request("http://127.0.0.1:3402/api/x402/alpha-feed", {
        headers: {
          "X-PAYMENT": encodeXPaymentHeader(unrelatedTxScenario.proof),
        },
      }),
      unrelatedDeps,
    );
    expect(unrelatedRes.status).toBe(403);
    expect(((await unrelatedRes.json()) as { code: string }).code).toBe(
      "INVALID_SETTLEMENT_SIGNATURE",
    );
  });

  it("R3-M1: preserves active pending replay locks beyond 15s RPC stalls without premature eviction", () => {
    const store = createGlobalReplayStore();
    const keys = [`invoice:${"cd".repeat(32)}`];
    expect(store.tryAcquirePending(keys, 1_000, 1_300, 1_000_000)).toEqual({
      ok: true,
    });
    // Even 25 seconds later while getTransaction is still in flight, duplicate request cannot steal lock
    expect(store.tryAcquirePending(keys, 1_025, 1_300, 1_025_000)).toEqual({
      ok: false,
      reason: "in_progress",
    });
    store.releasePending(keys);
    expect(store.tryAcquirePending(keys, 1_026, 1_300, 1_026_000)).toEqual({
      ok: true,
    });
    store.markRedeemed(keys, 1_360, 1_026_000);
    expect(store.tryAcquirePending(keys, 1_027, 1_360, 1_027_000)).toEqual({
      ok: false,
      reason: "already_redeemed",
    });
  });
});
