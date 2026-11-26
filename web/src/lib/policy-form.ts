import { MAX_WHITELIST_LEN } from "@aegis402/mcp/types";
import { PublicKey } from "@solana/web3.js";
import type { PolicyDraftInput } from "@/hooks/useVaultControl";
import { parseTokenUnits, shortenAddress } from "@/lib/format";

export interface PolicyFormStrings {
  readonly maxPerTxText: string;
  readonly dailyCapText: string;
  readonly agentSignerText: string;
  readonly allowlistText: string;
}

export type PolicyValidationResult =
  | { readonly ok: true; readonly draft: PolicyDraftInput }
  | { readonly ok: false; readonly error: string };

export function validatePolicyFormInput(
  input: PolicyFormStrings,
): PolicyValidationResult {
  const maxPerTxRaw = parseTokenUnits(input.maxPerTxText, 6);
  if (maxPerTxRaw === null || maxPerTxRaw <= 0n) {
    return {
      ok: false,
      error:
        "Per-transaction limit must be a valid dUSDC amount greater than zero.",
    };
  }

  const dailyCapRaw = parseTokenUnits(input.dailyCapText, 6);
  if (dailyCapRaw === null || dailyCapRaw < maxPerTxRaw) {
    return {
      ok: false,
      error:
        "24-hour spending cap must be greater than or equal to the per-transaction limit.",
    };
  }

  let agentSigner: PublicKey;
  try {
    agentSigner = new PublicKey(input.agentSignerText.trim());
    if (agentSigner.equals(PublicKey.default)) {
      return {
        ok: false,
        error: "Agent signer cannot be the default system address.",
      };
    }
  } catch {
    return {
      ok: false,
      error: "Enter a valid base58 Solana public key for the agent signer.",
    };
  }

  const rawEntries = input.allowlistText
    .split(/[\n,]+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  if (rawEntries.length > MAX_WHITELIST_LEN) {
    return {
      ok: false,
      error: `Allowlist supports up to ${MAX_WHITELIST_LEN} inline merchant addresses.`,
    };
  }

  const whitelist: PublicKey[] = [];
  const seen = new Set<string>();
  for (const rawEntry of rawEntries) {
    try {
      const pk = new PublicKey(rawEntry);
      if (pk.equals(PublicKey.default)) {
        return {
          ok: false,
          error: "Allowlist cannot include the default system address.",
        };
      }
      const canonical = pk.toBase58();
      if (seen.has(canonical)) {
        return {
          ok: false,
          error: `Duplicate allowlist address: ${shortenAddress(canonical, 4)}`,
        };
      }
      seen.add(canonical);
      whitelist.push(pk);
    } catch {
      return {
        ok: false,
        error: `Invalid merchant public key: ${rawEntry}`,
      };
    }
  }

  return {
    ok: true,
    draft: {
      maxPerTxRaw,
      dailyCapRaw,
      agentSigner,
      whitelist,
    },
  };
}
