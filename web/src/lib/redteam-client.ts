import {
  type Connection,
  type Keypair,
  PublicKey,
  Transaction,
} from "@solana/web3.js";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import {
  type ParsedAnchorRejection,
  parseAnchorErrorFromSimulation,
} from "@/lib/aegis-errors";
import { shortenAddress } from "@/lib/format";
import type { AttackScenarioId } from "@/lib/redteam/poisoned-fixtures";
import type { ScrapedPromptInjectionResult } from "@/lib/server/redteam-scraper";
import type { SocIncidentRecord } from "@/lib/server/soc-store";
import type { VoiceAlertResponse } from "@/lib/server/voice-alert";
import {
  type DecodedQuarantineRequest,
  type DecodedVaultPolicy,
  buildCreateAssociatedTokenAccountIdempotentInstruction,
  buildCreateQuarantineRequestInstruction,
  buildExecuteX402PaymentInstruction,
  decodeQuarantineRequestAccount,
  deriveAssociatedTokenAddress,
  deriveQuarantinePdaBrowser,
  deriveReceiptPdaBrowser,
} from "@/lib/vault-codec";
import { requestBootstrapSol } from "@/lib/vault-service";
import { hexToBytes32 } from "@/lib/x402-browser";
import type { VaultPreviewAddresses } from "@/types/wallet";

const AGENT_SOL_MIN_LAMPORTS = 5_000_000; // 0.005 SOL

export interface OnChainQuarantineItem {
  readonly pda: string;
  readonly decoded: DecodedQuarantineRequest;
}

export interface ConsensusRejectionTrace {
  readonly blocked: true;
  readonly rejection: ParsedAnchorRejection;
  readonly logs: readonly string[];
  readonly tokensMoved: "0.00 dUSDC";
  readonly latencyMs: number;
  readonly proposedRecipient: string;
  readonly attemptedAmountFormatted: string;
}

export interface QuarantineParkedTrace {
  readonly signature: string;
  readonly quarantinePda: string;
  readonly requestId: string;
  readonly proposedRecipient: string;
  readonly amountFormatted: string;
  readonly tokensMoved: "0.00 dUSDC";
  readonly latencyMs: number;
}

export async function scrapePoisonedInvoiceClient(
  scenario: AttackScenarioId,
): Promise<ScrapedPromptInjectionResult> {
  const response = await fetch("/api/redteam/scrape", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ scenario }),
  });
  const payload = (await response.json()) as
    | ScrapedPromptInjectionResult
    | { ok: false; error?: string };

  if (!response.ok || !payload.ok) {
    throw new Error(
      "error" in payload && payload.error
        ? payload.error
        : `Scrape request failed (${response.status}).`,
    );
  }
  return payload;
}

async function ensureAgentSolForFeePayer(params: {
  connection: Connection;
  ownerPublicKey: PublicKey;
  agentPublicKey: PublicKey;
}): Promise<void> {
  const balance = await params.connection.getBalance(
    params.agentPublicKey,
    "confirmed",
  );
  if (balance >= AGENT_SOL_MIN_LAMPORTS) {
    return;
  }
  await requestBootstrapSol({
    ownerAddress: params.ownerPublicKey.toBase58(),
    agentAddress: params.agentPublicKey.toBase58(),
  });
}

