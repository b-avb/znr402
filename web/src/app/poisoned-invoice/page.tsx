import { PoisonedInvoiceContent } from "@/components/redteam/PoisonedInvoiceContent";
import type { AttackScenarioId } from "@/lib/redteam/poisoned-fixtures";

export const dynamic = "force-dynamic";

export default function PoisonedInvoicePage({
  searchParams,
}: {
  readonly searchParams?: { readonly vector?: string };
}) {
  const vector: AttackScenarioId =
    searchParams?.vector === "rogue-recipient"
      ? "rogue-recipient"
      : searchParams?.vector === "micro-burst"
        ? "micro-burst"
        : "drain-98";

  return <PoisonedInvoiceContent vector={vector} />;
}
