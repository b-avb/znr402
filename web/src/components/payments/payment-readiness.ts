import { DEFAULT_LOCALE, getMessages, type Locale } from "@/i18n";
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
  readonly expectedInlineMerchant?: string;
  readonly locale?: Locale;
}): PaymentReadinessState {
  const {
    isVaultInitialized,
    vaultLoading,
    onChainPolicy,
    vaultDusdcRaw,
    vaultDusdcFormatted,
    remainingDailyRaw,
    sessionAgentAddress,
    expectedInlineMerchant,
    locale = DEFAULT_LOCALE,
  } = input;

  const r = getMessages(locale).payments.readiness;

  if (!isVaultInitialized) {
    return {
      blocker: "uninitialized",
      statusDotClass: "bg-zinc-500",
      statusText: vaultLoading ? r.checking : r.uninitialized,
    };
  }

  if (onChainPolicy?.isFrozen) {
    return {
      blocker: "frozen",
      statusDotClass: "bg-rose-400",
      statusText: r.frozen,
    };
  }

  if (vaultDusdcRaw === null || vaultDusdcRaw < REQUIRED_INVOICE_RAW) {
    return {
      blocker: "insufficient-funds",
      statusDotClass: "bg-amber-400",
      statusText: r.insufficientFunds(vaultDusdcFormatted),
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
      statusText: r.agentMismatch,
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
      statusText: r.policyCapBelow,
    };
  }

  if (
    expectedInlineMerchant &&
    onChainPolicy !== null &&
    !onChainPolicy.whitelist.some(
      (pk) => pk.toBase58() === expectedInlineMerchant,
    )
  ) {
    return {
      blocker: "policy-mismatch",
      statusDotClass: "bg-amber-400",
      statusText: r.merchantNotAllowlisted,
    };
  }

  return {
    blocker: "ready",
    statusDotClass: "bg-emerald-400",
    statusText: r.ready,
  };
}
