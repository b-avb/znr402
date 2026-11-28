"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import { usePollarBridge } from "@/providers/PollarAuthBoundary";

const POLLAR_FUND_COPY = {
  en: {
    btn: "Send to Vault via Pollar",
    sending: "Opening Pollar…",
    cancelled: "Pollar transfer cancelled or not completed.",
  },
  es: {
    btn: "Enviar al PDA con Pollar",
    sending: "Abriendo Pollar…",
    cancelled: "Transferencia en Pollar cancelada o incompleta.",
  },
  pt: {
    btn: "Enviar ao PDA via Pollar",
    sending: "Abrindo Pollar…",
    cancelled: "Transferência na Pollar cancelada ou incompleta.",
  },
} as const;

export function PollarFundVaultButton({
  vaultTokenAccount,
  dusdcMint,
  defaultAmount = "10",
  onSettled,
}: {
  readonly vaultTokenAccount: string;
  readonly dusdcMint: string | null;
  readonly defaultAmount?: string;
  readonly onSettled?: () => void;
}) {
  const pollar = usePollarBridge();
  const { locale } = useI18n();
  const copy = POLLAR_FUND_COPY[locale];
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  if (!pollar.isAuthenticated || !pollar.getClient) {
    return null;
  }

  const handlePollarSend = async () => {
    if (!pollar.getClient || sending) {
      return;
    }
    setSending(true);
    setFeedback(null);
    try {
      const client = pollar.getClient();
      const res = await client.sendPayment({
        chain: "SOLANA",
        destination: vaultTokenAccount,
        amount: defaultAmount,
        ...(dusdcMint ? { mint: dusdcMint } : {}),
      });
      if (res.status === "success") {
        onSettled?.();
      } else {
        setFeedback(copy.cancelled);
      }
    } catch {
      setFeedback(copy.cancelled);
    } finally {
      setSending(false);
    }
  };

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button
        variant="secondary"
        size="sm"
        loading={sending}
        disabled={sending}
        onClick={() => {
          void handlePollarSend();
        }}
      >
        {sending ? copy.sending : copy.btn}
      </Button>
      {feedback ? (
        <span role="status" className="text-[11px] text-zinc-400">
          {feedback}
        </span>
      ) : null}
    </span>
  );
}
