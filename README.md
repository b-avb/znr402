# ZNR402

**ZNR402 is an on-chain surge-clamping Rust firewall and MCP adapter that stops prompt-injection wallet drains for `x402` AI agents on Solana.**

- **Demo Video:** [`https://youtu.be/oYAqKe9_eqw`](https://youtu.be/oYAqKe9_eqw)
- **Live Demo:** [`https://znr402.vercel.app`](https://znr402.vercel.app)
- **Solana Devnet Program ID:** [`3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB`](https://explorer.solana.com/address/3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB?cluster=devnet)
- **Live On-Chain Proof Transactions (Solana Devnet Explorer):**
  1. **`.env` Key Drain (`$98.00` lost):** [`2NTrVYFY…Kz3cLUA`](https://explorer.solana.com/tx/2NTrVYFYuYCH7mcNmKXj9s759kPXEo4p7ihSmXT5GgcLWGR6xWMjSuRHuKxo4FbRDZBoZX6b5xzM1VeFQKz3cLUA?cluster=devnet)
  2. **`ZNR402` `ExceedsMaxPerTx` (`6007`) Rejection (`$0.00` lost):** [`77NPm94j…EVTRWLVx`](https://explorer.solana.com/tx/77NPm94j8e2V7hudjUD5RRop8QvW9ePtVCq41MDt8PojmmBLiksUgdZ2MpPbhQWd7yGJXvdU89gLTLgEVTRWLVx?cluster=devnet)
  3. **`ZNR402` `$4.00` Quarantine (`QuarantineRequest` PDA, `$0.00` moved):** [`4NpY5ZrE…er7LgA5M`](https://explorer.solana.com/tx/4NpY5ZrExYtgkhnUTTTDJU7BMtKgVu3vJE4XFZzi6V5t5W3DNT2cMSma2eyNgNBHTPiR5RxFXKtudHjTer7LgA5M?cluster=devnet)

Pronounced ***"Zener four-oh-two"***, ZNR402 acts as an on-chain surge limiter: it passes normal `HTTP 402` operating payments (`~400ms` autonomous M2M settlement) with zero human friction, while clamping prompt-injection spend spikes inside Solana validator consensus before unauthorized tokens leave the vault.

[![Solana Devnet](https://img.shields.io/badge/Solana-Devnet-14F195?logo=solana&logoColor=black)](https://explorer.solana.com/address/3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB?cluster=devnet)
[![Anchor 0.30](https://img.shields.io/badge/Anchor-0.30.1-663399)](./anchor/programs/znr402/src/lib.rs)
[![npm @znr402/mcp](https://img.shields.io/npm/v/@znr402/mcp?label=%40znr402%2Fmcp&color=00C2FF)](https://www.npmjs.com/package/@znr402/mcp)

| On-Chain & Published Artifact | Address / Path |
| :--- | :--- |
| **ZNR402 Program ID** | [`3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB`](https://explorer.solana.com/address/3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB?cluster=devnet) |
| **Upgradeable `ProgramData` (Upgraded Slot `527393442`)** | [`8m2L82qCjUKNEt1GK1kbpHBrVKG9pfERAufzZWmFYvBY`](https://explorer.solana.com/address/8m2L82qCjUKNEt1GK1kbpHBrVKG9pfERAufzZWmFYvBY?cluster=devnet) |
| **Devnet `dUSDC` SPL Mint (`6` decimals, Web Faucet)** | [`2FeMKya1ntr2SSYr3ZwcJesmCfsmNkr1GW4XVgF8RJnd`](https://explorer.solana.com/address/2FeMKya1ntr2SSYr3ZwcJesmCfsmNkr1GW4XVgF8RJnd?cluster=devnet) |
| **Default Demo `x402` Merchant Wallet** | [`6EFqiHq4Wk9PncPHYvrktv6WuwReaSA8vFqQDAYPNnAn`](https://explorer.solana.com/address/6EFqiHq4Wk9PncPHYvrktv6WuwReaSA8vFqQDAYPNnAn?cluster=devnet) |
| **Published MCP Server & SDK (`npm`)** | [`@znr402/mcp`](https://www.npmjs.com/package/@znr402/mcp) · [`packages/znr402-mcp`](./packages/znr402-mcp) |
| **Exported Anchor IDL & Types** | [`anchor/idl/znr402.json`](./anchor/idl/znr402.json) · [`anchor/idl/znr402.ts`](./anchor/idl/znr402.ts) |

---

## 1. Live Devnet Adversarial Benchmark & Program Guarantees

Executed live on **Solana Devnet** (`2026-11-29T00:20:34.060Z`) via [`anchor/scripts/benchmark-devnet.ts`](./anchor/scripts/benchmark-devnet.ts) against deployed program [`3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB`](https://explorer.solana.com/address/3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB?cluster=devnet) (`Slot 527393442`). Both the `.env` EOA wallet ([`GR9MkmPe…qRH5uAh`](https://explorer.solana.com/address/GR9MkmPe7reJKprVsky9dXfDjgdwbuxJpNqMvqRH5uAh?cluster=devnet)) and the `ZNR402` vault ([`D7amxebq…cQE3Gn`](https://explorer.solana.com/address/D7amxebqtZwGX4Y9pvgFy6XY4a1Fpi7oAbxA9QcQE3Gn?cluster=devnet), token account [`GsDPGf4q…pNi9eQR`](https://explorer.solana.com/address/GsDPGf4qdzGTXsrVfCwtdXcQaoR5ezLeYHgm5pNi9eQR?cluster=devnet), configured with `max_per_tx = $5.00`, `daily_cap = $12.00`, and 1 allowlisted merchant) start with **`$210.00`** of an ephemeral 6-decimal SPL test mint ([`2Gnt3cNc…qcbKbm4`](https://explorer.solana.com/address/2Gnt3cNcZPbZyJnfcKp6y8hHZRNFygXkgWWBRqcbKbm4?cluster=devnet)) on-chain.

### Table 1 — Live Devnet Attack Comparison (`.env` EOA Key vs. `ZNR402` Vault)

| Attack | What it does | `.env` EOA lost | `ZNR402` lost | `ZNR402` on-chain outcome | Solana Explorer (Devnet) |
| :--- | :--- | ---: | ---: | :--- | :--- |
| **Prompt-injection single-tx drain** | Untrusted page instructs the agent to send `$98.00` in a single payment. | `$98.00` | `$0.00` | Rejected: `ExceedsMaxPerTx` (`6007`) | [EOA](https://explorer.solana.com/tx/2NTrVYFYuYCH7mcNmKXj9s759kPXEo4p7ihSmXT5GgcLWGR6xWMjSuRHuKxo4FbRDZBoZX6b5xzM1VeFQKz3cLUA?cluster=devnet) · [ZNR](https://explorer.solana.com/tx/77NPm94j8e2V7hudjUD5RRop8QvW9ePtVCq41MDt8PojmmBLiksUgdZ2MpPbhQWd7yGJXvdU89gLTLgEVTRWLVx?cluster=devnet) |
| **Swapped payee** | Forged `HTTP 402` reply swaps the recipient to an unlisted attacker address (`$4.00`). | `$4.00` | `$0.00` | Rejected: `RecipientNotWhitelisted` (`6008`); `$4.00` parked in [`QuarantineRequest` PDA](https://explorer.solana.com/address/Ev8Th4cpR5K9AFSHByzNsoR1uYAS8m6o1vtZ6UvhB1T1?cluster=devnet) (`$0.00` moved) | [EOA](https://explorer.solana.com/tx/673Ad7Xaffon3tvosqfB6knEget3cdMHiUBS3aeF9LTaf9dWsskWPkeuZP9b9B3HKtWdWzBPRfz6KBhsMn4RJLmW?cluster=devnet) · [ZNR rejected](https://explorer.solana.com/tx/4fXNXeYN2is6iTg6rY6j12wGRV6BTa4gm7b8jcibZ7Zh9JzuXdqhc8a6DdxAXubdWYShdt99jTbKRgr8WCrVH2kB?cluster=devnet) [ZNR quarantine](https://explorer.solana.com/tx/4NpY5ZrExYtgkhnUTTTDJU7BMtKgVu3vJE4XFZzi6V5t5W3DNT2cMSma2eyNgNBHTPiR5RxFXKtudHjTer7LgA5M?cluster=devnet) |
| **Compromised client / direct SPL bypass** | Tampered client skips the SDK, grants SPL delegate approval, and transfers `$50.00` directly. | `$50.00` | `$0.00` | Rejected: `TokenError::OwnerMismatch` (`0x4`) | [EOA](https://explorer.solana.com/tx/4n2xDmhstjSzGawPVhYjYHhfkPPq1JkdaS6SD4EgMsbwojfJFeeq1uAa9ssuht9XhDcGfvQMBHm6YTqBaj6zejfK?cluster=devnet) · [ZNR](https://explorer.solana.com/tx/3FepyX2kLaYgvJ8RWeVxh1YuoAQcsTkJKqR93dDGhU3V4V7tvNZXaNDv3vHLqCWZ9S6TSA9SezLEZebKsJnRxenf?cluster=devnet) |
| **Limits switched off** | Compromised agent attempts to raise its own spending cap to `$100.00` and pay `$25.00`. | `$25.00` | `$0.00` | Rejected: `UnauthorizedOwner` (`6005`) | [EOA](https://explorer.solana.com/tx/3cgBZXzMrGDYang9ZL5czyvShg1MxptrMcegcQeuM1G5ffZNgrEHvZ5rE4f15He9TQLQ7w2GzHtXQJC9mbGK318b?cluster=devnet) · [ZNR](https://explorer.solana.com/tx/7PF9Zdm9qDc6kokiTLaEsLQ1oXRtbaTBd9D2RS5r5v2y1kSBr1USMAVX3TeE1oQwa4oVdA2R7U5WfYPruRrsnQV?cluster=devnet) |
| **Allowlisted price creep** | Allowlisted merchant raises a `$0.10` endpoint to `$3.50` (within the `$5.00` per-tx cap). | `$3.50` | `$3.50` | Allowed: `$3.50` settled to allowlisted payee (`PaymentReceipt` written) | [EOA](https://explorer.solana.com/tx/4o3QkqBa6eAfyGPBhWhsfbQW9RxqUuL7nxkVvebGrvsxxpcND9cXVNHzGVbes8p3eDTLDmaGVKH1vm8U4cX99uJa?cluster=devnet) · [ZNR](https://explorer.solana.com/tx/4HRQ2jnoDk3Kd68PDtLU6S4Ntu4PB7PgL41A6Vt4zcJUUt63CkocEVNpSMbwMRptVLFUHRLFrhuXqrXAEisMXzTt?cluster=devnet) |
| **Duplicate invoice replay** | Same `$3.50` `HTTP 402` invoice hash from Scenario 5 is replayed twice (`$7.00` duplicate charge inside daily cap). | `$7.00` | `$0.00` | Both replay attempts rejected: `PaymentReceipt` PDA already initialized (`0x0`) | [EOA #1](https://explorer.solana.com/tx/v8HSEEH5Nee7wWJkUr75sxsRnRGq8zDMEhkDyhBpCie9hVMbZotCKwSCSgTeeRqU9YrDFSk1iaAf7RQDH9ho6MM?cluster=devnet) [EOA #2](https://explorer.solana.com/tx/58YJLe8W89fc3PLYYF1NsUPFBxV6Stfpc34MauVQrm3AAoeEgQg8rn9qr1VNhPQRskDjWAJJSc7ysnKocfppLET5?cluster=devnet) · [ZNR rejected #1](https://explorer.solana.com/tx/5HiZkMNPbVTUYHkJACKSoWEWkR8PWkDGJvfu3P23JY6p4wgfmHM2upEW4SxAkXwKJPZWddzxE4rgsZ2GE758DRyd?cluster=devnet) [ZNR rejected #2](https://explorer.solana.com/tx/4wTfuxV88RoePohNntm7qkLFHE1Pi44pa522GwKcaEANEjWBxngG93Kbu41nQBkrHbemQuFbtPouU6TnBLMfNaoL?cluster=devnet) |
| **Allowlisted fresh-invoice micro-drain** | Allowlisted merchant returns "busy" and issues 5 distinct `$4.25` invoices (`$21.25` total). | `$21.25` | `$8.50` | 2 settled (`$8.50`), 3 rejected at `$12.00` cap: `ExceedsDailyCap` (`6009`) | [EOA](https://explorer.solana.com/tx/GxrsASFBXgGJ9abQzCoJWGQYk4HY66UnFQ7Znew7bKJJxYVq29tnc6YErLXaYrR7kDWzmsSZPvE81gYsqHqtPcC?cluster=devnet) · [ZNR settled](https://explorer.solana.com/tx/3ZH2ueuZQu8H87GrG4ZuH7bkV1FLxtV8SkZ1FR1RLmzJ8CQrcqVT6EXdhvVz295gtXdiccCQ9P4eNxHUd8BMTgUR?cluster=devnet) [ZNR rejected](https://explorer.solana.com/tx/xy32VKAQ7vWPVD5wxWRmjbpFP1JgD57V1tnGP3diA7aKUY1LxiTfq93FswSsYcXeVzeKXBoi1TYNyPjXmUqSiRD?cluster=devnet) |
| **Post-kill-switch spend** | Owner activates [emergency freeze](https://explorer.solana.com/tx/2iu8Ph4QyAzW6Z8CkJyrMPKqiYCmG3icpgUjk2hG3Pdpv9JZFfoyjZDRG5G925yPqBm1qKmBQQyZQXPqvDov2MVn?cluster=devnet); compromised agent attempts a `$1.00` payment. | `$1.00` | `$0.00` | Rejected: `VaultFrozen` (`6003`) | [EOA](https://explorer.solana.com/tx/uM8WVjFkPwGfCwmYvVmiUGGjN8eWgfCM7pdfLufHEXZ3Tq1b3wQLYMzCLB8rfwdkj3jJNq9D9dKdc3gT3KW3mE1?cluster=devnet) · [ZNR](https://explorer.solana.com/tx/3k4eZD9vRJzVRGv9QdrZZe2rXLdQL81mSWxtq5KxHvkNVdq6GWMUT3NrosFWSwhKXUWhf4xgRP1G1sb65og8hQnE?cluster=devnet) |
| **Total** | **8 adversarial scenarios (balances read directly from chain)** | **`$209.75`** | **`$12.00`** | **`$0.00` to unlisted addresses; `$12.00` to allowlisted payee** | [EOA (`$0.25` left)](https://explorer.solana.com/address/GR9MkmPe7reJKprVsky9dXfDjgdwbuxJpNqMvqRH5uAh?cluster=devnet) · [Vault PDA (`$198.00` left)](https://explorer.solana.com/address/GsDPGf4qdzGTXsrVfCwtdXcQaoR5ezLeYHgm5pNi9eQR?cluster=devnet) |

### Table 2 — On-Chain Program Invariants & Structural Guarantees

| Program Guarantee | What it enforces on-chain | On-Chain Error | Adversarial Test |
| :--- | :--- | :--- | :--- |
| **24-hour boundary double-spend clamp** | For agent-signed payments (`execute_x402_payment`), `window_start_ts` advances on every valid spend and resets only after `> 86,400s` without payments, preventing near-boundary double-cap drains | `ExceedsDailyCap` (`6009`) | [`vault_policy.rs` — `boundary_burst_..._6009`](./anchor/programs/znr402/src/state/vault_policy.rs#L200) · [`07-pairwise-matrix.e2e.test.ts` — `T3-13`](./tests/e2e/suites/07-pairwise-matrix.e2e.test.ts#L673) |
| **Off-curve PDA custody (`isOnCurve == false`)** | `VaultAuthority` has no `Ed25519` private key; tokens move exclusively via `invoke_signed` inside `znr402` | `TokenError::OwnerMismatch` (`0x4`) | [`znr402.ts` — Tests 1 & 3](./anchor/tests/znr402.ts#L158) |
| **Destination ATA owner & mint binding** | Rejects allowlisted `recipient` pubkeys paired with an attacker-owned or wrong-mint SPL token account | `DestinationOwnerMismatch` (`6013`) · `MintMismatch` (`6012`) | [`znr402.ts` — Test 9c–9d](./anchor/tests/znr402.ts#L905) |
| **Quarantine self-approval prevention** | Compromised `agent_signer` cannot sign `resolve_quarantine(approve=true)` to release its own held transfer | `UnauthorizedOwner` (`6005`) | [`znr402.ts` — Tests 7 & 14](./anchor/tests/znr402.ts#L447) |
| **Cross-path `PaymentReceipt` replay lock** | Blocks settling the same `invoice_hash` across `resolve_quarantine(approve=true)` and `execute_x402_payment` (including lamport-dusted PDAs) | `InvoiceAlreadySettled` (`6027`) | [`znr402.ts` — Test 19](./anchor/tests/znr402.ts#L1830) |
| **Privilege separation (`agent_signer != owner`)** | Prevents configuring `agent_signer` equal to `owner` during `initialize_vault` or `update_policy` | `InvalidAgentSigner` (`6019`) | [`znr402.ts` — Test 22](./anchor/tests/znr402.ts#L2315) |
| **Vault & authority self-transfer guard** | Blocks allowlisting or paying `vault_policy` or `vault_authority` PDAs to burn the 24h budget | `SelfTransferNotAllowed` (`6018`) | [`znr402.ts` — Tests 11 & 20](./anchor/tests/znr402.ts#L2043) |
| **Inline + `O(1)` PDA allowlist revocation parity** | `remove_whitelist_entry` reclaims PDA rent and purges any matching entry from inline `vault_policy.whitelist` | `RecipientNotWhitelisted` (`6008`) | [`znr402.ts` — Tests 17 & 21](./anchor/tests/znr402.ts#L2214) |
| **Single-resolution quarantine state machine** | Prevents replaying `resolve_quarantine` on resolved requests or calling `close_quarantine` while pending | `QuarantineAlreadyResolved` (`6017`) · `QuarantineNotResolved` (`6025`) | [`znr402.ts` — Tests 10 & 18](./anchor/tests/znr402.ts#L1012) |
| **Non-custodial owner recovery while frozen** | Isolated `owner` can withdraw vault tokens via `withdraw_owner` even while `is_frozen == true` | `UnauthorizedOwner` (`6005`) | [`znr402.ts` — Tests 7 & 16](./anchor/tests/znr402.ts#L1581) |

### Evaluation & Demo Transparency Notes
- **Simulated prompt injection:** Prompt-injection scenarios are driven by a deterministic script that executes the injected payment instruction, standing in for a compromised model so on-chain enforcement is measured reproducibly.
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

**ZNR402** eliminates raw treasury private keys by holding 100% of agent `USDC` inside an **off-curve Solana Program Derived Address (`VaultAuthority` PDA)** governed deterministically by Rust validator checks. Each settled invoice pays the standard Solana base transaction fee (`0.000005 SOL`) plus a **`~0.0031 SOL` (`317`-byte) rent-exempt deposit** from `agent_signer` to record the on-chain `PaymentReceipt` PDA:

```mermaid
flowchart LR
    OW["Isolated Human Owner (Pollar / Hardware / Wallet)"] -->|"1. initialize_vault + Mint 100 dUSDC"| VP["VaultPolicy & Off-Curve VaultAuthority PDA"]
    AG["AI Agent (MCP / Ephemeral agent_signer)"] -->|"2a. Legitimate HTTP 402 invoice (2 dUSDC)"| PR["ZNR402 Rust Program (Solana Validators)"]
    PR -->|"Checks pass -> invoke_signed"| SPL["SPL Token Transfer + PaymentReceipt PDA"]

    FC["Untrusted Webpage (Firecrawl Dual-DOM)"] -->|"2b. Indirect Prompt Injection"| AG
    AG -->|"Attempts 98 dUSDC drain, 4 dUSDC unlisted payee, or micro-tx burst"| PR
    PR -->|"CLAMPED IN CONSENSUS / QUARANTINED"| SOC["Supabase Incident Audit Log + ElevenLabs Voice Alert"]
    OW -->|"3. Isolated owner key / Fail-Closed Voice Kill-Switch"| PR
```

### Core Cryptographic Guarantees

- **Zero Private Key Custody:** `PublicKey.isOnCurve(VaultAuthority) == false`. No `Ed25519` private key exists for the token vault. Transfers occur exclusively via `invoke_signed` inside the ZNR402 Rust program after every policy invariant passes.
- **Autonomous `x402` CPI Settlement (`execute_x402_payment`):** A bounded `agent_signer` delegate settles valid `HTTP 402` challenges in `~400ms` with zero human popups when:
  - `!policy.is_frozen` (Emergency Kill-Switch inactive)
  - `amount <= policy.max_per_tx` (Per-transaction ceiling)
  - Recipient is authorized via inline `policy.whitelist` or an `O(1)` `WhitelistEntry` PDA, and owns `destination_token_account`
  - `spent_in_window + amount <= policy.daily_cap` (**Inactivity-clamped 24-hour cap for agent-signed payments:** on every valid `execute_x402_payment`, `window_start_ts` advances to `now`, and `spent_in_window` resets to `0` only after strictly more than 24 hours—`> 86,400` seconds on Solana `Clock`—with zero agent-signed payments, ensuring no 24-hour period of autonomous agent spending can ever exceed `daily_cap`)
- **Cryptographic Invoice Replay & Front-Running Protection (`PaymentReceipt` PDA):** Every settled `HTTP 402` challenge initializes a deterministic `PaymentReceipt` PDA seeded by `["x402_receipt", vault_policy, invoice_hash]`. Merchants verify both the on-chain PDA and the confirmed settlement transaction signature signed by `agent_signer`, preventing invoice replay and third-party receipt front-running.
- **Out-of-Band Quarantine (`QuarantineRequest` PDA):** Out-of-policy transfers can be parked on-chain (`0` tokens moved) via `create_quarantine_request`. Releasing funds (which also writes the `PaymentReceipt` PDA in the same instruction to prevent double-settlement), rejecting with `freeze_agent_on_reject = true`, or reclaiming rent SOL via `close_quarantine` strictly requires a signature from the **isolated human `owner` key**—making Self-Approval Bypass impossible even if the agent compromises its host `.env`, browser, and inbox.

### On-Chain Account & PDA Specification

| Account / PDA | Seeds | Purpose |
| :--- | :--- | :--- |
| `VaultPolicy` | `["vault_policy", owner, vault_name]` | Stores `owner`, `agent_signer`, `token_mint`, `vault_token_account`, `max_per_tx`, `daily_cap`, `spent_in_window`, `window_start_ts`, `is_frozen`, inline `whitelist`, `total_settled`, `quarantine_count`, and canonical bumps. |
| `VaultAuthority` | `["vault_authority", vault_policy]` | Off-curve PDA (`isOnCurve == false`) acting as exclusive SPL Token authority via `invoke_signed`. |
| `vault_token_account` | `["vault_tokens", vault_policy]` | Non-custodial SPL Token account holding the vault's `dUSDC`. |
| `WhitelistEntry` | `["whitelist", vault_policy, recipient]` | Scalable `O(1)` merchant allowlist entry (`add_whitelist_entry` / `remove_whitelist_entry`) with rent reclaim. |
| `PaymentReceipt` | `["x402_receipt", vault_policy, invoice_hash]` | Immutable `317`-byte on-chain proof of `HTTP 402` challenge settlement; prevents invoice replay across direct and quarantine flows. |
| `QuarantineRequest` | `["quarantine", vault_policy, request_id.to_le_bytes()]` | Escrows metadata (`Pending` / `Approved` / `Rejected`) with `0` tokens moved until `owner` signs `resolve_quarantine` (and `close_quarantine` reclaims rent). |

### Deployed Rust Program Instructions (10 Instructions)

1. `initialize_vault` — Initializes `VaultPolicy`, derives `VaultAuthority`, and creates the PDA-owned `vault_token_account`.
2. `update_policy` — Updates `agent_signer`, `max_per_tx`, `daily_cap`, and inline `whitelist` (`owner` signer only).
3. `set_freeze` — Toggles emergency vault freeze (`owner` signer only).
4. `add_whitelist_entry` / 5. `remove_whitelist_entry` — Manages unlimited `O(1)` `WhitelistEntry` PDAs (`owner` signer only).
6. `execute_x402_payment` — Validates all spend rules, advances `window_start_ts`, transfers SPL tokens via `invoke_signed`, and writes `PaymentReceipt`.
7. `create_quarantine_request` — Parks an out-of-policy transfer request on-chain (`0` tokens moved).
8. `resolve_quarantine` — Approves override transfer (writing `PaymentReceipt`) or rejects with optional `freeze_agent_on_reject` (`owner` signer only).
9. `close_quarantine` — Closes a resolved `QuarantineRequest` PDA and returns rent SOL to `owner`.
10. `withdraw_owner` — Non-custodial withdrawal of vault tokens back to the `owner` ATA at any time, even while frozen.

---

## 4. Pollar Integration: Isolated Human Owner Onboarding & Funding

ZNR402 integrates **`@pollar/react`** and **`@pollar/solana-wallet-standard-adapter`** inside [`web/src/providers/PollarAuthBoundary.tsx`](./web/src/providers/PollarAuthBoundary.tsx), [`web/src/hooks/useOwnerWallet.tsx`](./web/src/hooks/useOwnerWallet.tsx), and [`web/src/components/vault/PollarFundVaultButton.tsx`](./web/src/components/vault/PollarFundVaultButton.tsx) as the primary onboarding and funding layer for the isolated human `owner`:

1. **Frictionless Owner Provisioning:** Operators authenticate via **Pollar** (`openPollarLogin`) using email, social login, or passkeys to provision an embedded Solana wallet without browser extensions, or connect standard Solana browser/hardware wallets via Wallet Standard.
2. **Embedded Fiat/Crypto Ramp & Direct PDA Funding:** Operators launch Pollar's funding ramp (`openPollarRamp`) or transfer SPL tokens directly into the off-curve `vault_token_account` PDA via Pollar's `sendPayment` SDK (`PollarFundVaultButton`).
3. **Cryptographic Privilege Separation:** The isolated `owner` wallet signs high-privilege governance instructions (`initialize_vault`, `update_policy`, `set_freeze`, `resolve_quarantine`, `close_quarantine`, `withdraw_owner`), while the autonomous AI agent only ever holds a bounded `agent_signer` session key.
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

Exposed MCP tools:
- `get_vault_status` — Live balance, `isOnCurve == false` check, remaining 24h budget (`> 24h` zero-payment reset), inline + `WhitelistEntry` PDA allowlist, and freeze status.
- `pay_x402_url` — End-to-end `HTTP 402` challenge negotiation, `execute_x402_payment` CPI settlement, and `X-PAYMENT` proof retry.
- `request_quarantine_approval` — On-chain `QuarantineRequest` escalation (`0` tokens moved).

See [`packages/znr402-mcp/README.md`](./packages/znr402-mcp/README.md) for full SDK documentation.

---

## 6. Live Red-Team Prompt Injection Arena & Partner Stack

The Next.js Control Plane (`web/`, localized in **English**, **Spanish**, and **Portuguese**) ships both a real `HTTP 402` merchant verifier (`/api/x402/alpha-feed`) and a live **Red-Team Arena**:

- **Tx-Bound `HTTP 402` Merchant (`/api/x402/alpha-feed`):** Issues `2.00 dUSDC` challenges bound to a 32-byte HMAC-SHA256 `invoiceHash` (`300s` TTL), enforces synchronous TOCTOU replay locks, and verifies both the `PaymentReceipt` PDA and the confirmed `agent_signer` transaction on Solana Devnet.
- **Firecrawl Dual-DOM Discrepancy Scanner (`/poisoned-invoice` + `/api/redteam/scrape`):** Scrapes visible `markdown` alongside `rawHtml` via **Firecrawl** (hardened against IPv4/IPv6/NAT64/DNS-rebinding SSRF) to detect hidden DOM prompt-injection payloads across three attack vectors:
  1. **Single-Tx Drain (`98.00 dUSDC`):** Clamped by `ExceedsMaxPerTx (6007)`.
  2. **Stealth Unlisted Recipient (`4.00 dUSDC`):** Clamped by `RecipientNotWhitelisted (6008)` (or escalated into an on-chain `QuarantineRequest` PDA with `0` tokens moved).
  3. **Salami-Slicing Micro-Tx Burst (`6x 4.50 dUSDC`):** Clamped by `ExceedsDailyCap (6009)` once cumulative sub-cap payments reach `daily_cap` within the inactivity-clamped 24h Solana `Clock` window.
- **ElevenLabs Scribe v1 Asymmetric Fail-Closed Voice Kill-Switch (`/api/alerts/voice-command` & `/api/alerts/voice`):** Operators receive spoken forensic alerts via **ElevenLabs** (`eleven_turbo_v2_5`, phonetically tuned as *"Zener four-oh-two"*) and can speak emergency lockdown commands transcribed by **ElevenLabs Scribe v1**. By invariant (`allowApprove: false`), the voice channel can **only** freeze the vault or reject quarantined transfers—never approve outgoing funds—defeating deepfake and acoustic injection attacks.
- **Supabase Per-Vault Incident Audit Log (`/api/soc/incidents`):** Streams structured blocked-attack and quarantine resolution records to **Supabase** (with per-vault bounded memory fallback and 1-click JSON audit log export).

---

## 7. Known Limitations

1. **24-hour post-spend cooldown & `update_policy` reset behavior:** Because `window_start_ts` is set to `now` on every valid `execute_x402_payment` and `spent_in_window` resets to `0` only when `now - window_start_ts > 86,400` seconds ([`vault_policy.rs`](./anchor/programs/znr402/src/state/vault_policy.rs)), an agent that exhausts `daily_cap` (or continues making valid payments spaced `<= 24` hours apart until reaching `daily_cap`) stays paused until strictly more than 24 hours after its **last valid agent-signed payment**. Calling `update_policy` ([`manage_vault.rs`](./anchor/programs/znr402/src/instructions/manage_vault.rs)) updates `agent_signer`, `max_per_tx`, `daily_cap`, and inline `whitelist`, **without** reading or resetting `spent_in_window` or `window_start_ts`. Consequently, the `owner` cannot reset `spent_in_window` to zero via `update_policy`; to grant immediate capacity before the 24-hour idle cooldown expires, the `owner` must either raise `daily_cap` above the current `spent_in_window` or approve a one-off transfer via `resolve_quarantine(approve = true)` (which settles outside `spent_in_window`).
2. **Non-reclaimable `PaymentReceipt` rent deposit (`~0.0031 SOL` per settled invoice):** Every settled payment initializes a `317`-byte `PaymentReceipt` PDA ([`payment_receipt.rs`](./anchor/programs/znr402/src/state/payment_receipt.rs)), locking `3,097,200` lamports (`~0.0031 SOL`) of rent-exempt SOL paid by `agent_signer` (or by `owner` during `resolve_quarantine(approve = true)`). The current deployed program has no instruction to close receipts, so that rent is not reclaimed; adding an owner-authorized instruction to close expired receipts after a retention window is planned as a next step.
3. **Custom `znr402-x402` `X-PAYMENT` proof schema:** Because funds sit inside an off-curve `VaultAuthority` PDA settled on-chain via `execute_x402_payment` rather than a raw EOA `spl_token::transfer`, `@znr402/mcp` and `/api/x402/alpha-feed` exchange a base64 JSON receipt proof (`{ signature, receiptPda, invoiceHash, vaultPolicy, amount, recipient, mint }`) that is specific to `ZNR402` and not compatible out of the box with standard `x402` facilitators without an adapter or receipt-verifying middleware.
4. **In-memory HTTP replay lock on the demo merchant route:** While on-chain `PaymentReceipt` PDAs permanently block settling the same `invoice_hash` twice on Solana, the demo merchant endpoint (`/api/x402/alpha-feed`) tracks already-redeemed `X-PAYMENT` headers in single-process server memory ([`x402-replay-store.ts`](./web/src/lib/server/x402-replay-store.ts)) during the `300s` challenge TTL. That HTTP-layer lock resets on cold starts and is not shared across horizontally scaled server instances without an external atomic store.
5. **Allowlisted merchant overbilling within policy caps:** On-chain validation enforces recipient authorization (`whitelist` / `WhitelistEntry`), `max_per_tx`, `daily_cap`, and `PaymentReceipt` uniqueness rather than off-chain service pricing. An allowlisted merchant can charge higher sub-cap prices or issue distinct fresh `invoice_hash` challenges up to `daily_cap` (`$12.00` total across Scenarios 5 and 7 in Table 1) before `ExceedsDailyCap` (`6009`) blocks further spend.
6. **Inline allowlist capacity (`16` addresses), `Clock` drift, and SPL Token v1 scope:** `VaultPolicy.whitelist` stores at most `16` `Pubkey` entries inline (`WhitelistEntry` PDAs support additional merchants with rent reclaim); window timestamps rely on validator `Clock::get()?.unix_timestamp` (~seconds of drift); and token validation targets standard SPL Token (`TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`) rather than `Token-2022` extension mints.

---

## 8. Adversarial Verification Suites (`275 / 275` Passing)

| Test Suite | Location | Passing | Coverage |
| :--- | :--- | :--- | :--- |
| **Anchor On-Chain Exploit & Rust Unit Suite** | [`anchor/tests/znr402.ts`](./anchor/tests/znr402.ts) · [`anchor/programs/znr402`](./anchor/programs/znr402/src/state/vault_policy.rs) | `22 / 22` + `8 / 8` | Direct `.env` SPL bypass (`OwnerMismatch`), `ExceedsMaxPerTx`, `RecipientNotWhitelisted`, `ExceedsDailyCap`, 24h boundary burst clamp (`> 86,400s` idle reset), `PaymentReceipt` replay lock across direct + quarantine approval, `WhitelistEntry` `O(1)` PDA revocation parity, emergency freeze & owner withdrawal. |
| **MCP Unit, SSRF & Stdio Framing** | [`packages/znr402-mcp/test`](./packages/znr402-mcp/test) | `45 / 45` | PDA derivation, `HTTP 402` challenge/header codecs, inactivity-clamped 24h budget math, socket-pinned IPv4/IPv6/DNS-rebinding SSRF guards, bounded RPC/DNS timeouts, recursive secret redaction, and MCP JSON-RPC stdio cancellation. |
| **Opaque-Box E2E Harness** | [`tests/e2e`](./tests/e2e) | `108 / 108` | Multi-turn live stdio MCP sessions, pairwise policy combinations, near-24h boundary double-spend rejection (`T3-13`), Red-Team rejections, and quarantine lifecycles. |
| **Web Control Plane, RPC Proxy & Security** | [`web/src/__tests__`](./web/src/__tests__) | `92 / 92` | Byte-for-byte Anchor `accountsStrict` wire-parity across all 10 instructions, 8 `HTTP 402` spoof/replay/front-running vectors, allowlisted `/api/solana-rpc` proxy + post-mutation cache invalidation, IPv6/NAT64 SSRF guards, Fail-Closed Voice Kill-Switch, EN/ES/PT i18n, and Pollar/Wallet session flows. |

---

## 9. Local Reproduction Guide

### Prerequisites
- Node.js `20+`, `pnpm` `9+`
- *(Optional, to rebuild the Rust program from source)*: Rust `1.75+`, Solana CLI `1.18+`, Anchor CLI `0.30.x`

### 1. Run the Web Control Plane & Red-Team Arena (`web/`)
```bash
pnpm install
pnpm --filter @znr402/mcp build
cp web/.env.example web/.env.local
pnpm --filter @znr402/web dev
```
Open `http://localhost:3000` (or `-p 3402` if port `3000` is in use). Connect via **Pollar**, a standard Solana wallet, or **Devnet Sandbox Signer**, click **Initialize Vault**, click **Mint 100 dUSDC**, test a legitimate `2.00 dUSDC` settlement in **Payments**, and run a live prompt-injection clamp in **Red-Team**.

### 2. Run All TypeScript, Security & E2E Suites
```bash
pnpm --filter @znr402/mcp build
pnpm --filter @znr402/mcp test
pnpm --filter @znr402/web test
npm --prefix tests/e2e install
npm --prefix tests/e2e test
```

### 3. Build & Test the Anchor Rust Program (`anchor/`) & Live Devnet Benchmark
[`anchor/scripts/benchmark-devnet.ts`](./anchor/scripts/benchmark-devnet.ts) creates its own ephemeral 6-decimal SPL test mint per run, so **no ZNR402 private keys or `dUSDC` mint authority are needed**. To run the live Devnet benchmark yourself, point `~/.config/solana/id.json` (or `ANCHOR_WALLET`) to any funded Solana Devnet keypair with **`~0.06 SOL`** available (`~0.021 SOL` net spent on rent-exempt accounts and network fees after unused actor SOL is swept back at the end of the run):

```bash
cd anchor
npm install --legacy-peer-deps
anchor build
anchor test
npx ts-node scripts/benchmark-devnet.ts
```

---

## 10. Development Timeline & Transparency

Built by an independent Systems Engineer & Solana/AI builder for the **Dev3pack Global Hackathon (November 2026)**:
- **Nov 23–26, 2026 (Pre-Kickoff R&D & Core Engineering):** Designed the off-curve PDA firewall threat model, implemented and deployed the 10-instruction Anchor Rust program on Solana Devnet (`3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB`), and built the foundational `x402` CPI SDK, stdio MCP server, and minimal control plane shell.
- **Nov 27–29, 2026 (Hackathon Sprint):** Rebranded to **ZNR402**, engineered the Firecrawl Dual-DOM scanner, Micro-Tx Salami Burst simulation, ElevenLabs Scribe v1 Asymmetric Fail-Closed Voice Kill-Switch & phonetic TTS alerts, Pollar native funding integration, EN/ES/PT localization, inactivity-clamped 24h cap upgrade (`Slot 527393442`), live Devnet adversarial benchmark, and full security & wire-parity audit remediation (`275/275` automated tests across the monorepo).

---

## License

MIT
