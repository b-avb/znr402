import { AEGIS402_PROGRAM_ID } from "@znr402/mcp/types";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ScalableWhitelistSection,
  resetWhitelistCacheForTests,
  setWhitelistCacheEnabledForTests,
} from "@/components/policy/ScalableWhitelistSection";
import { VaultControlProvider, useVaultControl } from "@/hooks/useVaultControl";
import { I18nProvider } from "@/i18n";
import {
  createRateLimitedRpcFetch,
  runWithRpcCacheBypass,
} from "@/lib/rpc-resilience";
import {
  READ_CACHE_TTL_MS,
  clearSolanaRpcReadCache,
  handleSolanaRpcProxyRequest,
  resetSolanaRpcProxyStateForTests,
} from "@/lib/server/solana-rpc-proxy";
import { computeVaultPreview } from "@/lib/solana";
import { type DecodedVaultPolicy } from "@/lib/vault-codec";
import * as vaultService from "@/lib/vault-service";

const mockOwnerPk = Keypair.generate().publicKey;
const mockAgentPk = Keypair.generate().publicKey;
const mockMintPk = Keypair.generate().publicKey;
const mockMerchantPk = Keypair.generate().publicKey;
const mockPreview = computeVaultPreview(
  mockOwnerPk,
  "cache-test-vault",
  AEGIS402_PROGRAM_ID,
).preview!;

const mockConnection = {
  getProgramAccounts: vi.fn(async () => []),
  getMultipleAccountsInfo: vi.fn(async () => []),
  getAccountInfo: vi.fn(async () => null),
  getBalance: vi.fn(async () => 25_000_000),
  onAccountChange: vi.fn(() => 1),
  removeAccountChangeListener: vi.fn(async () => {}),
};

vi.mock("@solana/wallet-adapter-react", () => ({
  useConnection: () => ({ connection: mockConnection }),
}));

let mockSolBalanceLamports: bigint | null = 25_000_000n;
const mockRefreshSolBalance = vi.fn(async () => {});

vi.mock("@/hooks/useOwnerWallet", () => ({
  useOwnerWallet: () => ({
    connected: true,
    verified: true,
    connecting: false,
    publicKey: mockOwnerPk,
    address: mockOwnerPk.toBase58(),
    authSource: "devnet-sandbox",
    providerLabel: "Sandbox",
    canSignAnchorTransactions: true,
    solBalanceLamports: mockSolBalanceLamports,
    solBalanceFormatted:
      mockSolBalanceLamports === 0n ? "0.0000" : "0.0250",
    balanceLoading: false,
    balanceError: null,
    vaultName: "cache-test-vault",
    vaultPreview: mockPreview,
    vaultNameError: null,
    isPollarConfigured: false,
    isPollarReady: true,
    isPollarAuthenticated: false,
    pollarSolanaAddress: null,
    walletAdapterAddress: null,
    storageDegraded: false,
    isConnectModalOpen: false,
    setVaultName: vi.fn(),
    openConnectModal: vi.fn(),
    closeConnectModal: vi.fn(),
    openPollarLogin: vi.fn(),
    openPollarRamp: vi.fn(),
    openPollarWalletBalance: vi.fn(),
    openSolanaWalletModal: vi.fn(),
    connectSandboxSigner: vi.fn(),
    refreshSolBalance: mockRefreshSolBalance,
    disconnectAll: vi.fn(async () => {}),
    signOwnerTransaction: vi.fn(async (tx) => tx),
  }),
}));

const faucetMocks = vi.hoisted(() => ({
  mockFaucetAssets: null as {
    authority: Keypair;
    dusdcMintKeypair: Keypair;
    dusdcMint: PublicKey;
    demoMerchantKeypair: Keypair;
    demoMerchant: PublicKey;
  } | null,
  mockMintOutcome: {
    signature: "SigFaucetMint1111111111111111111111111111111",
    vaultTokenAccount: "VaultTok11111111111111111111111111111111111",
    mintedRaw: "100000000",
    mintedFormatted: "100.00",
  },
  mockBootstrapOutcome: {
    signature: "SigFaucetSol11111111111111111111111111111111" as string | null,
    ownerTopUpLamports: 25_000_000,
    agentTopUpLamports: 30_000_000,
  },
}));

