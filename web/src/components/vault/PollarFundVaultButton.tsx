"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import { usePollarBridge } from "@/providers/PollarAuthBoundary";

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
  const { m } = useI18n();
  const copy = m.overview.pollarFund;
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
