import { MAX_WHITELIST_LEN } from "@aegis402/mcp/types";
import { PublicKey } from "@solana/web3.js";
import type { PolicyDraftInput } from "@/hooks/useVaultControl";
import { DEFAULT_LOCALE, getMessages, type Locale } from "@/i18n";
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
  locale: Locale = DEFAULT_LOCALE,
): PolicyValidationResult {
  const v = getMessages(locale).policy.validation;

  const maxPerTxRaw = parseTokenUnits(input.maxPerTxText, 6);
  if (maxPerTxRaw === null || maxPerTxRaw <= 0n) {
    return {
      ok: false,
      error: v.invalidMaxPerTx,
    };
  }

  const dailyCapRaw = parseTokenUnits(input.dailyCapText, 6);
  if (dailyCapRaw === null || dailyCapRaw < maxPerTxRaw) {
    return {
      ok: false,
      error: v.invalidDailyCap,
    };
  }

  let agentSigner: PublicKey;
  try {
    agentSigner = new PublicKey(input.agentSignerText.trim());
    if (agentSigner.equals(PublicKey.default)) {
      return {
        ok: false,
        error: v.agentDefaultAddress,
      };
    }
  } catch {
    return {
      ok: false,
      error: v.agentInvalidPubkey,
    };
  }

  const rawEntries = input.allowlistText
    .split(/[\n,]+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  if (rawEntries.length > MAX_WHITELIST_LEN) {
    return {
      ok: false,
      error: v.allowlistMaxLen(MAX_WHITELIST_LEN),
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
          error: v.allowlistDefaultAddress,
        };
      }
      const canonical = pk.toBase58();
      if (seen.has(canonical)) {
        return {
          ok: false,
          error: v.allowlistDuplicate(shortenAddress(canonical, 4)),
        };
      }
      seen.add(canonical);
      whitelist.push(pk);
    } catch {
      return {
        ok: false,
        error: v.allowlistInvalidPubkey(rawEntry),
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
