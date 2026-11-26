# Aegis402

**On-chain Rust firewall & MCP adapter stopping prompt-injection wallet drains for `x402` AI agents on Solana.**

[![Solana Devnet](https://img.shields.io/badge/Solana-Devnet-14F195?logo=solana&logoColor=black)](https://explorer.solana.com/address/3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB?cluster=devnet)
[![Anchor 0.30](https://img.shields.io/badge/Anchor-0.30.1-663399)](./anchor/programs/aegis402/src/lib.rs)
[![MCP SDK](https://img.shields.io/badge/MCP-Stdio%20%2B%20TypeScript%20SDK-00C2FF)](./packages/aegis402-mcp)

| On-Chain Artifact (Solana Devnet) | Address / Path |
| :--- | :--- |
| **Aegis402 Program ID** | [`3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB`](https://explorer.solana.com/address/3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB?cluster=devnet) |
| **Upgradeable `ProgramData`** | [`8m2L82qCjUKNEt1GK1kbpHBrVKG9pfERAufzZWmFYvBY`](https://explorer.solana.com/address/8m2L82qCjUKNEt1GK1kbpHBrVKG9pfERAufzZWmFYvBY?cluster=devnet) |
| **Devnet `dUSDC` SPL Mint (`6` decimals)** | [`2FeMKya1ntr2SSYr3ZwcJesmCfsmNkr1GW4XVgF8RJnd`](https://explorer.solana.com/address/2FeMKya1ntr2SSYr3ZwcJesmCfsmNkr1GW4XVgF8RJnd?cluster=devnet) |
| **Default Demo `x402` Merchant Wallet** | [`6EFqiHq4Wk9PncPHYvrktv6WuwReaSA8vFqQDAYPNnAn`](https://explorer.solana.com/address/6EFqiHq4Wk9PncPHYvrktv6WuwReaSA8vFqQDAYPNnAn?cluster=devnet) |
| **Exported Anchor IDL & Types** | [`anchor/idl/aegis402.json`](./anchor/idl/aegis402.json) · [`anchor/idl/aegis402.ts`](./anchor/idl/aegis402.ts) |

---

## 1. Problem Statement: Autonomous Agents Cannot Safely Hold EOA Private Keys

Protocols such as **`x402` (`HTTP 402 Payment Required`)** and **Model Context Protocol (`MCP`)** enable AI agents to autonomously pay for APIs, data feeds, and compute in sub-second machine-to-machine loops. Today, engineering teams wire agent wallets in one of two ways: placing a raw `Ed25519` private key inside `.env`, or delegating policy checks to centralized off-chain AWS enclaves (\$250–\$2,000/month).

Both architectures fail under real-world adversarial conditions:

1. **Indirect Prompt Injection:** When a browsing or scraping agent ingests untrusted external content containing hidden override instructions, the hijacked model invokes its payment tool to drain 100% of wallet funds in ~400ms.
2. **`.env` Credential Exfiltration:** If a container or CI runner leaks `AGENT_PRIVATE_KEY`, an attacker can sign raw `spl_token::transfer` instructions directly against Solana RPCs, bypassing every Python or TypeScript guardrail in the application layer.
3. **Self-Approval Bypass:** Computer-use and inbox-connected agents can read email OTPs or click browser confirmation links intended for human operators, approving their own limit escalations.

---

## 2. Solution: Validator-Enforced Off-Curve PDA Custody & `x402` CPI Adapter

**Aegis402** eliminates raw treasury private keys by holding 100% of agent `USDC` inside an **off-curve Solana Program Derived Address (`VaultAuthority` PDA)** governed deterministically by Rust validator checks at ~\$0.0002 per transaction:

```mermaid
flowchart LR
    OW["Isolated Human Owner (Pollar / Hardware / Wallet)"] -->|"1. initialize_vault + Mint 100 dUSDC"| VP["VaultPolicy & Off-Curve VaultAuthority PDA"]
    AG["AI Agent (MCP / Ephemeral agent_signer)"] -->|"2a. Legitimate HTTP 402 invoice (2 dUSDC)"| PR["Aegis402 Rust Program (Solana Validators)"]
    PR -->|"Checks pass -> invoke_signed"| SPL["SPL Token Transfer + PaymentReceipt PDA"]

    FC["Untrusted Webpage (Firecrawl)"] -->|"2b. Indirect Prompt Injection"| AG
    AG -->|"Attempts 98 dUSDC drain or unlisted recipient"| PR
    PR -->|"ABORTED IN CONSENSUS / QUARANTINED"| SOC["Supabase SOC Audit Log + ElevenLabs Voice Alert"]
    OW -->|"3. Isolated cryptographic signature: resolve_quarantine / set_freeze"| PR
```

### Core Cryptographic Guarantees

- **Zero Private Key Custody:** `PublicKey.isOnCurve(VaultAuthority) == false`. No `Ed25519` private key exists for the token vault. Transfers occur exclusively via `invoke_signed` inside the Aegis402 Rust program after every policy invariant passes.
- **Autonomous `x402` CPI Settlement (`execute_x402_payment`):** A bounded `agent_signer` delegate settles valid `HTTP 402` challenges in ~400ms with zero human popups when:
  - `!policy.is_frozen` (Emergency Kill-Switch inactive)
  - `amount <= policy.max_per_tx` (Per-transaction ceiling)
  - Recipient is authorized via inline `policy.whitelist` or an `O(1)` `WhitelistEntry` PDA, and owns `destination_token_account`
  - `spent_in_window + amount <= policy.daily_cap` (Rolling 24-hour window enforced via on-chain `Clock`)
- **Cryptographic Invoice Replay Protection (`PaymentReceipt` PDA):** Every settled `HTTP 402` challenge initializes a deterministic `PaymentReceipt` PDA seeded by `["x402_receipt", vault_policy, invoice_hash]`. Merchants verify on-chain settlement trustlessly while duplicate `invoice_hash` replays fail deterministically.
- **Out-of-Band Quarantine (`QuarantineRequest` PDA):** Out-of-policy transfers can be parked on-chain (`0` tokens moved) via `create_quarantine_request`. Releasing funds, rejecting with `freeze_agent_on_reject = true`, or reclaiming rent SOL via `close_quarantine` strictly requires a signature from the **isolated human `owner` key**—making Self-Approval Bypass mathematically impossible even if the agent compromises its host `.env`, browser, and inbox.

### On-Chain Account & PDA Specification

| Account / PDA | Seeds | Purpose |
| :--- | :--- | :--- |
| `VaultPolicy` | `["vault_policy", owner, vault_name]` | Stores `owner`, `agent_signer`, `token_mint`, `vault_token_account`, `max_per_tx`, `daily_cap`, `spent_in_window`, `window_start_ts`, `is_frozen`, inline `whitelist`, `total_settled`, `quarantine_count`, and canonical bumps. |
| `VaultAuthority` | `["vault_authority", vault_policy]` | Off-curve PDA (`isOnCurve == false`) acting as exclusive SPL Token authority via `invoke_signed`. |
| `vault_token_account` | `["vault_tokens", vault_policy]` | Non-custodial SPL Token account holding the vault's `dUSDC`. |
| `WhitelistEntry` | `["whitelist", vault_policy, recipient]` | Scalable `O(1)` merchant allowlist entry (`add_whitelist_entry` / `remove_whitelist_entry`) with rent reclaim. |
| `PaymentReceipt` | `["x402_receipt", vault_policy, invoice_hash]` | Immutable on-chain proof of `HTTP 402` challenge settlement; prevents invoice replay. |
| `QuarantineRequest` | `["quarantine", vault_policy, request_id.to_le_bytes()]` | Escrows metadata (`Pending` / `Approved` / `Rejected`) with `0` tokens moved until `owner` signs `resolve_quarantine` (and `close_quarantine` reclaims rent). |

### Deployed Rust Program Instructions (10 Instructions)

1. `initialize_vault` — Initializes `VaultPolicy`, derives `VaultAuthority`, and creates the PDA-owned `vault_token_account`.
2. `update_policy` — Updates `agent_signer`, `max_per_tx`, `daily_cap`, and inline `whitelist` (`owner` signer only).
3. `set_freeze` — Toggles emergency vault freeze (`owner` signer only).
4. `add_whitelist_entry` / 5. `remove_whitelist_entry` — Manages unlimited `O(1)` `WhitelistEntry` PDAs (`owner` signer only).
6. `execute_x402_payment` — Validates all spend rules, transfers SPL tokens via `invoke_signed`, and writes `PaymentReceipt`.
7. `create_quarantine_request` — Parks an out-of-policy transfer request on-chain (`0` tokens moved).
8. `resolve_quarantine` — Approves override transfer or rejects (with optional atomic `freeze_agent_on_reject`) (`owner` signer only).
9. `close_quarantine` — Closes a resolved `QuarantineRequest` PDA and returns rent SOL to `owner`.
10. `withdraw_owner` — Non-custodial withdrawal of vault tokens back to the `owner` ATA at any time, even while frozen.

---

## 3. Pollar Integration: Isolated Human Owner Onboarding & Funding

Aegis402 integrates **`@pollar/react`** and **`@pollar/solana-wallet-standard-adapter`** inside [`web/src/components/providers/SolanaAndPollarProviders.tsx`](./web/src/components/providers/SolanaAndPollarProviders.tsx) and [`web/src/hooks/useOwnerWallet.tsx`](./web/src/hooks/useOwnerWallet.tsx) as the primary onboarding and funding layer for the isolated human `owner`:

1. **Frictionless Owner Provisioning:** Operators authenticate via **Pollar** (`openPollarLogin`) to provision an embedded Solana owner wallet without browser extensions, or connect standard hardware/browser wallets (`Phantom`, `Solflare`) via Wallet Standard.
2. **Embedded Fiat/Crypto Funding:** Operators can launch Pollar's funding ramp (`openPollarRamp`) directly from the control plane header before deploying policies or funding agent vaults.
3. **Cryptographic Privilege Separation:** The Pollar `owner` wallet signs high-privilege governance instructions (`initialize_vault`, `update_policy`, `set_freeze`, `resolve_quarantine`, `close_quarantine`, `withdraw_owner`), while the autonomous AI agent only ever holds an ephemeral `agent_signer` delegate key.
4. **Zero-Friction Judge Sandbox:** For instant evaluation on Solana Devnet without external accounts, the Connect Modal also includes a 1-click **Devnet Sandbox Signer** paired with a server-side **`100.00 dUSDC` Judge Faucet** (`/api/faucet`) that automatically bootstraps Devnet SOL gas for both `owner` and `agent_signer`.

---

## 4. MCP Server & TypeScript SDK (`@aegis402/mcp`)

Any MCP-compatible agent (**Claude Desktop**, **Cursor**, or custom Node/TypeScript agents) can adopt PDA vault security in two minutes via [`packages/aegis402-mcp`](./packages/aegis402-mcp):

```json
{
  "mcpServers": {
    "aegis402": {
      "command": "npx",
      "args": ["-y", "@aegis402/mcp"],
      "env": {
        "SOLANA_RPC_URL": "https://api.devnet.solana.com",
        "AEGIS402_PROGRAM_ID": "3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB",
        "AEGIS402_VAULT_POLICY": "<YOUR_VAULT_POLICY_PDA>",
        "AEGIS402_AGENT_KEYPAIR": "<PATH_OR_64_BYTE_JSON_ARRAY>"
      }
    }
  }
}
```

Exposed MCP tools:
- `get_vault_status` — Live balance, `isOnCurve == false` check, rolling 24h remaining budget, allowlist, and freeze status.
- `pay_x402_url` — End-to-end `HTTP 402` challenge negotiation, `execute_x402_payment` CPI settlement, and `X-PAYMENT` proof retry.
- `request_quarantine_approval` — On-chain `QuarantineRequest` escalation (`0` tokens moved).

See [`packages/aegis402-mcp/README.md`](./packages/aegis402-mcp/README.md) for full SDK documentation.

---

## 5. Live Red-Team Prompt Injection Arena & Partner Stack

The Next.js Control Plane (`web/`) ships both a real `HTTP 402` merchant verifier (`/api/x402/alpha-feed`) and a live **Red-Team Arena**:

- **HMAC-Hardened `HTTP 402` Merchant (`/api/x402/alpha-feed`):** Issues `2.00 dUSDC` challenges bound to a 32-byte HMAC-SHA256 `invoiceHash` (`300s` TTL), enforces synchronous TOCTOU replay locks, and verifies `PaymentReceipt` PDAs directly on Solana Devnet.
- **Firecrawl Prompt-Injection Vector (`/poisoned-invoice` + `/api/redteam/scrape`):** Scrapes an external supplier invoice containing embedded Indirect Prompt Injection directives (`98.00 dUSDC` treasury drain or stealth `2.00 dUSDC` unlisted-recipient redirect) via **Firecrawl** (with SSRF private-IP guards and a deterministic local DOM extractor fallback).
- **Live Solana Consensus Verdict & Quarantine Queue:** Submits the hijacked `agent_signer` transaction against Solana Devnet to capture deterministic validator rejections (`ExceedsMaxPerTx (6007)` / `RecipientNotWhitelisted (6008)`, `0.00 dUSDC` moved) or parks the transfer inside an on-chain `QuarantineRequest` PDA for isolated owner resolution.
- **ElevenLabs Out-of-Band Voice Alert (`/api/alerts/voice`):** Synthesizes spoken incident alerts via **ElevenLabs** (`eleven_turbo_v2_5`, with browser Web Speech synthesis fallback) so human operators are alerted outside the compromised agent's text channel.
- **Supabase SOC Audit Telemetry (`/api/soc/incidents`):** Streams structured blocked-attack and quarantine resolution records to **Supabase** (with bounded server-memory fallback).

---

## 6. Adversarial Verification Matrix (188 Automated Tests Passing)

| Test Suite | Location | Passing | Coverage |
| :--- | :--- | :--- | :--- |
| **Anchor On-Chain Exploit Suite** | [`anchor/tests/aegis402.ts`](./anchor/tests/aegis402.ts) | `18 / 18` | Direct `.env` SPL bypass (`OwnerMismatch`), `ExceedsMaxPerTx`, `RecipientNotWhitelisted`, `ExceedsDailyCap`, 24h `Clock` reset, replay lock, `WhitelistEntry` `O(1)` PDA, `QuarantineRequest` reject/approve/close, emergency freeze & owner withdrawal. |
| **MCP Unit & Stdio Framing** | [`packages/aegis402-mcp/test`](./packages/aegis402-mcp/test) | `27 / 27` | PDA derivation, `HTTP 402` challenge/header codecs, keypair secret-redaction hardening, and MCP JSON-RPC tool handlers. |
| **Opaque-Box E2E Harness** | [`tests/e2e`](./tests/e2e) | `104 / 104` | Multi-turn live stdio MCP sessions, pairwise policy combinations, Red-Team rejections, and quarantine lifecycles. |
| **Web Control Plane & Security** | [`web/src/__tests__`](./web/src/__tests__) | `39 / 39` | Byte-for-byte Anchor Borsh codec parity, 7 `HTTP 402` spoof/replay vectors, SSRF guards, Pollar/Wallet session flows, and UI state tests. |

---

## 7. Local Reproduction Guide

### Prerequisites
- Node.js `20+`, `pnpm` `9+`
- *(Optional, to rebuild the Rust program from source)*: Rust `1.75+`, Solana CLI `1.18+`, Anchor CLI `0.30.x`

### 1. Run the Web Control Plane & Red-Team Arena (`web/`)
```bash
pnpm install
cp web/.env.example web/.env.local
pnpm --filter @aegis402/web dev
```
Open `http://localhost:3000` (or `-p 3402` if port `3000` is in use). Connect via **Pollar**, **Phantom/Solflare**, or **Devnet Sandbox Signer**, click **Initialize Vault**, click **Mint 100 dUSDC**, test a legitimate `2.00 dUSDC` settlement in **Payments**, and run a live prompt-injection block in **Red-Team**.

### 2. Run All TypeScript, Security & E2E Suites
```bash
pnpm --filter @aegis402/mcp build
pnpm --filter @aegis402/mcp test
pnpm --filter @aegis402/web test
npm --prefix tests/e2e test
```

### 3. Build & Test the Anchor Rust Program (`anchor/`)
```bash
cd anchor
npm install --legacy-peer-deps
anchor build
anchor test
```

---

## 8. Development Timeline & Transparency

Built for the **Dev3pack Global Hackathon (November 2026)**:
- **Nov 23–26, 2026 (Pre-Kickoff R&D & Core Engineering):** Designed the off-curve PDA firewall threat model, implemented and upgraded the 10-instruction Anchor Rust program on Solana Devnet (`3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB`), built the `@aegis402/mcp` SDK/stdio server, and engineered the Next.js Control Plane & Red-Team verification suites.
- **Nov 27–29, 2026 (Hackathon Sprint):** Production cloud deployment, live partner API provisioning (Pollar, QuickNode, Firecrawl, ElevenLabs, Supabase), end-to-end Devnet validation, and submission demo.

---

## License

MIT
