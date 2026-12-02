import type { Metadata } from "next";
import { CrowdAttackArenaView } from "@/components/views/CrowdAttackArenaView";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "ZNR402 /attack — Live Multiplayer Crowd-Hack Arena",
  description:
    "Try to drain a live 100.00 dUSDC off-curve Solana PDA vault with zero wallet setup. Every exploit is clamped in SVM consensus.",
};

export default function CrowdAttackPage({
  searchParams,
}: {
  readonly searchParams?: {
    readonly stage?: string;
  };
}) {
  const defaultShowQr = searchParams?.stage === "1";

  return <CrowdAttackArenaView defaultShowQr={defaultShowQr} />;
}
