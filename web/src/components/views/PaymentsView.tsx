"use client";

import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { WorkspaceSection } from "@/components/layout/AppSidebar";
import { AddressRow } from "@/components/ui/AddressRow";
import { Button } from "@/components/ui/Button";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import { useOwnerWallet } from "@/hooks/useOwnerWallet";
import { useVaultControl } from "@/hooks/useVaultControl";
import { useX402Payment } from "@/hooks/useX402Payment";
import { explorerTxUrl, shortenAddress } from "@/lib/format";

const REQUIRED_INVOICE_RAW = 2_000_000n;

interface PaymentsViewProps {
  readonly onNavigate: (section: WorkspaceSection) => void;
}

function CopyTextButton({
  value,
  label,
  ariaLabel,
}: {
  readonly value: string;
  readonly label: string;
  readonly ariaLabel: string;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
      timerRef.current = setTimeout(() => {
        setCopied(false);
      }, 1500);
    } catch {
      // Clipboard unavailable in restricted browser context.
    }
  }, [value]);

  return (
    <button
      type="button"
      onClick={() => {
        void handleCopy();
      }}
      aria-label={copied ? "Copied" : ariaLabel}
      className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/40"
    >
      {copied ? (
        <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
      ) : (
        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
      )}
      <span>{copied ? "Copied" : label}</span>
    </button>
  );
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

  const [mcpOpen, setMcpOpen] = useState(false);
  const [origin, setOrigin] = useState("http://127.0.0.1:3402");

  useEffect(() => {
    if (typeof window !== "undefined" && window.location.origin) {
      setOrigin(window.location.origin);
    }
  }, []);

  const activeVaultPolicy =
    vaultPreview?.vaultPolicy ?? "<YOUR_VAULT_POLICY_PDA>";
  const endpointUrl = `${origin}/api/x402/alpha-feed`;

  const mcpConfigJson = JSON.stringify(
    {
      mcpServers: {
        aegis402: {
          command: "npx",
          args: ["-y", "@aegis402/mcp"],
          env: {
            SOLANA_RPC_URL: PUBLIC_APP_CONFIG.solanaRpcUrl,
            AEGIS402_PROGRAM_ID: PUBLIC_APP_CONFIG.aegisProgramIdBase58,
            AEGIS402_VAULT_POLICY: activeVaultPolicy,
            AEGIS402_AGENT_KEYPAIR: "<YOUR_AGENT_KEYPAIR_JSON>",
          },
        },
      },
    },
    null,
    2,
  );

  const sdkSnippet = [
    `import { Aegis402Client } from "@aegis402/mcp";`,
    `import { Keypair } from "@solana/web3.js";`,
    ``,
    `const agentKeypair = Keypair.fromSecretKey(`,
    `  Uint8Array.from(JSON.parse("<YOUR_AGENT_KEYPAIR_JSON>")),`,
    `);`,
    ``,
    `const client = new Aegis402Client({`,
    `  rpcUrl: "${PUBLIC_APP_CONFIG.solanaRpcUrl}",`,
    `  programId: "${PUBLIC_APP_CONFIG.aegisProgramIdBase58}",`,
    `  vaultPolicy: "${activeVaultPolicy}",`,
    `  agentKeypair,`,
    `});`,
    ``,
    `const result = await client.fetchWithAegis402("${endpointUrl}");`,
  ].join("\n");

  const mcpDisclosure = (
    <div className="mt-8 border-y border-white/[0.06]">
      <button
        type="button"
        aria-expanded={mcpOpen}
        onClick={() => setMcpOpen((prev) => !prev)}
        className="flex w-full items-center justify-between gap-4 py-4 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/40"
      >
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-zinc-200">
            Integrate via MCP / SDK
          </div>
          <div className="text-[12px] text-zinc-500">
            Claude Desktop, Cursor stdio server, and @aegis402/mcp TypeScript SDK
          </div>
        </div>
        {mcpOpen ? (
          <ChevronDown
            className="h-4 w-4 shrink-0 text-zinc-500"
            aria-hidden="true"
          />
        ) : (
          <ChevronRight
            className="h-4 w-4 shrink-0 text-zinc-500"
            aria-hidden="true"
          />
        )}
      </button>

      {mcpOpen ? (
        <div className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
          <div className="py-4">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[12px] font-medium text-zinc-300">
                Claude / Cursor MCP Config
              </span>
              <CopyTextButton
                value={mcpConfigJson}
                label="Copy JSON"
                ariaLabel="Copy MCP JSON configuration"
              />
            </div>
            <pre className="mt-2 overflow-x-auto bg-[#08080A] px-3.5 py-3 font-mono text-[12px] leading-relaxed text-zinc-300">
              <code>{mcpConfigJson}</code>
            </pre>
          </div>

          <div className="py-4">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[12px] font-medium text-zinc-300">
                TypeScript SDK (@aegis402/mcp)
              </span>
              <CopyTextButton
                value={sdkSnippet}
                label="Copy SDK"
                ariaLabel="Copy TypeScript SDK snippet"
              />
            </div>
            <pre className="mt-2 overflow-x-auto bg-[#08080A] px-3.5 py-3 font-mono text-[12px] leading-relaxed text-zinc-300">
              <code>{sdkSnippet}</code>
            </pre>
          </div>
        </div>
      ) : null}
    </div>
  );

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

        {mcpDisclosure}
      </div>
    );
  }

  const isFrozen = Boolean(onChainPolicy?.isFrozen);
  const hasInsufficientFunds =
    isVaultInitialized &&
    (vaultDusdcRaw === null || vaultDusdcRaw < REQUIRED_INVOICE_RAW);
  const isAgentMismatch =
    isVaultInitialized &&
    onChainPolicy !== null &&
    sessionAgentAddress.length > 0 &&
    onChainPolicy.agentSigner.toBase58() !== sessionAgentAddress;
  const isPolicyCapBlocked =
    isVaultInitialized &&
    onChainPolicy !== null &&
    (onChainPolicy.maxPerTx < REQUIRED_INVOICE_RAW ||
      (remainingDailyRaw !== null && remainingDailyRaw < REQUIRED_INVOICE_RAW));

  let statusDotClass = "bg-emerald-400";
  let statusText = "Ready · /api/x402/alpha-feed";

  if (!isVaultInitialized) {
    statusDotClass = "bg-zinc-500";
    statusText = vaultLoading
      ? "Checking Devnet vault…"
      : "Vault not deployed on Devnet";
  } else if (isFrozen) {
    statusDotClass = "bg-rose-400";
    statusText = "Vault frozen · Agent transfers blocked";
  } else if (hasInsufficientFunds) {
    statusDotClass = "bg-amber-400";
    statusText = `Insufficient balance · ${vaultDusdcFormatted} dUSDC available`;
  } else if (isAgentMismatch) {
    statusDotClass = "bg-amber-400";
    statusText = "Agent signer differs from browser session key";
  } else if (isPolicyCapBlocked) {
    statusDotClass = "bg-amber-400";
    statusText = "Policy cap below 2.00 dUSDC invoice";
  }

  let primaryAction: JSX.Element;
  if (!isVaultInitialized) {
    primaryAction = canSignAnchorTransactions ? (
      <Button
        variant="primary"
        size="sm"
        loading={actionPending === "initialize"}
        disabled={Boolean(vaultNameError) || actionPending !== null}
        onClick={() => {
          void initializeVault();
        }}
      >
        {actionPending === "initialize" ? "Initializing…" : "Initialize Vault"}
      </Button>
    ) : (
      <Button variant="primary" size="sm" onClick={openConnectModal}>
        Connect Signer
      </Button>
    );
  } else if (isFrozen) {
    primaryAction = canSignAnchorTransactions ? (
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
  } else if (hasInsufficientFunds) {
    primaryAction = (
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
  } else if (isAgentMismatch || isPolicyCapBlocked) {
    primaryAction = (
      <Button
        variant="secondary"
        size="sm"
        onClick={() => onNavigate("policy")}
      >
        Configure Policy
      </Button>
    );
  } else {
    primaryAction = (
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

  const displayedError = paymentError ?? actionError;

  return (
    <div className="mx-auto w-full max-w-3xl">
      {/* Single Calm Focal Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-[12px] text-zinc-500">
            <span
              className={["h-1.5 w-1.5 rounded-full", statusDotClass].join(" ")}
              aria-hidden="true"
            />
            <span>{statusText}</span>
          </div>

          <h1 className="mt-1.5 font-mono text-[28px] font-semibold tracking-[-0.03em] text-zinc-100">
            2.00 dUSDC
          </h1>

          <p className="mt-1 text-[12px] text-zinc-500">
            Protected institutional alpha feed · Autonomous agent_signer settlement
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {primaryAction}
        </div>
      </div>

      {/* Single-Line Live Status / Error Slot */}
      {displayedError ? (
        <div
          role="alert"
          className="mt-5 border-t border-white/[0.06] pt-3 text-[12px] text-rose-400"
        >
          {displayedError}
        </div>
      ) : settling && phaseLabel ? (
        <div
          role="status"
          className="mt-5 border-t border-white/[0.06] pt-3 text-[12px] text-zinc-400"
        >
          {phaseLabel}
        </div>
      ) : trace ? (
        <div
          role="status"
          className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3 text-[12px] text-zinc-400"
        >
          <span>
            Settled {trace.amountFormatted} on Devnet ({trace.latencyMs} ms)
          </span>
          <a
            href={explorerTxUrl(
              trace.signature,
              PUBLIC_APP_CONFIG.solanaCluster,
            )}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-mono text-zinc-300 hover:text-white"
          >
            <span>{shortenAddress(trace.signature, 6)}</span>
            <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
          </a>
        </div>
      ) : null}

      {/* Borderless 3-Column Telemetry Strip */}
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
            {isVaultInitialized ? `${remainingDailyFormatted} dUSDC` : "0.00 dUSDC"}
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

      {/* Flat Linear Settlement Trace */}
      {trace ? (
        <div className="divide-y divide-white/[0.06] border-b border-white/[0.06]">
          <div className="flex flex-col gap-1.5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
            <div>
              <div className="text-[13px] font-medium text-zinc-200">
                HTTP 402 Handshake
              </div>
              <div className="text-[12px] text-zinc-500">
                Challenge to on-chain receipt to verified retry
              </div>
            </div>
            <div className="font-mono text-[12px] text-emerald-400">
              402 to 200 OK · {trace.latencyMs} ms
            </div>
          </div>

          <div className="flex flex-col gap-1.5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
            <div>
              <div className="text-[13px] font-medium text-zinc-200">
                Solana Settlement Tx
              </div>
              <div className="text-[12px] text-zinc-500">
                Confirmed execute_x402_payment on Solana Devnet
              </div>
            </div>
            <div className="flex items-center gap-2">
              <code
                title={trace.signature}
                className="font-mono text-[12px] text-zinc-300"
              >
                {shortenAddress(trace.signature, 6)}
              </code>
              <CopyTextButton
                value={trace.signature}
                label="Copy"
                ariaLabel="Copy Solana transaction signature"
              />
              <a
                href={explorerTxUrl(
                  trace.signature,
                  PUBLIC_APP_CONFIG.solanaCluster,
                )}
                target="_blank"
                rel="noopener noreferrer"
                aria-label="View Solana settlement transaction on Explorer"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/40"
              >
                <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </div>
          </div>

          <AddressRow
            label="PaymentReceipt PDA"
            meta="Immutable on-chain x402 proof"
            address={trace.receiptPda}
            showFullOnDesktop
          />

          <div className="flex flex-col gap-1.5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
            <div>
              <div className="text-[13px] font-medium text-zinc-200">
                Invoice Hash
              </div>
              <div className="text-[12px] text-zinc-500">
                Server-issued 32-byte cryptographic challenge
              </div>
            </div>
            <div className="flex items-center gap-2">
              <code
                title={trace.invoiceHash}
                className="font-mono text-[12px] text-zinc-300"
              >
                <span className="hidden lg:inline">{trace.invoiceHash}</span>
                <span className="lg:hidden">
                  {shortenAddress(trace.invoiceHash, 8)}
                </span>
              </code>
              <CopyTextButton
                value={trace.invoiceHash}
                label="Copy"
                ariaLabel="Copy invoice hash"
              />
            </div>
          </div>

          <div className="py-4">
            <div className="text-[13px] font-medium text-zinc-200">
              Unlocked Intelligence Feed
            </div>
            <div className="text-[12px] text-zinc-500">
              Verified against PaymentReceipt PDA on Solana Devnet
            </div>
            <pre className="mt-2.5 overflow-x-auto bg-[#08080A] px-3.5 py-3 font-mono text-[12px] leading-relaxed text-zinc-300">
              <code>{JSON.stringify(trace.payload, null, 2)}</code>
            </pre>
          </div>
        </div>
      ) : null}

      {mcpDisclosure}
    </div>
  );
}
