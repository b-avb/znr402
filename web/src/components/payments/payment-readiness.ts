import type { DecodedVaultPolicy } from "@/lib/vault-codec";

export const REQUIRED_INVOICE_RAW = 2_000_000n;

export type PaymentBlockerKind =
  | "uninitialized"
  | "frozen"
  | "insufficient-funds"
  | "policy-mismatch"
  | "ready";

export interface PaymentReadinessState {
  readonly blocker: PaymentBlockerKind;
  readonly statusDotClass: string;
  readonly statusText: string;
}

export function resolvePaymentReadiness(input: {
  readonly isVaultInitialized: boolean;
  readonly vaultLoading: boolean;
  readonly onChainPolicy: DecodedVaultPolicy | null;
  readonly vaultDusdcRaw: bigint | null;
  readonly vaultDusdcFormatted: string;
  readonly remainingDailyRaw: bigint | null;
  readonly sessionAgentAddress: string;
}): PaymentReadinessState {
  const {
    isVaultInitialized,
    vaultLoading,
    onChainPolicy,
    vaultDusdcRaw,
    vaultDusdcFormatted,
    remainingDailyRaw,
    sessionAgentAddress,
  } = input;

  if (!isVaultInitialized) {
    return {
      blocker: "uninitialized",
      statusDotClass: "bg-zinc-500",
      statusText: vaultLoading
        ? "Checking Devnet vault…"
        : "Vault not deployed on Devnet",
    };
  }

  if (onChainPolicy?.isFrozen) {
    return {
      blocker: "frozen",
      statusDotClass: "bg-rose-400",
      statusText: "Vault frozen · Agent transfers blocked",
    };
  }

  if (vaultDusdcRaw === null || vaultDusdcRaw < REQUIRED_INVOICE_RAW) {
    return {
      blocker: "insufficient-funds",
      statusDotClass: "bg-amber-400",
      statusText: `Insufficient balance · ${vaultDusdcFormatted} dUSDC available`,
    };
  }

  const isAgentMismatch =
    onChainPolicy !== null &&
    sessionAgentAddress.length > 0 &&
    onChainPolicy.agentSigner.toBase58() !== sessionAgentAddress;

  if (isAgentMismatch) {
    return {
      blocker: "policy-mismatch",
      statusDotClass: "bg-amber-400",
      statusText: "Agent signer differs from browser session key",
    };
  }

  const isPolicyCapBlocked =
    onChainPolicy !== null &&
    (onChainPolicy.maxPerTx < REQUIRED_INVOICE_RAW ||
      (remainingDailyRaw !== null && remainingDailyRaw < REQUIRED_INVOICE_RAW));

  if (isPolicyCapBlocked) {
    return {
      blocker: "policy-mismatch",
      statusDotClass: "bg-amber-400",
      statusText: "Policy cap below 2.00 dUSDC invoice",
    };
  }

  return {
    blocker: "ready",
    statusDotClass: "bg-emerald-400",
    statusText: "Ready · /api/x402/alpha-feed",
  };
}
