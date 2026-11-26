"use client";

import { ChevronDown, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { CopyButton } from "@/components/ui/CopyButton";
import { PUBLIC_APP_CONFIG } from "@/config/env";

export interface McpIntegrationDisclosureProps {
  readonly activeVaultPolicy: string;
}

export function McpIntegrationDisclosure({
  activeVaultPolicy,
}: McpIntegrationDisclosureProps) {
  const [open, setOpen] = useState(false);
  const [origin, setOrigin] = useState("http://127.0.0.1:3402");

  useEffect(() => {
    if (typeof window !== "undefined" && window.location.origin) {
      setOrigin(window.location.origin);
    }
  }, []);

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
            Integrate via MCP / SDK
          </div>
          <div className="text-[12px] text-zinc-500">
            Claude Desktop, Cursor stdio server, and @aegis402/mcp TypeScript SDK
          </div>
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
            <div className="flex items-center justify-between gap-3">
              <span className="text-[12px] font-medium text-zinc-300">
                Claude / Cursor MCP Config
              </span>
              <CopyButton
                value={mcpConfigJson}
                label="Copy JSON"
                ariaLabel="Copy MCP JSON configuration"
              />
            </div>
            <pre className="mt-2 whitespace-pre-wrap break-words bg-[#08080A] px-3.5 py-3 font-mono text-[12px] leading-relaxed text-zinc-300">
              <code>{mcpConfigJson}</code>
            </pre>
          </div>

          <div className="py-4">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[12px] font-medium text-zinc-300">
                TypeScript SDK (@aegis402/mcp)
              </span>
              <CopyButton
                value={sdkSnippet}
                label="Copy SDK"
                ariaLabel="Copy TypeScript SDK snippet"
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
