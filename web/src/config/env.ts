import { AEGIS402_PROGRAM_ID } from "@znr402/mcp/types";
import { PublicKey } from "@solana/web3.js";
import { z } from "zod";

const DEFAULT_SOLANA_DEVNET_RPC = "https://api.devnet.solana.com";
const SANDBOX_POLLAR_API_KEY = "pk_sandbox_znr402_local_dev";
export const DEFAULT_DEVNET_DUSDC_MINT =
  "2FeMKya1ntr2SSYr3ZwcJesmCfsmNkr1GW4XVgF8RJnd";
export const DEFAULT_DEMO_MERCHANT_ADDRESS =
  "6EFqiHq4Wk9PncPHYvrktv6WuwReaSA8vFqQDAYPNnAn";

const httpUrlSchema = z
  .string()
  .trim()
  .url("RPC endpoint must be a valid URL.")
  .refine((value) => {
    try {
      const parsed = new URL(value);
      return parsed.protocol === "https:" || parsed.protocol === "http:";
    } catch {
      return false;
    }
  }, "RPC endpoint must use http:// or https:// protocol.");

const solanaPubkeySchema = z
  .string()
  .trim()
  .min(32, "Solana program ID must be at least 32 characters.")
  .max(44, "Solana program ID must be at most 44 characters.")
  .refine((value) => {
    try {
      new PublicKey(value);
      return true;
    } catch {
      return false;
    }
  }, "Invalid base58 Solana PublicKey.");

const optionalHttpsEmbedUrlSchema = z
  .string()
  .trim()
  .url()
  .refine((value) => {
    try {
      return new URL(value).protocol === "https:";
    } catch {
      return false;
    }
  });

export interface PublicAppConfig {
  readonly solanaRpcUrl: string;
  readonly solanaCluster: "devnet" | "mainnet-beta" | "custom";
  readonly znrProgramId: PublicKey;
  readonly znrProgramIdBase58: string;
  readonly aegisProgramId: PublicKey;
  readonly aegisProgramIdBase58: string;
  readonly pollarApiKey: string;
  readonly isPollarApiKeyConfigured: boolean;
  readonly demoVideoEmbedUrl: string | null;
}

export function resolvePublicAppConfig(
  rawEnv: {
    readonly NEXT_PUBLIC_SOLANA_RPC_URL?: string | undefined;
    readonly NEXT_PUBLIC_ZNR402_PROGRAM_ID?: string | undefined;
    readonly NEXT_PUBLIC_AEGIS402_PROGRAM_ID?: string | undefined;
    readonly NEXT_PUBLIC_POLLAR_API_KEY?: string | undefined;
    readonly NEXT_PUBLIC_DEMO_VIDEO_EMBED_URL?: string | undefined;
  } = {
    // Direct property access is required so Next.js inlines NEXT_PUBLIC_* at build time.
    NEXT_PUBLIC_SOLANA_RPC_URL: process.env.NEXT_PUBLIC_SOLANA_RPC_URL,
    NEXT_PUBLIC_ZNR402_PROGRAM_ID: process.env.NEXT_PUBLIC_ZNR402_PROGRAM_ID,
    NEXT_PUBLIC_AEGIS402_PROGRAM_ID: process.env.NEXT_PUBLIC_AEGIS402_PROGRAM_ID,
    NEXT_PUBLIC_POLLAR_API_KEY: process.env.NEXT_PUBLIC_POLLAR_API_KEY,
    NEXT_PUBLIC_DEMO_VIDEO_EMBED_URL:
      process.env.NEXT_PUBLIC_DEMO_VIDEO_EMBED_URL,
  },
): PublicAppConfig {
  const rpcCandidate =
    rawEnv.NEXT_PUBLIC_SOLANA_RPC_URL?.trim() || DEFAULT_SOLANA_DEVNET_RPC;
  const solanaRpcUrl = httpUrlSchema.parse(rpcCandidate);

  const programCandidate =
    rawEnv.NEXT_PUBLIC_ZNR402_PROGRAM_ID?.trim() ||
    rawEnv.NEXT_PUBLIC_AEGIS402_PROGRAM_ID?.trim() ||
    AEGIS402_PROGRAM_ID.toBase58();
  const validatedProgramId = solanaPubkeySchema.parse(programCandidate);
  const znrProgramId = new PublicKey(validatedProgramId);
  const znrProgramIdBase58 = znrProgramId.toBase58();

  const rawPollarKey = rawEnv.NEXT_PUBLIC_POLLAR_API_KEY?.trim() ?? "";
  const isPollarApiKeyConfigured = rawPollarKey.length > 0;
  const pollarApiKey = isPollarApiKeyConfigured
    ? rawPollarKey
    : SANDBOX_POLLAR_API_KEY;

  const rawVideoCandidate =
    rawEnv.NEXT_PUBLIC_DEMO_VIDEO_EMBED_URL?.trim() ?? "";
  const parsedVideo =
    rawVideoCandidate.length > 0
      ? optionalHttpsEmbedUrlSchema.safeParse(rawVideoCandidate)
      : null;
  const demoVideoEmbedUrl = parsedVideo?.success ? parsedVideo.data : null;

  const lowerRpc = solanaRpcUrl.toLowerCase();
  const solanaCluster: PublicAppConfig["solanaCluster"] = lowerRpc.includes(
    "devnet",
  )
    ? "devnet"
    : lowerRpc.includes("mainnet")
      ? "mainnet-beta"
      : "custom";

  return Object.freeze({
    solanaRpcUrl,
    solanaCluster,
    znrProgramId,
    znrProgramIdBase58,
    aegisProgramId: znrProgramId,
    aegisProgramIdBase58: znrProgramIdBase58,
    pollarApiKey,
    isPollarApiKeyConfigured,
    demoVideoEmbedUrl,
  });
}

export const PUBLIC_APP_CONFIG: PublicAppConfig = resolvePublicAppConfig();
