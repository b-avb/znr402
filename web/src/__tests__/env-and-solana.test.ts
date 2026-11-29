import { deriveVaultAddresses } from "@znr402/mcp/pda";
import { AEGIS402_PROGRAM_ID } from "@znr402/mcp/types";
import { Keypair, SystemProgram, Transaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { resolvePublicAppConfig } from "@/config/env";
import {
  explorerAddressUrl,
  formatLamportsToSol,
  shortenAddress,
  utf8ByteLength,
} from "@/lib/format";
import {
  computeVaultPreview,
  decodeSignedTransactionBase64,
  encodeTransactionBase64,
  tryParsePublicKey,
} from "@/lib/solana";

describe("Public environment security & validation (env.ts)", () => {
  it("resolves safe Devnet defaults and sandbox Pollar mode when env vars are unset", () => {
    const cfg = resolvePublicAppConfig({});
    expect(cfg.solanaRpcUrl).toBe("https://api.devnet.solana.com");
    expect(cfg.solanaCluster).toBe("devnet");
    expect(cfg.aegisProgramIdBase58).toBe(AEGIS402_PROGRAM_ID.toBase58());
    expect(cfg.znrProgramIdBase58).toBe(AEGIS402_PROGRAM_ID.toBase58());
    expect(cfg.isPollarApiKeyConfigured).toBe(false);
    expect(cfg.demoVideoEmbedUrl).toBe(
      "https://www.youtube.com/embed/oYAqKe9_eqw",
    );
    expect(Object.isFrozen(cfg)).toBe(true);
  });

  it("supports NEXT_PUBLIC_ZNR402_PROGRAM_ID primary and NEXT_PUBLIC_AEGIS402_PROGRAM_ID fallback", () => {
    const customProg = Keypair.generate().publicKey.toBase58();
    const fallbackProg = Keypair.generate().publicKey.toBase58();

    const primaryCfg = resolvePublicAppConfig({
      NEXT_PUBLIC_ZNR402_PROGRAM_ID: customProg,
      NEXT_PUBLIC_AEGIS402_PROGRAM_ID: fallbackProg,
    });
    expect(primaryCfg.znrProgramIdBase58).toBe(customProg);
    expect(primaryCfg.aegisProgramIdBase58).toBe(customProg);

    const fallbackCfg = resolvePublicAppConfig({
      NEXT_PUBLIC_AEGIS402_PROGRAM_ID: fallbackProg,
    });
    expect(fallbackCfg.znrProgramIdBase58).toBe(fallbackProg);
  });

  it("activates live Pollar mode and normalizes YouTube/Loom video embed URLs", () => {
    const cfg = resolvePublicAppConfig({
      NEXT_PUBLIC_SOLANA_RPC_URL:
        "https://my-quicknode.solana-devnet.quiknode.pro/abc/",
      NEXT_PUBLIC_POLLAR_API_KEY: "  pk_live_pollar_demo_123  ",
    });
    expect(cfg.isPollarApiKeyConfigured).toBe(true);
    expect(cfg.pollarApiKey).toBe("pk_live_pollar_demo_123");
    expect(cfg.solanaCluster).toBe("devnet");

    expect(
      resolvePublicAppConfig({
        NEXT_PUBLIC_DEMO_VIDEO_EMBED_URL:
          "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      }).demoVideoEmbedUrl,
    ).toBe("https://www.youtube.com/embed/dQw4w9WgXcQ");

    expect(
      resolvePublicAppConfig({
        NEXT_PUBLIC_DEMO_VIDEO_EMBED_URL: "https://youtu.be/dQw4w9WgXcQ?si=abc",
      }).demoVideoEmbedUrl,
    ).toBe("https://www.youtube.com/embed/dQw4w9WgXcQ");

    expect(
      resolvePublicAppConfig({
        NEXT_PUBLIC_DEMO_VIDEO_EMBED_URL:
          "https://www.loom.com/share/a1b2c3d4e5f6g7h8",
      }).demoVideoEmbedUrl,
    ).toBe("https://www.loom.com/embed/a1b2c3d4e5f6g7h8");

    expect(
      resolvePublicAppConfig({
        NEXT_PUBLIC_DEMO_VIDEO_EMBED_URL: "http://insecure.example.com/embed",
      }).demoVideoEmbedUrl,
    ).toBeNull();
  });

  it("rejects non-HTTP(S) RPC URL injection and malformed Solana Program IDs", () => {
    expect(() =>
      resolvePublicAppConfig({
        NEXT_PUBLIC_SOLANA_RPC_URL: "javascript:alert(1)",
      }),
    ).toThrow();

    expect(() =>
      resolvePublicAppConfig({
        NEXT_PUBLIC_SOLANA_RPC_URL: "file:///etc/passwd",
      }),
    ).toThrow();

    expect(() =>
      resolvePublicAppConfig({
        NEXT_PUBLIC_ZNR402_PROGRAM_ID: "not-a-valid-solana-pubkey",
      }),
    ).toThrow();

    expect(() =>
      resolvePublicAppConfig({
        NEXT_PUBLIC_AEGIS402_PROGRAM_ID: "not-a-valid-solana-pubkey",
      }),
    ).toThrow();
  });
});

describe("Solana off-curve PDA preview & transaction codecs (solana.ts & format.ts)", () => {
  it("derives exact off-curve VaultAuthority and VaultPolicy PDAs matching @znr402/mcp", () => {
    const owner = Keypair.generate().publicKey;
    const outcome = computeVaultPreview(
      owner,
      "prod-agent-01",
      AEGIS402_PROGRAM_ID,
    );
    const expected = deriveVaultAddresses(
      owner,
      "prod-agent-01",
      AEGIS402_PROGRAM_ID,
    );

    expect(outcome.validationError).toBeNull();
    expect(outcome.preview).not.toBeNull();
    expect(outcome.preview?.isOffCurve).toBe(true);
    expect(outcome.preview?.vaultPolicy).toBe(expected.vaultPolicy.toBase58());
    expect(outcome.preview?.vaultAuthority).toBe(
      expected.vaultAuthority.toBase58(),
    );
    expect(outcome.preview?.vaultTokenAccount).toBe(
      expected.vaultTokenAccount.toBase58(),
    );
  });

  it("enforces strict 1..=32 UTF-8 byte bounds and rejects whitespace-only or untrimmed vault_name (GC2-F1)", () => {
    const owner = Keypair.generate().publicKey;

    const empty = computeVaultPreview(owner, "", AEGIS402_PROGRAM_ID);
    expect(empty.preview).toBeNull();
    expect(empty.validationError).toContain("1–32 UTF-8 bytes");

    const spacesOnly = computeVaultPreview(owner, "   ", AEGIS402_PROGRAM_ID);
    expect(spacesOnly.preview).toBeNull();
    expect(spacesOnly.validationError).not.toBeNull();

    const untrimmed = computeVaultPreview(
      owner,
      " prod-agent-01 ",
      AEGIS402_PROGRAM_ID,
    );
    expect(untrimmed.preview).toBeNull();
    expect(untrimmed.validationError).toContain("1–32 UTF-8 bytes");

    // 9 emojis * 4 UTF-8 bytes = 36 bytes (> 32 bytes despite length < 32 UTF-16 code units)
    const multibyteOverflow = "🛡️".repeat(6);
    expect(utf8ByteLength(multibyteOverflow)).toBeGreaterThan(32);
    const overflow = computeVaultPreview(
      owner,
      multibyteOverflow,
      AEGIS402_PROGRAM_ID,
    );
    expect(overflow.preview).toBeNull();
    expect(overflow.validationError).toContain("32 UTF-8 bytes or fewer");
  });

  it("round-trips Solana transactions through Base64 cleanly for Pollar SIWS signing", () => {
    const feePayer = Keypair.generate();
    const recipient = Keypair.generate().publicKey;
    const tx = new Transaction({
      feePayer: feePayer.publicKey,
      recentBlockhash: Keypair.generate().publicKey.toBase58(),
    }).add(
      SystemProgram.transfer({
        fromPubkey: feePayer.publicKey,
        toPubkey: recipient,
        lamports: 500_000,
      }),
    );

    const unsignedB64 = encodeTransactionBase64(tx);
    const restored = decodeSignedTransactionBase64(unsignedB64, tx);
    restored.sign(feePayer);

    const signedB64 = encodeTransactionBase64(restored);
    const verifiedSigned = decodeSignedTransactionBase64(signedB64, tx);
    expect(verifiedSigned.verifySignatures()).toBe(true);
  });

  it("formats bigint lamports, addresses, and explorer URLs accurately without '--' placeholders", () => {
    expect(formatLamportsToSol(null)).toBeNull();
    expect(formatLamportsToSol(0n, 4)).toBe("0.0000");
    expect(formatLamportsToSol(2_448_945_320n, 4)).toBe("2.4489");
    expect(
      shortenAddress("3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB", 4),
    ).toBe("3LPr...LUWB");
    expect(
      explorerAddressUrl(
        "3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB",
        "devnet",
      ),
    ).toBe(
      "https://explorer.solana.com/address/3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB?cluster=devnet",
    );
    expect(tryParsePublicKey("invalid")).toBeNull();
    expect(
      tryParsePublicKey(AEGIS402_PROGRAM_ID.toBase58())?.toBase58(),
    ).toBe(AEGIS402_PROGRAM_ID.toBase58());
  });
});
