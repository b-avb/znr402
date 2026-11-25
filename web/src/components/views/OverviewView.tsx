"use client";

import { ArrowRight, RefreshCw } from "lucide-react";
import type { WorkspaceSection } from "@/components/layout/AppSidebar";
import { AddressRow } from "@/components/ui/AddressRow";
import { Button } from "@/components/ui/Button";
import { FirewallGraphic } from "@/components/views/FirewallGraphic";
import { utf8ByteLength } from "@/lib/format";
import { useOwnerWallet } from "@/hooks/useOwnerWallet";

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
    refreshSolBalance,
  } = useOwnerWallet();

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
            Pollar · Phantom · Solflare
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

  return (
    <div className="mx-auto w-full max-w-3xl">
      {/* Calm Single Focal Header */}
      <div className="flex flex-wrap items-baseline justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-[12px] text-zinc-500">
            <span
              className="h-1.5 w-1.5 rounded-full bg-emerald-400"
              aria-hidden="true"
            />
            <span>Off-curve PDA custody</span>
          </div>
          <h1 className="mt-1.5 text-[24px] font-semibold tracking-[-0.025em] text-zinc-100">
            {vaultName.trim() || "Agent Vault"}
          </h1>
        </div>

        <div className="flex items-center gap-2">
          {(isPollarConfigured || isPollarAuthenticated) ? (
            <Button variant="secondary" size="sm" onClick={openPollarRamp}>
              Fund Wallet
            </Button>
          ) : null}
          <Button variant="ghost" size="sm" onClick={openConnectModal}>
            Switch Wallet
          </Button>
        </div>
      </div>

      {/* Borderless 3-Column Telemetry Strip */}
      <div className="mt-8 grid grid-cols-1 gap-6 border-y border-white/[0.06] py-6 sm:grid-cols-3">
        <div>
          <div className="flex items-center gap-2 text-[12px] text-zinc-500">
            <span>Owner Fee Balance</span>
            <button
              type="button"
              onClick={() => {
                void refreshSolBalance();
              }}
              aria-label="Refresh Devnet SOL balance"
              className="inline-flex h-5 w-5 items-center justify-center rounded text-zinc-500 hover:text-zinc-200"
            >
              <RefreshCw
                className={[
                  "h-3 w-3",
                  balanceLoading ? "animate-spin" : "",
                ].join(" ")}
                aria-hidden="true"
              />
            </button>
          </div>
          <div className="mt-1 font-mono text-[20px] font-medium tracking-tight text-zinc-100">
            {solDisplay}
          </div>
        </div>

        <div>
          <div className="text-[12px] text-zinc-500">Custody Curve</div>
          <div className="mt-1 text-[20px] font-medium tracking-tight text-zinc-100">
            isOnCurve: false
          </div>
        </div>

        <div>
          <div className="text-[12px] text-zinc-500">Signing Posture</div>
          <div className="mt-1 flex items-center gap-2 text-[20px] font-medium tracking-tight text-zinc-100">
            <span>
              {canSignAnchorTransactions
                ? "Full Signing"
                : "Inspection & Funding"}
            </span>
          </div>
          {!canSignAnchorTransactions ? (
            <button
              type="button"
              onClick={openConnectModal}
              className="mt-1 text-[12px] text-zinc-400 underline hover:text-zinc-200"
            >
              Connect browser signer
            </button>
          ) : null}
        </div>
      </div>

      {/* Clean Flat Controls & Primary Custody Rows (Zero Nested Cards) */}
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
              {byteCount} / 32 bytes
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

        {vaultPreview ? (
          <AddressRow
            label="Vault Custody Authority"
            meta="Keyless SPL authority · Off-curve PDA"
            address={vaultPreview.vaultAuthority}
            showFullOnDesktop
          />
        ) : null}

        <AddressRow
          label="Owner Wallet"
          meta="Isolated human signer"
          address={address}
          showFullOnDesktop
        />

        <div className="pt-4">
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
