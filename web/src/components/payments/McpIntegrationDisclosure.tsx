"use client";

import { ChevronDown, ChevronRight, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { CopyButton } from "@/components/ui/CopyButton";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import { useI18n } from "@/i18n";
import {
  getOrCreateAgentSessionKeypair,
  rotateAgentSessionKeypair,
} from "@/lib/browser-signers";

export interface McpIntegrationDisclosureProps {
  readonly activeVaultPolicy: string;
  readonly onSessionKeyRotated?: (newPubkeyBase58: string) => void;
}

const SESSION_LABELS = {
  en: {
    includeKey: "Include live session key",
    redactKey: "Hide session key",
    rotateKey: "Rotate Session Key",
    rotatedNote: (shortPk: string) =>
      `Rotated session key (${shortPk}) · Sync in Policy to authorize`,
  },
  es: {
    includeKey: "Incluir clave de sesión viva",
    redactKey: "Ocultar clave de sesión",
    rotateKey: "Rotar Clave de Sesión",
    rotatedNote: (shortPk: string) =>
      `Clave rotada (${shortPk}) · Sincronízala en Políticas`,
  },
  pt: {
    includeKey: "Incluir chave de sessão ativa",
    redactKey: "Ocultar chave de sessão",
    rotateKey: "Rotacionar Chave de Sessão",
    rotatedNote: (shortPk: string) =>
      `Chave rotacionada (${shortPk}) · Sincronize em Política`,
  },
} as const;

export function McpIntegrationDisclosure({
  activeVaultPolicy,
  onSessionKeyRotated,
}: McpIntegrationDisclosureProps) {
  const [open, setOpen] = useState(false);
  const [origin, setOrigin] = useState("http://127.0.0.1:3402");
  const [includeLiveKey, setIncludeLiveKey] = useState(false);
  const [sessionSecretJson, setSessionSecretJson] = useState<string | null>(
    null,
  );
  const [rotatedBanner, setRotatedBanner] = useState<string | null>(null);
  const { locale, m } = useI18n();
  const mcp = m.payments.mcp;
  const sl = SESSION_LABELS[locale];

  useEffect(() => {
    if (typeof window !== "undefined" && window.location.origin) {
      setOrigin(window.location.origin);
    }
  }, []);

  useEffect(() => {
    if (!includeLiveKey) {
      setSessionSecretJson(null);
      return;
    }
    const kp = getOrCreateAgentSessionKeypair();
    setSessionSecretJson(JSON.stringify(Array.from(kp.secretKey)));
  }, [includeLiveKey]);

  const handleRotate = () => {
    const next = rotateAgentSessionKeypair();
    if (includeLiveKey) {
      setSessionSecretJson(JSON.stringify(Array.from(next.secretKey)));
    }
    const b58 = next.publicKey.toBase58();
    setRotatedBanner(sl.rotatedNote(`${b58.slice(0, 4)}…${b58.slice(-4)}`));
    onSessionKeyRotated?.(b58);
  };

  const endpointUrl = `${origin}/api/x402/alpha-feed`;
  const keypairValue = sessionSecretJson ?? "<YOUR_AGENT_KEYPAIR_JSON>";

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
            AEGIS402_AGENT_KEYPAIR: keypairValue,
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
    `  Uint8Array.from(JSON.parse(${JSON.stringify(keypairValue)})),`,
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

  return (
    <div className="mt-8 border-y border-white/[0.06]">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full items-center justify-between gap-4 py-4 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/40"
      >
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-zinc-200">
            {mcp.title}
          </div>
          <div className="text-[12px] text-zinc-500">{mcp.subtitle}</div>
        </div>
        {open ? (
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

      {open ? (
        <div className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
          <div className="py-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-[12px] font-medium text-zinc-300">
                {mcp.configHeading}
              </span>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => setIncludeLiveKey((v) => !v)}
                  className="font-mono text-[11px] text-zinc-400 underline hover:text-zinc-100"
                >
                  {includeLiveKey ? sl.redactKey : sl.includeKey}
                </button>

                <button
                  type="button"
                  onClick={handleRotate}
                  className="inline-flex items-center gap-1 font-mono text-[11px] text-zinc-400 hover:text-zinc-100"
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  <span>{sl.rotateKey}</span>
                </button>

                <CopyButton
                  value={mcpConfigJson}
                  label={mcp.copyJson}
                  ariaLabel={mcp.copyJsonAria}
                />
              </div>
            </div>

            {rotatedBanner ? (
              <p className="mt-1.5 font-mono text-[11px] text-emerald-400">
                {rotatedBanner}
              </p>
            ) : null}

            <pre className="mt-2 whitespace-pre-wrap break-words bg-[#08080A] px-3.5 py-3 font-mono text-[12px] leading-relaxed text-zinc-300">
              <code>{mcpConfigJson}</code>
            </pre>
          </div>

          <div className="py-4">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[12px] font-medium text-zinc-300">
                {mcp.sdkHeading}
              </span>
              <CopyButton
                value={sdkSnippet}
                label={mcp.copySdk}
                ariaLabel={mcp.copySdkAria}
              />
            </div>
            <pre className="mt-2 whitespace-pre-wrap break-words bg-[#08080A] px-3.5 py-3 font-mono text-[12px] leading-relaxed text-zinc-300">
              <code>{sdkSnippet}</code>
            </pre>
          </div>
        </div>
      ) : null}
    </div>
  );
}
