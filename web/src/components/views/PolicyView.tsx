"use client";

import { MAX_WHITELIST_LEN } from "@aegis402/mcp/types";
import { PublicKey } from "@solana/web3.js";
import { ArrowUpRight } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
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
} from "@/lib/format";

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

    const maxPerTxRaw = parseTokenUnits(maxPerTxText, 6);
    if (maxPerTxRaw === null || maxPerTxRaw <= 0n) {
      setValidationError(
        "Per-transaction limit must be a valid dUSDC amount greater than zero.",
      );
      return;
    }

    const dailyCapRaw = parseTokenUnits(dailyCapText, 6);
    if (dailyCapRaw === null || dailyCapRaw < maxPerTxRaw) {
      setValidationError(
        "24-hour spending cap must be greater than or equal to the per-transaction limit.",
      );
      return;
    }

    let agentSigner: PublicKey;
    try {
      agentSigner = new PublicKey(agentSignerText.trim());
      if (agentSigner.equals(PublicKey.default)) {
        setValidationError("Agent signer cannot be the default system address.");
        return;
      }
    } catch {
      setValidationError("Enter a valid base58 Solana public key for the agent signer.");
      return;
    }

    const rawEntries = allowlistText
      .split(/[\n,]+/)
      .map((item) => item.trim())
      .filter((item) => item.length > 0);

    if (rawEntries.length > MAX_WHITELIST_LEN) {
      setValidationError(
        `Allowlist supports up to ${MAX_WHITELIST_LEN} inline merchant addresses.`,
      );
      return;
    }

    const whitelist: PublicKey[] = [];
    const seen = new Set<string>();
    for (const rawEntry of rawEntries) {
      try {
        const pk = new PublicKey(rawEntry);
        if (pk.equals(PublicKey.default)) {
          setValidationError("Allowlist cannot include the default system address.");
          return;
        }
        const canonical = pk.toBase58();
        if (seen.has(canonical)) {
          setValidationError(`Duplicate allowlist address: ${shortenAddress(canonical, 4)}`);
          return;
        }
        seen.add(canonical);
        whitelist.push(pk);
      } catch {
        setValidationError(`Invalid merchant public key: ${rawEntry}`);
        return;
      }
    }

    if (isVaultInitialized) {
      await updateVaultPolicy({
        maxPerTxRaw,
        dailyCapRaw,
        agentSigner,
        whitelist,
      });
    } else {
      await initializeVault({
        maxPerTxRaw,
        dailyCapRaw,
        agentSigner,
        whitelist,
      });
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

      {validationError || actionError ? (
        <div
          role="alert"
          className="mt-6 border-t border-white/[0.06] pt-3 text-[12px] text-rose-400"
        >
          {validationError ?? actionError}
        </div>
      ) : lastSignature && lastActionLabel ? (
        <div
          role="status"
          className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3 text-[12px] text-zinc-400"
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
