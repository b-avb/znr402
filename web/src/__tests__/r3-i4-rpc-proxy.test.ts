import { AEGIS402_PROGRAM_ID } from "@znr402/mcp/types";
import { Keypair, PublicKey } from "@solana/web3.js";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  OnChainReceiptsSection,
  resetReceiptsCacheForTests,
  setReceiptsCacheEnabledForTests,
} from "@/components/payments/OnChainReceiptsSection";
import {
  ScalableWhitelistSection,
  resetWhitelistCacheForTests,
  setWhitelistCacheEnabledForTests,
} from "@/components/policy/ScalableWhitelistSection";
import { I18nProvider } from "@/i18n";
import {
  createRateLimitedRpcFetch,
  isTransientRpcError,
} from "@/lib/rpc-resilience";
import {
  MAX_RPC_BODY_BYTES,
  READ_CACHE_TTL_MS,
  handleSolanaRpcProxyRequest,
  resetSolanaRpcProxyStateForTests,
} from "@/lib/server/solana-rpc-proxy";
import { computeVaultPreview } from "@/lib/solana";
import {
  PAYMENT_RECEIPT_DISCRIMINATOR,
  PAYMENT_RECEIPT_SPACE,
  WHITELIST_ENTRY_DISCRIMINATOR,
  WHITELIST_ENTRY_SPACE,
  deriveReceiptPdaBrowser,
  deriveWhitelistEntryPdaBrowser,
} from "@/lib/vault-codec";
import * as vaultService from "@/lib/vault-service";

const mockOwnerPk = Keypair.generate().publicKey;
const mockPreview = computeVaultPreview(
  mockOwnerPk,
  "proxy-test-vault",
  AEGIS402_PROGRAM_ID,
).preview!;

const mockConnection = {
  getProgramAccounts: vi.fn(async () => []),
};

vi.mock("@solana/wallet-adapter-react", () => ({
  useConnection: () => ({ connection: mockConnection }),
}));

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
    solBalanceLamports: 25_000_000n,
    solBalanceFormatted: "0.0250",
    balanceLoading: false,
    balanceError: null,
    vaultName: "proxy-test-vault",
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
    refreshSolBalance: vi.fn(async () => {}),
    disconnectAll: vi.fn(async () => {}),
    signOwnerTransaction: vi.fn(async (tx) => tx),
  }),
}));

function makeRpcRequest(body: unknown, contentLengthOverride?: number): Request {
  const serialized = typeof body === "string" ? body : JSON.stringify(body);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (contentLengthOverride !== undefined) {
    headers["Content-Length"] = String(contentLengthOverride);
  }
  return new Request("http://127.0.0.1:3402/api/solana-rpc", {
    method: "POST",
    headers,
    body: serialized,
  });
}

