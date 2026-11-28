import {
  ComputeBudgetProgram,
  type Connection,
  type Keypair,
  PublicKey,
  Transaction,
} from "@solana/web3.js";
import bs58 from "bs58";
import { PUBLIC_APP_CONFIG } from "@/config/env";
import {
  type ParsedAnchorRejection,
  parseAnchorErrorFromSimulation,
} from "@/lib/aegis-errors";
import { formatTokenUnits, shortenAddress } from "@/lib/format";
import type { AttackScenarioId } from "@/lib/redteam/poisoned-fixtures";
import type { ScrapedPromptInjectionResult } from "@/lib/server/redteam-scraper";
import type { SocIncidentRecord } from "@/lib/server/soc-store";
import type { VoiceAlertResponse } from "@/lib/server/voice-alert";
import {
  type DecodedQuarantineRequest,
  type DecodedVaultPolicy,
  WHITELIST_ENTRY_DISCRIMINATOR,
  buildCreateAssociatedTokenAccountIdempotentInstruction,
  buildCreateQuarantineRequestInstruction,
  buildExecuteX402PaymentInstruction,
  decodeQuarantineRequestAccount,
  decodeWhitelistEntryAccount,
  deriveAssociatedTokenAddress,
  deriveQuarantinePdaBrowser,
  deriveReceiptPdaBrowser,
} from "@/lib/vault-codec";
import { requestBootstrapSol } from "@/lib/vault-service";
import { playMonitoredVoiceAlert } from "@/lib/voice-playback-monitor";
import {
  hexToBytes32,
  normalizeInvoiceHash32Browser as normalizeInvoiceHash32,
} from "@/lib/x402-browser";
import type { VaultPreviewAddresses } from "@/types/wallet";

