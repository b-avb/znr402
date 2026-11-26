"use client";

import { ArrowRight, RefreshCw } from "lucide-react";
import { useState } from "react";
import type { WorkspaceSection } from "@/components/layout/AppSidebar";
import { AddressRow } from "@/components/ui/AddressRow";
import { Button } from "@/components/ui/Button";
import { TxFeedbackBanner } from "@/components/ui/TxFeedbackBanner";
import { OwnerWithdrawRow } from "@/components/vault/OwnerWithdrawRow";
import { VaultOnboardingHero } from "@/components/vault/VaultOnboardingHero";
import { useOwnerWallet } from "@/hooks/useOwnerWallet";
import {
  DEFAULT_DAILY_CAP_RAW,
  DEFAULT_MAX_PER_TX_RAW,
  useVaultControl,
} from "@/hooks/useVaultControl";
import { formatTokenUnits, utf8ByteLength } from "@/lib/format";

interface OverviewViewProps {
  readonly onNavigate: (section: WorkspaceSection) => void;
}

export function OverviewView({ onNavigate }: OverviewViewProps) {
  const {
    connected,
    connecting,
    address,
    canSignAnchorTransactions,
    solBalanceFormatted,
    balanceLoading,
    balanceError,
    vaultName,
    vaultPreview,
    vaultNameError,
    isPollarConfigured,
    isPollarAuthenticated,
    storageDegraded,
    setVaultName,
    openConnectModal,
    openPollarRamp,
  } = useOwnerWallet();

  const {
    sessionAgentAddress,
    vaultLoading,
    isVaultInitialized,
    onChainPolicy,
    vaultDusdcRaw,
    vaultDusdcFormatted,
    ownerDusdcFormatted,
    remainingDailyFormatted,
    actionPending,
    actionError,
    lastSignature,
    lastActionLabel,
    refreshVaultState,
    initializeVault,
    mintJudgeDusdc,
    setVaultFreeze,
    withdrawToOwner,
  } = useVaultControl();

  const [withdrawError, setWithdrawError] = useState<string | null>(null);

  if (!connected || !address) {
    return (
      <VaultOnboardingHero
        connecting={connecting}
        storageDegraded={storageDegraded}
        onConnect={openConnectModal}
      />
    );
  }

  const byteCount = utf8ByteLength(vaultName);
  const solDisplay =
    solBalanceFormatted !== null
      ? `${solBalanceFormatted} SOL`
      : balanceLoading
        ? "Syncing…"
        : balanceError
          ? "Balance unavailable"
          : "0.0000 SOL";

  return (
    <div className="mx-auto w-full max-w-3xl">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-[12px] text-zinc-500">
            <span
              className={[
                "h-1.5 w-1.5 rounded-full",
                !isVaultInitialized
                  ? "bg-zinc-500"
                  : onChainPolicy?.isFrozen
                    ? "bg-rose-400"
                    : "bg-emerald-400",
              ].join(" ")}
              aria-hidden="true"
            />
            <span>
              {!isVaultInitialized
                ? vaultLoading
                  ? "Checking Devnet vault…"
                  : "Not deployed on Devnet"
                : onChainPolicy?.isFrozen
                  ? "Frozen · Agent transfers blocked"
                  : "Active · Off-curve PDA custody"}
            </span>
          </div>

          <h1 className="mt-1.5 font-mono text-[28px] font-semibold tracking-[-0.03em] text-zinc-100">
            {isVaultInitialized
              ? `${vaultDusdcFormatted} dUSDC`
              : vaultName.trim() || "Agent Vault"}
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!canSignAnchorTransactions ? (
            <>
              {isPollarConfigured || isPollarAuthenticated ? (
                <Button variant="secondary" size="sm" onClick={openPollarRamp}>
                  Fund Wallet
                </Button>
              ) : null}
              <Button variant="primary" size="sm" onClick={openConnectModal}>
                Connect Signer
              </Button>
            </>
          ) : !isVaultInitialized ? (
            <>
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
              <Button variant="ghost" size="sm" onClick={openConnectModal}>
                Switch Wallet
              </Button>
            </>
          ) : (
            <>
              <Button
                variant={
                  vaultDusdcRaw && vaultDusdcRaw > 0n ? "secondary" : "primary"
                }
                size="sm"
                loading={actionPending === "faucet"}
                disabled={actionPending !== null}
                onClick={() => {
                  void mintJudgeDusdc();
                }}
              >
                {actionPending === "faucet" ? "Minting…" : "Mint 100 dUSDC"}
              </Button>

              <Button
                variant="secondary"
                size="sm"
                loading={actionPending === "freeze"}
                disabled={actionPending !== null}
                onClick={() => {
                  void setVaultFreeze(!onChainPolicy?.isFrozen);
                }}
              >
                {actionPending === "freeze"
                  ? "Updating…"
                  : onChainPolicy?.isFrozen
                    ? "Unfreeze"
                    : "Freeze Vault"}
              </Button>

              <Button variant="ghost" size="sm" onClick={openConnectModal}>
                Switch Wallet
              </Button>
            </>
          )}
        </div>
      </div>

      <TxFeedbackBanner
        error={actionError ?? withdrawError}
        statusMessage={lastSignature ? lastActionLabel : null}
        signature={lastSignature}
      />

      <div className="mt-7 grid grid-cols-1 gap-6 border-y border-white/[0.06] py-6 sm:grid-cols-3">
        <div>
          <div className="text-[12px] text-zinc-500">Per-Transaction Cap</div>
          <div className="mt-1 font-mono text-[19px] font-medium tracking-tight text-zinc-100">
            {formatTokenUnits(
              onChainPolicy?.maxPerTx ?? DEFAULT_MAX_PER_TX_RAW,
              6,
              2,
            )}{" "}
            dUSDC
          </div>
        </div>

        <div>
          <div className="text-[12px] text-zinc-500">
            {isVaultInitialized ? "24h Remaining Budget" : "Default 24h Cap"}
          </div>
          <div className="mt-1 font-mono text-[19px] font-medium tracking-tight text-zinc-100">
            {isVaultInitialized && onChainPolicy
              ? `${remainingDailyFormatted} / ${formatTokenUnits(onChainPolicy.dailyCap, 6, 2)}`
              : formatTokenUnits(DEFAULT_DAILY_CAP_RAW, 6, 2)}{" "}
            dUSDC
          </div>
        </div>

        <div>
          <div className="flex items-center gap-2 text-[12px] text-zinc-500">
            <span>Owner Fee Balance</span>
            <button
              type="button"
              onClick={() => {
                void refreshVaultState();
              }}
              aria-label="Refresh Devnet balances"
              className="inline-flex h-5 w-5 items-center justify-center rounded text-zinc-500 hover:text-zinc-200"
            >
              <RefreshCw
                className={[
                  "h-3 w-3",
                  balanceLoading || vaultLoading ? "animate-spin" : "",
                ].join(" ")}
                aria-hidden="true"
              />
            </button>
          </div>
          <div className="mt-1 font-mono text-[19px] font-medium tracking-tight text-zinc-100">
            {solDisplay}
          </div>
        </div>
      </div>

      <div className="divide-y divide-white/[0.06]">
        <div className="flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <label
              htmlFor="vault-id-input"
              className="text-[13px] font-medium text-zinc-200"
            >
              Vault Identifier
            </label>
            <div className="text-[12px] text-zinc-500">
              {byteCount} / 32 bytes · isOnCurve: false
            </div>
          </div>

          <input
            id="vault-id-input"
            type="text"
            value={vaultName}
            onChange={(event) => setVaultName(event.target.value)}
            placeholder="prod-agent-01"
            spellCheck={false}
            autoComplete="off"
            aria-invalid={Boolean(vaultNameError)}
            className="h-8 w-full rounded-md border border-white/[0.08] bg-white/[0.03] px-3 font-mono text-[13px] text-zinc-100 placeholder:text-zinc-600 focus:border-white/30 focus:outline-none sm:w-56"
          />
        </div>

        {vaultNameError ? (
          <div role="alert" className="py-3 text-[12px] text-rose-400">
            {vaultNameError}
          </div>
        ) : null}

        {isVaultInitialized && canSignAnchorTransactions ? (
          <OwnerWithdrawRow
            ownerDusdcFormatted={ownerDusdcFormatted}
            vaultDusdcRaw={vaultDusdcRaw}
            actionPending={actionPending}
            onWithdraw={withdrawToOwner}
            onValidationError={setWithdrawError}
          />
        ) : null}

        {vaultPreview ? (
          <AddressRow
            label="Vault Custody Authority"
            meta="Keyless SPL authority · Off-curve PDA"
            address={vaultPreview.vaultAuthority}
            showFullOnDesktop
          />
        ) : null}

        {onChainPolicy?.agentSigner.toBase58() || sessionAgentAddress ? (
          <AddressRow
            label="Authorized Agent Signer"
            meta="Bounded x402 session key"
            address={
              onChainPolicy?.agentSigner.toBase58() ?? sessionAgentAddress
            }
            showFullOnDesktop
          />
        ) : null}

        <div className="flex flex-wrap items-center gap-6 pt-4">
          <button
            type="button"
            onClick={() => onNavigate("policy")}
            className="inline-flex items-center gap-1.5 text-[13px] text-zinc-400 transition-colors hover:text-zinc-100"
          >
            <span>Configure spend policy</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => onNavigate("addresses")}
            className="inline-flex items-center gap-1.5 text-[13px] text-zinc-400 transition-colors hover:text-zinc-100"
          >
            <span>View all derived PDA addresses</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}