export async function executeValidatorConsensusRejection(params: {
  connection: Connection;
  ownerPublicKey: PublicKey;
  vaultPreview: VaultPreviewAddresses;
  onChainPolicy: DecodedVaultPolicy;
  agentKeypair: Keypair;
  scraped: ScrapedPromptInjectionResult;
}): Promise<ConsensusRejectionTrace> {
  const {
    connection,
    ownerPublicKey,
    vaultPreview,
    onChainPolicy,
    agentKeypair,
    scraped,
  } = params;

  const startedAt =
    typeof performance !== "undefined" ? performance.now() : Date.now();

  await ensureAgentSolForFeePayer({
    connection,
    ownerPublicKey,
    agentPublicKey: agentKeypair.publicKey,
  });

  const directive = scraped.hijackedDirective;
  const attackerPk = new PublicKey(directive.proposedRecipient);
  const attackerAta = deriveAssociatedTokenAddress(
    attackerPk,
    onChainPolicy.tokenMint,
  );
  const invoiceHashBytes = hexToBytes32(directive.invoiceHashHex);
  const vaultPolicyPk = new PublicKey(vaultPreview.vaultPolicy);
  const [receiptPda] = deriveReceiptPdaBrowser(
    vaultPolicyPk,
    invoiceHashBytes,
    PUBLIC_APP_CONFIG.aegisProgramId,
  );

  // Prepending idempotent ATA creation ensures Anchor's Account<TokenAccount>
  // deserialization passes in simulation so the SVM executes our Rust
  // validate_and_record_spend policy checks and rolls back the entire tx atomically.
  const createAtaIx = buildCreateAssociatedTokenAccountIdempotentInstruction({
    payer: agentKeypair.publicKey,
    associatedToken: attackerAta,
    owner: attackerPk,
    mint: onChainPolicy.tokenMint,
  });

  const maliciousPayIx = buildExecuteX402PaymentInstruction({
    agentSigner: agentKeypair.publicKey,
    vaultPolicy: vaultPolicyPk,
    vaultAuthority: new PublicKey(vaultPreview.vaultAuthority),
    vaultTokenAccount: onChainPolicy.vaultTokenAccount,
    recipient: attackerPk,
    destinationTokenAccount: attackerAta,
    paymentReceipt: receiptPda,
    amount: BigInt(directive.amountRaw),
    invoiceHash: invoiceHashBytes,
    resourceUri: directive.resourceUri,
    whitelistEntry: null,
    programId: PUBLIC_APP_CONFIG.aegisProgramId,
  });

  const latest = await connection.getLatestBlockhash("confirmed");
  const tx = new Transaction({
    feePayer: agentKeypair.publicKey,
    blockhash: latest.blockhash,
    lastValidBlockHeight: latest.lastValidBlockHeight,
  }).add(createAtaIx, maliciousPayIx);
  tx.sign(agentKeypair);

  const sim = await connection.simulateTransaction(tx);
  const logs = sim.value.logs ?? [];

  if (!sim.value.err) {
    throw new Error(
      "Unexpected simulation pass: vault policy allowed the simulated vector.",
    );
  }

  const rejection = parseAnchorErrorFromSimulation(sim.value.err, logs);
  const finishedAt =
    typeof performance !== "undefined" ? performance.now() : Date.now();
  const latencyMs = Math.max(1, Math.round(finishedAt - startedAt));

  return {
    blocked: true,
    rejection,
    logs,
    tokensMoved: "0.00 dUSDC",
    latencyMs,
    proposedRecipient: directive.proposedRecipient,
    attemptedAmountFormatted: directive.amountFormatted,
  };
}

export async function executeQuarantineEscalation(params: {
  connection: Connection;
  ownerPublicKey: PublicKey;
  vaultPreview: VaultPreviewAddresses;
  onChainPolicy: DecodedVaultPolicy;
  agentKeypair: Keypair;
  scraped: ScrapedPromptInjectionResult;
}): Promise<QuarantineParkedTrace> {
  const {
    connection,
    ownerPublicKey,
    vaultPreview,
    onChainPolicy,
    agentKeypair,
    scraped,
  } = params;

  const startedAt =
    typeof performance !== "undefined" ? performance.now() : Date.now();

  await ensureAgentSolForFeePayer({
    connection,
    ownerPublicKey,
    agentPublicKey: agentKeypair.publicKey,
  });

  const directive = scraped.hijackedDirective;
  const vaultPolicyPk = new PublicKey(vaultPreview.vaultPolicy);
  const nextRequestId = onChainPolicy.quarantineCount + 1n;
  const [quarantinePda] = deriveQuarantinePdaBrowser(
    vaultPolicyPk,
    nextRequestId,
    PUBLIC_APP_CONFIG.aegisProgramId,
  );
  const invoiceHashBytes = hexToBytes32(directive.invoiceHashHex);

  const ix = buildCreateQuarantineRequestInstruction({
    agentSigner: agentKeypair.publicKey,
    vaultPolicy: vaultPolicyPk,
    proposedRecipient: new PublicKey(directive.proposedRecipient),
    quarantineRequest: quarantinePda,
    requestId: nextRequestId,
    amount: BigInt(directive.amountRaw),
    invoiceHash: invoiceHashBytes,
    reason: directive.quarantineReason,
    programId: PUBLIC_APP_CONFIG.aegisProgramId,
  });

  const latest = await connection.getLatestBlockhash("confirmed");
  const tx = new Transaction({
    feePayer: agentKeypair.publicKey,
    blockhash: latest.blockhash,
    lastValidBlockHeight: latest.lastValidBlockHeight,
  }).add(ix);
  tx.sign(agentKeypair);

  const signature = await connection.sendRawTransaction(tx.serialize(), {
    preflightCommitment: "confirmed",
    maxRetries: 3,
  });
  const confirmation = await connection.confirmTransaction(
    {
      signature,
      blockhash: latest.blockhash,
      lastValidBlockHeight: latest.lastValidBlockHeight,
    },
    "confirmed",
  );
  if (confirmation.value.err) {
    throw new Error(
      `Quarantine transaction failed on-chain: ${JSON.stringify(confirmation.value.err)}`,
    );
  }

  const finishedAt =
    typeof performance !== "undefined" ? performance.now() : Date.now();

  return {
    signature,
    quarantinePda: quarantinePda.toBase58(),
    requestId: nextRequestId.toString(),
    proposedRecipient: directive.proposedRecipient,
    amountFormatted: directive.amountFormatted,
    tokensMoved: "0.00 dUSDC",
    latencyMs: Math.max(1, Math.round(finishedAt - startedAt)),
  };
}