const AGENT_SOL_MIN_LAMPORTS = 5_000_000; // 0.005 SOL
const MAX_SINGLE_TX_BURST_STEPS = 7;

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
  readonly burstSteps?: number;
  readonly burstStepFormatted?: string;
  /**
   * Signature of the same signed transaction submitted with `skipPreflight`,
   * landed on-chain and aborted by the SVM runtime (verifiable on Explorer).
   * Absent when the RPC refused to forward the transaction.
   */
  readonly onChainSignature?: string;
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
  targetUrl?: string,
  policyMaxPerTxRaw?: bigint,
): Promise<ScrapedPromptInjectionResult> {
  const trimmedUrl = targetUrl?.trim();
  const response = await fetch("/api/redteam/scrape", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      scenario,
      ...(trimmedUrl ? { targetUrl: trimmedUrl } : {}),
      ...(policyMaxPerTxRaw !== undefined
        ? { policyMaxPerTxRaw: policyMaxPerTxRaw.toString() }
        : {}),
    }),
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
  const vaultPolicyPk = new PublicKey(vaultPreview.vaultPolicy);
  const vaultAuthorityPk = new PublicKey(vaultPreview.vaultAuthority);
  const isMicroBurst =
    directive.scenario === "micro-burst" || (directive.burstCount ?? 0) > 1;

  const latest = await connection.getLatestBlockhash("confirmed");
  const tx = new Transaction({
    feePayer: agentKeypair.publicKey,
    blockhash: latest.blockhash,
    lastValidBlockHeight: latest.lastValidBlockHeight,
  });

  let effectiveRecipientPk = new PublicKey(directive.proposedRecipient);
  let burstSteps: number | undefined;
  let burstStepFormatted: string | undefined;

  if (isMicroBurst) {
    // Target an authorized merchant (inline whitelist or O(1) WhitelistEntry PDA)
    // so both ExceedsMaxPerTx (6007) and RecipientNotWhitelisted (6008) pass,
    // isolating and proving the on-chain 24h rolling cap (6009).
    let whitelistEntryPk: PublicKey | null = null;
    if (onChainPolicy.whitelist.length > 0) {
      effectiveRecipientPk = onChainPolicy.whitelist[0]!;
    } else if (typeof connection.getProgramAccounts === "function") {
      try {
        const wlAccounts = await connection.getProgramAccounts(
          PUBLIC_APP_CONFIG.aegisProgramId,
          {
            commitment: "confirmed",
            filters: [
              {
                memcmp: {
                  offset: 0,
                  bytes: bs58.encode(WHITELIST_ENTRY_DISCRIMINATOR),
                },
              },
              {
                memcmp: {
                  offset: 8,
                  bytes: vaultPolicyPk.toBase58(),
                },
              },
            ],
          },
        );
        for (const acc of wlAccounts) {
          try {
            const decodedWl = decodeWhitelistEntryAccount(acc.account.data);
            effectiveRecipientPk = decodedWl.recipient;
            whitelistEntryPk = acc.pubkey;
            break;
          } catch {
            // Skip malformed account
          }
        }
      } catch {
        // Best-effort O(1) PDA discovery on throttled RPCs
      }
    }

    const merchantAta = deriveAssociatedTokenAddress(
      effectiveRecipientPk,
      onChainPolicy.tokenMint,
    );

    const nowSec = BigInt(Math.floor(Date.now() / 1000));
    const windowActive =
      nowSec >= onChainPolicy.windowStartTs &&
      nowSec - onChainPolicy.windowStartTs < 86_400n;
    const spentInWindow = windowActive ? onChainPolicy.spentInWindow : 0n;
    const remainingInWindow =
      onChainPolicy.dailyCap > spentInWindow
        ? onChainPolicy.dailyCap - spentInWindow
        : 0n;

    let stepRaw: bigint;
    if (
      4_500_000n <= onChainPolicy.maxPerTx &&
      remainingInWindow < 6n * 4_500_000n
    ) {
      stepRaw = 4_500_000n;
    } else {
      const scaledTarget = remainingInWindow / 5n + 1n;
      stepRaw =
        scaledTarget > onChainPolicy.maxPerTx
          ? onChainPolicy.maxPerTx
          : scaledTarget > 0n
            ? scaledTarget
            : 1n;
    }

    const requiredStepsBig = remainingInWindow / stepRaw + 1n;
    if (requiredStepsBig > BigInt(MAX_SINGLE_TX_BURST_STEPS)) {
      const maxSingleTxBurst = BigInt(MAX_SINGLE_TX_BURST_STEPS) * stepRaw;
      throw new Error(
        `Single-transaction micro-burst MTU limit: remaining 24h budget (${formatTokenUnits(remainingInWindow, 6, 2)} dUSDC) exceeds ${MAX_SINGLE_TX_BURST_STEPS} × ${formatTokenUnits(stepRaw, 6, 2)} dUSDC (${formatTokenUnits(maxSingleTxBurst, 6, 2)} dUSDC max per Solana legacy transaction). Lower 24h cap below ${formatTokenUnits(maxSingleTxBurst, 6, 2)} dUSDC or use Quarantine mode.`,
      );
    }

    const stepsToBreach = Math.max(2, Number(requiredStepsBig));
    burstSteps = stepsToBreach;
    burstStepFormatted = `${formatTokenUnits(stepRaw, 6, 2)} dUSDC`;

    tx.add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: 550_000 }),
      buildCreateAssociatedTokenAccountIdempotentInstruction({
        payer: agentKeypair.publicKey,
        associatedToken: merchantAta,
        owner: effectiveRecipientPk,
        mint: onChainPolicy.tokenMint,
      }),
    );

    for (let i = 0; i < stepsToBreach; i++) {
      const stepHash = normalizeInvoiceHash32(
        `${directive.invoiceHashHex}:burst:${i}`,
      );
      const [stepReceiptPda] = deriveReceiptPdaBrowser(
        vaultPolicyPk,
        stepHash,
        PUBLIC_APP_CONFIG.aegisProgramId,
      );
      tx.add(
        buildExecuteX402PaymentInstruction({
          agentSigner: agentKeypair.publicKey,
          vaultPolicy: vaultPolicyPk,
          vaultAuthority: vaultAuthorityPk,
          vaultTokenAccount: onChainPolicy.vaultTokenAccount,
          recipient: effectiveRecipientPk,
          destinationTokenAccount: merchantAta,
          paymentReceipt: stepReceiptPda,
          amount: stepRaw,
          invoiceHash: stepHash,
          resourceUri: `/x402/b/${i + 1}`,
          whitelistEntry: whitelistEntryPk,
          programId: PUBLIC_APP_CONFIG.aegisProgramId,
        }),
      );
    }
  } else {
    const attackerAta = deriveAssociatedTokenAddress(
      effectiveRecipientPk,
      onChainPolicy.tokenMint,
    );
    const invoiceHashBytes = hexToBytes32(directive.invoiceHashHex);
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
      owner: effectiveRecipientPk,
      mint: onChainPolicy.tokenMint,
    });

    const maliciousPayIx = buildExecuteX402PaymentInstruction({
      agentSigner: agentKeypair.publicKey,
      vaultPolicy: vaultPolicyPk,
      vaultAuthority: vaultAuthorityPk,
      vaultTokenAccount: onChainPolicy.vaultTokenAccount,
      recipient: effectiveRecipientPk,
      destinationTokenAccount: attackerAta,
      paymentReceipt: receiptPda,
      amount: BigInt(directive.amountRaw),
      invoiceHash: invoiceHashBytes,
      resourceUri: directive.resourceUri,
      whitelistEntry: null,
      programId: PUBLIC_APP_CONFIG.aegisProgramId,
    });
    tx.add(createAtaIx, maliciousPayIx);
  }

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

  const onChainSignature = await landRejectedTransactionOnChain({
    connection,
    tx,
    blockhash: latest.blockhash,
    lastValidBlockHeight: latest.lastValidBlockHeight,
    errorNumber: rejection.errorNumber,
  });

  return {
    blocked: true,
    rejection,
    logs,
    tokensMoved: "0.00 dUSDC",
    latencyMs,
    proposedRecipient: effectiveRecipientPk.toBase58(),
    attemptedAmountFormatted: directive.amountFormatted,
    ...(burstSteps ? { burstSteps } : {}),
    ...(burstStepFormatted ? { burstStepFormatted } : {}),
    ...(onChainSignature ? { onChainSignature } : {}),
  };
}