describe("ZNR402 R3-I4 Server JSON-RPC Proxy & Cross-Tab Read Coalescing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSolanaRpcProxyStateForTests();
    resetReceiptsCacheForTests();
    resetWhitelistCacheForTests();
    setReceiptsCacheEnabledForTests(null);
    setWhitelistCacheEnabledForTests(null);
    mockConnection.getProgramAccounts.mockReset();
    mockConnection.getProgramAccounts.mockResolvedValue([]);
  });

  afterEach(() => {
    setReceiptsCacheEnabledForTests(null);
    setWhitelistCacheEnabledForTests(null);
    vi.restoreAllMocks();
  });

  it("rejects disallowed/admin RPC methods and invalid JSON-RPC payloads with 400 + no-store", async () => {
    const baseFetch = vi.fn();

    for (const method of [
      "requestAirdrop",
      "getClusterNodes",
      "getHealth",
      "setLogFilter",
      "getIdentity",
    ]) {
      const res = await handleSolanaRpcProxyRequest(
        makeRpcRequest({ jsonrpc: "2.0", id: 1, method, params: [] }),
        { baseFetch: baseFetch as typeof fetch },
      );
      expect(res.status).toBe(400);
      expect(res.headers.get("cache-control")).toContain("no-store");
    }

    const wrongVersion = await handleSolanaRpcProxyRequest(
      makeRpcRequest({ jsonrpc: "1.0", id: 2, method: "getBalance", params: [] }),
      { baseFetch: baseFetch as typeof fetch },
    );
    expect(wrongVersion.status).toBe(400);

    const badJson = await handleSolanaRpcProxyRequest(
      makeRpcRequest("{not-valid-json"),
      { baseFetch: baseFetch as typeof fetch },
    );
    expect(badJson.status).toBe(400);

    const emptyBatch = await handleSolanaRpcProxyRequest(makeRpcRequest([]), {
      baseFetch: baseFetch as typeof fetch,
    });
    expect(emptyBatch.status).toBe(400);

    const oversizedBatch = await handleSolanaRpcProxyRequest(
      makeRpcRequest(
        Array.from({ length: 6 }, (_, i) => ({
          jsonrpc: "2.0",
          id: i + 1,
          method: "getSlot",
        })),
      ),
      { baseFetch: baseFetch as typeof fetch },
    );
    expect(oversizedBatch.status).toBe(400);

    const mixedBatch = await handleSolanaRpcProxyRequest(
      makeRpcRequest([
        { jsonrpc: "2.0", id: 1, method: "getSlot" },
        { jsonrpc: "2.0", id: 2, method: "requestAirdrop" },
      ]),
      { baseFetch: baseFetch as typeof fetch },
    );
    expect(mixedBatch.status).toBe(400);

    const tooLarge = await handleSolanaRpcProxyRequest(
      makeRpcRequest({
        jsonrpc: "2.0",
        id: 3,
        method: "getBalance",
        params: ["x".repeat(MAX_RPC_BODY_BYTES + 128)],
      }),
      { baseFetch: baseFetch as typeof fetch },
    );
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.headers.get("cache-control")).toContain("no-store");

    expect(baseFetch).not.toHaveBeenCalled();
  });

  it("forwards allowlisted methods to trusted getServerSolanaRpcUrl(), recovers from upstream 429 retries, and degrades exhausted 429 to JSON-RPC 200 -32005", async () => {
    const observedUrls: string[] = [];
    let attempts = 0;
    const recoveringFetch = vi.fn(async (url: Parameters<typeof fetch>[0]) => {
      observedUrls.push(String(url));
      attempts += 1;
      if (attempts <= 2) {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            error: { code: 429, message: "Too Many Requests" },
          }),
          { status: 429, headers: { "Retry-After": "0.01" } },
        );
      }
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 99,
          result: { context: { slot: 527322300 }, value: 42_000_000 },
        }),
        { status: 200 },
      );
    });

    const okRes = await handleSolanaRpcProxyRequest(
      makeRpcRequest({
        jsonrpc: "2.0",
        id: 99,
        method: "getBalance",
        params: [mockOwnerPk.toBase58()],
      }),
      {
        baseFetch: recoveringFetch as typeof fetch,
        rpcFetchOptions: { backoffMs: [5, 10], maxConcurrent: 4, minSpacingMs: 0 },
        envOverride: {
          NODE_ENV: "test",
          SOLANA_RPC_URL: "https://trusted-quicknode.example.org/rpc-token",
        },
      },
    );

    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("cache-control")).toContain("no-store");
    expect(attempts).toBe(3);
    expect(
      observedUrls.every(
        (u) => u === "https://trusted-quicknode.example.org/rpc-token",
      ),
    ).toBe(true);
    const okJson = (await okRes.json()) as {
      id: number;
      result: { value: number };
    };
    expect(okJson.id).toBe(99);
    expect(okJson.result.value).toBe(42_000_000);

    // Exhausted upstream 429 returns HTTP 200 JSON-RPC -32005 (zero Chromium 429 console error)
    const always429Fetch = vi.fn(
      async () =>
        new Response("Rate limit exceeded", {
          status: 429,
          headers: { "Retry-After": "0.01" },
        }),
    );

    const degradedRes = await handleSolanaRpcProxyRequest(
      makeRpcRequest({
        jsonrpc: "2.0",
        id: "tx-status-7",
        method: "getSignatureStatuses",
        params: [["5".repeat(88)]],
      }),
      {
        baseFetch: always429Fetch as typeof fetch,
        rpcFetchOptions: { backoffMs: [5], maxConcurrent: 4, minSpacingMs: 0 },
      },
    );

    expect(degradedRes.status).toBe(200);
    expect(degradedRes.headers.get("cache-control")).toContain("no-store");
    const degradedBody = (await degradedRes.json()) as {
      jsonrpc: string;
      id: string;
      error: { code: number; message: string };
    };
    expect(degradedBody.jsonrpc).toBe("2.0");
    expect(degradedBody.id).toBe("tx-status-7");
    expect(degradedBody.error.code).toBe(-32005);
    expect(isTransientRpcError(new Error(degradedBody.error.message))).toBe(true);
  });

  it("coalesces concurrent and short-TTL getProgramAccounts bursts while preserving distinct ids, and NEVER caches sendTransaction or getLatestBlockhash", async () => {
    let clockMs = 1_764_000_000_000;
    let upstreamCount = 0;
    const coalescingFetch = vi.fn(async (_url, init) => {
      upstreamCount += 1;
      const body = JSON.parse(String(init?.body)) as {
        id: number;
        method: string;
      };
      await new Promise((r) => setTimeout(r, 15));
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: [{ method: body.method, seq: upstreamCount }],
        }),
        { status: 200 },
      );
    });

    const params = [
      AEGIS402_PROGRAM_ID.toBase58(),
      { commitment: "confirmed", encoding: "base64" },
    ];

    // 1. Concurrent burst of 3 identical getProgramAccounts calls with different ids
    const [r1, r2, r3] = await Promise.all([
      handleSolanaRpcProxyRequest(
        makeRpcRequest({
          jsonrpc: "2.0",
          id: 101,
          method: "getProgramAccounts",
          params,
        }),
        {
          baseFetch: coalescingFetch as typeof fetch,
          rpcFetchOptions: { backoffMs: [5], minSpacingMs: 0 },
          nowMs: () => clockMs,
        },
      ),
      handleSolanaRpcProxyRequest(
        makeRpcRequest({
          jsonrpc: "2.0",
          id: 102,
          method: "getProgramAccounts",
          params,
        }),
        {
          baseFetch: coalescingFetch as typeof fetch,
          rpcFetchOptions: { backoffMs: [5], minSpacingMs: 0 },
          nowMs: () => clockMs,
        },
      ),
      handleSolanaRpcProxyRequest(
        makeRpcRequest({
          jsonrpc: "2.0",
          id: 103,
          method: "getProgramAccounts",
          params: [
            AEGIS402_PROGRAM_ID.toBase58(),
            { encoding: "base64", commitment: "confirmed" },
          ],
        }),
        {
          baseFetch: coalescingFetch as typeof fetch,
          rpcFetchOptions: { backoffMs: [5], minSpacingMs: 0 },
          nowMs: () => clockMs,
        },
      ),
    ]);

    expect(upstreamCount).toBe(1);
    expect(((await r1.json()) as { id: number }).id).toBe(101);
    expect(((await r2.json()) as { id: number }).id).toBe(102);
    expect(((await r3.json()) as { id: number }).id).toBe(103);

    // 2. Subsequent call within 1500ms hits TTL cache
    clockMs += 800;
    const r4 = await handleSolanaRpcProxyRequest(
      makeRpcRequest({
        jsonrpc: "2.0",
        id: 104,
        method: "getProgramAccounts",
        params,
      }),
      {
        baseFetch: coalescingFetch as typeof fetch,
        rpcFetchOptions: { backoffMs: [5], minSpacingMs: 0 },
        nowMs: () => clockMs,
      },
    );
    expect(upstreamCount).toBe(1);
    expect(((await r4.json()) as { id: number }).id).toBe(104);

    // 3. After TTL expiry (> 1500ms), upstream is queried again
    clockMs += READ_CACHE_TTL_MS;
    const r5 = await handleSolanaRpcProxyRequest(
      makeRpcRequest({
        jsonrpc: "2.0",
        id: 105,
        method: "getProgramAccounts",
        params,
      }),
      {
        baseFetch: coalescingFetch as typeof fetch,
        rpcFetchOptions: { backoffMs: [5], minSpacingMs: 0 },
        nowMs: () => clockMs,
      },
    );
    expect(upstreamCount).toBe(2);
    expect(((await r5.json()) as { id: number }).id).toBe(105);

    // 4. Non-cacheable methods NEVER hit cache
    await handleSolanaRpcProxyRequest(
      makeRpcRequest({
        jsonrpc: "2.0",
        id: 201,
        method: "getLatestBlockhash",
        params: [{ commitment: "confirmed" }],
      }),
      {
        baseFetch: coalescingFetch as typeof fetch,
        rpcFetchOptions: { backoffMs: [5], minSpacingMs: 0 },
        nowMs: () => clockMs,
      },
    );
    await handleSolanaRpcProxyRequest(
      makeRpcRequest({
        jsonrpc: "2.0",
        id: 202,
        method: "getLatestBlockhash",
        params: [{ commitment: "confirmed" }],
      }),
      {
        baseFetch: coalescingFetch as typeof fetch,
        rpcFetchOptions: { backoffMs: [5], minSpacingMs: 0 },
        nowMs: () => clockMs,
      },
    );
    await handleSolanaRpcProxyRequest(
      makeRpcRequest({
        jsonrpc: "2.0",
        id: 203,
        method: "sendTransaction",
        params: ["deadbeef", { encoding: "base64" }],
      }),
      {
        baseFetch: coalescingFetch as typeof fetch,
        rpcFetchOptions: { backoffMs: [5], minSpacingMs: 0 },
        nowMs: () => clockMs,
      },
    );
    await handleSolanaRpcProxyRequest(
      makeRpcRequest({
        jsonrpc: "2.0",
        id: 204,
        method: "sendTransaction",
        params: ["deadbeef", { encoding: "base64" }],
      }),
      {
        baseFetch: coalescingFetch as typeof fetch,
        rpcFetchOptions: { backoffMs: [5], minSpacingMs: 0 },
        nowMs: () => clockMs,
      },
    );

    expect(upstreamCount).toBe(6);
  });

  it("createRateLimitedRpcFetch routes POST through proxyPath in real HTTP(S) browser, and directly in jsdom/non-browser env", async () => {
    const calledUrls: string[] = [];
    const baseFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      calledUrls.push(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url,
      );
      return new Response(JSON.stringify({ jsonrpc: "2.0", result: 1 }), {
        status: 200,
      });
    });

    const rpcFetch = createRateLimitedRpcFetch(baseFetch as typeof fetch, {
      proxyPath: "/api/solana-rpc",
      backoffMs: [5],
      minSpacingMs: 0,
    });

    // Default jsdom navigator.userAgent contains "jsdom" -> direct URL
    await rpcFetch("https://api.devnet.solana.com", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot" }),
    });
    expect(calledUrls[0]).toBe("https://api.devnet.solana.com");

    // Simulate real HTTP(S) browser userAgent -> routes through /api/solana-rpc
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
    );
    await rpcFetch("https://api.devnet.solana.com", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "getSlot" }),
    });
    await rpcFetch("https://api.devnet.solana.com/health", {
      method: "GET",
    });

    expect(calledUrls[1]).toBe("/api/solana-rpc");
    expect(calledUrls[2]).toBe("https://api.devnet.solana.com/health");
  });

  it("coalesces OnChainReceiptsSection and ScalableWhitelistSection across rapid remounts and invalidates on mutations", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 Chrome/120.0",
    );
    setReceiptsCacheEnabledForTests(true);
    setWhitelistCacheEnabledForTests(true);

    const invoiceHash = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const [receiptPda] = deriveReceiptPdaBrowser(
      new PublicKey(mockPreview.vaultPolicy),
      invoiceHash,
      AEGIS402_PROGRAM_ID,
    );
    const uriBytes = Buffer.from("/api/x402/alpha-feed", "utf8");
    const receiptBuf = new Uint8Array(PAYMENT_RECEIPT_SPACE);
    receiptBuf.set(PAYMENT_RECEIPT_DISCRIMINATOR, 0);
    receiptBuf.set(new PublicKey(mockPreview.vaultPolicy).toBytes(), 8);
    receiptBuf.set(Keypair.generate().publicKey.toBytes(), 40);
    receiptBuf.set(Keypair.generate().publicKey.toBytes(), 72);
    receiptBuf.set(Keypair.generate().publicKey.toBytes(), 104);
    new DataView(receiptBuf.buffer).setBigUint64(136, 2_000_000n, true);
    receiptBuf.set(invoiceHash, 144);
    new DataView(receiptBuf.buffer).setUint32(176, uriBytes.length, true);
    receiptBuf.set(uriBytes, 180);
    new DataView(receiptBuf.buffer).setBigInt64(
      180 + uriBytes.length,
      1_764_000_500n,
      true,
    );

    mockConnection.getProgramAccounts.mockResolvedValue([
      { pubkey: receiptPda, account: { data: Buffer.from(receiptBuf) } },
    ] as never[]);

    // Mount 1: fetches receipts once
    const view1 = render(
      createElement(
        I18nProvider,
        null,
        createElement(OnChainReceiptsSection, {
          vaultPolicy: mockPreview.vaultPolicy,
          totalSettled: 1n,
          refreshTrigger: "sig-1",
        }),
      ),
    );
    await waitFor(() => {
      expect(mockConnection.getProgramAccounts).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByText(/2\.00 dUSDC/)).toBeInTheDocument();
    view1.unmount();

    // Mount 2 & 3 (tab switches where trace is null): hit 10s cache with 0 extra RPC calls
    const view2 = render(
      createElement(
        I18nProvider,
        null,
        createElement(OnChainReceiptsSection, {
          vaultPolicy: mockPreview.vaultPolicy,
          totalSettled: 1n,
          refreshTrigger: null,
        }),
      ),
    );
    expect(screen.getByText(/2\.00 dUSDC/)).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 180));
    expect(mockConnection.getProgramAccounts).toHaveBeenCalledTimes(1);
    view2.unmount();

    // New refreshTrigger invalidates receipts cache
    const view3 = render(
      createElement(
        I18nProvider,
        null,
        createElement(OnChainReceiptsSection, {
          vaultPolicy: mockPreview.vaultPolicy,
          totalSettled: 1n,
          refreshTrigger: "sig-2",
        }),
      ),
    );
    await waitFor(() => {
      expect(mockConnection.getProgramAccounts).toHaveBeenCalledTimes(2);
    });
    view3.unmount();

    // Whitelist cross-tab cache & invalidation on Remove
    mockConnection.getProgramAccounts.mockClear();
    const recipient = Keypair.generate().publicKey;
    const [wlPda] = deriveWhitelistEntryPdaBrowser(
      new PublicKey(mockPreview.vaultPolicy),
      recipient,
      AEGIS402_PROGRAM_ID,
    );
    const wlBuf = new Uint8Array(WHITELIST_ENTRY_SPACE);
    wlBuf.set(WHITELIST_ENTRY_DISCRIMINATOR, 0);
    wlBuf.set(new PublicKey(mockPreview.vaultPolicy).toBytes(), 8);
    wlBuf.set(recipient.toBytes(), 40);
    new DataView(wlBuf.buffer).setBigInt64(72, 1_764_000_100n, true);
    wlBuf[80] = 250;

    mockConnection.getProgramAccounts
      .mockResolvedValueOnce([
        { pubkey: wlPda, account: { data: Buffer.from(wlBuf) } },
      ] as never[])
      .mockResolvedValueOnce([] as never[]);
    vi.spyOn(vaultService, "signAndConfirmOwnerTransaction").mockResolvedValue(
      "SigRemoveWhitelistCacheTest",
    );

    const wl1 = render(
      createElement(I18nProvider, null, createElement(ScalableWhitelistSection)),
    );
    await waitFor(() => {
      expect(screen.getByText(recipient.toBase58())).toBeInTheDocument();
    });
    expect(mockConnection.getProgramAccounts).toHaveBeenCalledTimes(1);
    wl1.unmount();

    // Remount hits 10s cache with 0 extra RPC calls
    const wl2 = render(
      createElement(I18nProvider, null, createElement(ScalableWhitelistSection)),
    );
    await waitFor(() => {
      expect(screen.getByText(recipient.toBase58())).toBeInTheDocument();
    });
    expect(mockConnection.getProgramAccounts).toHaveBeenCalledTimes(1);

    // Mutate (Reclaim Rent) -> invalidates cache and forces fresh fetch
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Reclaim Rent" }));
    });
    await waitFor(() => {
      expect(mockConnection.getProgramAccounts).toHaveBeenCalledTimes(2);
    });
    wl2.unmount();
  });
});
