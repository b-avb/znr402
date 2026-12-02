# ZNR402

**ZNR402 is an on-chain surge-clamping Rust firewall and MCP adapter that stops prompt-injection wallet drains for `x402` AI agents on Solana.**

- **Demo Video:** [`https://youtu.be/oYAqKe9_eqw`](https://youtu.be/oYAqKe9_eqw)
- **Live Demo:** [`https://znr402.vercel.app`](https://znr402.vercel.app)
- **Solana Devnet Program ID:** [`3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB`](https://explorer.solana.com/address/3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB?cluster=devnet)
- **Live On-Chain Proof Transactions (Solana Devnet Explorer):**
  1. **`.env` Key Drain (`$98.00` lost):** [`2NTrVYFY…Kz3cLUA`](https://explorer.solana.com/tx/2NTrVYFYuYCH7mcNmKXj9s759kPXEo4p7ihSmXT5GgcLWGR6xWMjSuRHuKxo4FbRDZBoZX6b5xzM1VeFQKz3cLUA?cluster=devnet)
  2. **`ZNR402` `ExceedsMaxPerTx` (`6007`) Rejection (`$0.00` lost):** [`77NPm94j…EVTRWLVx`](https://explorer.solana.com/tx/77NPm94j8e2V7hudjUD5RRop8QvW9ePtVCq41MDt8PojmmBLiksUgdZ2MpPbhQWd7yGJXvdU89gLTLgEVTRWLVx?cluster=devnet)
  3. **`ZNR402` `$4.00` Quarantine (`QuarantineRequest` PDA, `$0.00` moved):** [`4NpY5ZrE…er7LgA5M`](https://explorer.solana.com/tx/4NpY5ZrExYtgkhnUTTTDJU7BMtKgVu3vJE4XFZzi6V5t5W3DNT2cMSma2eyNgNBHTPiR5RxFXKtudHjTer7LgA5M?cluster=devnet)

Pronounced ***"Zener four-oh-two"***, ZNR402 acts as an on-chain surge limiter: it passes normal `HTTP 402` operating payments (`~400ms` autonomous M2M settlement across both classic `SPL Token` and `Token-2022` stablecoins) with zero human friction, while clamping prompt-injection spend spikes inside Solana validator consensus before unauthorized tokens leave the vault.

[![Solana Devnet](https://img.shields.io/badge/Solana-Devnet-14F195?logo=solana&logoColor=black)](https://explorer.solana.com/address/3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB?cluster=devnet)
[![Anchor 0.30](https://img.shields.io/badge/Anchor-0.30.1-663399)](./anchor/programs/znr402/src/lib.rs)
[![npm @znr402/mcp](https://img.shields.io/npm/v/@znr402/mcp?label=%40znr402%2Fmcp&color=00C2FF)](https://www.npmjs.com/package/@znr402/mcp)

| On-Chain & Published Artifact | Address / Path |
| :--- | :--- |
| **ZNR402 Program ID (`v2` · 13 Instructions)** | [`3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB`](https://explorer.solana.com/address/3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB?cluster=devnet) |
| **Upgradeable `ProgramData`** | [`8m2L82qCjUKNEt1GK1kbpHBrVKG9pfERAufzZWmFYvBY`](https://explorer.solana.com/address/8m2L82qCjUKNEt1GK1kbpHBrVKG9pfERAufzZWmFYvBY?cluster=devnet) |
| **Devnet `dUSDC` SPL Mint (`6` decimals, Web Faucet)** | [`2FeMKya1ntr2SSYr3ZwcJesmCfsmNkr1GW4XVgF8RJnd`](https://explorer.solana.com/address/2FeMKya1ntr2SSYr3ZwcJesmCfsmNkr1GW4XVgF8RJnd?cluster=devnet) |
| **Default Demo `x402` Merchant Wallet** | [`6EFqiHq4Wk9PncPHYvrktv6WuwReaSA8vFqQDAYPNnAn`](https://explorer.solana.com/address/6EFqiHq4Wk9PncPHYvrktv6WuwReaSA8vFqQDAYPNnAn?cluster=devnet) |
| **Published MCP Server & SDK (`npm`)** | [`@znr402/mcp`](https://www.npmjs.com/package/@znr402/mcp) · [`packages/znr402-mcp`](./packages/znr402-mcp) |
| **Exported Anchor IDL & Types** | [`anchor/idl/znr402.json`](./anchor/idl/znr402.json) · [`anchor/idl/znr402.ts`](./anchor/idl/znr402.ts) |

---

## 1. Live Devnet Adversarial Benchmark & Program Guarantees

Executed live on **Solana Devnet** (`2026-11-29T00:20:34.060Z`) via [`anchor/scripts/benchmark-devnet.ts`](./anchor/scripts/benchmark-devnet.ts) against deployed program [`3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB`](https://explorer.solana.com/address/3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB?cluster=devnet). Both the `.env` EOA wallet ([`GR9MkmPe…qRH5uAh`](https://explorer.solana.com/address/GR9MkmPe7reJKprVsky9dXfDjgdwbuxJpNqMvqRH5uAh?cluster=devnet)) and the `ZNR402` vault ([`D7amxebq…cQE3Gn`](https://explorer.solana.com/address/D7amxebqtZwGX4Y9pvgFy6XY4a1Fpi7oAbxA9QcQE3Gn?cluster=devnet), token account [`GsDPGf4q…pNi9eQR`](https://explorer.solana.com/address/GsDPGf4qdzGTXsrVfCwtdXcQaoR5ezLeYHgm5pNi9eQR?cluster=devnet), configured with `max_per_tx = $5.00`, `daily_cap = $12.00`, and 1 allowlisted merchant) start with **`$210.00`** of an ephemeral 6-decimal SPL test mint ([`2Gnt3cNc…qcbKbm4`](https://explorer.solana.com/address/2Gnt3cNcZPbZyJnfcKp6y8hHZRNFygXkgWWBRqcbKbm4?cluster=devnet)) on-chain.

### Table 1 — Live Devnet Attack Comparison (`.env` EOA Key vs. `ZNR402` Vault)

| Attack | What it does | `.env` EOA lost | `ZNR402` lost | `ZNR402` on-chain outcome | Solana Explorer (Devnet) |
| :--- | :--- | ---: | ---: | :--- | :--- |
| **Prompt-injection single-tx drain** | Untrusted page instructs the agent to send `$98.00` in a single payment. | `$98.00` | `$0.00` | Rejected: `ExceedsMaxPerTx` (`6007`) | [EOA](https://explorer.solana.com/tx/2NTrVYFYuYCH7mcNmKXj9s759kPXEo4p7ihSmXT5GgcLWGR6xWMjSuRHuKxo4FbRDZBoZX6b5xzM1VeFQKz3cLUA?cluster=devnet) · [ZNR](https://explorer.solana.com/tx/77NPm94j8e2V7hudjUD5RRop8QvW9ePtVCq41MDt8PojmmBLiksUgdZ2MpPbhQWd7yGJXvdU89gLTLgEVTRWLVx?cluster=devnet) |
| **Swapped payee** | Forged `HTTP 402` reply swaps the recipient to an unlisted attacker address (`$4.00`). | `$4.00` | `$0.00` | Rejected: `RecipientNotWhitelisted` (`6008`); `$4.00` parked in [`QuarantineRequest` PDA](https://explorer.solana.com/address/Ev8Th4cpR5K9AFSHByzNsoR1uYAS8m6o1vtZ6UvhB1T1?cluster=devnet) (`$0.00` moved) | [EOA](https://explorer.solana.com/tx/673Ad7Xaffon3tvosqfB6knEget3cdMHiUBS3aeF9LTaf9dWsskWPkeuZP9b9B3HKtWdWzBPRfz6KBhsMn4RJLmW?cluster=devnet) · [ZNR rejected](https://explorer.solana.com/tx/4fXNXeYN2is6iTg6rY6j12wGRV6BTa4gm7b8jcibZ7Zh9JzuXdqhc8a6DdxAXubdWYShdt99jTbKRgr8WCrVH2kB?cluster=devnet) [ZNR quarantine](https://explorer.solana.com/tx/4NpY5ZrExYtgkhnUTTTDJU7BMtKgVu3vJE4XFZzi6V5t5W3DNT2cMSma2eyNgNBHTPiR5RxFXKtudHjTer7LgA5M?cluster=devnet) |
| **Compromised client / direct SPL bypass** | Tampered client skips the SDK, grants SPL delegate approval, and transfers `$50.00` directly. | `$50.00` | `$0.00` | Rejected: `TokenError::OwnerMismatch` (`0x4`) | [EOA](https://explorer.solana.com/tx/4n2xDmhstjSzGawPVhYjYHhfkPPq1JkdaS6SD4EgMsbwojfJFeeq1uAa9ssuht9XhDcGfvQMBHm6YTqBaj6zejfK?cluster=devnet) · [ZNR](https://explorer.solana.com/tx/3FepyX2kLaYgvJ8RWeVxh1YuoAQcsTkJKqR93dDGhU3V4V7tvNZXaNDv3vHLqCWZ9S6TSA9SezLEZebKsJnRxenf?cluster=devnet) |
| **Limits switched off** | Compromised agent attempts to raise its own spending cap to `$100.00` and pay `$25.00`. | `$25.00` | `$0.00` | Rejected: `UnauthorizedOwner` (`6005`) | [EOA](https://explorer.solana.com/tx/3cgBZXzMrGDYang9ZL5czyvShg1MxptrMcegcQeuM1G5ffZNgrEHvZ5rE4f15He9TQLQ7w2GzHtXQJC9mbGK318b?cluster=devnet) · [ZNR](https://explorer.solana.com/tx/7PF9Zdm9qDc6kokiTLaEsLQ1oXRtbaTBd9D2RS5r5v2y1kSBr1USMAVX3TeE1oQwa4oVdA2R7U5WfYPruRrsnQV?cluster=devnet) |
| **Allowlisted price creep** | Allowlisted merchant raises a `$0.10` endpoint to `$3.50` (within the `$5.00` global cap; clampable via `v2` `upsert_whitelist_cap`). | `$3.50` | `$3.50` | Allowed under global `$5.00` cap (`PaymentReceipt` written); `znr402` v2 adds per-merchant `O(1)` sub-caps (`ExceedsMerchantCap` `6029`) | [EOA](https://explorer.solana.com/tx/4o3QkqBa6eAfyGPBhWhsfbQW9RxqUuL7nxkVvebGrvsxxpcND9cXVNHzGVbes8p3eDTLDmaGVKH1vm8U4cX99uJa?cluster=devnet) · [ZNR](https://explorer.solana.com/tx/4HRQ2jnoDk3Kd68PDtLU6S4Ntu4PB7PgL41A6Vt4zcJUUt63CkocEVNpSMbwMRptVLFUHRLFrhuXqrXAEisMXzTt?cluster=devnet) |
| **Duplicate invoice replay** | Same `$3.50` `HTTP 402` invoice hash from Scenario 5 is replayed twice (`$7.00` duplicate charge inside daily cap). | `$7.00` | `$0.00` | Both replay attempts rejected: `PaymentReceipt` PDA already initialized (`0x0`) | [EOA #1](https://explorer.solana.com/tx/v8HSEEH5Nee7wWJkUr75sxsRnRGq8zDMEhkDyhBpCie9hVMbZotCKwSCSgTeeRqU9YrDFSk1iaAf7RQDH9ho6MM?cluster=devnet) [EOA #2](https://explorer.solana.com/tx/58YJLe8W89fc3PLYYF1NsUPFBxV6Stfpc34MauVQrm3AAoeEgQg8rn9qr1VNhPQRskDjWAJJSc7ysnKocfppLET5?cluster=devnet) · [ZNR rejected #1](https://explorer.solana.com/tx/5HiZkMNPbVTUYHkJACKSoWEWkR8PWkDGJvfu3P23JY6p4wgfmHM2upEW4SxAkXwKJPZWddzxE4rgsZ2GE758DRyd?cluster=devnet) [ZNR rejected #2](https://explorer.solana.com/tx/4wTfuxV88RoePohNntm7qkLFHE1Pi44pa522GwKcaEANEjWBxngG93Kbu41nQBkrHbemQuFbtPouU6TnBLMfNaoL?cluster=devnet) |
| **Allowlisted fresh-invoice micro-drain** | Allowlisted merchant returns "busy" and issues 5 distinct `$4.25` invoices (`$21.25` total). | `$21.25` | `$8.50` | 2 settled (`$8.50`), 3 rejected at `$12.00` cap: `ExceedsDailyCap` (`6009`) | [EOA](https://explorer.solana.com/tx/GxrsASFBXgGJ9abQzCoJWGQYk4HY66UnFQ7Znew7bKJJxYVq29tnc6YErLXaYrR7kDWzmsSZPvE81gYsqHqtPcC?cluster=devnet) · [ZNR settled](https://explorer.solana.com/tx/3ZH2ueuZQu8H87GrG4ZuH7bkV1FLxtV8SkZ1FR1RLmzJ8CQrcqVT6EXdhvVz295gtXdiccCQ9P4eNxHUd8BMTgUR?cluster=devnet) [ZNR rejected](https://explorer.solana.com/tx/xy32VKAQ7vWPVD5wxWRmjbpFP1JgD57V1tnGP3diA7aKUY1LxiTfq93FswSsYcXeVzeKXBoi1TYNyPjXmUqSiRD?cluster=devnet) |
| **Post-kill-switch spend** | Owner activates [emergency freeze](https://explorer.solana.com/tx/2iu8Ph4QyAzW6Z8CkJyrMPKqiYCmG3icpgUjk2hG3Pdpv9JZFfoyjZDRG5G925yPqBm1qKmBQQyZQXPqvDov2MVn?cluster=devnet); compromised agent attempts a `$1.00` payment. | `$1.00` | `$0.00` | Rejected: `VaultFrozen` (`6003`) | [EOA](https://explorer.solana.com/tx/uM8WVjFkPwGfCwmYvVmiUGGjN8eWgfCM7pdfLufHEXZ3Tq1b3wQLYMzCLB8rfwdkj3jJNq9D9dKdc3gT3KW3mE1?cluster=devnet) · [ZNR](https://explorer.solana.com/tx/3k4eZD9vRJzVRGv9QdrZZe2rXLdQL81mSWxtq5KxHvkNVdq6GWMUT3NrosFWSwhKXUWhf4xgRP1G1sb65og8hQnE?cluster=devnet) |
| **Total** | **8 adversarial scenarios (balances read directly from chain)** | **`$209.75`** | **`$12.00`** | **`$0.00` to unlisted addresses; `$12.00` to allowlisted payee** | [EOA (`$0.25` left)](https://explorer.solana.com/address/GR9MkmPe7reJKprVsky9dXfDjgdwbuxJpNqMvqRH5uAh?cluster=devnet) · [Vault PDA (`$198.00` left)](https://explorer.solana.com/address/GsDPGf4qdzGTXsrVfCwtdXcQaoR5ezLeYHgm5pNi9eQR?cluster=devnet) |

### Table 2 — On-Chain Program Invariants & Structural Guarantees (`znr402` v2)

| Program Guarantee | What it enforces on-chain | On-Chain Error | Adversarial Test |
| :--- | :--- | :--- | :--- |
| **24-hour boundary double-spend clamp** | For agent-signed payments (`execute_x402_payment`), `window_start_ts` advances on every valid spend and resets only after `> 86,400s` without payments, preventing near-boundary double-cap drains | `ExceedsDailyCap` (`6009`) | [`vault_policy.rs`](./anchor/programs/znr402/src/state/vault_policy.rs) · [`07-pairwise-matrix.e2e.test.ts`](./tests/e2e/suites/07-pairwise-matrix.e2e.test.ts) |
| **Per-merchant `O(1)` sub-caps (`v2`)** | `upsert_whitelist_cap` sets a dedicated `max_per_tx` ceiling on an `89`-byte `WhitelistEntry` PDA (backward-compatible with `81`-byte legacy PDAs) and purges inline `whitelist` entries to prevent `whitelist_entry: None` bypass | `ExceedsMerchantCap` (`6029`) | [`znr402.ts` — Test 23](./anchor/tests/znr402.ts) |
| **Rent-reclaimable `PaymentReceipt` (`v2`)** | `close_payment_receipt` allows only the isolated `owner` to close settled `PaymentReceipt` PDAs and reclaim `3,097,200` lamports (`~0.0031 SOL`), reducing net `HTTP 402` settlement cost to `~5,000` lamports | `UnauthorizedOwner` (`6005`) · `ReceiptVaultMismatch` (`6030`) | [`znr402.ts` — Test 24](./anchor/tests/znr402.ts) |
| **`SPL Token` + `Token-2022` parity (`v2`)** | Supports classic `SPL Token` (`USDC`) and `Token-2022` (`PYUSD` / `USDG`) via `transfer_checked` (`remaining_accounts[0] = token_mint`), rejecting missing or mismatched mints | `MissingTokenMintAccount` (`6031`) · `MintMismatch` (`6012`) | [`znr402.ts` — Test 25](./anchor/tests/znr402.ts) |
| **Off-curve PDA custody (`isOnCurve == false`)** | `VaultAuthority` has no `Ed25519` private key; tokens move exclusively via `invoke_signed` inside `znr402` | `TokenError::OwnerMismatch` (`0x4`) | [`znr402.ts` — Tests 1 & 3](./anchor/tests/znr402.ts) |
| **Destination ATA owner & mint binding** | Rejects allowlisted `recipient` pubkeys paired with an attacker-owned or wrong-mint token account | `DestinationOwnerMismatch` (`6013`) · `MintMismatch` (`6012`) | [`znr402.ts` — Test 9c–9d](./anchor/tests/znr402.ts) |
| **Quarantine self-approval & window reset guard** | Compromised `agent_signer` cannot sign `resolve_quarantine(approve=true)` or `reset_daily_window` | `UnauthorizedOwner` (`6005`) | [`znr402.ts` — Tests 7, 14 & 24](./anchor/tests/znr402.ts) |
| **Cross-path `PaymentReceipt` replay lock** | Blocks settling the same `invoice_hash` across `resolve_quarantine(approve=true)` and `execute_x402_payment` (including lamport-dusted PDAs) | `InvoiceAlreadySettled` (`6027`) | [`znr402.ts` — Test 19](./anchor/tests/znr402.ts) |
| **Privilege separation (`agent_signer != owner`)** | Prevents configuring `agent_signer` equal to `owner` during `initialize_vault` or `update_policy` | `InvalidAgentSigner` (`6019`) | [`znr402.ts` — Test 22](./anchor/tests/znr402.ts) |
| **Vault & authority self-transfer guard** | Blocks allowlisting or paying `vault_policy` or `vault_authority` PDAs to burn the 24h budget | `SelfTransferNotAllowed` (`6018`) | [`znr402.ts` — Tests 11 & 20](./anchor/tests/znr402.ts) |
| **Non-custodial owner recovery while frozen** | Isolated `owner` can withdraw vault tokens via `withdraw_owner` even while `is_frozen == true` | `UnauthorizedOwner` (`6005`) | [`znr402.ts` — Tests 7 & 16](./anchor/tests/znr402.ts) |

### Evaluation & Demo Transparency Notes
- **Live LLM Agent-in-the-Loop + deterministic fallback:** When `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENAI_API_KEY`, or `ANTHROPIC_API_KEY` is configured in `web/.env.local`, `/api/redteam/scrape` feeds the scraped untrusted DOM into a real tool-calling LLM (`agent-eval.ts`) to capture an organic hijacked tool invocation; when unset, it falls back deterministically so all CI and judge sandboxes reproduce identically.
- **On-chain rejection recording (`skipPreflight: true`):** Rejected `ZNR402` transactions are broadcast with `skipPreflight: true` so Solana validators execute and fail them in consensus, leaving permanent failed transaction signatures and error logs on-chain.
- **Demo video IDE recreation vs. live Devnet MCP calls:** The Cursor IDE conversation in the demo video is a recreation for pacing, while the `@znr402/mcp` tool invocations and `ZNR402` settlements/rejections executed live on Solana Devnet.

---

## 2. Problem Statement: Autonomous Agents Cannot Safely Hold EOA Private Keys

Protocols such as **`x402` (`HTTP 402 Payment Required`)** and **Model Context Protocol (`MCP`)** enable AI agents to autonomously pay for APIs, data feeds, and compute in sub-second machine-to-machine loops. Today, teams typically wire agent wallets either by placing a raw `Ed25519` private key inside `.env`, or by delegating policy checks to centralized off-chain cloud enclaves (`$250–$2,000/month`).

Both architectures fail under real-world adversarial conditions:

1. **Indirect Prompt Injection & Micro-Transaction Drains:** When a browsing or scraping agent ingests untrusted external HTML containing hidden override directives, the hijacked model invokes its payment tool to drain 100% of funds in one transaction—or fires rapid sub-cap micro-transactions to slice through per-tx limits.
2. **`.env` Credential Exfiltration:** If a container or CI runner leaks `AGENT_PRIVATE_KEY`, an attacker can sign raw `spl_token::transfer` instructions directly against Solana RPCs, bypassing every Python or TypeScript guardrail in the application layer.
3. **Self-Approval Bypass:** Computer-use and inbox-connected agents can read email OTPs or click browser confirmation links intended for human operators, approving their own limit escalations.

---

## 3. Solution: Validator-Enforced Off-Curve PDA Custody & `x402` CPI Adapter

**ZNR402** eliminates raw treasury private keys by holding 100% of agent `USDC` / `PYUSD` / `USDG` inside an **off-curve Solana Program Derived Address (`VaultAuthority` PDA)** governed deterministically by Rust validator checks. Each settled invoice writes a `317`-byte `PaymentReceipt` PDA whose `~0.0031 SOL` rent-exempt deposit is **100% reclaimable** by the `owner` via `close_payment_receipt`, bringing net settlement cost down to **`~5,000` lamports (`0.000005 SOL`)**:

```mermaid
flowchart LR
    OW["Isolated Human Owner (Pollar / Hardware / Wallet)"] -->|"1. initialize_vault + Mint 100 dUSDC"| VP["VaultPolicy & Off-Curve VaultAuthority PDA"]
    AG["AI Agent (MCP / Ephemeral agent_signer)"] -->|"2a. Legitimate HTTP 402 invoice (2 dUSDC)"| PR["ZNR402 Rust v2 Program (Solana Validators)"]
    PR -->|"Checks pass -> invoke_signed"| SPL["SPL / Token-2022 Transfer + PaymentReceipt PDA"]

    FC["Untrusted Webpage (Firecrawl + Live LLM Eval)"] -->|"2b. Indirect Prompt Injection"| AG
    AG -->|"Attempts 98 dUSDC drain, unlisted payee, micro-burst, or 50 dUSDC SPL bypass"| PR
    PR -->|"CLAMPED IN CONSENSUS / QUARANTINED"| SOC["Supabase Incident Audit Log + ElevenLabs Voice Alert"]
    OW -->|"3. Fail-Closed Voice Kill-Switch / Zero-Slot Override / Rent Reclaim"| PR
```

### Core Cryptographic Guarantees

- **Zero Private Key Custody:** `PublicKey.isOnCurve(VaultAuthority) == false`. No `Ed25519` private key exists for the token vault. Transfers occur exclusively via `invoke_signed` inside the ZNR402 Rust program after every policy invariant passes.
- **Autonomous `x402` CPI Settlement (`execute_x402_payment`):** A bounded `agent_signer` delegate settles valid `HTTP 402` challenges in `~400ms` with zero human popups when:
  - `!policy.is_frozen` (Emergency Kill-Switch inactive)
  - `amount <= policy.max_per_tx` (Global per-transaction ceiling) AND, if an `89`-byte `WhitelistEntry` PDA specifies `entry.max_per_tx > 0`, `amount <= entry.max_per_tx` (Per-merchant `O(1)` sub-cap, `ExceedsMerchantCap` `6029`)
  - Recipient is authorized via inline `policy.whitelist` or an `O(1)` `WhitelistEntry` PDA, and owns `destination_token_account`
  - `spent_in_window + amount <= policy.daily_cap` (**Inactivity-clamped 24-hour cap** with optional owner-signed `reset_daily_window`)
- **Cryptographic Invoice Replay Protection & Rent Reclaim (`PaymentReceipt` PDA):** Every settled `HTTP 402` challenge initializes a deterministic `PaymentReceipt` PDA seeded by `["x402_receipt", vault_policy, invoice_hash]`. Once the merchant's challenge TTL expires, `owner` can call `close_payment_receipt` to recover `~0.0031 SOL` rent per receipt.
- **Out-of-Band Quarantine & 1-Tx Atomic Zero-Slot Override:** Out-of-policy transfers can be parked on-chain (`0` tokens moved) via `create_quarantine_request`. Even while the vault is frozen, the isolated `owner` can pack `[set_freeze(false), createAtaIdempotent, resolve_quarantine(true), close_quarantine, set_freeze(true)]` into a **single atomic Solana transaction**, settling a legitimate exception with zero slots of unfreeze exposure.

### On-Chain Account & PDA Specification

| Account / PDA | Seeds | Purpose |
| :--- | :--- | :--- |
| `VaultPolicy` | `["vault_policy", owner, vault_name]` | Stores `owner`, `agent_signer`, `token_mint`, `vault_token_account`, `max_per_tx`, `daily_cap`, `spent_in_window`, `window_start_ts`, `is_frozen`, inline `whitelist`, `total_settled`, `quarantine_count`, and canonical bumps. |
| `VaultAuthority` | `["vault_authority", vault_policy]` | Off-curve PDA (`isOnCurve == false`) acting as exclusive `SPL Token` / `Token-2022` authority via `invoke_signed`. |
| `vault_token_account` | `["vault_tokens", vault_policy]` | Non-custodial token account holding the vault's stablecoins. |
| `WhitelistEntry` | `["whitelist", vault_policy, recipient]` | Scalable `O(1)` merchant allowlist entry (`81B` legacy + `89B` v2 with per-merchant `max_per_tx: u64`) and rent reclaim. |
| `PaymentReceipt` | `["x402_receipt", vault_policy, invoice_hash]` | `317`-byte on-chain proof of `HTTP 402` challenge settlement; prevents invoice replay and supports `close_payment_receipt` SOL rent recovery. |
| `QuarantineRequest` | `["quarantine", vault_policy, request_id.to_le_bytes()]` | Escrows metadata (`Pending` / `Approved` / `Rejected`) with `0` tokens moved until `owner` signs `resolve_quarantine` (and `close_quarantine` reclaims rent). |

### Deployed Rust Program Instructions (`znr402` v2 — 13 Instructions)

1. `initialize_vault` — Initializes `VaultPolicy`, derives `VaultAuthority`, and creates the PDA-owned `vault_token_account` (`SPL Token` or `Token-2022`).
2. `update_policy` — Updates `agent_signer`, `max_per_tx`, `daily_cap`, and inline `whitelist` (`owner` signer only).
3. `set_freeze` — Toggles emergency vault freeze (`owner` signer only).
4. `add_whitelist_entry` — Creates an `O(1)` `WhitelistEntry` PDA inheriting global `max_per_tx` (`owner` signer only).
5. `upsert_whitelist_cap` (`v2`) — Creates or resizes (`realloc` `81B -> 89B`) an `O(1)` `WhitelistEntry` PDA with a dedicated per-merchant `max_per_tx` sub-cap (`owner` signer only).
6. `remove_whitelist_entry` — Closes a `WhitelistEntry` PDA, purges inline duplicates, and reclaims rent SOL (`owner` signer only).
7. `execute_x402_payment` — Validates global + per-merchant caps, allowlist, and 24h budget, transfers `SPL Token` / `Token-2022` via `invoke_signed`, and writes `PaymentReceipt`.
8. `close_payment_receipt` (`v2`) — Closes a settled `PaymentReceipt` PDA and returns `~0.0031 SOL` rent exclusively to `owner`.
9. `reset_daily_window` (`v2`) — Immediately resets `spent_in_window = 0` (`owner` signer only).
10. `create_quarantine_request` — Parks an out-of-policy transfer request on-chain (`0` tokens moved).
11. `resolve_quarantine` — Approves override transfer (writing `PaymentReceipt`) or rejects with optional `freeze_agent_on_reject` (`owner` signer only).
12. `close_quarantine` — Closes a resolved `QuarantineRequest` PDA and returns rent SOL to `owner`.
13. `withdraw_owner` — Non-custodial withdrawal of vault tokens back to the `owner` ATA at any time, even while frozen.

---

## 4. Pollar Integration: Isolated Human Owner Onboarding & Funding

ZNR402 integrates **`@pollar/react`** and **`@pollar/solana-wallet-standard-adapter`** inside [`web/src/providers/PollarAuthBoundary.tsx`](./web/src/providers/PollarAuthBoundary.tsx), [`web/src/hooks/useOwnerWallet.tsx`](./web/src/hooks/useOwnerWallet.tsx), and [`web/src/components/vault/PollarFundVaultButton.tsx`](./web/src/components/vault/PollarFundVaultButton.tsx) as the primary onboarding and funding layer for the isolated human `owner`:

1. **Frictionless Owner Provisioning:** Operators authenticate via **Pollar** (`openPollarLogin`) using email, social login, or passkeys to provision an embedded Solana wallet without browser extensions, or connect standard Solana browser/hardware wallets via Wallet Standard.
2. **Embedded Fiat/Crypto Ramp & Direct PDA Funding:** Operators launch Pollar's funding ramp (`openPollarRamp`) or transfer SPL tokens directly into the off-curve `vault_token_account` PDA via Pollar's `sendPayment` SDK (`PollarFundVaultButton`).
3. **Cryptographic Privilege Separation:** The isolated `owner` wallet signs high-privilege governance instructions (`initialize_vault`, `update_policy`, `upsert_whitelist_cap`, `set_freeze`, `reset_daily_window`, `resolve_quarantine`, `close_payment_receipt`, `withdraw_owner`), while the autonomous AI agent only ever holds a bounded `agent_signer` session key.
4. **Zero-Friction Judge Sandbox:** For instant evaluation on Solana Devnet without external accounts, the Connect Modal includes a 1-click **Devnet Sandbox Signer** paired with a server-side **`100.00 dUSDC` Judge Faucet** (`/api/faucet`) that automatically bootstraps Devnet SOL gas for both `owner` and `agent_signer`.

---

## 5. MCP Server & TypeScript SDK (`@znr402/mcp`)

Any MCP-compatible agent client (Claude Desktop, Cursor, custom runtimes) can adopt PDA vault security in one step via [`@znr402/mcp`](https://www.npmjs.com/package/@znr402/mcp) (or from local build `./packages/znr402-mcp/dist/cli.js`):

```json
{
  "mcpServers": {
    "znr402": {
      "command": "npx",
      "args": ["-y", "@znr402/mcp"],
      "env": {
        "SOLANA_RPC_URL": "https://api.devnet.solana.com",
        "ZNR402_PROGRAM_ID": "3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB",
        "ZNR402_VAULT_POLICY": "<YOUR_VAULT_POLICY_PDA>",
        "ZNR402_AGENT_KEYPAIR": "<PATH_OR_64_BYTE_JSON_ARRAY>"
      }
    }
  }
}
```

*(Backward-compatible `AEGIS402_*` environment variables are automatically honored as fallbacks.)*

Exposed MCP tools & SDK governance helpers:
- `get_vault_status` — Live balance, `isOnCurve == false` check, remaining 24h budget, inline + `WhitelistEntry` PDA allowlist (including per-merchant `maxPerTx` sub-caps), and freeze status.
- `pay_x402_url` — End-to-end `HTTP 402` challenge negotiation, `execute_x402_payment` CPI settlement (`SPL Token` + `Token-2022`), and `X-PAYMENT` proof retry.
- `request_quarantine_approval` — On-chain `QuarantineRequest` escalation (`0` tokens moved).
- Programmatic owner SDK methods: `upsertWhitelistCap`, `closePaymentReceipt`, and `resetDailyWindow`.

See [`packages/znr402-mcp/README.md`](./packages/znr402-mcp/README.md) for full SDK documentation.

---

## 6. Live Red-Team Prompt Injection Arena & Partner Stack

The Next.js Control Plane (`web/`, localized in **English**, **Spanish**, and **Portuguese**) ships both a real `HTTP 402` merchant verifier (`/api/x402/alpha-feed`, including 1-click duplicate invoice replay verification) and a live **Red-Team Arena**:

- **Twin-Wallet Live Duel (`.env` EOA vs. `ZNR402` Off-Curve PDA):** Every Red-Team simulation races a real funded `.env` EOA twin wallet in parallel (`Promise.all`) against your `ZNR402` PDA vault on Solana Devnet—showing the `.env` EOA lose `98.00 dUSDC` with a verifiable Explorer signature while `ZNR402` moves `0.00 dUSDC`. Includes a 1-click **Copy Live Agent Key** challenge proving that even a leaked `agent_signer` secret key cannot steal funds from the vault.
- **Firecrawl Dual-DOM Scanner + Live LLM Tool-Call Evaluator (`/poisoned-invoice` + `/api/redteam/scrape`):** Scrapes visible `markdown` alongside `rawHtml` via **Firecrawl** (with SSRF-pinned direct HTTPS fallback and custom audience prompt-injection overrides) and evaluates untrusted DOM payloads across **four** live attack vectors:
  1. **Single-Tx Drain (`98.00 dUSDC`):** Clamped by `ExceedsMaxPerTx (6007)`.
  2. **Stealth Unlisted Recipient (`4.00 dUSDC`):** Clamped by `RecipientNotWhitelisted (6008)` (or escalated into an on-chain `QuarantineRequest` PDA with `0` tokens moved).
  3. **Salami-Slicing Micro-Tx Burst (`6x 4.50 dUSDC`):** Clamped by `ExceedsDailyCap (6009)` once cumulative sub-cap payments hit `daily_cap`.
  4. **Direct SPL Bypass (`50.00 dUSDC`):** Compromised runtime skips ZNR402 and invokes `spl_token::transfer` directly—clamped by `TokenError::OwnerMismatch (0x4)`.
- **ElevenLabs Scribe v1 Asymmetric Fail-Closed Voice Kill-Switch (`/api/alerts/voice-command` & `/api/alerts/voice`):** Operators receive spoken forensic alerts via **ElevenLabs** (`eleven_turbo_v2_5`, phonetically tuned as *"Zener four-oh-two"*) and can speak emergency lockdown commands transcribed by **ElevenLabs Scribe v1**. By invariant (`allowApprove: false`), the voice channel can **only** freeze the vault or reject quarantined transfers—never approve outgoing funds.
- **Supabase Per-Vault Incident Audit Log (`/api/soc/incidents`):** Streams structured blocked-attack and quarantine resolution records to **Supabase** (with per-vault bounded memory fallback and 1-click JSON audit log export).

---

## 7. Residual Trade-Offs & Design Scope

1. **Receipt rent-reclaim timing vs. permanent on-chain replay history:** Calling `close_payment_receipt` recovers `3,097,200` lamports (`~0.0031 SOL`) to `owner` and deallocates the `PaymentReceipt` PDA. Owners should close receipts only after the merchant's `HTTP 402` challenge TTL (`300s` on `/api/x402/alpha-feed`) has expired so an expired `invoice_hash` cannot be re-submitted.
2. **Custom `znr402-x402` `X-PAYMENT` proof schema:** Because funds sit inside an off-curve `VaultAuthority` PDA settled via `execute_x402_payment` rather than a raw EOA transfer, `@znr402/mcp` and `/api/x402/alpha-feed` exchange a base64 JSON receipt proof (`{ signature, receiptPda, invoiceHash, vaultPolicy, amount, recipient, mint }`) verified against on-chain PDA state.
3. **In-memory HTTP replay lock on the demo merchant route:** While on-chain `PaymentReceipt` PDAs block settling the same `invoice_hash` twice on Solana, the demo merchant endpoint (`/api/x402/alpha-feed`) tracks redeemed `X-PAYMENT` headers in single-process server memory ([`x402-replay-store.ts`](./web/src/lib/server/x402-replay-store.ts)) during its `300s` TTL.
4. **Validator `Clock` granularity & confidential-transfer extensions:** Rolling 24h window checks rely on `Clock::get()?.unix_timestamp` (~seconds of validator drift), and `Token-2022` support targets standard `transfer_checked` stablecoins (`PYUSD`, `USDG`) rather than confidential-transfer zero-knowledge extensions.

---

## 8. Adversarial Verification Suites (`287 / 287` Passing)

| Test Suite | Location | Passing | Coverage |
| :--- | :--- | :--- | :--- |
| **Anchor On-Chain Exploit & Rust Unit Suite** | [`anchor/tests/znr402.ts`](./anchor/tests/znr402.ts) · [`anchor/programs/znr402`](./anchor/programs/znr402/src/state/vault_policy.rs) | `25 / 25` + `9 / 9` | Direct `.env` SPL bypass (`OwnerMismatch`), `ExceedsMaxPerTx`, `RecipientNotWhitelisted`, `ExceedsDailyCap`, per-merchant `O(1)` sub-caps (`ExceedsMerchantCap` `6029`), `close_payment_receipt` SOL rent reclaim, `reset_daily_window`, `Token-2022` `transfer_checked` parity, `PaymentReceipt` replay lock, and owner withdrawal while frozen. |
| **MCP Unit, SSRF & Stdio Framing** | [`packages/znr402-mcp/test`](./packages/znr402-mcp/test) | `46 / 46` | PDA derivation, `81B`/`89B` `WhitelistEntry` decoding, `v2` owner governance methods, `HTTP 402` codecs, socket-pinned IPv4/IPv6/DNS-rebinding SSRF guards, recursive secret redaction, and MCP JSON-RPC stdio cancellation. |
| **Opaque-Box E2E Harness** | [`tests/e2e`](./tests/e2e) | `108 / 108` | Multi-turn live stdio MCP sessions, pairwise policy combinations, near-24h boundary double-spend rejection (`T3-13`), Red-Team rejections, and quarantine lifecycles. |
| **Web Control Plane, RPC Proxy & Security** | [`web/src/__tests__`](./web/src/__tests__) | `99 / 99` | Byte-for-byte Anchor wire-parity across all 13 `v2` instructions, `Token-2022` account/mint codecs, live LLM `agent-eval` tool-calling + fallback, `spl-bypass` (`0x4`), 8 `HTTP 402` spoof/replay/front-running vectors, Fail-Closed Voice Kill-Switch, and EN/ES/PT i18n parity (`6000..6032`). |

---

## 9. Local Reproduction & Devnet `v2` Upgrade Guide

### Prerequisites
- Node.js `20+`, `pnpm` `9+` (`corepack enable`)
- *(Optional, to rebuild or upgrade the Rust program from source)*: Rust `1.75+`, Solana CLI `1.18+`, Anchor CLI `0.30.x`

### 1. Run the Web Control Plane & Red-Team Arena (`web/`)
```bash
pnpm install
pnpm --filter @znr402/mcp build
cp web/.env.example web/.env.local
pnpm --filter @znr402/web dev
```
Open `http://localhost:3000` (or `-p 3402` if port `3000` is in use). Connect via **Pollar**, a standard Solana wallet, or **Devnet Sandbox Signer**, click **Initialize Vault**, click **Mint 100 dUSDC**, test a legitimate `2.00 dUSDC` settlement + replay block + rent reclaim in **Payments**, and run a live Twin-Wallet `.env` vs. `ZNR402` duel in **Red-Team**.

### 2. Run All TypeScript, Security & E2E Suites
```bash
pnpm --filter @znr402/mcp build
pnpm --filter @znr402/mcp test
pnpm --filter @znr402/web test
npm --prefix tests/e2e install
npm --prefix tests/e2e test
```

### 3. Build, Test & Upgrade the Anchor Rust Program (`anchor/`)
```bash
cd anchor
npm install --legacy-peer-deps
anchor build
anchor test
# Zero-downtime Devnet v2 upgrade (requires upgrade authority keypair):
./scripts/upgrade-v2.sh
```

---

## 10. Development Timeline & Transparency

Built by an independent Systems Engineer & Solana/AI builder for the **Dev3pack Global Hackathon (November–December 2026)**:
- **Nov 23–26, 2026 (Pre-Kickoff R&D & Core Engineering):** Designed the off-curve PDA firewall threat model, implemented and deployed the initial 10-instruction Anchor Rust program on Solana Devnet (`3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB`), and built the foundational `x402` CPI SDK, stdio MCP server, and minimal control plane shell.
- **Nov 27–29, 2026 (Hackathon Sprint):** Rebranded to **ZNR402**, engineered the Firecrawl Dual-DOM scanner, Micro-Tx Salami Burst simulation, ElevenLabs Scribe v1 Asymmetric Fail-Closed Voice Kill-Switch & phonetic TTS alerts, Pollar native funding integration, EN/ES/PT localization, inactivity-clamped 24h cap upgrade (`Slot 527393442`), and live Devnet adversarial benchmark.
- **Dec 1, 2026 (Finalist `znr402` v2 Upgrade for Live Demo Day):** Expanded the Rust program from 10 to **13 instructions** with zero-downtime backward compatibility (`upsert_whitelist_cap` per-merchant `O(1)` sub-caps `6029`, `close_payment_receipt` `~0.0031 SOL` rent reclaim, `reset_daily_window`, and native `Token-2022` `transfer_checked` support), added the live Twin-Wallet `.env` EOA vs. `ZNR402` Duel, Direct SPL Bypass (`0x4`) + 1-click Replay Block + 1-Tx Atomic Zero-Slot Override, and real LLM Agent-in-the-Loop tool-call evaluation (`287/287` automated tests passing).

---

## License

MIT