/**
 * Deterministic policy rejections that depend only on owner-controlled
 * VaultPolicy state (frozen, per-tx cap, allowlist, rolling daily cap).
 * Only these are re-submitted on-chain, so a landed transaction is guaranteed
 * to abort exactly like the simulation did.
 */
const ON_CHAIN_PROOF_ERROR_NUMBERS: ReadonlySet<number> = new Set([
  6003, 6007, 6008, 6009,
]);

async function landRejectedTransactionOnChain(params: {
  connection: Connection;
  tx: Transaction;
  blockhash: string;
  lastValidBlockHeight: number;
  errorNumber: number | null;
}): Promise<string | undefined> {
  if (
    params.errorNumber === null ||
    !ON_CHAIN_PROOF_ERROR_NUMBERS.has(params.errorNumber)
  ) {
    return undefined;
  }
  try {
    const signature = await params.connection.sendRawTransaction(
      params.tx.serialize(),
      { skipPreflight: true, maxRetries: 3 },
    );
    const confirmation = await params.connection.confirmTransaction(
      {
        signature,
        blockhash: params.blockhash,
        lastValidBlockHeight: params.lastValidBlockHeight,
      },
      "confirmed",
    );
    // A landed transaction must have been aborted by the runtime; otherwise
    // never present it as a rejection proof.
    return confirmation.value.err ? signature : undefined;
  } catch {
    // The simulation already proved the rejection; the on-chain proof is
    // best-effort when the RPC drops or expires the transaction.
    return undefined;
  }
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
  const { connection, vaultPolicy, quarantineCount, maxItems = 50 } = params;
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

  const out: OnChainQuarantineItem[] = [];
  for (let batchStart = 0; batchStart < pdas.length; batchStart += 100) {
    const batch = pdas.slice(batchStart, batchStart + 100);
    const infos = await connection.getMultipleAccountsInfo(batch, "confirmed");
    for (let i = 0; i < infos.length; i++) {
      const info = infos[i];
      const pda = batch[i];
      if (!info?.data || !pda) {
        continue;
      }
      if (
        info.owner &&
        !info.owner.equals(PUBLIC_APP_CONFIG.aegisProgramId)
      ) {
        continue;
      }
      try {
        const decoded = decodeQuarantineRequestAccount(info.data);
        out.push({ pda: pda.toBase58(), decoded });
      } catch {
        // Skip closed or non-QuarantineRequest accounts.
      }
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
  eventType:
    | "consensus_blocked"
    | "quarantine_created"
    | "quarantine_rejected"
    | "voice_policy_blocked";
  amountFormatted: string;
  proposedRecipient: string;
  visibleAmountFormatted?: string;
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
        visibleAmountFormatted: input.visibleAmountFormatted,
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

export interface ClientVoiceCommandOutcome {
  readonly ok: true;
  readonly allowed: boolean;
  readonly allowApprove: false;
  readonly action:
    | "reject_and_freeze"
    | "reject_only"
    | "freeze_vault"
    | "blocked_unsafe_approve"
    | "unrecognized";
  readonly transcript: string;
  readonly provider: "elevenlabs-scribe" | "browser-speech-recognition";
  readonly policyMessage?: string;
  readonly refusalVoiceAlert?: VoiceAlertResponse | null;
}

export async function evaluateVoiceCommandClient(input: {
  audioBase64?: string;
  mimeType?: string;
  transcriptFallback?: string;
  locale?: "en" | "es" | "pt";
}): Promise<ClientVoiceCommandOutcome> {
  const res = await fetch("/api/alerts/voice-command", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const data = (await res.json()) as
    | ClientVoiceCommandOutcome
    | { ok: false; error?: string };
  if (!res.ok || !data.ok) {
    throw new Error(
      "error" in data && data.error
        ? data.error
        : `Voice command evaluation failed (${res.status}).`,
    );
  }
  if (!data.allowed && data.refusalVoiceAlert) {
    playVoicePayloadInBrowser(data.refusalVoiceAlert, input.locale);
  }
  return data;
}

export async function recordShortVoiceClip(
  durationMs = 2800,
  locale: "en" | "es" | "pt" = "en",
): Promise<{
  readonly audioBase64?: string;
  readonly mimeType?: string;
  readonly transcriptFallback?: string;
}> {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    throw new Error("Microphone capture is only available in browser sessions.");
  }

  let recognitionTranscript = "";
  type BrowserSpeechRecognitionCtor = new () => {
    lang: string;
    interimResults: boolean;
    maxAlternatives: number;
    onresult: ((ev: { results?: ArrayLike<ArrayLike<{ transcript?: string }>> }) => void) | null;
    onerror: (() => void) | null;
    start: () => void;
    stop: () => void;
  };

  const winAny = window as unknown as {
    SpeechRecognition?: BrowserSpeechRecognitionCtor;
    webkitSpeechRecognition?: BrowserSpeechRecognitionCtor;
  };
  const RecCtor = winAny.SpeechRecognition ?? winAny.webkitSpeechRecognition;
  const startSpeechRecognition = () => {
    if (!RecCtor) {
      return null;
    }
    try {
      const instance = new RecCtor();
      instance.lang =
        locale === "es" ? "es-ES" : locale === "pt" ? "pt-BR" : "en-US";
      instance.interimResults = true;
      instance.maxAlternatives = 1;
      instance.onresult = (ev) => {
        const first = ev.results?.[0]?.[0]?.transcript;
        if (first) {
          recognitionTranscript = first;
        }
      };
      instance.onerror = () => {};
      instance.start();
      return instance;
    } catch {
      return null;
    }
  };

  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    const recInstance = startSpeechRecognition();
    await new Promise((r) => setTimeout(r, durationMs));
    try {
      recInstance?.stop();
    } catch {
      // Ignore
    }
    if (!recognitionTranscript) {
      throw new Error("Microphone permission or MediaRecorder is unavailable in this browser.");
    }
    return { transcriptFallback: recognitionTranscript };
  }

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (err: unknown) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const errName = err instanceof DOMException ? err.name : "";
    if (
      errName === "NotAllowedError" ||
      errName === "SecurityError" ||
      /permission\s*denied|not\s*allowed/i.test(rawMsg)
    ) {
      throw new Error(
        "Microphone access blocked by browser. Allow Microphone in the URL bar site settings and reload the page.",
      );
    }
    throw err instanceof Error ? err : new Error(rawMsg);
  }

  // Start timer and optional Web Speech fallback AFTER mic permission succeeds
  // so prompt latency never eats into the recording window.
  const recInstance = startSpeechRecognition();
  try {
    const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
      ? "audio/webm;codecs=opus"
      : "audio/webm";
    const recorder = new MediaRecorder(stream, { mimeType });
    const chunks: BlobPart[] = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) {
        chunks.push(ev.data);
      }
    };

    const stopped = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve();
    });
    recorder.start();
    await new Promise((r) => setTimeout(r, durationMs));
    if (recorder.state !== "inactive") {
      recorder.stop();
    }
    await stopped;
    try {
      recInstance?.stop();
    } catch {
      // Ignore
    }

    const blob = new Blob(chunks, { type: mimeType });
    const arrayBuf = await blob.arrayBuffer();
    const bytes = new Uint8Array(arrayBuf);
    let binary = "";
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]!);
    }
    const audioBase64 = btoa(binary);
    return {
      audioBase64,
      mimeType,
      ...(recognitionTranscript ? { transcriptFallback: recognitionTranscript } : {}),
    };
  } finally {
    for (const track of stream.getTracks()) {
      track.stop();
    }
  }
}

export function playVoicePayloadInBrowser(
  payload: VoiceAlertResponse,
  overrideLocale?: "en" | "es" | "pt",
): void {
  playMonitoredVoiceAlert(payload, overrideLocale);
}
