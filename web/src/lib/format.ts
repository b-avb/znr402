const LAMPORTS_PER_SOL_BIGINT = 1_000_000_000n;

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
  const safeDigits = Math.max(0, Math.min(9, Math.trunc(fractionDigits)));
  const isNegative = lamports < 0n;
  const absLamports = isNegative ? -lamports : lamports;

  const wholeSol = absLamports / LAMPORTS_PER_SOL_BIGINT;
  const remainder = absLamports % LAMPORTS_PER_SOL_BIGINT;

  if (safeDigits === 0) {
    return `${isNegative ? "-" : ""}${wholeSol.toString()}`;
  }

  const paddedFraction = remainder
    .toString()
    .padStart(9, "0")
    .slice(0, safeDigits);
  return `${isNegative ? "-" : ""}${wholeSol.toString()}.${paddedFraction}`;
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

export function utf8ByteLength(input: string): number {
  return new TextEncoder().encode(input).byteLength;
}
