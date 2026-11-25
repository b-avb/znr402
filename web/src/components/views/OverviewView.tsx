"use client";

import { ArrowRight, ArrowUpRight, RefreshCw } from "lucide-react";
import { useState } from "react";
import type { WorkspaceSection } from "@/components/layout/AppSidebar";
import { AddressRow } from "@/components/ui/AddressRow";
import { Button } from "@/components/ui/Button";
import { FirewallGraphic } from "@/components/views/FirewallGraphic";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import { useOwnerWallet } from "@/hooks/useOwnerWallet";
import {
  DEFAULT_DAILY_CAP_RAW,
  DEFAULT_MAX_PER_TX_RAW,
  useVaultControl,
} from "@/hooks/useVaultControl";
import {
  explorerTxUrl,
  formatTokenUnits,
  parseTokenUnits,
  shortenAddress,
  utf8ByteLength,
} from "@/lib/format";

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

  const [withdrawInput, setWithdrawInput] = useState<string>("10.00");
  const [withdrawError, setWithdrawError] = useState<string | null>(null);

  if (!connected || !address) {
    return (
      <div className="mx-auto flex min-h-[calc(100dvh-9rem)] max-w-[460px] flex-col items-center justify-center text-center">
        <FirewallGraphic />

        <h1 className="mt-7 text-[22px] font-semibold tracking-[-0.025em] text-zinc-100 sm:text-[24px]">
          On-chain firewall for AI agent wallets
        </h1>

        <p className="mt-2 max-w-[360px] text-[13px] leading-relaxed text-zinc-400">
          Keyless Solana PDA custody with validator-enforced spend limits.
        </p>

        {storageDegraded ? (
          <p role="status" className="mt-4 text-[12px] text-amber-300">
            In-memory session mode active for this browser tab.
          </p>
        ) : null}

        <div className="mt-7 flex flex-col items-center gap-3">
          <Button
            variant="primary"
            size="md"
            loading={connecting}
            rightIcon={<ArrowRight className="h-3.5 w-3.5" />}
            onClick={openConnectModal}
          >
            {connecting ? "Connecting…" : "Connect Owner Wallet"}
          </Button>

          <span className="text-[12px] text-zinc-500">
            Pollar · Phantom · Solflare · Sandbox
          </span>
        </div>
      </div>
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

  const handleWithdrawSubmit = async () => {
    setWithdrawError(null);
    const parsed = parseTokenUnits(withdrawInput, 6);
    if (parsed === null || parsed <= 0n) {
      setWithdrawError("Enter a valid dUSDC amount greater than zero.");
      return;
    }
    if (vaultDusdcRaw !== null && parsed > vaultDusdcRaw) {
      setWithdrawError("Amount exceeds current vault dUSDC balance.");
      return;
    }
    await withdrawToOwner(parsed);
  };

  return (
    <div className="mx-auto w-full max-w-3xl">
      {/* Single Calm Focal Header */}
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

        {/* Focused Primary Actions */}
        <div className="flex flex-wrap items-center gap-2">
          {!canSignAnchorTransactions ? (
            <>
              {(isPollarConfigured || isPollarAuthenticated) ? (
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

      {/* Single-Line Action / Error Feedback */}
      {actionError || withdrawError ? (
        <div
          role="alert"
          className="mt-5 border-t border-white/[0.06] pt-3 text-[12px] text-rose-400"
        >
          {actionError ?? withdrawError}
        </div>
      ) : lastSignature && lastActionLabel ? (
        <div
          role="status"
          className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3 text-[12px] text-zinc-400"
        >
          <span>{lastActionLabel}</span>
          <a
            href={explorerTxUrl(lastSignature, PUBLIC_APP_CONFIG.solanaCluster)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-mono text-zinc-300 hover:text-white"
          >
            <span>{shortenAddress(lastSignature, 6)}</span>
            <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
          </a>
        </div>
      ) : null}

      {/* Borderless 3-Column Telemetry Strip */}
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

      {/* Flat Linear Property Rows (Zero Nested Cards) */}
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

        {/* Non-Custodial Owner Withdrawal Row (when initialized) */}
        {isVaultInitialized && canSignAnchorTransactions ? (
          <div className="flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <label
                htmlFor="withdraw-amount-input"
                className="text-[13px] font-medium text-zinc-200"
              >
                Withdraw to Owner
              </label>
              <div className="text-[12px] text-zinc-500">
                Owner wallet balance: {ownerDusdcFormatted} dUSDC
              </div>
            </div>

            <div className="flex items-center gap-2">
              <input
                id="withdraw-amount-input"
                type="text"
                inputMode="decimal"
                value={withdrawInput}
                onChange={(event) => {
                  setWithdrawInput(event.target.value);
                  setWithdrawError(null);
                }}
                placeholder="10.00"
                className="h-8 w-28 rounded-md border border-white/[0.08] bg-white/[0.03] px-2.5 text-right font-mono text-[13px] text-zinc-100 focus:border-white/30 focus:outline-none"
              />
              {vaultDusdcRaw && vaultDusdcRaw > 0n ? (
                <button
                  type="button"
                  onClick={() =>
                    setWithdrawInput(formatTokenUnits(vaultDusdcRaw, 6, 2))
                  }
                  className="text-[11px] font-mono text-zinc-500 hover:text-zinc-200"
                >
                  Max
                </button>
              ) : null}
              <Button
                variant="secondary"
                size="sm"
                loading={actionPending === "withdraw"}
                disabled={
                  actionPending !== null ||
                  !vaultDusdcRaw ||
                  vaultDusdcRaw <= 0n
                }
                onClick={() => {
                  void handleWithdrawSubmit();
                }}
              >
                Withdraw
              </Button>
            </div>
          </div>
        ) : null}

        {vaultPreview ? (
          <AddressRow
            label="Vault Custody Authority"
            meta="Keyless SPL authority · Off-curve PDA"
            address={vaultPreview.vaultAuthority}
            showFullOnDesktop
          />
        ) : null}

        {(onChainPolicy?.agentSigner.toBase58() || sessionAgentAddress) ? (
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
