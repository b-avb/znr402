"use client";

import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { FirewallGraphic } from "@/components/views/FirewallGraphic";

export interface VaultOnboardingHeroProps {
  readonly connecting: boolean;
  readonly storageDegraded: boolean;
  readonly onConnect: () => void;
}

export function VaultOnboardingHero({
  connecting,
  storageDegraded,
  onConnect,
}: VaultOnboardingHeroProps) {
  return (
    <div className="mx-auto flex min-h-[calc(100dvh-9rem)] max-w-[460px] flex-col items-center justify-center text-center">
      <FirewallGraphic />

      <h1 className="mt-7 text-[22px] font-semibold tracking-[-0.025em] text-zinc-100 sm:text-[24px]">
        On-chain firewall for AI agent wallets
      </h1>

      <p className="mt-2 max-w-[360px] text-[13px] leading-relaxed text-zinc-400">
        Keyless Solana PDA custody with validator-enforced spend limits.
      </p>

      {storageDegraded ? (
        <p role="status" className="mt-4 text-[12px] text-amber-300">
          In-memory session mode active for this browser tab.
        </p>
      ) : null}

      <div className="mt-7 flex flex-col items-center gap-3">
        <Button
          variant="primary"
          size="md"
          loading={connecting}
          rightIcon={<ArrowRight className="h-3.5 w-3.5" />}
          onClick={onConnect}
        >
          {connecting ? "Connecting…" : "Connect Owner Wallet"}
        </Button>

        <span className="text-[12px] text-zinc-500">
          Pollar · Phantom · Solflare · Sandbox
        </span>
      </div>
    </div>
  );
}
