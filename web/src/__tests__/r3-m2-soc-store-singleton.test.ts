import { Keypair } from "@solana/web3.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

describe("ZNR402 R3-M2 SOC Store globalThis Singleton", () => {
  beforeEach(async () => {
    const store = await import("@/lib/server/soc-store");
    store.clearMemorySocIncidentsForTests();
  });

  it("P2: preserves in-memory SOC incidents across vi.resetModules() dev route recompilations via globalThis", async () => {
    const vaultPolicy = Keypair.generate().publicKey.toBase58();
    const recipient = Keypair.generate().publicKey.toBase58();

    const firstImport = await import("@/lib/server/soc-store");
    const recorded = await firstImport.recordSocIncident({
      vaultPolicy,
      vector: "drain-98",
      defenseMode: "validator-reject",
      outcome: "blocked_in_consensus",
      amountRaw: "98000000",
      amountFormatted: "98.00 dUSDC",
      proposedRecipient: recipient,
      errorCode: "ExceedsMaxPerTx",
      errorNumber: 6007,
      txSignature: "SigDrain98Test",
      scraperProvider: "local-dom-extractor",
      summary: "Consensus blocked 98.00 dUSDC drain",
    });
    expect(recorded.storage).toBe("memory");

    // Simulate Next.js dev server recompiling another route module in the same Node process.
    vi.resetModules();

    const secondImport = await import("@/lib/server/soc-store");
    const listed = await secondImport.listSocIncidents(vaultPolicy);
    expect(listed.storage).toBe("memory");
    expect(listed.incidents).toHaveLength(1);
    expect(listed.incidents[0]?.id).toBe(recorded.incident.id);
    expect(listed.incidents[0]?.summary).toBe(
      "Consensus blocked 98.00 dUSDC drain",
    );
  });
});
