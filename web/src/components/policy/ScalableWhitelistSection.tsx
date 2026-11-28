"use client";

import { Connection, PublicKey, Transaction } from "@solana/web3.js";
import bs58 from "bs58";
import { ArrowUpRight } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { TxFeedbackBanner } from "@/components/ui/TxFeedbackBanner";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import { useOwnerWallet } from "@/hooks/useOwnerWallet";
import { useI18n } from "@/i18n";
import { formatBlockchainError } from "@/lib/aegis-errors";
import { explorerAddressUrl, shortenAddress } from "@/lib/format";
import {
  type DecodedWhitelistEntry,
  WHITELIST_ENTRY_DISCRIMINATOR,
  buildAddWhitelistEntryInstruction,
  buildRemoveWhitelistEntryInstruction,
  decodeWhitelistEntryAccount,
  deriveWhitelistEntryPdaBrowser,
} from "@/lib/vault-codec";
import {
  requestBootstrapSol,
  signAndConfirmOwnerTransaction,
} from "@/lib/vault-service";

interface OnChainWhitelistItem {
  readonly pda: string;
  readonly decoded: DecodedWhitelistEntry;
}

const COPY_BY_LOCALE = {
  en: {
    title: "Scalable O(1) Merchant PDAs",
    meta: "Unlimited WhitelistEntry PDAs beyond the 16-address inline vector",
    placeholder: "Merchant base58 address for O(1) PDA",
    addBtn: "Add O(1) PDA",
    addingBtn: "Adding…",
    reclaimBtn: "Reclaim Rent",
    removingBtn: "Closing…",
    addedStatus: "Added O(1) WhitelistEntry PDA on Solana Devnet",
    removedStatus: "Removed WhitelistEntry PDA and reclaimed rent SOL",
    invalidKey: "Enter a valid non-default Solana base58 merchant address.",
    viewPdaAria: "View WhitelistEntry PDA on Solana Explorer",
  },
  es: {
    title: "PDAs Escalables O(1) de Comercios",
    meta: "WhitelistEntry PDAs ilimitados más allá del vector integrado de 16",
    placeholder: "Dirección base58 del comercio para PDA O(1)",
    addBtn: "Añadir PDA O(1)",
    addingBtn: "Añadiendo…",
    reclaimBtn: "Recuperar Renta",
    removingBtn: "Cerrando…",
    addedStatus: "WhitelistEntry PDA O(1) creado en Solana Devnet",
    removedStatus: "WhitelistEntry PDA cerrado y renta SOL recuperada",
    invalidKey: "Ingresa una clave pública base58 de Solana válida.",
    viewPdaAria: "Ver WhitelistEntry PDA en Solana Explorer",
  },
  pt: {
    title: "PDAs Escaláveis O(1) de Recebedores",
    meta: "WhitelistEntry PDAs ilimitados além do vetor integrado de 16",
    placeholder: "Endereço base58 do recebedor para PDA O(1)",
    addBtn: "Adicionar PDA O(1)",
    addingBtn: "Adicionando…",
    reclaimBtn: "Recuperar Aluguel",
    removingBtn: "Fechando…",
    addedStatus: "WhitelistEntry PDA O(1) criado na Solana Devnet",
    removedStatus: "WhitelistEntry PDA fechado e aluguel SOL recuperado",
    invalidKey: "Informe uma chave pública base58 da Solana válida.",
    viewPdaAria: "Ver WhitelistEntry PDA no Solana Explorer",
  },
} as const;

