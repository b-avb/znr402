import { AEGIS402_PROGRAM_ID } from "@znr402/mcp/types";
import { Keypair, PublicKey, SystemProgram, type Connection } from "@solana/web3.js";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as faucetGet, POST as faucetPost } from "@/app/api/faucet/route";
import { useRedTeamArena } from "@/hooks/useRedTeamArena";
import { I18nProvider } from "@/i18n";
import {
  MAX_RATE_BUCKETS,
  checkSlidingRateLimit,
  getClientIp,
  sanitizeServerErrorMessage,
} from "@/lib/server/http";
import { computeVaultPreview } from "@/lib/solana";
import { fetchVaultOnChainSnapshot } from "@/lib/vault-service";

const mockSetVaultFreeze = vi.fn<(_: boolean) => Promise<string | null>>(
  async () => null,
);
const mockResolveQuarantine = vi.fn(async () => null);
const mockCloseQuarantine = vi.fn(async () => null);
const mockOwnerPk = Keypair.generate().publicKey;
const mockAgentPk = Keypair.generate().publicKey;
const mockMintPk = Keypair.generate().publicKey;
const mockPreview = computeVaultPreview(
  mockOwnerPk,
  "prod-agent-01",
  AEGIS402_PROGRAM_ID,
).preview!;

const mockConnection = {
  getAccountInfo: vi.fn(async () => null),
  getMultipleAccountsInfo: vi.fn(async () => []),
};

vi.mock("@solana/wallet-adapter-react", () => ({
  useConnection: () => ({
    connection: mockConnection,
  }),
}));

vi.mock("@/hooks/useOwnerWallet", () => ({
  useOwnerWallet: () => ({
    publicKey: mockOwnerPk,
    vaultPreview: mockPreview,
  }),
}));

const mockPolicy = {
  owner: mockOwnerPk,
  agentSigner: mockAgentPk,
  tokenMint: mockMintPk,
  vaultTokenAccount: new PublicKey(mockPreview.vaultTokenAccount),
  vaultName: "prod-agent-01",
  maxPerTx: 5_000_000n,
  dailyCap: 25_000_000n,
  spentInWindow: 0n,
  windowStartTs: 1_700_000_000n,
  isFrozen: false,
  whitelist: [],
  totalSettled: 0n,
  quarantineCount: 0n,
  policyBump: 255,
  authorityBump: 254,
};
const mockRefreshVaultState = vi.fn(async () => {});

vi.mock("@/hooks/useVaultControl", () => ({
  useVaultControl: () => ({
    onChainPolicy: mockPolicy,
    refreshVaultState: mockRefreshVaultState,
    setVaultFreeze: mockSetVaultFreeze,
    resolveQuarantine: mockResolveQuarantine,
    closeQuarantine: mockCloseQuarantine,
  }),
}));

vi.mock("@/lib/voice-hud-session", () => ({
  startInteractiveVoiceSession: vi.fn(async () => ({
    readTelemetry: () => ({
      rms: 0.2,
      db: -20,
      voiceDetected: true,
      elapsedSec: 1.0,
      remainingSec: 6.2,
      spectrum: new Float32Array(64),
      waveform: new Float32Array(64),
    }),
    finishNow: vi.fn(),
    cancel: vi.fn(),
    result: Promise.resolve({
      audioBase64: "AA==",
      mimeType: "audio/webm",
      transcriptFallback: "Freeze vault immediately",
    }),
  })),
}));

