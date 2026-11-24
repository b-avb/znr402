# Aegis402

**Deterministic On-Chain Rust PDA Firewall & `x402` CPI Settlement Layer for Autonomous AI Agents on Solana**

[![Solana Devnet](https://img.shields.io/badge/Solana-Devnet-14F195?logo=solana&logoColor=black)](https://explorer.solana.com/address/3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB?cluster=devnet)
[![Anchor 0.30](https://img.shields.io/badge/Anchor-0.30.0-663399)](./anchor/programs/aegis402/src/lib.rs)
[![Protocol](https://img.shields.io/badge/Protocol-HTTP%20402%20(x402)-00C2FF)](./anchor/programs/aegis402/src/lib.rs)

> **Devnet Program ID:** `3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB`

---

## The Problem: Autonomous Agents Cannot Hold Raw Private Keys

Protocols like **`x402` (`HTTP 402 Payment Required`)** and **MCP** allow AI agents to autonomously pay for APIs, data feeds, and compute in real time. Today, developers wire these agents by placing a funded `Ed25519` private key inside `.env` or delegating signing to expensive off-chain cloud enclaves (\$250–\$2,000/month).

Both approaches break under modern adversarial attacks:
1. **Indirect Prompt Injection:** When an agent scrapes an untrusted webpage or API response containing hidden instructions, the hijacked LLM invokes its payment tool to drain the entire wallet balance in ~400ms.
2. **`.env` Credential Exfiltration:** If the host container or CI runner leaks `AGENT_PRIVATE_KEY`, an attacker can sign arbitrary SPL Token `transfer` instructions directly on Solana, bypassing all application-level Python/TypeScript guardrails.
3. **Self-Approval Bypass:** Agents with browser or inbox access can read OTPs or click off-chain confirmation links intended for humans.

---

## The Solution: Validator-Enforced Off-Curve PDA Vaults

**Aegis402** eliminates the agent private-key single point of failure by moving custody into an **off-curve Solana Program Derived Address (`VaultAuthority` PDA)** governed by deterministic Rust rules executed inside Solana validators:

- **Zero Private Key Exposure:** `PublicKey.isOnCurve(vault_authority) == false`. No `Ed25519` private key exists anywhere in the universe for the token vault. Even with full `.env` root access, an attacker cannot invoke `spl_token::transfer` directly.
- **Sub-Second `x402` CPI Settlement:** The agent's lightweight `agent_signer` session key invokes `execute_x402_payment` with zero human popups when all validator invariants hold:
  - `!policy.is_frozen` (Emergency Kill-Switch inactive)
  - `amount <= policy.max_per_tx` (Per-call spending ceiling)
  - `policy.whitelist.contains(&recipient)` (Strict merchant allowlist + token owner verification)
  - `spent_in_window + amount <= policy.daily_cap` (Rolling 24-hour `Clock` window)
- **Cryptographic `x402` Replay Protection:** Every settled `HTTP 402` challenge writes an immutable `PaymentReceipt` PDA seeded by `["x402_receipt", vault_policy, invoice_hash]`, giving merchants trustless on-chain proof of payment while preventing invoice replay attacks.
- **Quarantine Escrow & Out-of-Band Resolution:** Out-of-policy transfers can be logged into a `QuarantineRequest` PDA (`0` tokens moved). Releasing quarantined funds—or activating `set_freeze(true)`—strictly requires a cryptographic signature from an **isolated human `owner` wallet** (e.g., Pollar embedded wallet or hardware signer), defeating Self-Approval Bypass.

```mermaid
flowchart LR
    Agent["AI Agent (MCP / Session Key)"] -->|"execute_x402_payment()"| Program["Aegis402 Rust Program"]
    Owner["Isolated Human Owner (Pollar / Wallet)"] -->|"initialize_vault / resolve_quarantine / set_freeze"| Program
    Program -->|"1. Verify !frozen, allowlist, max_per_tx, 24h Clock cap"| Policy["VaultPolicy PDA"]
    Program -->|"2. invoke_signed() via Off-Curve PDA"| Vault["Vault Token Account (dUSDC)"]
    Vault -->|"SPL CPI Transfer"| Merchant["Whitelisted x402 Merchant"]
    Program -->|"3. Emit immutable proof"| Receipt["PaymentReceipt PDA"]
```

---

## Monorepo Structure

```text
aegis402/
├── anchor/                     # Solana Rust smart contract & adversarial test suite
│   ├── programs/aegis402/      # 10-instruction Anchor 0.30 PDA firewall & x402 adapter
│   └── tests/aegis402.ts       # 18-test exploit, audit hardening & settlement suite
├── packages/aegis402-mcp/      # TypeScript x402 CPI SDK & Model Context Protocol (MCP) server
├── tests/e2e/                  # 104-test opaque-box E2E harness across SDK & MCP stdio
└── web/                        # Next.js SOC Dashboard, Pollar onboarding & Live Red-Team Arena
```

---

## Adversarial Security Matrix (Verified in `anchor test` — 18/18 Passing)

| Attack Vector | Adversary Capability | Validator Outcome | Error / Proof |
| :--- | :--- | :--- | :--- |
| **Legitimate `x402` API Call** | `agent_signer` pays `2.00 dUSDC` to allowlisted merchant (inline or `O(1)` `WhitelistEntry` PDA) | **Settled (~400ms)** | Creates `PaymentReceipt` PDA |
| **Invoice Replay Attack** | Re-submits settled `invoice_hash` | **Blocked on-chain** | PDA `already in use` |
| **Stolen `.env` Direct Bypass** | Attacker signs raw `spl_token::transfer` (`98.00 dUSDC`) | **Blocked on-chain** | `TokenError::OwnerMismatch` (`0x4`) |
| **Indirect Prompt Injection Drain** | Hijacked LLM requests `98.00 dUSDC` single transfer | **Blocked on-chain** | `AegisError::ExceedsMaxPerTx` |
| **Exfiltration to Rogue Wallet** | Hijacked LLM sends `4.00 dUSDC` (`<= max_per_tx`) to attacker | **Blocked on-chain** | `AegisError::RecipientNotWhitelisted` |
| **Split-Transaction Drain Loop** | Hijacked LLM loops small transfers past 24h budget | **Blocked on-chain** | `AegisError::ExceedsDailyCap` |
| **Self-Approval Escalation** | Compromised `agent_signer` calls `update_policy` or `resolve_quarantine` | **Blocked on-chain** | `AegisError::UnauthorizedOwner` |
| **Emergency Kill-Switch** | Isolated `owner` rejects quarantine with `freeze_agent_on_reject = true` (even if attacker lacks ATA) | **Agent Frozen** | `AegisError::VaultFrozen` (`owner` withdraws & reclaims rent) |

---

## Quickstart (Anchor Program, MCP Server & Security Suites)

### Prerequisites
- Rust `1.75+`, Solana CLI `1.18+`, Anchor CLI `0.30.0`, Node.js `20+`, `pnpm` `9+`

### 1. Build & Run On-Chain Adversarial Suite (`18/18` tests)
```bash
cd anchor
npm install --legacy-peer-deps
anchor build
anchor test
```

### 2. Build & Test `@aegis402/mcp` SDK + MCP Server (`26/26` unit + `104/104` E2E)
```bash
pnpm install
pnpm --filter @aegis402/mcp build
pnpm --filter @aegis402/mcp test
npm --prefix tests/e2e test
```

---

## Development Timeline & Transparency

Built for the **Dev3pack Global Hackathon (Nov 2026)**:
- **Nov 23–26, 2026 (Pre-Hackathon Architecture & Core Protocol):** Designed PDA vault threat model, implemented the `aegis402` Anchor Rust smart contract (`anchor/programs/aegis402`), wrote the adversarial exploit test suite, and deployed initial Devnet builds.
- **Nov 27–29, 2026 (Hackathon Sprint):** Built the `aegis402-mcp` `x402` SDK, Next.js SOC Dashboard with Pollar wallet onboarding, `HTTP 402` Devnet merchant verifier, and the live Indirect Prompt Injection Red-Team Arena (Firecrawl + ElevenLabs Out-of-Band voice alerts + Supabase incident telemetry).

---

## License

MIT
