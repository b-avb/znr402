"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import { usePollarBridge } from "@/providers/PollarAuthBoundary";

const POLLAR_FUND_COPY = {
  en: {
    btn: "Send to Vault via Pollar",
    sending: "Opening Pollar…",
  },
  es: {
    btn: "Enviar al PDA con Pollar",
    sending: "Abriendo Pollar…",
  },
  pt: {
    btn: "Enviar ao PDA via Pollar",
    sending: "Abrindo Pollar…",
  },
} as const;

export function PollarFundVaultButton({
  vaultTokenAccount,
  dusdcMint,
  onSettled,
}: {
  readonly vaultTokenAccount: string;
  readonly dusdcMint: string | null;
  readonly onSettled?: () => void;
}) {
  const pollar = usePollarBridge();
  const { locale } = useI18n();
  const copy = POLLAR_FUND_COPY[locale];
  const [sending, setSending] = useState(false);

  if (!pollar.isAuthenticated || !pollar.getClient) {
    return null;
  }

  const handlePollarSend = async () => {
    if (!pollar.getClient) {
      return;
    }
    setSending(true);
    try {
      const client = pollar.getClient();
      const res = await client.sendPayment({
        chain: "SOLANA",
        destination: vaultTokenAccount,
        amount: "1",
        ...(dusdcMint ? { mint: dusdcMint } : {}),
      });
      if (res.status === "success") {
        onSettled?.();
      }
    } catch {
      // Pollar displays its own modal feedback on user cancellation or error
    } finally {
      setSending(false);
    }
  };

  return (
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
  );
}
