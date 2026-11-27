"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import type { VaultActionKind } from "@/hooks/useVaultControl";
import { useI18n } from "@/i18n";
import { formatTokenUnits, parseTokenUnits } from "@/lib/format";

export interface OwnerWithdrawRowProps {
  readonly ownerDusdcFormatted: string;
  readonly vaultDusdcRaw: bigint | null;
  readonly actionPending: VaultActionKind | null;
  readonly onWithdraw: (amountRaw: bigint) => Promise<void>;
  readonly onValidationError: (message: string | null) => void;
}

export function OwnerWithdrawRow({
  ownerDusdcFormatted,
  vaultDusdcRaw,
  actionPending,
  onWithdraw,
  onValidationError,
}: OwnerWithdrawRowProps) {
  const [withdrawInput, setWithdrawInput] = useState<string>("10.00");
  const { m } = useI18n();

  const handleSubmit = async () => {
    onValidationError(null);
    const parsed = parseTokenUnits(withdrawInput, 6);
    if (parsed === null || parsed <= 0n) {
      onValidationError(m.withdraw.errInvalidAmount);
      return;
    }
    if (vaultDusdcRaw !== null && parsed > vaultDusdcRaw) {
      onValidationError(m.withdraw.errExceedsBalance);
      return;
    }
    await onWithdraw(parsed);
  };

  return (
    <div className="flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <label
          htmlFor="withdraw-amount-input"
          className="text-[13px] font-medium text-zinc-200"
        >
          {m.withdraw.label}
        </label>
        <div className="text-[12px] text-zinc-500">
          {m.withdraw.ownerBalanceMeta(ownerDusdcFormatted)}
        </div>
      </div>

      <div className="flex items-center gap-2">
        <input
          id="withdraw-amount-input"
          type="text"
          inputMode="decimal"
          value={withdrawInput}
          onChange={(event) => {
            setWithdrawInput(event.target.value);
            onValidationError(null);
          }}
          placeholder="10.00"
          className="h-8 w-28 rounded-md border border-white/[0.08] bg-white/[0.03] px-2.5 text-right font-mono text-[13px] text-zinc-100 focus:border-white/30 focus:outline-none"
        />
        {vaultDusdcRaw && vaultDusdcRaw > 0n ? (
          <button
            type="button"
            onClick={() =>
              setWithdrawInput(formatTokenUnits(vaultDusdcRaw, 6, 2))
            }
            className="text-[11px] font-mono text-zinc-500 hover:text-zinc-200"
          >
            {m.withdraw.max}
          </button>
        ) : null}
        <Button
          variant="secondary"
          size="sm"
          loading={actionPending === "withdraw"}
          disabled={
            actionPending !== null || !vaultDusdcRaw || vaultDusdcRaw <= 0n
          }
          onClick={() => {
            void handleSubmit();
          }}
        >
          {m.withdraw.action}
        </Button>
      </div>
    </div>
  );
}
