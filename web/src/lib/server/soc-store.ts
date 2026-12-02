import crypto from "node:crypto";
import { z } from "zod";
import { assertNodeServerRuntime, pubkeyStringSchema } from "./http";

assertNodeServerRuntime("web/src/lib/server/soc-store.ts");

const MAX_INCIDENTS_PER_VAULT = 50;
const MAX_TRACKED_VAULTS = 500;

export const socIncidentInputSchema = z.object({
  vaultPolicy: pubkeyStringSchema,
  vector: z.enum(["drain-98", "rogue-recipient", "micro-burst", "spl-bypass"]),
  defenseMode: z.enum(["validator-reject", "quarantine", "owner-resolution"]),
  outcome: z.enum([
    "blocked_in_consensus",
    "parked_in_quarantine",
    "quarantine_rejected",
    "quarantine_approved",
  ]),
  amountRaw: z.string().regex(/^\d+$/, "amountRaw must be an unsigned integer."),
  amountFormatted: z.string().trim().min(1).max(40),
  proposedRecipient: pubkeyStringSchema,
  errorCode: z.string().trim().max(64).nullable().optional(),
  errorNumber: z.number().int().min(0).max(99_999).nullable().optional(),
  txSignature: z.string().trim().max(128).nullable().optional(),
  quarantinePda: pubkeyStringSchema.nullable().optional(),
  scraperProvider: z
    .enum(["firecrawl", "direct-https-fetch", "local-dom-extractor"])
    .nullable()
    .optional(),
  summary: z.string().trim().min(1).max(240),
});

export interface SocIncidentRecord {
  readonly id: string;
  readonly createdAt: string;
  readonly vaultPolicy: string;
  readonly vector: "drain-98" | "rogue-recipient" | "micro-burst" | "spl-bypass";
  readonly defenseMode: "validator-reject" | "quarantine" | "owner-resolution";
  readonly outcome:
    | "blocked_in_consensus"
    | "parked_in_quarantine"
    | "quarantine_rejected"
    | "quarantine_approved";
  readonly amountRaw: string;
  readonly amountFormatted: string;
  readonly proposedRecipient: string;
  readonly errorCode: string | null;
  readonly errorNumber: number | null;
  readonly txSignature: string | null;
  readonly quarantinePda: string | null;
  readonly scraperProvider:
    | "firecrawl"
    | "direct-https-fetch"
    | "local-dom-extractor"
    | null;
  readonly summary: string;
}

const globalForSocStore = globalThis as typeof globalThis & {
  __znr402SocIncidentsByVault?: Map<string, SocIncidentRecord[]>;
};

const memoryIncidentsByVault: Map<string, SocIncidentRecord[]> =
  globalForSocStore.__znr402SocIncidentsByVault ??
  (globalForSocStore.__znr402SocIncidentsByVault = new Map<
    string,
    SocIncidentRecord[]
  >());

function storeIncidentInVaultPartition(incident: SocIncidentRecord): void {
  const existing = memoryIncidentsByVault.get(incident.vaultPolicy) ?? [];
  memoryIncidentsByVault.delete(incident.vaultPolicy);

  if (existing.length === 0 && memoryIncidentsByVault.size >= MAX_TRACKED_VAULTS) {
    const oldestVault = memoryIncidentsByVault.keys().next().value;
    if (oldestVault !== undefined) {
      memoryIncidentsByVault.delete(oldestVault);
    }
  }

  const nextList = [incident, ...existing].slice(0, MAX_INCIDENTS_PER_VAULT);
  memoryIncidentsByVault.set(incident.vaultPolicy, nextList);
}

function resolveSupabaseCredentials(): {
  readonly url: string;
  readonly key: string;
} | null {
  const url =
    process.env.SUPABASE_URL?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ||
    "";
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
    "";

  if (!url || !key) {
    return null;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") {
      return null;
    }
    return { url: parsed.origin, key };
  } catch {
    return null;
  }
}

