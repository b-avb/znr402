const AEGIS_ERROR_MESSAGES: Readonly<Record<number, string>> = {
  6000: "Vault name must be 1–32 UTF-8 bytes.",
  6001: "Daily cap must be greater than or equal to the per-transaction limit.",
  6002: "Allowlist exceeds the maximum of 16 inline addresses.",
  6003: "Vault is currently frozen.",
  6004: "Unauthorized agent signer.",
  6005: "Only the vault owner wallet can authorize this instruction.",
  6006: "Amount must be greater than zero.",
  6007: "Blocked by Aegis402: amount exceeds per-transaction cap.",
  6008: "Blocked by Aegis402: recipient is not in the vault allowlist.",
  6009: "Blocked by Aegis402: transfer exceeds 24-hour rolling spending cap.",
  6010: "Arithmetic overflow in vault accounting.",
  6011: "Vault token account mismatch.",
  6012: "Token mint mismatch.",
  6013: "Destination token account owner does not match recipient.",
  6014: "Resource URI exceeds 128 bytes.",
  6015: "Quarantine reason exceeds 128 bytes.",
  6016: "Quarantine request does not belong to this vault policy.",
  6017: "Quarantine request has already been resolved.",
  6018: "Destination token account cannot be the vault token account.",
  6019: "Invalid agent signer address.",
  6020: "Allowlist cannot contain the default zero address.",
  6021: "Duplicate address in allowlist.",
  6022: "Provided destination account is not an initialized SPL token account.",
  6023: "Destination token account is not owned by the SPL Token program.",
  6024: "Quarantine request ID does not match expected sequence.",
  6025: "Quarantine request must be resolved before it can be closed.",
  6026: "Whitelist entry does not belong to this vault policy.",
};

export function formatBlockchainError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const customCodeMatch = /custom program error:\s*0x([0-9a-fA-F]+)/i.exec(raw);
  if (customCodeMatch?.[1]) {
    const code = Number.parseInt(customCodeMatch[1], 16);
    const mapped = AEGIS_ERROR_MESSAGES[code];
    if (mapped) {
      return mapped;
    }
  }
  return raw;
}
