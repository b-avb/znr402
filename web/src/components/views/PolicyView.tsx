"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ScalableWhitelistSection } from "@/components/policy/ScalableWhitelistSection";
import { Button } from "@/components/ui/Button";
import { TxFeedbackBanner } from "@/components/ui/TxFeedbackBanner";
import { useOwnerWallet } from "@/hooks/useOwnerWallet";
import {
  DEFAULT_DAILY_CAP_RAW,
  DEFAULT_MAX_PER_TX_RAW,
  useVaultControl,
} from "@/hooks/useVaultControl";
import { useI18n } from "@/i18n";
import { formatTokenUnits } from "@/lib/format";
import { validatePolicyFormInput } from "@/lib/policy-form";

export function PolicyView() {
  const { locale, m } = useI18n();
  const p = m.policy;
  const {
    connected,
    address,
    authSource,
    canSignAnchorTransactions,
    vaultPreview,
    vaultNameError,
    openConnectModal,
    connectSandboxSigner,
  } = useOwnerWallet();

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
  const pendingPollarSubmitRef = useRef(false);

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

  const handleSubmit = useCallback(async () => {
    setValidationError(null);
    const parsed = validatePolicyFormInput(
      {
        maxPerTxText,
        dailyCapText,
        agentSignerText,
        allowlistText,
      },
      locale,
      {
        ownerAddress: address,
        vaultPolicyAddress: vaultPreview?.vaultPolicy ?? null,
        vaultAuthorityAddress: vaultPreview?.vaultAuthority ?? null,
      },
    );

    if (!parsed.ok) {
      setValidationError(parsed.error);
      return;
    }

    if (isVaultInitialized) {
      await updateVaultPolicy(parsed.draft);
    } else {
      await initializeVault(parsed.draft);
    }
  }, [
    maxPerTxText,
    dailyCapText,
    agentSignerText,
    allowlistText,
    locale,
    address,
    vaultPreview,
    isVaultInitialized,
    updateVaultPolicy,
    initializeVault,
  ]);

  useEffect(() => {
    if (
      pendingPollarSubmitRef.current &&
      connected &&
      address &&
      canSignAnchorTransactions &&
      actionPending === null
    ) {
      pendingPollarSubmitRef.current = false;
      void handleSubmit();
    }
  }, [
    connected,
    address,
    canSignAnchorTransactions,
    actionPending,
    handleSubmit,
  ]);

  if (!connected) {
    return (
      <div className="mx-auto w-full max-w-3xl">
        <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-zinc-100">
          {p.title}
        </h1>
        <p className="mt-1 text-[13px] text-zinc-400">
          {p.disconnectedSubtitle}
        </p>

        <div className="mt-8 flex items-center justify-between gap-4 border-y border-white/[0.06] py-5">
          <span className="text-[13px] text-zinc-400">
            {p.disconnectedPrompt}
          </span>
          <Button variant="primary" size="sm" onClick={openConnectModal}>
            {m.common.connectWallet}
          </Button>
        </div>
      </div>
    );
  }

  const isSaving =
    actionPending === "policy" || actionPending === "initialize";

  return (
    <div className="mx-auto w-full max-w-3xl">
      <div className="flex flex-wrap items-baseline justify-between gap-4">
        <div>
          <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-zinc-100">
            {p.title}
          </h1>
          <p className="mt-1 text-[13px] text-zinc-400">
            {p.connectedSubtitle}
          </p>
        </div>

        {canSignAnchorTransactions || authSource === "pollar-embedded" ? (
          <Button
            variant="primary"
            size="sm"
            loading={isSaving}
            disabled={Boolean(vaultNameError) || actionPending !== null}
            onClick={() => {
              if (!canSignAnchorTransactions && authSource === "pollar-embedded") {
                pendingPollarSubmitRef.current = true;
                connectSandboxSigner();
                return;
              }
              void handleSubmit();
            }}
          >
            {isSaving
              ? p.signing
              : isVaultInitialized
                ? p.savePolicy
                : m.common.initializeVault}
          </Button>
        ) : (
          <Button variant="primary" size="sm" onClick={openConnectModal}>
            {m.common.connectSigner}
          </Button>
        )}
      </div>

      <TxFeedbackBanner
        className="mt-6"
        error={validationError ?? actionError ?? vaultNameError}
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
              {p.maxPerTxLabel}
            </label>
            <div className="text-[12px] text-zinc-500">{p.maxPerTxMeta}</div>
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
              {p.dailyCapLabel}
            </label>
            <div className="text-[12px] text-zinc-500">{p.dailyCapMeta}</div>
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
              {p.agentSignerLabel}
            </label>
            <div className="flex items-center gap-2 text-[12px] text-zinc-500">
              <span>{p.agentSignerMeta}</span>
              {sessionAgentAddress &&
              agentSignerText.trim() !== sessionAgentAddress ? (
                <button
                  type="button"
                  onClick={() => setAgentSignerText(sessionAgentAddress)}
                  className="text-zinc-300 underline hover:text-white"
                >
                  {p.useBrowserSessionKey}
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
              {p.allowlistLabel}
            </label>
            <div className="text-[12px] text-zinc-500">{p.allowlistMeta}</div>
          </div>

          <textarea
            id="policy-allowlist"
            rows={3}
            value={allowlistText}
            onChange={(event) => setAllowlistText(event.target.value)}
            spellCheck={false}
            placeholder={p.allowlistPlaceholder}
            className="w-full rounded-md border border-white/[0.08] bg-white/[0.03] px-3 py-2 font-mono text-[12px] leading-relaxed text-zinc-100 placeholder:text-zinc-600 focus:border-white/30 focus:outline-none sm:w-80"
          />
        </div>
      </div>

      {isVaultInitialized ? <ScalableWhitelistSection /> : null}
    </div>
  );
}