export function ScalableWhitelistSection() {
  const connection = useMemo(
    () => new Connection(PUBLIC_APP_CONFIG.solanaRpcUrl, "confirmed"),
    [],
  );
  const { locale } = useI18n();
  const copy = COPY_BY_LOCALE[locale];
  const {
    publicKey: ownerPublicKey,
    canSignAnchorTransactions,
    solBalanceLamports,
    vaultPreview,
    refreshSolBalance,
    signOwnerTransaction,
  } = useOwnerWallet();

  const [recipientInput, setRecipientInput] = useState("");
  const [entries, setEntries] = useState<readonly OnChainWhitelistItem[]>([]);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastSig, setLastSig] = useState<string | null>(null);
  const [statusLabel, setStatusLabel] = useState<string | null>(null);
  const busyLockRef = useRef<boolean>(false);

  const loadEntries = useCallback(async () => {
    if (
      !vaultPreview ||
      (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent))
    ) {
      setEntries([]);
      return;
    }
    try {
      const accounts = await connection.getProgramAccounts(
        PUBLIC_APP_CONFIG.aegisProgramId,
        {
          commitment: "confirmed",
          filters: [
            {
              memcmp: {
                offset: 0,
                bytes: bs58.encode(WHITELIST_ENTRY_DISCRIMINATOR),
              },
            },
            {
              memcmp: {
                offset: 8,
                bytes: vaultPreview.vaultPolicy,
              },
            },
          ],
        },
      );
      const parsed: OnChainWhitelistItem[] = [];
      for (const acc of accounts) {
        try {
          parsed.push({
            pda: acc.pubkey.toBase58(),
            decoded: decodeWhitelistEntryAccount(acc.account.data),
          });
        } catch {
          // Ignore malformed accounts
        }
      }
      parsed.sort((a, b) => Number(b.decoded.addedAt - a.decoded.addedAt));
      setEntries(parsed);
    } catch {
      // Non-fatal on public RPCs that throttle getProgramAccounts
    }
  }, [connection, vaultPreview]);

  useEffect(() => {
    void loadEntries();
  }, [loadEntries]);

  if (!vaultPreview) {
    return null;
  }

  const handleAdd = async () => {
    if (!ownerPublicKey || !canSignAnchorTransactions || busyLockRef.current) {
      return;
    }
    setError(null);
    setLastSig(null);
    let recipientPk: PublicKey;
    try {
      recipientPk = new PublicKey(recipientInput.trim());
      if (recipientPk.equals(PublicKey.default)) {
        setError(copy.invalidKey);
        return;
      }
    } catch {
      setError(copy.invalidKey);
      return;
    }

    busyLockRef.current = true;
    setBusyKey("add");
    try {
      if (solBalanceLamports === null || solBalanceLamports < 5_000_000n) {
        await requestBootstrapSol({ ownerAddress: ownerPublicKey.toBase58() });
        await refreshSolBalance();
      }
      const vaultPolicyPk = new PublicKey(vaultPreview.vaultPolicy);
      const [entryPda] = deriveWhitelistEntryPdaBrowser(
        vaultPolicyPk,
        recipientPk,
        PUBLIC_APP_CONFIG.aegisProgramId,
      );
      const ix = buildAddWhitelistEntryInstruction({
        owner: ownerPublicKey,
        vaultPolicy: vaultPolicyPk,
        whitelistEntry: entryPda,
        recipient: recipientPk,
        programId: PUBLIC_APP_CONFIG.aegisProgramId,
      });
      const sig = await signAndConfirmOwnerTransaction({
        connection,
        ownerPublicKey,
        tx: new Transaction().add(ix),
        signOwnerTransaction,
      });
      setRecipientInput("");
      setLastSig(sig);
      setStatusLabel(copy.addedStatus);
      await loadEntries();
      await refreshSolBalance();
    } catch (err: unknown) {
      setError(formatBlockchainError(err, locale));
    } finally {
      busyLockRef.current = false;
      setBusyKey(null);
    }
  };

  const handleRemove = async (item: OnChainWhitelistItem) => {
    if (!ownerPublicKey || !canSignAnchorTransactions || busyLockRef.current) {
      return;
    }
    busyLockRef.current = true;
    setError(null);
    setLastSig(null);
    setBusyKey(item.pda);
    try {
      const ix = buildRemoveWhitelistEntryInstruction({
        owner: ownerPublicKey,
        vaultPolicy: new PublicKey(vaultPreview.vaultPolicy),
        whitelistEntry: new PublicKey(item.pda),
        programId: PUBLIC_APP_CONFIG.aegisProgramId,
      });
      const sig = await signAndConfirmOwnerTransaction({
        connection,
        ownerPublicKey,
        tx: new Transaction().add(ix),
        signOwnerTransaction,
      });
      setLastSig(sig);
      setStatusLabel(copy.removedStatus);
      await loadEntries();
      await refreshSolBalance();
    } catch (err: unknown) {
      setError(formatBlockchainError(err, locale));
    } finally {
      busyLockRef.current = false;
      setBusyKey(null);
    }
  };

  return (
    <div className="mt-8 border-t border-white/[0.06] pt-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-[13px] font-medium text-zinc-200">{copy.title}</h2>
          <p className="text-[12px] text-zinc-500">{copy.meta}</p>
        </div>

        {canSignAnchorTransactions ? (
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <input
              type="text"
              value={recipientInput}
              onChange={(e) => setRecipientInput(e.target.value)}
              placeholder={copy.placeholder}
              spellCheck={false}
              className="h-8 w-full rounded-md border border-white/[0.08] bg-white/[0.03] px-3 font-mono text-[12px] text-zinc-100 placeholder:text-zinc-600 focus:border-white/30 focus:outline-none sm:w-60"
            />
            <Button
              variant="secondary"
              size="sm"
              loading={busyKey === "add"}
              disabled={busyKey !== null || recipientInput.trim().length === 0}
              onClick={() => {
                void handleAdd();
              }}
            >
              {busyKey === "add" ? copy.addingBtn : copy.addBtn}
            </Button>
          </div>
        ) : null}
      </div>

      <TxFeedbackBanner
        className="mt-3"
        error={error}
        statusMessage={lastSig ? statusLabel : null}
        signature={lastSig}
      />

      {entries.length > 0 ? (
        <div className="mt-3 divide-y divide-white/[0.06] border-y border-white/[0.06]">
          {entries.map((entry) => (
            <div
              key={entry.pda}
              className="flex items-center justify-between gap-3 py-2.5"
            >
              <div className="min-w-0">
                <div className="truncate font-mono text-[12px] text-zinc-200">
                  {entry.decoded.recipient.toBase58()}
                </div>
                <div className="font-mono text-[11px] text-zinc-500">
                  PDA {shortenAddress(entry.pda, 6)}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <a
                  href={explorerAddressUrl(
                    entry.pda,
                    PUBLIC_APP_CONFIG.solanaCluster,
                  )}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={copy.viewPdaAria}
                  className="inline-flex h-7 w-7 items-center justify-center rounded text-zinc-500 hover:text-zinc-200"
                >
                  <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                </a>

                {canSignAnchorTransactions ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    loading={busyKey === entry.pda}
                    disabled={busyKey !== null}
                    onClick={() => {
                      void handleRemove(entry);
                    }}
                  >
                    {busyKey === entry.pda ? copy.removingBtn : copy.reclaimBtn}
                  </Button>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
