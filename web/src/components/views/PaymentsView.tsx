"use client";

import type { WorkspaceSection } from "@/components/layout/AppSidebar";
import { McpIntegrationDisclosure } from "@/components/payments/McpIntegrationDisclosure";
import { OnChainReceiptsSection } from "@/components/payments/OnChainReceiptsSection";
import { resolvePaymentReadiness } from "@/components/payments/payment-readiness";
import { SettlementTraceList } from "@/components/payments/SettlementTraceList";
import { Button } from "@/components/ui/Button";
import { TxFeedbackBanner } from "@/components/ui/TxFeedbackBanner";
import { useOwnerWallet } from "@/hooks/useOwnerWallet";
import { useVaultControl } from "@/hooks/useVaultControl";
import { useX402Payment } from "@/hooks/useX402Payment";
import { useI18n } from "@/i18n";
import { shortenAddress } from "@/lib/format";

interface PaymentsViewProps {
  readonly onNavigate: (section: WorkspaceSection) => void;
}

export function PaymentsView({ onNavigate }: PaymentsViewProps) {
  const { locale, m } = useI18n();
  const {
    connected,
    canSignAnchorTransactions,
    vaultPreview,
    vaultNameError,
    openConnectModal,
  } = useOwnerWallet();

  const {
    faucetMeta,
    faucetMetaLoading,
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
    lastSignature,
    lastActionLabel,
    syncSessionAgentAddress,
    initializeVault,
    mintJudgeDusdc,
    setVaultFreeze,
    closePaymentReceipt,
  } = useVaultControl();

  const {
    settling,
    replaying = false,
    phaseLabel,
    paymentError,
    trace,
    replayTrace = null,
    settleAlphaFeed,
    simulateReplayAttack,
  } = useX402Payment();

  const activeVaultPolicy =
    vaultPreview?.vaultPolicy ?? "<YOUR_VAULT_POLICY_PDA>";
  const faucetUnavailable = !faucetMetaLoading && !faucetMeta.configured;

  if (!connected) {
    return (
      <div className="mx-auto w-full max-w-3xl">
        <div>
          <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-zinc-100">
            {m.payments.title}
          </h1>
          <p className="mt-1 text-[13px] text-zinc-400">
            {m.payments.disconnectedSubtitle}
          </p>
        </div>

        <div className="mt-8 flex flex-wrap items-center justify-between gap-4 border-y border-white/[0.06] py-5">
          <span className="text-[13px] text-zinc-400">
            {m.payments.disconnectedPrompt}
          </span>
          <Button variant="primary" size="sm" onClick={openConnectModal}>
            {m.common.connectWallet}
          </Button>
        </div>

        <McpIntegrationDisclosure
          activeVaultPolicy={activeVaultPolicy}
          onSessionKeyRotated={(pk) => syncSessionAgentAddress?.(pk)}
          onNavigatePolicy={() => onNavigate("policy")}
        />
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
    locale,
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
              ? m.common.initializing
              : m.common.initializeVault}
          </Button>
        ) : (
          <Button variant="primary" size="sm" onClick={openConnectModal}>
            {m.common.connectSigner}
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
            {actionPending === "freeze"
              ? m.common.updating
              : m.common.unfreezeVault}
          </Button>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onNavigate("overview")}
          >
            {m.common.unfreezeInOverview}
          </Button>
        );

      case "insufficient-funds":
        return (
          <Button
            variant="primary"
            size="sm"
            loading={actionPending === "faucet"}
            disabled={actionPending !== null || faucetUnavailable}
            onClick={() => {
              void mintJudgeDusdc();
            }}
          >
            {actionPending === "faucet"
              ? m.common.minting
              : m.common.mint100Dusdc}
          </Button>
        );

      case "policy-mismatch":
        return (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onNavigate("policy")}
          >
            {m.payments.configurePolicy}
          </Button>
        );

      case "ready":
        return (
          <>
            {trace && simulateReplayAttack ? (
              <Button
                variant="secondary"
                size="sm"
                loading={replaying}
                disabled={settling || replaying || actionPending !== null}
                onClick={() => {
                  void simulateReplayAttack();
                }}
              >
                {replaying
                  ? m.payments.replayingInvoice
                  : m.payments.simulateReplayBtn}
              </Button>
            ) : null}
            <Button
              variant="primary"
              size="sm"
              loading={settling}
              disabled={settling || replaying || actionPending !== null}
              onClick={() => {
                void settleAlphaFeed();
              }}
            >
              {settling
                ? m.payments.settling
                : trace
                  ? m.payments.payNewInvoice
                  : m.payments.pay2Dusdc}
            </Button>
          </>
        );
    }
  };

  const hasOwnerReceiptAction =
    Boolean(lastSignature) &&
    Boolean(lastActionLabel) &&
    lastSignature !== trace?.signature;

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
            {m.payments.feedSubtitle}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {renderPrimaryAction()}
        </div>
      </div>

      <TxFeedbackBanner
        error={paymentError ?? actionError ?? vaultNameError}
        pendingMessage={
          replaying
            ? m.payments.replayingInvoice
            : settling
              ? phaseLabel
              : null
        }
        statusMessage={
          replayTrace
            ? m.payments.replayBlockedBanner(
                replayTrace.errorCode,
                replayTrace.latencyMs,
              )
            : hasOwnerReceiptAction
              ? lastActionLabel
              : trace
                ? m.payments.settledStatus(
                    trace.amountFormatted,
                    trace.latencyMs,
                  )
                : null
        }
        signature={
          replayTrace
            ? null
            : hasOwnerReceiptAction
              ? lastSignature
              : (trace?.signature ?? null)
        }
      />

      {readiness.blocker === "insufficient-funds" && faucetUnavailable ? (
        <div
          role="status"
          className="mt-3 border-b border-white/[0.06] pb-3 text-[12px] text-zinc-400"
        >
          {m.overview.faucetDisabledNotice}
        </div>
      ) : null}

      <div className="mt-7 grid grid-cols-1 gap-6 border-y border-white/[0.06] py-6 sm:grid-cols-3">
        <div>
          <div className="text-[12px] text-zinc-500">
            {m.payments.vaultBalance}
          </div>
          <div className="mt-1 font-mono text-[19px] font-medium tracking-tight text-zinc-100">
            {vaultDusdcFormatted} dUSDC
          </div>
        </div>

        <div>
          <div className="text-[12px] text-zinc-500">
            {m.payments.remaining24hBudget}
          </div>
          <div className="mt-1 font-mono text-[19px] font-medium tracking-tight text-zinc-100">
            {isVaultInitialized
              ? `${remainingDailyFormatted} dUSDC`
              : "0.00 dUSDC"}
          </div>
        </div>

        <div>
          <div className="text-[12px] text-zinc-500">
            {m.payments.agentSessionSigner}
          </div>
          <div className="mt-1 font-mono text-[19px] font-medium tracking-tight text-zinc-100">
            {sessionAgentAddress
              ? shortenAddress(sessionAgentAddress, 4)
              : m.common.syncing}
          </div>
        </div>
      </div>

      {trace ? <SettlementTraceList trace={trace} /> : null}

      <OnChainReceiptsSection
        vaultPolicy={
          isVaultInitialized && vaultPreview ? vaultPreview.vaultPolicy : null
        }
        totalSettled={onChainPolicy?.totalSettled ?? null}
        refreshTrigger={trace?.signature ?? null}
        canReclaimRent={canSignAnchorTransactions}
        onReclaimReceipt={closePaymentReceipt}
      />

      <McpIntegrationDisclosure
        activeVaultPolicy={activeVaultPolicy}
        onSessionKeyRotated={(pk) => syncSessionAgentAddress?.(pk)}
        onNavigatePolicy={() => onNavigate("policy")}
      />
    </div>
  );
}
