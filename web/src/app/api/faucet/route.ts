import { MAX_VAULT_NAME_BYTES } from "@aegis402/mcp/types";
import { Connection, PublicKey } from "@solana/web3.js";
import { NextResponse } from "next/server";
import { z } from "zod";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import { utf8ByteLength } from "@/lib/format";
import {
  DUSDC_DECIMALS,
  checkFaucetRateLimit,
  ensureFaucetAssetsOnChain,
  executeBootstrapSolTopUp,
  executeMintVaultDusdc,
  loadFaucetRuntimeAssets,
} from "@/lib/server/faucet";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const pubkeyStringSchema = z
  .string()
  .trim()
  .min(32)
  .max(44)
  .refine((val) => {
    try {
      new PublicKey(val);
      return true;
    } catch {
      return false;
    }
  }, "Invalid Solana base58 public key.");

const faucetPostSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("bootstrap-sol"),
    ownerAddress: pubkeyStringSchema,
    agentAddress: pubkeyStringSchema.optional(),
  }),
  z.object({
    mode: z.literal("mint-dusdc"),
    ownerAddress: pubkeyStringSchema,
    vaultName: z
      .string()
      .min(1, "Vault name is required.")
      .refine(
        (val) => {
          const bytes = utf8ByteLength(val);
          return bytes >= 1 && bytes <= MAX_VAULT_NAME_BYTES;
        },
        `Vault name must be 1–${MAX_VAULT_NAME_BYTES} UTF-8 bytes.`,
      ),
    agentAddress: pubkeyStringSchema.optional(),
  }),
]);

function getClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0]?.trim() || "unknown";
  }
  return request.headers.get("x-real-ip")?.trim() || "local";
}

export async function GET() {
  try {
    const assets = loadFaucetRuntimeAssets();
    if (!assets) {
      return NextResponse.json({
        configured: false,
        dusdcMint: null,
        decimals: DUSDC_DECIMALS,
        defaultMerchant: null,
        faucetAuthority: null,
      });
    }

    const connection = new Connection(
      PUBLIC_APP_CONFIG.solanaRpcUrl,
      "confirmed",
    );
    await ensureFaucetAssetsOnChain(connection, assets);

    return NextResponse.json({
      configured: true,
      dusdcMint: assets.dusdcMint.toBase58(),
      decimals: DUSDC_DECIMALS,
      defaultMerchant: assets.demoMerchant.toBase58(),
      faucetAuthority: assets.authority.publicKey.toBase58(),
    });
  } catch (err: unknown) {
    return NextResponse.json(
      {
        configured: false,
        dusdcMint: null,
        decimals: DUSDC_DECIMALS,
        defaultMerchant: null,
        faucetAuthority: null,
        error:
          err instanceof Error
            ? err.message
            : "Failed to initialize Devnet dUSDC mint.",
      },
      { status: 503 },
    );
  }
}

export async function POST(request: Request) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body." },
      { status: 400 },
    );
  }

  const parsed = faucetPostSchema.safeParse(rawBody);
  if (!parsed.success) {
    const firstIssue =
      parsed.error.issues[0]?.message ?? "Invalid faucet request parameters.";
    return NextResponse.json({ error: firstIssue }, { status: 400 });
  }

  const assets = loadFaucetRuntimeAssets();
  if (!assets) {
    return NextResponse.json(
      {
        error:
          "Devnet faucet authority is not configured on this server (AEGIS402_FAUCET_SECRET_KEY).",
      },
      { status: 503 },
    );
  }

  const clientIp = getClientIp(request);
  const bucketKey = `${clientIp}:${parsed.data.ownerAddress}:${parsed.data.mode}`;
  const rateCheck = checkFaucetRateLimit(bucketKey);
  if (!rateCheck.allowed) {
    return NextResponse.json(
      {
        error: `Rate limit reached. Please wait ${rateCheck.retryAfterSec}s before requesting Devnet test funds again.`,
      },
      {
        status: 429,
        headers: { "Retry-After": String(rateCheck.retryAfterSec) },
      },
    );
  }

  const connection = new Connection(
    PUBLIC_APP_CONFIG.solanaRpcUrl,
    "confirmed",
  );
  const ownerPk = new PublicKey(parsed.data.ownerAddress);
  const agentPk = parsed.data.agentAddress
    ? new PublicKey(parsed.data.agentAddress)
    : null;

  try {
    if (parsed.data.mode === "bootstrap-sol") {
      const outcome = await executeBootstrapSolTopUp({
        connection,
        assets,
        owner: ownerPk,
        agent: agentPk,
      });
      return NextResponse.json({
        ok: true,
        mode: "bootstrap-sol",
        signature: outcome.signature,
        ownerTopUpLamports: outcome.ownerTopUpLamports,
        agentTopUpLamports: outcome.agentTopUpLamports,
      });
    }

    const mintOutcome = await executeMintVaultDusdc({
      connection,
      assets,
      owner: ownerPk,
      vaultName: parsed.data.vaultName,
      agent: agentPk,
    });

    return NextResponse.json({
      ok: true,
      mode: "mint-dusdc",
      signature: mintOutcome.signature,
      vaultTokenAccount: mintOutcome.vaultTokenAccount,
      mintedRaw: mintOutcome.mintedRaw,
      mintedFormatted: mintOutcome.mintedFormatted,
      dusdcMint: assets.dusdcMint.toBase58(),
    });
  } catch (err: unknown) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Devnet faucet transaction failed.",
      },
      { status: 500 },
    );
  }
}