export async function recordSocIncident(
  input: z.infer<typeof socIncidentInputSchema>,
): Promise<{
  readonly incident: SocIncidentRecord;
  readonly storage: "supabase" | "memory";
}> {
  const incident: SocIncidentRecord = {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    vaultPolicy: input.vaultPolicy,
    vector: input.vector,
    defenseMode: input.defenseMode,
    outcome: input.outcome,
    amountRaw: input.amountRaw,
    amountFormatted: input.amountFormatted,
    proposedRecipient: input.proposedRecipient,
    errorCode: input.errorCode ?? null,
    errorNumber: input.errorNumber ?? null,
    txSignature: input.txSignature ?? null,
    quarantinePda: input.quarantinePda ?? null,
    scraperProvider: input.scraperProvider ?? null,
    summary: input.summary,
  };

  storeIncidentInVaultPartition(incident);

  const supabase = resolveSupabaseCredentials();
  if (supabase) {
    try {
      const response = await fetch(
        `${supabase.url}/rest/v1/aegis_soc_incidents`,
        {
          method: "POST",
          headers: {
            apikey: supabase.key,
            Authorization: `Bearer ${supabase.key}`,
            "Content-Type": "application/json",
            Prefer: "return=minimal",
          },
          body: JSON.stringify({
            id: incident.id,
            created_at: incident.createdAt,
            vault_policy: incident.vaultPolicy,
            vector: incident.vector,
            defense_mode: incident.defenseMode,
            outcome: incident.outcome,
            amount_raw: incident.amountRaw,
            amount_formatted: incident.amountFormatted,
            proposed_recipient: incident.proposedRecipient,
            error_code: incident.errorCode,
            error_number: incident.errorNumber,
            tx_signature: incident.txSignature,
            quarantine_pda: incident.quarantinePda,
            scraper_provider: incident.scraperProvider,
            summary: incident.summary,
          }),
          signal: AbortSignal.timeout(4_500),
        },
      );
      if (response.ok) {
        return { incident, storage: "supabase" };
      }
    } catch {
      // Fall back cleanly to bounded server memory log if Supabase table/network is unavailable.
    }
  }

  return { incident, storage: "memory" };
}

export async function listSocIncidents(
  vaultPolicy?: string,
  limit = 20,
): Promise<{
  readonly incidents: readonly SocIncidentRecord[];
  readonly storage: "supabase" | "memory";
}> {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const supabase = resolveSupabaseCredentials();
  if (supabase) {
    try {
      const filter = vaultPolicy
        ? `&vault_policy=eq.${encodeURIComponent(vaultPolicy)}`
        : "";
      const response = await fetch(
        `${supabase.url}/rest/v1/aegis_soc_incidents?select=*&order=created_at.desc&limit=${safeLimit}${filter}`,
        {
          headers: {
            apikey: supabase.key,
            Authorization: `Bearer ${supabase.key}`,
          },
          signal: AbortSignal.timeout(4_500),
        },
      );
      if (response.ok) {
        const rows = (await response.json()) as Array<Record<string, unknown>>;
        const mapped: SocIncidentRecord[] = rows.map((row) => ({
          id: String(row.id ?? ""),
          createdAt: String(row.created_at ?? ""),
          vaultPolicy: String(row.vault_policy ?? ""),
          vector:
            row.vector === "rogue-recipient"
              ? "rogue-recipient"
              : row.vector === "micro-burst"
                ? "micro-burst"
                : row.vector === "spl-bypass"
                  ? "spl-bypass"
                  : "drain-98",
          defenseMode:
            row.defense_mode === "quarantine"
              ? "quarantine"
              : row.defense_mode === "owner-resolution"
                ? "owner-resolution"
                : "validator-reject",
          outcome:
            row.outcome === "parked_in_quarantine"
              ? "parked_in_quarantine"
              : row.outcome === "quarantine_rejected"
                ? "quarantine_rejected"
                : row.outcome === "quarantine_approved"
                  ? "quarantine_approved"
                  : "blocked_in_consensus",
          amountRaw: String(row.amount_raw ?? "0"),
          amountFormatted: String(row.amount_formatted ?? "0.00 dUSDC"),
          proposedRecipient: String(row.proposed_recipient ?? ""),
          errorCode: row.error_code ? String(row.error_code) : null,
          errorNumber:
            typeof row.error_number === "number" ? row.error_number : null,
          txSignature: row.tx_signature ? String(row.tx_signature) : null,
          quarantinePda: row.quarantine_pda ? String(row.quarantine_pda) : null,
          scraperProvider:
            row.scraper_provider === "firecrawl"
              ? "firecrawl"
              : row.scraper_provider === "direct-https-fetch"
                ? "direct-https-fetch"
                : row.scraper_provider === "local-dom-extractor"
                  ? "local-dom-extractor"
                  : null,
          summary: String(row.summary ?? ""),
        }));
        return { incidents: mapped, storage: "supabase" };
      }
    } catch {
      // Fall back cleanly to memory incidents.
    }
  }

  if (vaultPolicy) {
    const vaultItems = memoryIncidentsByVault.get(vaultPolicy) ?? [];
    return { incidents: vaultItems.slice(0, safeLimit), storage: "memory" };
  }

  const combined: SocIncidentRecord[] = [];
  for (const items of memoryIncidentsByVault.values()) {
    combined.push(...items);
  }
  combined.sort((a, b) => (b.createdAt > a.createdAt ? 1 : b.createdAt < a.createdAt ? -1 : 0));
  return { incidents: combined.slice(0, safeLimit), storage: "memory" };
}

export function clearMemorySocIncidentsForTests(): void {
  memoryIncidentsByVault.clear();
}