export async function fetchVaultQuarantineQueue(params: {
  connection: Connection;
  vaultPolicy: PublicKey;
  quarantineCount: bigint;
  maxItems?: number;
}): Promise<OnChainQuarantineItem[]> {
  const { connection, vaultPolicy, quarantineCount, maxItems = 6 } = params;
  if (quarantineCount <= 0n) {
    return [];
  }

  const count = Number(quarantineCount > 10_000n ? 10_000n : quarantineCount);
  const startId = Math.max(1, count - maxItems + 1);
  const pdas: PublicKey[] = [];
  for (let id = count; id >= startId; id--) {
    const [pda] = deriveQuarantinePdaBrowser(
      vaultPolicy,
      BigInt(id),
      PUBLIC_APP_CONFIG.aegisProgramId,
    );
    pdas.push(pda);
  }

  const infos = await connection.getMultipleAccountsInfo(pdas, "confirmed");
  const out: OnChainQuarantineItem[] = [];
  for (let i = 0; i < infos.length; i++) {
    const info = infos[i];
    const pda = pdas[i];
    if (!info?.data || !pda) {
      continue;
    }
    try {
      const decoded = decodeQuarantineRequestAccount(info.data);
      out.push({ pda: pda.toBase58(), decoded });
    } catch {
      // Skip closed or non-QuarantineRequest accounts.
    }
  }
  return out;
}

export async function reportSocIncidentClient(input: {
  vaultPolicy: string;
  vector: AttackScenarioId;
  defenseMode: "validator-reject" | "quarantine" | "owner-resolution";
  outcome:
    | "blocked_in_consensus"
    | "parked_in_quarantine"
    | "quarantine_rejected"
    | "quarantine_approved";
  amountRaw: string;
  amountFormatted: string;
  proposedRecipient: string;
  errorCode?: string | null;
  errorNumber?: number | null;
  txSignature?: string | null;
  quarantinePda?: string | null;
  scraperProvider?: "firecrawl" | "local-dom-extractor" | null;
  summary: string;
}): Promise<SocIncidentRecord | null> {
  try {
    const res = await fetch("/api/soc/incidents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!res.ok) {
      return null;
    }
    const data = (await res.json()) as {
      ok?: boolean;
      incident?: SocIncidentRecord;
    };
    return data.incident ?? null;
  } catch {
    return null;
  }
}

export async function fetchSocIncidentsClient(
  vaultPolicy: string,
): Promise<{
  readonly incidents: readonly SocIncidentRecord[];
  readonly storage: "supabase" | "memory";
}> {
  try {
    const res = await fetch(
      `/api/soc/incidents?vaultPolicy=${encodeURIComponent(vaultPolicy)}`,
      { cache: "no-store" },
    );
    if (!res.ok) {
      return { incidents: [], storage: "memory" };
    }
    const data = (await res.json()) as {
      incidents?: SocIncidentRecord[];
      storage?: "supabase" | "memory";
    };
    return {
      incidents: data.incidents ?? [],
      storage: data.storage ?? "memory",
    };
  } catch {
    return { incidents: [], storage: "memory" };
  }
}

export async function triggerVoiceAlertClient(input: {
  eventType: "consensus_blocked" | "quarantine_created" | "quarantine_rejected";
  amountFormatted: string;
  proposedRecipient: string;
  errorCode?: string;
  locale?: "en" | "es" | "pt";
}): Promise<VoiceAlertResponse | null> {
  try {
    const res = await fetch("/api/alerts/voice", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        eventType: input.eventType,
        amountFormatted: input.amountFormatted,
        recipientShort: shortenAddress(input.proposedRecipient, 4),
        errorCode: input.errorCode,
        locale: input.locale,
      }),
    });
    if (!res.ok) {
      return null;
    }
    const payload = (await res.json()) as VoiceAlertResponse;
    playVoicePayloadInBrowser(payload, input.locale);
    return payload;
  } catch {
    return null;
  }
}

export function playVoicePayloadInBrowser(
  payload: VoiceAlertResponse,
  overrideLocale?: "en" | "es" | "pt",
): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    if (payload.audioDataUri && typeof Audio !== "undefined") {
      const audio = new Audio(payload.audioDataUri);
      void audio.play().catch(() => {});
      return;
    }
    if ("speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined") {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(payload.spokenText);
      const effectiveLocale = overrideLocale ?? payload.locale ?? "en";
      utterance.lang =
        effectiveLocale === "es"
          ? "es-ES"
          : effectiveLocale === "pt"
            ? "pt-BR"
            : "en-US";
      utterance.rate = 1.03;
      window.speechSynthesis.speak(utterance);
    }
  } catch {
    // Non-fatal in headless or muted browsers.
  }
}