vi.mock("@/lib/server/faucet", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server/faucet")>();
  return {
    ...actual,
    loadFaucetRuntimeAssets: vi.fn((env?: NodeJS.ProcessEnv) => {
      if (faucetMocks.mockFaucetAssets) {
        return faucetMocks.mockFaucetAssets;
      }
      return actual.loadFaucetRuntimeAssets(env);
    }),
    executeMintVaultDusdc: vi.fn(async () => faucetMocks.mockMintOutcome),
    executeBootstrapSolTopUp: vi.fn(async () => faucetMocks.mockBootstrapOutcome),
  };
});

import { POST as faucetPostHandler } from "@/app/api/faucet/route";
import { resetFaucetRateLimitsForTests } from "@/lib/server/faucet";

function makeRpcRequest(
  body: unknown,
  extraHeaders: Record<string, string> = {},
): Request {
  return new Request("http://127.0.0.1:3402/api/solana-rpc", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });
}

describe("ZNR402 R3-I5 Post-Mutation Cache Invalidation, Bypass & Retry Resilience", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    mockSolBalanceLamports = 25_000_000n;
    resetSolanaRpcProxyStateForTests();
    resetWhitelistCacheForTests();
    resetFaucetRateLimitsForTests();
    setWhitelistCacheEnabledForTests(null);
    faucetMocks.mockFaucetAssets = null;
    mockConnection.getProgramAccounts.mockReset();
    mockConnection.getProgramAccounts.mockResolvedValue([]);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setWhitelistCacheEnabledForTests(null);
    faucetMocks.mockFaucetAssets = null;
    vi.restoreAllMocks();
  });

  it("invalidates readCache via clearSolanaRpcReadCache() and successful sendTransaction, guards against stale pre-mutation in-flight reads via cacheEpoch, and honors x-znr-bypass-cache", async () => {
    let clockMs = 1_764_000_000_000;
    let balanceRaw = "0";
    let upstreamReads = 0;

    const baseFetch = vi.fn(async (_url, init) => {
      const reqBody = JSON.parse(String(init?.body)) as {
        id: number | string;
        method: string;
      };
      if (reqBody.method === "sendTransaction") {
        balanceRaw = "100000000";
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: reqBody.id,
            result: "5ftj3vtctQUuBJa81rFmujK6KA8em17SLdeRKXKuBoPB",
          }),
          { status: 200 },
        );
      }
      upstreamReads += 1;
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: reqBody.id,
          result: { context: { slot: 527362807 + upstreamReads }, value: [{ amount: balanceRaw }] },
        }),
        { status: 200 },
      );
    });

    const readPayload = {
      jsonrpc: "2.0",
      id: 1,
      method: "getMultipleAccounts",
      params: [[mockPreview.vaultPolicy, mockPreview.vaultTokenAccount], { encoding: "base64" }],
    };

    // 1. Initial read populates cache with amount="0"
    const r1 = await handleSolanaRpcProxyRequest(makeRpcRequest(readPayload), {
      baseFetch: baseFetch as typeof fetch,
      rpcFetchOptions: { backoffMs: [5], minSpacingMs: 0 },
      nowMs: () => clockMs,
    });
    expect(((await r1.json()) as { result: { value: Array<{ amount: string }> } }).result.value[0]?.amount).toBe("0");
    expect(upstreamReads).toBe(1);

    // 2. Within TTL, normal read serves cached amount="0"
    clockMs += 200;
    const r2 = await handleSolanaRpcProxyRequest(
      makeRpcRequest({ ...readPayload, id: 2 }),
      {
        baseFetch: baseFetch as typeof fetch,
        rpcFetchOptions: { backoffMs: [5], minSpacingMs: 0 },
        nowMs: () => clockMs,
      },
    );
    expect(((await r2.json()) as { result: { value: Array<{ amount: string }> } }).result.value[0]?.amount).toBe("0");
    expect(upstreamReads).toBe(1);

    // 3. Explicit x-znr-bypass-cache: 1 skips readCache even within TTL
    balanceRaw = "50000000";
    const rBypass = await handleSolanaRpcProxyRequest(
      makeRpcRequest({ ...readPayload, id: 3 }, { "x-znr-bypass-cache": "1" }),
      {
        baseFetch: baseFetch as typeof fetch,
        rpcFetchOptions: { backoffMs: [5], minSpacingMs: 0 },
        nowMs: () => clockMs,
      },
    );
    expect(((await rBypass.json()) as { result: { value: Array<{ amount: string }> } }).result.value[0]?.amount).toBe("50000000");
    expect(upstreamReads).toBe(2);

    // 4. Successful sendTransaction clears readCache immediately
    const txRes = await handleSolanaRpcProxyRequest(
      makeRpcRequest({
        jsonrpc: "2.0",
        id: 4,
        method: "sendTransaction",
        params: ["AQID", { encoding: "base64" }],
      }),
      {
        baseFetch: baseFetch as typeof fetch,
        rpcFetchOptions: { backoffMs: [5], minSpacingMs: 0 },
        nowMs: () => clockMs,
      },
    );
    expect(txRes.status).toBe(200);

    const rAfterTx = await handleSolanaRpcProxyRequest(
      makeRpcRequest({ ...readPayload, id: 5 }),
      {
        baseFetch: baseFetch as typeof fetch,
        rpcFetchOptions: { backoffMs: [5], minSpacingMs: 0 },
        nowMs: () => clockMs,
      },
    );
    expect(((await rAfterTx.json()) as { result: { value: Array<{ amount: string }> } }).result.value[0]?.amount).toBe("100000000");
    expect(upstreamReads).toBe(3);

    // 5. cacheEpoch prevents a slow pre-mutation in-flight read from poisoning readCache
    resetSolanaRpcProxyStateForTests();
    let resolveSlowRead!: (res: Response) => void;
    let raceCall = 0;
    const raceFetch = vi.fn(async (_url, init) => {
      const reqBody = JSON.parse(String(init?.body)) as { id: number };
      raceCall += 1;
      if (raceCall === 1) {
        return new Promise<Response>((resolve) => {
          resolveSlowRead = resolve;
        });
      }
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: reqBody.id,
          result: { context: { slot: 527362999 }, value: [{ amount: "100000000" }] },
        }),
        { status: 200 },
      );
    });

    const staleInFlightPromise = handleSolanaRpcProxyRequest(
      makeRpcRequest({ ...readPayload, id: 10 }),
      {
        baseFetch: raceFetch as typeof fetch,
        rpcFetchOptions: { backoffMs: [5], minSpacingMs: 0 },
        nowMs: () => clockMs,
      },
    );
    await waitFor(() => expect(raceCall).toBe(1));

    // Mutation clears cache & increments cacheEpoch while stale read is still in-flight
    clearSolanaRpcReadCache();

    // Pre-mutation slow read now resolves with stale amount="0"
    resolveSlowRead(
      new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 10,
          result: { context: { slot: 527362807 }, value: [{ amount: "0" }] },
        }),
        { status: 200 },
      ),
    );
    await staleInFlightPromise;

    // Post-mutation read MUST NOT receive the stale amount="0" from readCache!
    const freshAfterRace = await handleSolanaRpcProxyRequest(
      makeRpcRequest({ ...readPayload, id: 11 }),
      {
        baseFetch: raceFetch as typeof fetch,
        rpcFetchOptions: { backoffMs: [5], minSpacingMs: 0 },
        nowMs: () => clockMs,
      },
    );
    expect(raceCall).toBe(2);
    expect(((await freshAfterRace.json()) as { result: { value: Array<{ amount: string }> } }).result.value[0]?.amount).toBe("100000000");

    // 6. runWithRpcCacheBypass attaches x-znr-bypass-cache: 1 only inside bypass scope
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 Chrome/120.0.0.0",
    );
    const seenBypassHeaders: Array<string | null> = [];
    const clientBaseFetch = vi.fn(async (_url, init) => {
      const headers = new Headers(init?.headers);
      seenBypassHeaders.push(headers.get("x-znr-bypass-cache"));
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }), {
        status: 200,
      });
    });
    const clientRpcFetch = createRateLimitedRpcFetch(
      clientBaseFetch as typeof fetch,
      { proxyPath: "/api/solana-rpc", backoffMs: [5], minSpacingMs: 0 },
    );

    await clientRpcFetch("https://api.devnet.solana.com", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot" }),
    });
    await runWithRpcCacheBypass(async () => {
      await clientRpcFetch("https://api.devnet.solana.com", {
        method: "POST",
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "getSlot" }),
      });
    });
    await clientRpcFetch("https://api.devnet.solana.com", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "getSlot" }),
    });
    expect(seenBypassHeaders).toEqual([null, "1", null]);
  });

  it("POST /api/faucet (mint-dusdc and bootstrap-sol) invalidates shared globalThis Solana RPC readCache", async () => {
    const authority = Keypair.generate();
    faucetMocks.mockFaucetAssets = {
      authority,
      dusdcMintKeypair: Keypair.generate(),
      dusdcMint: mockMintPk,
      demoMerchantKeypair: Keypair.generate(),
      demoMerchant: mockMerchantPk,
    };

    let clockMs = 1_764_000_100_000;
    let upstreamReads = 0;
    let amountOnChain = "0";
    const upstreamFetch = vi.fn(async (_url, init) => {
      upstreamReads += 1;
      const reqBody = JSON.parse(String(init?.body)) as { id: number };
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: reqBody.id,
          result: { context: { slot: 527363000 + upstreamReads }, value: [{ amount: amountOnChain }] },
        }),
        { status: 200 },
      );
    });

    const readReq = () =>
      makeRpcRequest({
        jsonrpc: "2.0",
        id: 1,
        method: "getMultipleAccounts",
        params: [[mockPreview.vaultPolicy, mockPreview.vaultTokenAccount]],
      });

    // Warm readCache with amount="0"
    const preMintRes = await handleSolanaRpcProxyRequest(readReq(), {
      baseFetch: upstreamFetch as typeof fetch,
      rpcFetchOptions: { backoffMs: [5], minSpacingMs: 0 },
      nowMs: () => clockMs,
    });
    expect(((await preMintRes.json()) as { result: { value: Array<{ amount: string }> } }).result.value[0]?.amount).toBe("0");
    expect(upstreamReads).toBe(1);

    // Execute POST /api/faucet mint-dusdc within TTL window
    amountOnChain = "100000000";
    clockMs += 150;
    const mintRes = await faucetPostHandler(
      new Request("http://127.0.0.1:3402/api/faucet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "mint-dusdc",
          ownerAddress: mockOwnerPk.toBase58(),
          vaultName: "cache-test-vault",
        }),
      }),
    );
    expect(mintRes.status).toBe(200);

    // Immediate read (< 1500ms TTL) MUST hit upstream and see 100000000
    clockMs += 50;
    expect(clockMs - 1_764_000_100_000).toBeLessThan(READ_CACHE_TTL_MS);
    const postMintRes = await handleSolanaRpcProxyRequest(readReq(), {
      baseFetch: upstreamFetch as typeof fetch,
      rpcFetchOptions: { backoffMs: [5], minSpacingMs: 0 },
      nowMs: () => clockMs,
    });
    expect(upstreamReads).toBe(2);
    expect(((await postMintRes.json()) as { result: { value: Array<{ amount: string }> } }).result.value[0]?.amount).toBe("100000000");

    // Also verify bootstrap-sol invalidates readCache
    amountOnChain = "200000000";
    const bootstrapRes = await faucetPostHandler(
      new Request("http://127.0.0.1:3402/api/faucet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "bootstrap-sol",
          ownerAddress: mockOwnerPk.toBase58(),
        }),
      }),
    );
    expect(bootstrapRes.status).toBe(200);
    const postBootRes = await handleSolanaRpcProxyRequest(readReq(), {
      baseFetch: upstreamFetch as typeof fetch,
      rpcFetchOptions: { backoffMs: [5], minSpacingMs: 0 },
      nowMs: () => clockMs,
    });
    expect(upstreamReads).toBe(3);
    expect(((await postBootRes.json()) as { result: { value: Array<{ amount: string }> } }).result.value[0]?.amount).toBe("200000000");
  });

  it("useVaultControl mintJudgeDusdc bypasses cache and retries when first post-mint read lags, automatically updating vaultDusdcRaw to 100_000_000n", async () => {
    const defaultMintPk = new PublicKey(
      "2FeMKya1ntr2SSYr3ZwcJesmCfsmNkr1GW4XVgF8RJnd",
    );
    const mockPolicy: DecodedVaultPolicy = {
      owner: mockOwnerPk,
      agentSigner: mockAgentPk,
      tokenMint: defaultMintPk,
      vaultTokenAccount: new PublicKey(mockPreview.vaultTokenAccount),
      vaultName: "cache-test-vault",
      maxPerTx: 5_000_000n,
      dailyCap: 25_000_000n,
      spentInWindow: 0n,
      windowStartTs: 1_764_000_000n,
      isFrozen: false,
      whitelist: [mockMerchantPk],
      totalSettled: 0n,
      quarantineCount: 0n,
      policyBump: 255,
      authorityBump: 254,
    };

    vi.spyOn(vaultService, "fetchFaucetMetadata").mockResolvedValue({
      configured: true,
      dusdcMint: defaultMintPk.toBase58(),
      decimals: 6,
      defaultMerchant: mockMerchantPk.toBase58(),
    });
    let mintTriggered = false;
    let postMintCalls = 0;
    vi.spyOn(vaultService, "requestMintJudgeDusdc").mockImplementation(
      async () => {
        mintTriggered = true;
        return "SigMintRetry1111111111111111111111111111111";
      },
    );

    vi.spyOn(vaultService, "fetchVaultOnChainSnapshot").mockImplementation(
      async () => {
        if (!mintTriggered) {
          return {
            onChainPolicy: mockPolicy,
            vaultDusdcRaw: 0n,
            ownerDusdcRaw: 0n,
          };
        }
        postMintCalls += 1;
        // First post-mint read lags (0n); bounded retry observes 100_000_000n
        return {
          onChainPolicy: mockPolicy,
          vaultDusdcRaw: postMintCalls >= 2 ? 100_000_000n : 0n,
          ownerDusdcRaw: 0n,
        };
      },
    );

    const wrapper = ({ children }: { readonly children: ReactNode }) => (
      <I18nProvider>
        <VaultControlProvider>{children}</VaultControlProvider>
      </I18nProvider>
    );

    const { result } = renderHook(() => useVaultControl(), { wrapper });

    await waitFor(() => {
      expect(result.current.isVaultInitialized).toBe(true);
      expect(result.current.vaultDusdcRaw).toBe(0n);
    });

    await act(async () => {
      await result.current.mintJudgeDusdc();
    });

    expect(postMintCalls).toBe(2);
    expect(result.current.vaultDusdcRaw).toBe(100_000_000n);
    expect(result.current.vaultDusdcFormatted).toBe("100.00");
  });

  it("ScalableWhitelistSection handleAdd immediately renders the added WhitelistEntry row with Reclaim Rent even when getProgramAccounts returns stale []", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 Chrome/120.0.0.0",
    );
    setWhitelistCacheEnabledForTests(true);

    const addedRecipient = Keypair.generate().publicKey;
    vi.spyOn(vaultService, "signAndConfirmOwnerTransaction").mockResolvedValue(
      "SigAddOptimisticWl111111111111111111111111",
    );
    mockConnection.getProgramAccounts.mockResolvedValue([]);

    render(
      <I18nProvider>
        <ScalableWhitelistSection />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText(/0 active O\(1\) PDAs/i)).toBeInTheDocument();
    });

    const input = screen.getByPlaceholderText(
      /Merchant base58 address for O\(1\) PDA/i,
    );
    fireEvent.change(input, { target: { value: addedRecipient.toBase58() } });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add O(1) PDA" }));
    });

    // Newly added entry and "Reclaim Rent" appear immediately despite stale [] from getProgramAccounts!
    expect(screen.getByText(addedRecipient.toBase58())).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Reclaim Rent" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/0 active O\(1\) PDAs/i)).not.toBeInTheDocument();

    // Wait for bounded post-add retries to settle so Reclaim Rent becomes enabled, then click it
    await waitFor(
      () => {
        expect(
          screen.getByRole("button", { name: "Reclaim Rent" }),
        ).toBeEnabled();
      },
      { timeout: 3_000 },
    );
    expect(screen.getByText(addedRecipient.toBase58())).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Reclaim Rent" }));
    });
    await waitFor(() => {
      expect(
        screen.queryByText(addedRecipient.toBase58()),
      ).not.toBeInTheDocument();
    });
  });

  it("proactively bootstraps Devnet SOL gas on wallet connect when signer balance is below 0.015 SOL", async () => {
    mockSolBalanceLamports = 0n;
    const defaultMintPk = Keypair.generate().publicKey;

    vi.spyOn(vaultService, "fetchFaucetMetadata").mockResolvedValue({
      configured: true,
      dusdcMint: defaultMintPk.toBase58(),
      decimals: 6,
      defaultMerchant: mockMerchantPk.toBase58(),
    });
    vi.spyOn(vaultService, "fetchVaultOnChainSnapshot").mockResolvedValue({
      onChainPolicy: null,
      vaultDusdcRaw: null,
      ownerDusdcRaw: 0n,
    });
    const bootstrapSpy = vi
      .spyOn(vaultService, "requestBootstrapSol")
      .mockResolvedValue(undefined);

    const wrapper = ({ children }: { readonly children: ReactNode }) => (
      <I18nProvider>
        <VaultControlProvider>{children}</VaultControlProvider>
      </I18nProvider>
    );

    renderHook(() => useVaultControl(), { wrapper });

    await waitFor(() => {
      expect(bootstrapSpy).toHaveBeenCalledTimes(1);
    });
    expect(bootstrapSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerAddress: mockOwnerPk.toBase58(),
      }),
    );
    await waitFor(() => {
      expect(mockRefreshSolBalance).toHaveBeenCalled();
    });
  });
});

