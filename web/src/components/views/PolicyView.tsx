"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { TxFeedbackBanner } from "@/components/ui/TxFeedbackBanner";
import { useOwnerWallet } from "@/hooks/useOwnerWallet";
import {
  DEFAULT_DAILY_CAP_RAW,
  DEFAULT_MAX_PER_TX_RAW,
  useVaultControl,
} from "@/hooks/useVaultControl";
import { formatTokenUnits } from "@/lib/format";
import { validatePolicyFormInput } from "@/lib/policy-form";

export function PolicyView() {
  const { connected, canSignAnchorTransactions, openConnectModal } =
    useOwnerWallet();

  const {
    faucetMeta,
    sessionAgentAddress,
    isVaultInitialized,
    onChainPolicy,
    actionPending,
    actionError,
    lastSignature,
    lastActionLabel,
    initializeVault,
    updateVaultPolicy,
  } = useVaultControl();

  const [maxPerTxText, setMaxPerTxText] = useState<string>("5.00");
  const [dailyCapText, setDailyCapText] = useState<string>("25.00");
  const [agentSignerText, setAgentSignerText] = useState<string>("");
  const [allowlistText, setAllowlistText] = useState<string>("");
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (onChainPolicy) {
      setMaxPerTxText(formatTokenUnits(onChainPolicy.maxPerTx, 6, 2));
      setDailyCapText(formatTokenUnits(onChainPolicy.dailyCap, 6, 2));
      setAgentSignerText(onChainPolicy.agentSigner.toBase58());
      setAllowlistText(
        onChainPolicy.whitelist.map((pk) => pk.toBase58()).join("\n"),
      );
      return;
    }

    setMaxPerTxText(formatTokenUnits(DEFAULT_MAX_PER_TX_RAW, 6, 2));
    setDailyCapText(formatTokenUnits(DEFAULT_DAILY_CAP_RAW, 6, 2));
    if (sessionAgentAddress) {
      setAgentSignerText(sessionAgentAddress);
    }
    if (faucetMeta.defaultMerchant) {
      setAllowlistText(faucetMeta.defaultMerchant);
    }
  }, [onChainPolicy, sessionAgentAddress, faucetMeta.defaultMerchant]);

  if (!connected) {
    return (
      <div className="mx-auto w-full max-w-3xl">
        <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-zinc-100">
          Spend Policy
        </h1>
        <p className="mt-1 text-[13px] text-zinc-400">
          On-chain guardrails enforced by Solana validators before any token moves.
        </p>

        <div className="mt-8 flex items-center justify-between gap-4 border-y border-white/[0.06] py-5">
          <span className="text-[13px] text-zinc-400">
            Connect an owner wallet to configure vault limits and merchant allowlists.
          </span>
          <Button variant="primary" size="sm" onClick={openConnectModal}>
            Connect Wallet
          </Button>
        </div>
      </div>
    );
  }

  const handleSubmit = async () => {
    setValidationError(null);
    const parsed = validatePolicyFormInput({
      maxPerTxText,
      dailyCapText,
      agentSignerText,
      allowlistText,
    });

    if (!parsed.ok) {
      setValidationError(parsed.error);
      return;
    }

    if (isVaultInitialized) {
      await updateVaultPolicy(parsed.draft);
    } else {
      await initializeVault(parsed.draft);
    }
  };

  const isSaving =
    actionPending === "policy" || actionPending === "initialize";

  return (
    <div className="mx-auto w-full max-w-3xl">
      <div className="flex flex-wrap items-baseline justify-between gap-4">
        <div>
          <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-zinc-100">
            Spend Policy
          </h1>
          <p className="mt-1 text-[13px] text-zinc-400">
            Deterministic spend limits signed exclusively by your isolated owner wallet.
          </p>
        </div>

        {canSignAnchorTransactions ? (
          <Button
            variant="primary"
            size="sm"
            loading={isSaving}
            disabled={actionPending !== null}
            onClick={() => {
              void handleSubmit();
            }}
          >
            {isSaving
              ? "Signing…"
              : isVaultInitialized
                ? "Save Policy"
                : "Initialize Vault"}
          </Button>
        ) : (
          <Button variant="primary" size="sm" onClick={openConnectModal}>
            Connect Signer
          </Button>
        )}
      </div>

      <TxFeedbackBanner
        className="mt-6"
        error={validationError ?? actionError}
        statusMessage={lastSignature ? lastActionLabel : null}
        signature={lastSignature}
      />

      <div className="mt-8 divide-y divide-white/[0.06] border-y border-white/[0.06]">
        <div className="flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <label
              htmlFor="policy-max-per-tx"
              className="text-[13px] font-medium text-zinc-200"
            >
              Max Spend per Transaction
            </label>
            <div className="text-[12px] text-zinc-500">
              dUSDC ceiling per HTTP 402 settlement
            </div>
          </div>

          <input
            id="policy-max-per-tx"
            type="text"
            inputMode="decimal"
            value={maxPerTxText}
            onChange={(event) => setMaxPerTxText(event.target.value)}
            className="h-8 w-full rounded-md border border-white/[0.08] bg-white/[0.03] px-3 text-right font-mono text-[13px] text-zinc-100 focus:border-white/30 focus:outline-none sm:w-40"
          />
        </div>

        <div className="flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <label
              htmlFor="policy-daily-cap"
              className="text-[13px] font-medium text-zinc-200"
            >
              24-Hour Rolling Cap
            </label>
            <div className="text-[12px] text-zinc-500">
              Resets automatically via on-chain Solana Clock
            </div>
          </div>

          <input
            id="policy-daily-cap"
            type="text"
            inputMode="decimal"
            value={dailyCapText}
            onChange={(event) => setDailyCapText(event.target.value)}
            className="h-8 w-full rounded-md border border-white/[0.08] bg-white/[0.03] px-3 text-right font-mono text-[13px] text-zinc-100 focus:border-white/30 focus:outline-none sm:w-40"
          />
        </div>

        <div className="flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <label
              htmlFor="policy-agent-signer"
              className="text-[13px] font-medium text-zinc-200"
            >
              Authorized Agent Signer
            </label>
            <div className="flex items-center gap-2 text-[12px] text-zinc-500">
              <span>Session or MCP keypair</span>
              {sessionAgentAddress &&
              agentSignerText.trim() !== sessionAgentAddress ? (
                <button
                  type="button"
                  onClick={() => setAgentSignerText(sessionAgentAddress)}
                  className="text-zinc-300 underline hover:text-white"
                >
                  Use browser session key
                </button>
              ) : null}
            </div>
          </div>

          <input
            id="policy-agent-signer"
            type="text"
            value={agentSignerText}
            onChange={(event) => setAgentSignerText(event.target.value)}
            spellCheck={false}
            autoComplete="off"
            className="h-8 w-full rounded-md border border-white/[0.08] bg-white/[0.03] px-3 font-mono text-[12px] text-zinc-100 focus:border-white/30 focus:outline-none sm:w-80"
          />
        </div>

        <div className="flex flex-col gap-2 py-4 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <label
              htmlFor="policy-allowlist"
              className="text-[13px] font-medium text-zinc-200"
            >
              Approved Merchant Allowlist
            </label>
            <div className="text-[12px] text-zinc-500">
              One Solana address per line (up to 16 inline)
            </div>
          </div>

          <textarea
            id="policy-allowlist"
            rows={3}
            value={allowlistText}
            onChange={(event) => setAllowlistText(event.target.value)}
            spellCheck={false}
            placeholder="Merchant base58 public key"
            className="w-full rounded-md border border-white/[0.08] bg-white/[0.03] px-3 py-2 font-mono text-[12px] leading-relaxed text-zinc-100 placeholder:text-zinc-600 focus:border-white/30 focus:outline-none sm:w-80"
          />
        </div>
      </div>
    </div>
  );
}
