import { deriveVaultAddresses } from "@znr402/mcp/pda";
import {
  AegisValidationError,
  MAX_VAULT_NAME_BYTES,
} from "@znr402/mcp/types";
import {
  PublicKey,
  Transaction,
  VersionedTransaction,
} from "@solana/web3.js";
import { DEFAULT_LOCALE, getMessages, type Locale } from "@/i18n";
import type {
  SignableSolanaTransaction,
  VaultPreviewOutcome,
} from "@/types/wallet";
import { utf8ByteLength } from "./format";

export const DEFAULT_VAULT_NAME = "prod-agent-01";

export function isVersionedTransaction(
  tx: SignableSolanaTransaction,
): tx is VersionedTransaction {
  return "version" in tx;
}

export function encodeTransactionBase64(tx: SignableSolanaTransaction): string {
  const bytes = isVersionedTransaction(tx)
    ? tx.serialize()
    : tx.serialize({
        requireAllSignatures: false,
        verifySignatures: false,
      });
  return Buffer.from(bytes).toString("base64");
}

export function decodeSignedTransactionBase64<
  T extends SignableSolanaTransaction,
>(signedBase64: string, templateTx: T): T {
  const rawBytes = Uint8Array.from(Buffer.from(signedBase64, "base64"));
  if (isVersionedTransaction(templateTx)) {
    return VersionedTransaction.deserialize(rawBytes) as T;
  }
  return Transaction.from(rawBytes) as T;
}

export function tryParsePublicKey(
  candidate: string | null | undefined,
): PublicKey | null {
  if (!candidate) {
    return null;
  }
  const trimmed = candidate.trim();
  if (trimmed.length < 32 || trimmed.length > 44) {
    return null;
  }
  try {
    return new PublicKey(trimmed);
  } catch {
    return null;
  }
}

export function computeVaultPreview(
  owner: PublicKey | null,
  vaultName: string,
  programId: PublicKey,
  locale: Locale = DEFAULT_LOCALE,
): VaultPreviewOutcome {
  const ws = getMessages(locale).walletSession;
  const byteLen = utf8ByteLength(vaultName);
  if (
    byteLen === 0 ||
    vaultName.trim().length === 0 ||
    vaultName !== vaultName.trim()
  ) {
    return {
      preview: null,
      validationError: ws.vaultIdEmpty,
    };
  }

  if (byteLen > MAX_VAULT_NAME_BYTES) {
    return {
      preview: null,
      validationError: ws.vaultIdTooLong(MAX_VAULT_NAME_BYTES, byteLen),
    };
  }

  if (!owner) {
    return {
      preview: null,
      validationError: null,
    };
  }

  try {
    const derived = deriveVaultAddresses(owner, vaultName, programId);
    return {
      preview: {
        vaultName: derived.vaultName,
        vaultPolicy: derived.vaultPolicy.toBase58(),
        vaultPolicyBump: derived.vaultPolicyBump,
        vaultAuthority: derived.vaultAuthority.toBase58(),
        vaultAuthorityBump: derived.vaultAuthorityBump,
        vaultTokenAccount: derived.vaultTokenAccount.toBase58(),
        vaultTokenAccountBump: derived.vaultTokenAccountBump,
        isOffCurve: derived.isOffCurve,
      },
      validationError: null,
    };
  } catch (err: unknown) {
    if (err instanceof AegisValidationError) {
      return {
        preview: null,
        validationError: err.message,
      };
    }
    return {
      preview: null,
      validationError: err instanceof Error ? err.message : ws.vaultDeriveFailed,
    };
  }
}
