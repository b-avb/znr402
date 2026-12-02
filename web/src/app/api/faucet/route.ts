import { MAX_VAULT_NAME_BYTES } from "@znr402/mcp/types";
import { Connection, PublicKey } from "@solana/web3.js";
import { NextResponse } from "next/server";
import { z } from "zod";
import { utf8ByteLength } from "@/lib/format";
import {
  DUSDC_DECIMALS,
  checkFaucetRateLimit,
  ensureFaucetAssetsOnChain,
  executeBootstrapSolTopUp,
  executeMintTwinEoaDusdc,
  executeMintVaultDusdc,
  getServerSolanaRpcUrl,
  loadFaucetRuntimeAssets,
} from "@/lib/server/faucet";
import {
  getClientIp,
  pubkeyStringSchema,
  sanitizeServerErrorMessage,
} from "@/lib/server/http";
import { clearSolanaRpcReadCache } from "@/lib/server/solana-rpc-proxy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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
        (val) => val.trim().length > 0 && val === val.trim(),
        "Vault name cannot be blank or contain leading/trailing whitespace.",
      )
      .refine(
        (val) => {
          const bytes = utf8ByteLength(val);
          return bytes >= 1 && bytes <= MAX_VAULT_NAME_BYTES;
        },
        `Vault name must be 1–${MAX_VAULT_NAME_BYTES} UTF-8 bytes.`,
      ),
    agentAddress: pubkeyStringSchema.optional(),
  }),
  z.object({
    mode: z.literal("mint-eoa-dusdc"),
    ownerAddress: pubkeyStringSchema,
    eoaAddress: pubkeyStringSchema,
  }),
]);

export async function GET(request?: Request) {
  const clientIp = request ? getClientIp(request) : "local";
  const rateCheck = checkFaucetRateLimit(`faucet-get:${clientIp}`, 30, 60_000);
  if (!rateCheck.allowed) {
    return NextResponse.json(
      {
        configured: false,
        dusdcMint: null,
        decimals: DUSDC_DECIMALS,
        defaultMerchant: null,
        faucetAuthority: null,
        error: "Rate limit exceeded for faucet metadata.",
      },
      {
        status: 429,
        headers: { "Retry-After": String(rateCheck.retryAfterSec) },
      },
    );
  }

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

    const connection = new Connection(getServerSolanaRpcUrl(), "confirmed");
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
        error: sanitizeServerErrorMessage(
          err,
          "Failed to initialize Devnet dUSDC mint.",
        ),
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
          "Devnet faucet authority is not configured on this server (ZNR402_FAUCET_SECRET_KEY).",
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

  const connection = new Connection(getServerSolanaRpcUrl(), "confirmed");
  const ownerPk = new PublicKey(parsed.data.ownerAddress);

  try {
    if (parsed.data.mode === "mint-eoa-dusdc") {
      const eoaOutcome = await executeMintTwinEoaDusdc({
        connection,
        assets,
        eoaAgent: new PublicKey(parsed.data.eoaAddress),
      });
      return NextResponse.json({
        ok: true,
        mode: "mint-eoa-dusdc",
        signature: eoaOutcome.signature,
        eoaTokenAccount: eoaOutcome.eoaTokenAccount,
        balanceRaw: eoaOutcome.balanceRaw,
        balanceFormatted: eoaOutcome.balanceFormatted,
        dusdcMint: assets.dusdcMint.toBase58(),
      });
    }

    const agentPk = parsed.data.agentAddress
      ? new PublicKey(parsed.data.agentAddress)
      : null;

    if (parsed.data.mode === "bootstrap-sol") {
      const outcome = await executeBootstrapSolTopUp({
        connection,
        assets,
        owner: ownerPk,
        agent: agentPk,
      });
      if (outcome.signature) {
        clearSolanaRpcReadCache();
      }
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
    clearSolanaRpcReadCache();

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
        error: sanitizeServerErrorMessage(
          err,
          "Devnet faucet transaction failed.",
        ),
      },
      { status: 500 },
    );
  }
}
