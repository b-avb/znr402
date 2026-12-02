import type { Locale } from "@/i18n";
import { enMessages } from "@/i18n/locales/en";
import { esMessages } from "@/i18n/locales/es";
import { ptMessages } from "@/i18n/locales/pt";

const ANCHOR_ERRORS_BY_LOCALE: Readonly<
  Record<Locale, Readonly<Record<number, string>>>
> = {
  en: enMessages.anchorErrors,
  es: esMessages.anchorErrors,
  pt: ptMessages.anchorErrors,
};

const AEGIS_ERROR_NAMES: Readonly<Record<number, string>> = {
  6000: "InvalidVaultName",
  6001: "InvalidLimitConfiguration",
  6002: "WhitelistTooLarge",
  6003: "VaultFrozen",
  6004: "UnauthorizedAgent",
  6005: "UnauthorizedOwner",
  6006: "InvalidAmount",
  6007: "ExceedsMaxPerTx",
  6008: "RecipientNotWhitelisted",
  6009: "ExceedsDailyCap",
  6010: "MathOverflow",
  6011: "InvalidVaultTokenAccount",
  6012: "MintMismatch",
  6013: "DestinationOwnerMismatch",
  6014: "UriTooLong",
  6015: "ReasonTooLong",
  6016: "QuarantineVaultMismatch",
  6017: "QuarantineAlreadyResolved",
  6018: "SelfTransferNotAllowed",
  6019: "InvalidAgentSigner",
  6020: "InvalidWhitelistEntry",
  6021: "DuplicateWhitelistEntry",
  6022: "InvalidTokenAccount",
  6023: "InvalidTokenAccountOwner",
  6024: "InvalidQuarantineRequestId",
  6025: "QuarantineNotResolved",
  6026: "WhitelistVaultMismatch",
  6027: "InvoiceAlreadySettled",
  6028: "InvalidQuarantineReason",
  6029: "ExceedsMerchantCap",
  6030: "ReceiptVaultMismatch",
  6031: "InvalidWhitelistAccount",
  6032: "MissingTokenMint",
};

const AEGIS_ERROR_MESSAGES = enMessages.anchorErrors;

export function formatBlockchainError(
  err: unknown,
  locale: Locale = "en",
): string {
  const raw = err instanceof Error ? err.message : String(err);
  const hexCodeMatch = /custom program error:\s*0x([0-9a-fA-F]+)/i.exec(raw);
  const errorNumMatch = /Error Number:\s*(\d+)/i.exec(raw);
  const customDecimalMatch = /"Custom"\s*:\s*(\d+)/.exec(raw);

  const code = hexCodeMatch?.[1]
    ? Number.parseInt(hexCodeMatch[1], 16)
    : errorNumMatch?.[1]
      ? Number.parseInt(errorNumMatch[1], 10)
      : customDecimalMatch?.[1]
        ? Number.parseInt(customDecimalMatch[1], 10)
        : null;

  if (code !== null && code >= 6000) {
    const mapped = ANCHOR_ERRORS_BY_LOCALE[locale][code];
    if (mapped) {
      return mapped;
    }
  }
  return raw;
}

export interface ParsedAnchorRejection {
  readonly errorCode: string;
  readonly errorNumber: number | null;
  readonly errorMessage: string;
}

export function parseAnchorErrorFromSimulation(
  simErr: unknown,
  logs: readonly string[],
): ParsedAnchorRejection {
  for (const line of logs) {
    const anchorMatch =
      /Error Code:\s*([A-Za-z0-9_]+)\.\s*Error Number:\s*(\d+)\.\s*Error Message:\s*(.+)$/i.exec(
        line,
      );
    if (anchorMatch?.[1] && anchorMatch[2] && anchorMatch[3]) {
      return {
        errorCode: anchorMatch[1],
        errorNumber: Number.parseInt(anchorMatch[2], 10),
        errorMessage: anchorMatch[3].trim(),
      };
    }
  }

  const errJson = JSON.stringify(simErr ?? {});
  const customNumMatch = /"Custom"\s*:\s*(\d+)/.exec(errJson);
  if (customNumMatch?.[1]) {
    const code = Number.parseInt(customNumMatch[1], 10);
    if (code >= 6000) {
      return {
        errorCode: AEGIS_ERROR_NAMES[code] ?? `Custom(${code})`,
        errorNumber: code,
        errorMessage:
          AEGIS_ERROR_MESSAGES[code] ?? `ZNR402 program rejected with error ${code}.`,
      };
    }
    if (
      code === 4 &&
      logs.some((line) =>
        /owner does not match|TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA|TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb/i.test(
          line,
        ),
      )
    ) {
      return {
        errorCode: "TokenError::OwnerMismatch",
        errorNumber: 4,
        errorMessage:
          "Blocked by SPL Token runtime (0x4): agent_signer does not own the off-curve VaultAuthority token account.",
      };
    }
    if (code === 0 && logs.some((line) => /already in use/i.test(line))) {
      return {
        errorCode: "AccountAlreadyInUse",
        errorNumber: 0,
        errorMessage:
          "Blocked by Solana runtime (0x0): PaymentReceipt PDA already initialized for this invoice hash.",
      };
    }
    const insufficientLamports = logs.some((line) =>
      /insufficient lamports/i.test(line),
    );
    return {
      errorCode: `Custom(${code})`,
      errorNumber: code,
      errorMessage: insufficientLamports
        ? `Insufficient SOL lamports for transaction fees or PDA rent (SystemProgram Custom(${code})).`
        : `Runtime instruction rejected with non-ZNR402 error ${code}.`,
    };
  }

  return {
    errorCode: "SimulationRejected",
    errorNumber: null,
    errorMessage: "Rejected by Solana runtime before ZNR402 policy evaluation.",
  };
}
