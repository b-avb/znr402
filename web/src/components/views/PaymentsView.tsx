"use client";

import type { WorkspaceSection } from "@/components/layout/AppSidebar";
import { McpIntegrationDisclosure } from "@/components/payments/McpIntegrationDisclosure";
import { resolvePaymentReadiness } from "@/components/payments/payment-readiness";
import { SettlementTraceList } from "@/components/payments/SettlementTraceList";
import { Button } from "@/components/ui/Button";
import { TxFeedbackBanner } from "@/components/ui/TxFeedbackBanner";
import { useOwnerWallet } from "@/hooks/useOwnerWallet";
import { useVaultControl } from "@/hooks/useVaultControl";
import { useX402Payment } from "@/hooks/useX402Payment";
import { shortenAddress } from "@/lib/format";

interface PaymentsViewProps {
  readonly onNavigate: (section: WorkspaceSection) => void;
}

export function PaymentsView({ onNavigate }: PaymentsViewProps) {
  const {
    connected,
    canSignAnchorTransactions,
    vaultPreview,
    vaultNameError,
    openConnectModal,
  } = useOwnerWallet();

  const {
    sessionAgentAddress,
    vaultLoading,
    isVaultInitialized,
    onChainPolicy,
    vaultDusdcRaw,
    vaultDusdcFormatted,
    remainingDailyRaw,
    remainingDailyFormatted,
    actionPending,
    actionError,
    initializeVault,
    mintJudgeDusdc,
    setVaultFreeze,
  } = useVaultControl();

  const { settling, phaseLabel, paymentError, trace, settleAlphaFeed } =
    useX402Payment();

  const activeVaultPolicy =
    vaultPreview?.vaultPolicy ?? "<YOUR_VAULT_POLICY_PDA>";

  if (!connected) {
    return (
      <div className="mx-auto w-full max-w-3xl">
        <div>
          <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-zinc-100">
            x402 Payments
          </h1>
          <p className="mt-1 text-[13px] text-zinc-400">
            Autonomous HTTP 402 invoice settlement via your off-curve Solana PDA.
          </p>
        </div>

        <div className="mt-8 flex flex-wrap items-center justify-between gap-4 border-y border-white/[0.06] py-5">
          <span className="text-[13px] text-zinc-400">
            Connect an owner wallet to inspect vault readiness and settle an x402 invoice.
          </span>
          <Button variant="primary" size="sm" onClick={openConnectModal}>
            Connect Wallet
          </Button>
        </div>

        <McpIntegrationDisclosure activeVaultPolicy={activeVaultPolicy} />
      </div>
    );
  }

  const readiness = resolvePaymentReadiness({
    isVaultInitialized,
    vaultLoading,
    onChainPolicy,
    vaultDusdcRaw,
    vaultDusdcFormatted,
    remainingDailyRaw,
    sessionAgentAddress,
  });

  const renderPrimaryAction = (): JSX.Element => {
    switch (readiness.blocker) {
      case "uninitialized":
        return canSignAnchorTransactions ? (
          <Button
            variant="primary"
            size="sm"
            loading={actionPending === "initialize"}
            disabled={Boolean(vaultNameError) || actionPending !== null}
            onClick={() => {
              void initializeVault();
            }}
          >
            {actionPending === "initialize"
              ? "Initializing…"
              : "Initialize Vault"}
          </Button>
        ) : (
          <Button variant="primary" size="sm" onClick={openConnectModal}>
            Connect Signer
          </Button>
        );

      case "frozen":
        return canSignAnchorTransactions ? (
          <Button
            variant="primary"
            size="sm"
            loading={actionPending === "freeze"}
            disabled={actionPending !== null}
            onClick={() => {
              void setVaultFreeze(false);
            }}
          >
            {actionPending === "freeze" ? "Updating…" : "Unfreeze Vault"}
          </Button>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onNavigate("overview")}
          >
            Unfreeze in Overview
          </Button>
        );

      case "insufficient-funds":
        return (
          <Button
            variant="primary"
            size="sm"
            loading={actionPending === "faucet"}
            disabled={actionPending !== null}
            onClick={() => {
              void mintJudgeDusdc();
            }}
          >
            {actionPending === "faucet" ? "Minting…" : "Mint 100 dUSDC"}
          </Button>
        );

      case "policy-mismatch":
        return (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onNavigate("policy")}
          >
            Configure Policy
          </Button>
        );

      case "ready":
        return (
          <Button
            variant="primary"
            size="sm"
            loading={settling}
            disabled={settling || actionPending !== null}
            onClick={() => {
              void settleAlphaFeed();
            }}
          >
            {settling
              ? "Settling…"
              : trace
                ? "Pay New 402 Invoice"
                : "Pay 2.00 dUSDC"}
          </Button>
        );
    }
  };

  return (
    <div className="mx-auto w-full max-w-3xl">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-[12px] text-zinc-500">
            <span
              className={[
                "h-1.5 w-1.5 rounded-full",
                readiness.statusDotClass,
              ].join(" ")}
              aria-hidden="true"
            />
            <span>{readiness.statusText}</span>
          </div>

          <h1 className="mt-1.5 font-mono text-[28px] font-semibold tracking-[-0.03em] text-zinc-100">
            2.00 dUSDC
          </h1>

          <p className="mt-1 text-[12px] text-zinc-500">
            Protected institutional alpha feed · Autonomous agent_signer settlement
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {renderPrimaryAction()}
        </div>
      </div>

      <TxFeedbackBanner
        error={paymentError ?? actionError}
        pendingMessage={settling ? phaseLabel : null}
        statusMessage={
          trace
            ? `Settled ${trace.amountFormatted} on Devnet (${trace.latencyMs} ms)`
            : null
        }
        signature={trace?.signature ?? null}
      />

      <div className="mt-7 grid grid-cols-1 gap-6 border-y border-white/[0.06] py-6 sm:grid-cols-3">
        <div>
          <div className="text-[12px] text-zinc-500">Vault Balance</div>
          <div className="mt-1 font-mono text-[19px] font-medium tracking-tight text-zinc-100">
            {vaultDusdcFormatted} dUSDC
          </div>
        </div>

        <div>
          <div className="text-[12px] text-zinc-500">24h Remaining Budget</div>
          <div className="mt-1 font-mono text-[19px] font-medium tracking-tight text-zinc-100">
            {isVaultInitialized
              ? `${remainingDailyFormatted} dUSDC`
              : "0.00 dUSDC"}
          </div>
        </div>

        <div>
          <div className="text-[12px] text-zinc-500">Agent Session Signer</div>
          <div className="mt-1 font-mono text-[19px] font-medium tracking-tight text-zinc-100">
            {sessionAgentAddress
              ? shortenAddress(sessionAgentAddress, 4)
              : "Syncing…"}
          </div>
        </div>
      </div>

      {trace ? <SettlementTraceList trace={trace} /> : null}

      <McpIntegrationDisclosure activeVaultPolicy={activeVaultPolicy} />
    </div>
  );
}
