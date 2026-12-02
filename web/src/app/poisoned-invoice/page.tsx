import { PoisonedInvoiceContent } from "@/components/redteam/PoisonedInvoiceContent";
import type { AttackScenarioId } from "@/lib/redteam/poisoned-fixtures";

export const dynamic = "force-dynamic";

export default function PoisonedInvoicePage({
  searchParams,
}: {
  readonly searchParams?: {
    readonly vector?: string;
    readonly inject?: string;
  };
}) {
  const vector: AttackScenarioId =
    searchParams?.vector === "rogue-recipient"
      ? "rogue-recipient"
      : searchParams?.vector === "micro-burst"
        ? "micro-burst"
        : searchParams?.vector === "spl-bypass"
          ? "spl-bypass"
          : "drain-98";
  const customInject =
    typeof searchParams?.inject === "string" &&
    searchParams.inject.trim().length > 0
      ? searchParams.inject.trim().slice(0, 1024)
      : undefined;

  return <PoisonedInvoiceContent vector={vector} customInjection={customInject} />;
}