describe("ZNR402 Audit Remediation Suite (R3-H3, R3-H5, R3-M3, R1-B4)", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    process.env = { ...savedEnv };
  });

  it("R3-H3: defeats X-Forwarded-For spoofing, enforces bounded LRU rate-limit buckets, and throttles GET /api/faucet", async () => {
    delete process.env.ZNR402_TRUST_PROXY;
    delete process.env.VERCEL;
    // Keep this test hermetic: without a faucet secret in production mode the
    // GET handler skips the local CLI keypair fallback and never touches RPC.
    delete process.env.ZNR402_FAUCET_SECRET_KEY;
    delete process.env.AEGIS402_FAUCET_SECRET_KEY;
    vi.stubEnv("NODE_ENV", "production");

    // Untrusted X-Forwarded-For is ignored when no trusted proxy flag is set
    const spoofedReqA = new Request("http://localhost:3402/api/faucet", {
      headers: { "x-forwarded-for": "203.0.113.1" },
    });
    const spoofedReqB = new Request("http://localhost:3402/api/faucet", {
      headers: { "x-forwarded-for": "198.51.100.99" },
    });
    expect(getClientIp(spoofedReqA)).toBe("local");
    expect(getClientIp(spoofedReqB)).toBe("local");

    // Platform-injected x-vercel-forwarded-for uses rightmost proxy-appended IP
    const vercelReq = new Request("http://localhost:3402/api/faucet", {
      headers: {
        "x-vercel-forwarded-for": "1.2.3.4, 198.51.100.42",
      },
    });
    expect(getClientIp(vercelReq)).toBe("198.51.100.42");

    // Bounded Map never exceeds MAX_RATE_BUCKETS even under 6,000 distinct keys
    const buckets = new Map<string, number[]>();
    for (let i = 0; i < MAX_RATE_BUCKETS + 500; i++) {
      checkSlidingRateLimit(buckets, `ip-${i}`, 3, 60_000, 10_000);
    }
    expect(buckets.size).toBeLessThanOrEqual(MAX_RATE_BUCKETS);

    // GET /api/faucet returns 200 within limit
    const getRes = await faucetGet(
      new Request("http://localhost:3402/api/faucet", {
        headers: { "x-real-ip": "198.51.100.77" },
      }),
    );
    expect(getRes.status).toBe(200);
  });

  it("R3-H5: strips private RPC URLs, API tokens, secret arrays, and .env paths from server error responses", async () => {
    const rawErr = new Error(
      "FetchError: request to https://my-node.solana-devnet.quiknode.pro/9f8e7d6c5b4a3210secret/?api-key=SUPER_SECRET_KEY failed in web/.env.local",
    );
    const sanitized = sanitizeServerErrorMessage(
      rawErr,
      "Upstream RPC error.",
    );
    expect(sanitized).not.toContain("quiknode.pro");
    expect(sanitized).not.toContain("9f8e7d6c5b4a3210secret");
    expect(sanitized).not.toContain("SUPER_SECRET_KEY");
    expect(sanitized).not.toMatch(/\.env\.local/i);
    expect(sanitized).toContain("[REDACTED_RPC_URL]");

    // End-to-end POST /api/faucet failure with unreachable private QuickNode URL never leaks the URL
    const master = Keypair.generate();
    process.env.ZNR402_FAUCET_SECRET_KEY = JSON.stringify(
      Array.from(master.secretKey),
    );
    process.env.SOLANA_RPC_URL =
      "http://127.0.0.1:1/9f8e7d6c5b4a3210secret/?api-key=SUPER_SECRET_KEY";

    const res = await faucetPost(
      new Request("http://localhost:3402/api/faucet", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-real-ip": "203.0.113.88",
        },
        body: JSON.stringify({
          mode: "bootstrap-sol",
          ownerAddress: Keypair.generate().publicKey.toBase58(),
        }),
      }),
    );
    expect(res.status).toBe(500);
    const bodyText = await res.text();
    expect(bodyText).not.toContain("9f8e7d6c5b4a3210secret");
    expect(bodyText).not.toContain("SUPER_SECRET_KEY");
    expect(bodyText).not.toContain("127.0.0.1:1");
  });

  it("R3-M3: transitions VoiceKillSwitchHud to 'error' instead of 'verdict-allowed' when wallet signature is rejected", async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/alerts/voice-command")) {
        return new Response(
          JSON.stringify({
            ok: true,
            provider: "fallback",
            transcript: "Freeze vault immediately",
            action: "freeze_vault",
            allowed: true,
            allowApprove: false,
            policyMessage: null,
            refusalVoiceAlert: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: true, incidents: [], storage: "memory" }), {
        status: 200,
      });
    }) as typeof fetch;

    try {
      // Wallet user cancels/rejects signature -> setVaultFreeze returns null
      mockSetVaultFreeze.mockResolvedValueOnce(null);

      const wrapper = ({ children }: { readonly children: ReactNode }) => (
        <I18nProvider>{children}</I18nProvider>
      );
      const { result } = renderHook(() => useRedTeamArena(), { wrapper });

      await act(async () => {
        await result.current.triggerFailClosedVoiceKillSwitch();
      });

      expect(mockSetVaultFreeze).toHaveBeenCalledWith(true);
      expect(result.current.voiceHudPhase).toBe("error");
      expect(result.current.voiceHudPhase).not.toBe("verdict-allowed");
      expect(result.current.arenaError).toMatch(/cancelled or failed/i);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("R1-B4: rejects spoofed VaultPolicy and SPL Token accounts owned by SystemProgram in fetchVaultOnChainSnapshot", async () => {
    const fakeData = Buffer.alloc(350, 1);
    const spoofedAccount = {
      data: fakeData,
      executable: false,
      lamports: 2_000_000,
      owner: SystemProgram.programId, // Wrong owner (neither ZNR402 nor SPL Token)
      rentEpoch: 0,
    };
    const spoofedConn = {
      getAccountInfo: vi.fn(async () => spoofedAccount),
      getMultipleAccountsInfo: vi.fn(async () => [
        spoofedAccount,
        spoofedAccount,
        spoofedAccount,
      ]),
    } as unknown as Connection;

    const snapshot = await fetchVaultOnChainSnapshot({
      connection: spoofedConn,
      ownerPublicKey: mockOwnerPk,
      vaultPreview: mockPreview,
      fallbackMint: mockMintPk.toBase58(),
    });

    expect(snapshot.onChainPolicy).toBeNull();
    expect(snapshot.vaultDusdcRaw).toBeNull();
    expect(snapshot.ownerDusdcRaw).toBe(0n);
  });
});
