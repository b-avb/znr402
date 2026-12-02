import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";

const AGENT_SESSION_STORAGE_KEY = "znr402:agent_session_key_v1";
const LEGACY_AGENT_SESSION_STORAGE_KEY = "aegis402:agent_session_key_v1";
const SANDBOX_OWNER_STORAGE_KEY = "znr402:sandbox_owner_key_v1";
const LEGACY_SANDBOX_OWNER_STORAGE_KEY = "aegis402:sandbox_owner_key_v1";

let memoryAgentKeypair: Keypair | null = null;
let memorySandboxOwnerKeypair: Keypair | null = null;

function readKeypairFromSessionStorage(
  storageKey: string,
  legacyKey: string,
): Keypair | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const raw =
      window.sessionStorage.getItem(storageKey) ??
      window.sessionStorage.getItem(legacyKey);
    if (!raw) {
      return null;
    }
    const secretBytes = bs58.decode(raw);
    if (secretBytes.byteLength !== 64) {
      return null;
    }
    return Keypair.fromSecretKey(secretBytes);
  } catch {
    return null;
  }
}

function writeKeypairToSessionStorage(
  storageKey: string,
  keypair: Keypair,
): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.sessionStorage.setItem(storageKey, bs58.encode(keypair.secretKey));
  } catch {
    // Restricted storage context; in-memory fallback remains active.
  }
}

function removeKeypairFromSessionStorage(
  storageKey: string,
  legacyKey: string,
): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.sessionStorage.removeItem(storageKey);
    window.sessionStorage.removeItem(legacyKey);
  } catch {
    // Ignore storage removal errors.
  }
}

/**
 * Returns the tab-isolated ephemeral AI agent session signer (`agent_signer`).
 * Strictly distinct from the human owner wallet key.
 */
export function getOrCreateAgentSessionKeypair(): Keypair {
  if (memoryAgentKeypair) {
    return memoryAgentKeypair;
  }
  const stored = readKeypairFromSessionStorage(
    AGENT_SESSION_STORAGE_KEY,
    LEGACY_AGENT_SESSION_STORAGE_KEY,
  );
  if (stored) {
    memoryAgentKeypair = stored;
    return stored;
  }
  const generated = Keypair.generate();
  memoryAgentKeypair = generated;
  writeKeypairToSessionStorage(AGENT_SESSION_STORAGE_KEY, generated);
  return generated;
}

/**
 * Generates and persists a fresh ephemeral `agent_signer` session keypair,
 * invalidating prior session credentials once synced via `update_policy`.
 */
export function rotateAgentSessionKeypair(): Keypair {
  const prevPk = memoryAgentKeypair?.publicKey;
  let next = Keypair.generate();
  while (prevPk && next.publicKey.equals(prevPk)) {
    next = Keypair.generate();
  }
  memoryAgentKeypair = next;
  writeKeypairToSessionStorage(AGENT_SESSION_STORAGE_KEY, next);
  return next;
}

/**
 * Loads an active Devnet Sandbox Owner signer if the user explicitly enabled it.
 */
export function loadActiveSandboxOwnerKeypair(): Keypair | null {
  if (memorySandboxOwnerKeypair) {
    return memorySandboxOwnerKeypair;
  }
  const stored = readKeypairFromSessionStorage(
    SANDBOX_OWNER_STORAGE_KEY,
    LEGACY_SANDBOX_OWNER_STORAGE_KEY,
  );
  if (stored) {
    memorySandboxOwnerKeypair = stored;
    return stored;
  }
  return null;
}

/**
 * Activates an isolated browser Ed25519 owner keypair for instant zero-extension
 * Devnet evaluation by judges (never shares secret bytes with `agent_signer`).
 */
export function activateSandboxOwnerKeypair(): Keypair {
  const existing = loadActiveSandboxOwnerKeypair();
  if (existing) {
    return existing;
  }
  const agentPk = getOrCreateAgentSessionKeypair().publicKey;
  let candidate = Keypair.generate();
  while (candidate.publicKey.equals(agentPk)) {
    candidate = Keypair.generate();
  }
  memorySandboxOwnerKeypair = candidate;
  writeKeypairToSessionStorage(SANDBOX_OWNER_STORAGE_KEY, candidate);
  return candidate;
}

export function deactivateSandboxOwnerKeypair(): void {
  memorySandboxOwnerKeypair = null;
  removeKeypairFromSessionStorage(
    SANDBOX_OWNER_STORAGE_KEY,
    LEGACY_SANDBOX_OWNER_STORAGE_KEY,
  );
}

const TWIN_EOA_STORAGE_KEY = "znr402:twin_eoa_key_v1";
let memoryTwinEoaKeypair: Keypair | null = null;

/**
 * Returns a dedicated ephemeral on-curve `.env` EOA comparison wallet for the
 * Twin-Agent Live Duel in Red-Team Arena (isolated from both owner and agent_signer).
 */
export function getOrCreateTwinEoaKeypair(): Keypair {
  if (memoryTwinEoaKeypair) {
    return memoryTwinEoaKeypair;
  }
  const stored = readKeypairFromSessionStorage(
    TWIN_EOA_STORAGE_KEY,
    TWIN_EOA_STORAGE_KEY,
  );
  if (stored) {
    memoryTwinEoaKeypair = stored;
    return stored;
  }
  const agentPk = getOrCreateAgentSessionKeypair().publicKey;
  let generated = Keypair.generate();
  while (generated.publicKey.equals(agentPk)) {
    generated = Keypair.generate();
  }
  memoryTwinEoaKeypair = generated;
  writeKeypairToSessionStorage(TWIN_EOA_STORAGE_KEY, generated);
  return generated;
}
