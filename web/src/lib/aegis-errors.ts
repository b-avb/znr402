import { DEFAULT_LOCALE, getMessages, type Locale } from "@/i18n";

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
};

const AEGIS_ERROR_MESSAGES = getMessages("en").anchorErrors;

export function formatBlockchainError(
  err: unknown,
  locale: Locale = DEFAULT_LOCALE,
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
    const mapped = getMessages(locale).anchorErrors[code];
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
