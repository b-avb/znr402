export function shortenAddress(address: string, visibleChars = 4): string {
  const trimmed = address.trim();
  if (trimmed.length === 0) {
    return "";
  }
  const safeChars = Math.max(2, Math.min(12, Math.trunc(visibleChars)));
  if (trimmed.length <= safeChars * 2 + 3) {
    return trimmed;
  }
  return `${trimmed.slice(0, safeChars)}...${trimmed.slice(-safeChars)}`;
}

export function formatLamportsToSol(
  lamports: bigint | null,
  fractionDigits = 4,
): string | null {
  if (lamports === null) {
    return null;
  }
  return formatTokenUnits(lamports, 9, fractionDigits);
}

export function formatTokenUnits(
  rawUnits: bigint | null,
  decimals = 6,
  fractionDigits = 2,
): string {
  if (rawUnits === null) {
    return "0.00";
  }
  const safeDecimals = Math.max(0, Math.min(18, Math.trunc(decimals)));
  const safeDigits = Math.max(
    0,
    Math.min(safeDecimals, Math.trunc(fractionDigits)),
  );
  const scale = 10n ** BigInt(safeDecimals);
  const isNegative = rawUnits < 0n;
  const absUnits = isNegative ? -rawUnits : rawUnits;

  const whole = absUnits / scale;
  const remainder = absUnits % scale;

  if (safeDigits === 0) {
    return `${isNegative ? "-" : ""}${whole.toString()}`;
  }

  const paddedFraction = remainder
    .toString()
    .padStart(safeDecimals, "0")
    .slice(0, safeDigits);
  return `${isNegative ? "-" : ""}${whole.toString()}.${paddedFraction}`;
}

export function parseTokenUnits(
  input: string,
  decimals = 6,
): bigint | null {
  const trimmed = input.trim();
  const normalized =
    trimmed.includes(",") && !trimmed.includes(".")
      ? trimmed.replace(",", ".")
      : trimmed;
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) {
    return null;
  }

  const safeDecimals = Math.max(0, Math.min(18, Math.trunc(decimals)));
  const [wholePart = "0", fractionPart = ""] = normalized.split(".");
  if (fractionPart.length > safeDecimals) {
    return null;
  }

  const paddedFraction = fractionPart.padEnd(safeDecimals, "0");
  const scale = 10n ** BigInt(safeDecimals);
  return (
    BigInt(wholePart) * scale +
    (paddedFraction.length > 0 ? BigInt(paddedFraction) : 0n)
  );
}

export function explorerAddressUrl(
  address: string,
  cluster: "devnet" | "mainnet-beta" | "custom" = "devnet",
): string {
  const encodedAddress = encodeURIComponent(address.trim());
  const baseUrl = `https://explorer.solana.com/address/${encodedAddress}`;
  if (cluster === "mainnet-beta") {
    return baseUrl;
  }
  return `${baseUrl}?cluster=devnet`;
}

export function explorerTxUrl(
  signature: string,
  cluster: "devnet" | "mainnet-beta" | "custom" = "devnet",
): string {
  const encodedSig = encodeURIComponent(signature.trim());
  const baseUrl = `https://explorer.solana.com/tx/${encodedSig}`;
  if (cluster === "mainnet-beta") {
    return baseUrl;
  }
  return `${baseUrl}?cluster=devnet`;
}

export function utf8ByteLength(input: string): number {
  return new TextEncoder().encode(input).byteLength;
}

export function truncateUtf8Bytes(input: string, maxBytes: number): string {
  if (maxBytes <= 0 || input.length === 0) {
    return "";
  }
  const encoder = new TextEncoder();
  if (encoder.encode(input).byteLength <= maxBytes) {
    return input;
  }
  let out = "";
  let usedBytes = 0;
  for (const ch of input) {
    const chBytes = encoder.encode(ch).byteLength;
    if (usedBytes + chBytes > maxBytes) {
      break;
    }
    out += ch;
    usedBytes += chBytes;
  }
  return out;
}
