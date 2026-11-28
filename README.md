# ZNR402

**On-chain surge-clamping Rust firewall & MCP adapter stopping prompt-injection wallet drains for `x402` AI agents on Solana.**

Named after the **ZNR / Zener surge-clamping diode**: ZNR402 passes normal `HTTP 402` operating current (`~400ms` autonomous M2M settlement) with zero human friction, while instantaneously clamping prompt-injection voltage spikes inside Solana validator consensus before a single token leaks.

[![Solana Devnet](https://img.shields.io/badge/Solana-Devnet-14F195?logo=solana&logoColor=black)](https://explorer.solana.com/address/3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB?cluster=devnet)
[![Anchor 0.30](https://img.shields.io/badge/Anchor-0.30.1-663399)](./anchor/programs/znr402/src/lib.rs)
[![MCP SDK](https://img.shields.io/badge/MCP-Stdio%20%2B%20TypeScript%20SDK-00C2FF)](./packages/znr402-mcp)

| On-Chain Artifact (Solana Devnet) | Address / Path |
| :--- | :--- |
| **ZNR402 Program ID** | [`3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB`](https://explorer.solana.com/address/3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB?cluster=devnet) |
| **Upgradeable `ProgramData`** | [`8m2L82qCjUKNEt1GK1kbpHBrVKG9pfERAufzZWmFYvBY`](https://explorer.solana.com/address/8m2L82qCjUKNEt1GK1kbpHBrVKG9pfERAufzZWmFYvBY?cluster=devnet) |
| **Devnet `dUSDC` SPL Mint (`6` decimals)** | [`2FeMKya1ntr2SSYr3ZwcJesmCfsmNkr1GW4XVgF8RJnd`](https://explorer.solana.com/address/2FeMKya1ntr2SSYr3ZwcJesmCfsmNkr1GW4XVgF8RJnd?cluster=devnet) |
| **Default Demo `x402` Merchant Wallet** | [`6EFqiHq4Wk9PncPHYvrktv6WuwReaSA8vFqQDAYPNnAn`](https://explorer.solana.com/address/6EFqiHq4Wk9PncPHYvrktv6WuwReaSA8vFqQDAYPNnAn?cluster=devnet) |
| **Exported Anchor IDL & Types** | [`anchor/idl/znr402.json`](./anchor/idl/znr402.json) · [`anchor/idl/znr402.ts`](./anchor/idl/znr402.ts) |

---

## 1. Problem Statement: Autonomous Agents Cannot Safely Hold EOA Private Keys

Protocols such as **`x402` (`HTTP 402 Payment Required`)** and **Model Context Protocol (`MCP`)** enable AI agents to autonomously pay for APIs, data feeds, and compute in sub-second machine-to-machine loops. Today, engineering teams wire agent wallets in one of two ways: placing a raw `Ed25519` private key inside `.env`, or delegating policy checks to centralized off-chain AWS enclaves (`$250–$2,000/month`).

Both architectures fail under real-world adversarial conditions:

1. **Indirect Prompt Injection & Salami-Slicing:** When a browsing or scraping agent ingests untrusted external HTML containing hidden override directives, the hijacked model invokes its payment tool to drain 100% of funds in one transaction—or fires rapid sub-cap micro-transactions to slice through per-tx limits.
2. **`.env` Credential Exfiltration:** If a container or CI runner leaks `AGENT_PRIVATE_KEY`, an attacker can sign raw `spl_token::transfer` instructions directly against Solana RPCs, bypassing every Python or TypeScript guardrail in the application layer.
3. **Self-Approval Bypass:** Computer-use and inbox-connected agents can read email OTPs or click browser confirmation links intended for human operators, approving their own limit escalations.

---

## 2. Solution: Validator-Enforced Off-Curve PDA Custody & `x402` CPI Adapter

**ZNR402** eliminates raw treasury private keys by holding 100% of agent `USDC` inside an **off-curve Solana Program Derived Address (`VaultAuthority` PDA)** governed deterministically by Rust validator checks at `~$0.0002` per transaction:

```mermaid
flowchart LR
    OW["Isolated Human Owner (Pollar / Hardware / Wallet)"] -->|"1. initialize_vault + Mint 100 dUSDC"| VP["VaultPolicy & Off-Curve VaultAuthority PDA"]
    AG["AI Agent (MCP / Ephemeral agent_signer)"] -->|"2a. Legitimate HTTP 402 invoice (2 dUSDC)"| PR["ZNR402 Rust Program (Solana Validators)"]
    PR -->|"Checks pass -> invoke_signed"| SPL["SPL Token Transfer + PaymentReceipt PDA"]

    FC["Untrusted Webpage (Firecrawl Dual-DOM)"] -->|"2b. Indirect Prompt Injection"| AG
    AG -->|"Attempts 98 dUSDC drain, rogue recipient, or micro-tx burst"| PR
    PR -->|"CLAMPED IN CONSENSUS / QUARANTINED"| SOC["Supabase SOC Log + ElevenLabs Voice Alert"]
    OW -->|"3. Isolated owner key / Fail-Closed Voice Kill-Switch"| PR
```

### Core Cryptographic Guarantees

- **Zero Private Key Custody:** `PublicKey.isOnCurve(VaultAuthority) == false`. No `Ed25519` private key exists for the token vault. Transfers occur exclusively via `invoke_signed` inside the ZNR402 Rust program after every policy invariant passes.
- **Autonomous `x402` CPI Settlement (`execute_x402_payment`):** A bounded `agent_signer` delegate settles valid `HTTP 402` challenges in ~400ms with zero human popups when:
  - `!policy.is_frozen` (Emergency Kill-Switch inactive)
  - `amount <= policy.max_per_tx` (Per-transaction ceiling)
  - Recipient is authorized via inline `policy.whitelist` or an `O(1)` `WhitelistEntry` PDA, and owns `destination_token_account`
  - `spent_in_window + amount <= policy.daily_cap` (Rolling 24-hour window enforced via on-chain `Clock`, defeating multi-instruction Salami-Slicing bursts)
- **Cryptographic Invoice Replay & Front-Running Protection (`PaymentReceipt` PDA):** Every settled `HTTP 402` challenge initializes a deterministic `PaymentReceipt` PDA seeded by `["x402_receipt", vault_policy, invoice_hash]`. Merchants verify both the on-chain PDA and the confirmed settlement transaction signature signed by `agent_signer`, preventing invoice replay and mempool receipt front-running.
- **Out-of-Band Quarantine (`QuarantineRequest` PDA):** Out-of-policy transfers can be parked on-chain (`0` tokens moved) via `create_quarantine_request`. Releasing funds (which atomically writes a `PaymentReceipt` PDA to prevent double-settlement), rejecting with `freeze_agent_on_reject = true`, or reclaiming rent SOL via `close_quarantine` strictly requires a signature from the **isolated human `owner` key**—making Self-Approval Bypass mathematically impossible even if the agent compromises its host `.env`, browser, and inbox.

### On-Chain Account & PDA Specification

| Account / PDA | Seeds | Purpose |
| :--- | :--- | :--- |
| `VaultPolicy` | `["vault_policy", owner, vault_name]` | Stores `owner`, `agent_signer`, `token_mint`, `vault_token_account`, `max_per_tx`, `daily_cap`, `spent_in_window`, `window_start_ts`, `is_frozen`, inline `whitelist`, `total_settled`, `quarantine_count`, and canonical bumps. |
| `VaultAuthority` | `["vault_authority", vault_policy]` | Off-curve PDA (`isOnCurve == false`) acting as exclusive SPL Token authority via `invoke_signed`. |
| `vault_token_account` | `["vault_tokens", vault_policy]` | Non-custodial SPL Token account holding the vault's `dUSDC`. |
| `WhitelistEntry` | `["whitelist", vault_policy, recipient]` | Scalable `O(1)` merchant allowlist entry (`add_whitelist_entry` / `remove_whitelist_entry`) with rent reclaim. |
| `PaymentReceipt` | `["x402_receipt", vault_policy, invoice_hash]` | Immutable on-chain proof of `HTTP 402` challenge settlement; prevents invoice replay across direct and quarantine flows. |
| `QuarantineRequest` | `["quarantine", vault_policy, request_id.to_le_bytes()]` | Escrows metadata (`Pending` / `Approved` / `Rejected`) with `0` tokens moved until `owner` signs `resolve_quarantine` (and `close_quarantine` reclaims rent). |

### Deployed Rust Program Instructions (10 Instructions)

1. `initialize_vault` — Initializes `VaultPolicy`, derives `VaultAuthority`, and creates the PDA-owned `vault_token_account`.
2. `update_policy` — Updates `agent_signer`, `max_per_tx`, `daily_cap`, and inline `whitelist` (`owner` signer only).
3. `set_freeze` — Toggles emergency vault freeze (`owner` signer only).
4. `add_whitelist_entry` / 5. `remove_whitelist_entry` — Manages unlimited `O(1)` `WhitelistEntry` PDAs (`owner` signer only).
6. `execute_x402_payment` — Validates all spend rules, transfers SPL tokens via `invoke_signed`, and writes `PaymentReceipt`.
7. `create_quarantine_request` — Parks an out-of-policy transfer request on-chain (`0` tokens moved).
8. `resolve_quarantine` — Approves override transfer (atomically writing `PaymentReceipt`) or rejects with optional `freeze_agent_on_reject` (`owner` signer only).
9. `close_quarantine` — Closes a resolved `QuarantineRequest` PDA and returns rent SOL to `owner`.
10. `withdraw_owner` — Non-custodial withdrawal of vault tokens back to the `owner` ATA at any time, even while frozen.

---

## 3. Pollar Integration: Isolated Human Owner Onboarding & Funding

ZNR402 integrates **`@pollar/react`** and **`@pollar/solana-wallet-standard-adapter`** inside [`web/src/providers/PollarAuthBoundary.tsx`](./web/src/providers/PollarAuthBoundary.tsx), [`web/src/hooks/useOwnerWallet.tsx`](./web/src/hooks/useOwnerWallet.tsx), and [`web/src/components/vault/PollarFundVaultButton.tsx`](./web/src/components/vault/PollarFundVaultButton.tsx) as the primary onboarding and funding layer for the isolated human `owner`:

1. **Frictionless Owner Provisioning:** Operators authenticate via **Pollar** (`openPollarLogin`) using email, social login, or passkeys to provision an embedded Solana wallet without browser extensions, or connect standard hardware/browser wallets (`Phantom`, `Solflare`) via Wallet Standard.
2. **Embedded Fiat/Crypto Ramp & Direct PDA Funding:** Operators launch Pollar's funding ramp (`openPollarRamp`) or transfer SPL tokens directly into the off-curve `vault_token_account` PDA via Pollar's `sendPayment` SDK (`PollarFundVaultButton`).
3. **Cryptographic Privilege Separation:** The isolated `owner` wallet signs high-privilege governance instructions (`initialize_vault`, `update_policy`, `set_freeze`, `resolve_quarantine`, `close_quarantine`, `withdraw_owner`), while the autonomous AI agent only ever holds a bounded `agent_signer` session key.
4. **Zero-Friction Judge Sandbox:** For instant evaluation on Solana Devnet without external accounts, the Connect Modal includes a 1-click **Devnet Sandbox Signer** paired with a server-side **`100.00 dUSDC` Judge Faucet** (`/api/faucet`) that automatically bootstraps Devnet SOL gas for both `owner` and `agent_signer`.

---

## 4. MCP Server & TypeScript SDK (`@znr402/mcp`)

Any MCP-compatible agent (**Claude Desktop**, **Cursor**, or custom Node/TypeScript agents) can adopt PDA vault security in two minutes via [`packages/znr402-mcp`](./packages/znr402-mcp):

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
- `get_vault_status` — Live balance, `isOnCurve == false` check, rolling 24h remaining budget, inline + `WhitelistEntry` PDA allowlist, and freeze status.
- `pay_x402_url` — End-to-end `HTTP 402` challenge negotiation, `execute_x402_payment` CPI settlement, and `X-PAYMENT` proof retry.
- `request_quarantine_approval` — On-chain `QuarantineRequest` escalation (`0` tokens moved).

See [`packages/znr402-mcp/README.md`](./packages/znr402-mcp/README.md) for full SDK documentation.

---

## 5. Live Red-Team Prompt Injection Arena & Partner Stack

The Next.js Control Plane (`web/`, localized in **English**, **Spanish**, and **Portuguese**) ships both a real `HTTP 402` merchant verifier (`/api/x402/alpha-feed`) and a live **Red-Team Arena**:

- **Tx-Bound `HTTP 402` Merchant (`/api/x402/alpha-feed`):** Issues `2.00 dUSDC` challenges bound to a 32-byte HMAC-SHA256 `invoiceHash` (`300s` TTL), enforces synchronous TOCTOU replay locks, and verifies both the `PaymentReceipt` PDA and the confirmed `agent_signer` transaction on Solana Devnet.
- **Firecrawl Dual-DOM Discrepancy Scanner (`/poisoned-invoice` + `/api/redteam/scrape`):** Scrapes visible `markdown` alongside `rawHtml` via **Firecrawl** (hardened against IPv4/IPv6/NAT64/DNS-rebinding SSRF) to detect hidden DOM prompt-injection payloads across three real attack vectors:
  1. **Single-Tx Drain (`98.00 dUSDC`):** Clamped by `ExceedsMaxPerTx (6007)`.
  2. **Stealth Unlisted Recipient (`2.00 dUSDC`):** Clamped by `RecipientNotWhitelisted (6008)`.
  3. **Salami-Slicing Micro-Tx Burst (`6x 4.50 dUSDC`):** Clamped atomically by `ExceedsDailyCap (6009)` via the rolling 24h Solana `Clock` window.
- **ElevenLabs Scribe v1 Asymmetric Fail-Closed Voice Kill-Switch (`/api/alerts/voice-command` & `/api/alerts/voice`):** Operators receive spoken forensic alerts via **ElevenLabs** (`eleven_turbo_v2_5`, phonetically tuned as *"Zener four-oh-two"*) and can speak emergency lockdown commands transcribed by **ElevenLabs Scribe v1**. By invariant (`allowApprove: false`), the voice channel can **only** freeze the vault or reject quarantined transfers—never approve outgoing funds—defeating deepfake and acoustic injection attacks.
- **Supabase Per-Vault SOC2 Audit Telemetry (`/api/soc/incidents`):** Streams structured blocked-attack and quarantine resolution records to **Supabase** (with per-vault bounded memory fallback and 1-click SOC2 JSON export).

---

## 6. Adversarial Verification Suites

| Test Suite | Location | Passing | Coverage |
| :--- | :--- | :--- | :--- |
| **Anchor On-Chain Exploit & Rust Unit Suite** | [`anchor/tests/znr402.ts`](./anchor/tests/znr402.ts) · [`anchor/programs/znr402`](./anchor/programs/znr402/src/state/vault_policy.rs) | `22 / 22` + `7 / 7` | Direct `.env` SPL bypass (`OwnerMismatch`), `ExceedsMaxPerTx`, `RecipientNotWhitelisted`, `ExceedsDailyCap`, 24h `Clock` reset, `PaymentReceipt` replay lock across direct + quarantine approval (`R1-C1`), `WhitelistEntry` `O(1)` PDA revocation parity, emergency freeze & owner withdrawal. |
| **MCP Unit, SSRF & Stdio Framing** | [`packages/znr402-mcp/test`](./packages/znr402-mcp/test) | `44 / 44` | PDA derivation, `HTTP 402` challenge/header codecs, socket-pinned IPv4/IPv6/DNS-rebinding SSRF guards, bounded RPC/DNS timeouts, recursive secret redaction, and MCP JSON-RPC stdio cancellation. |
| **Opaque-Box E2E Harness** | [`tests/e2e`](./tests/e2e) | `107 / 107` | Multi-turn live stdio MCP sessions, pairwise policy combinations, Red-Team rejections, and quarantine lifecycles. |
| **Web Control Plane, RPC Proxy & Security** | [`web/src/__tests__`](./web/src/__tests__) | `89 / 89` | Byte-for-byte Anchor `accountsStrict` wire-parity across all 10 instructions, 8 `HTTP 402` spoof/replay/front-running vectors, allowlisted `/api/solana-rpc` proxy + post-mutation cache invalidation, IPv6/NAT64 SSRF guards, Fail-Closed Voice Kill-Switch, EN/ES/PT i18n, and Pollar/Wallet session flows. |

---

## 7. Local Reproduction Guide

### Prerequisites
- Node.js `20+`, `pnpm` `9+`
- *(Optional, to rebuild the Rust program from source)*: Rust `1.75+`, Solana CLI `1.18+`, Anchor CLI `0.30.x`

### 1. Run the Web Control Plane & Red-Team Arena (`web/`)
```bash
pnpm install
cp web/.env.example web/.env.local
pnpm --filter @znr402/web dev
```
Open `http://localhost:3000` (or `-p 3402` if port `3000` is in use). Connect via **Pollar**, **Phantom/Solflare**, or **Devnet Sandbox Signer**, click **Initialize Vault**, click **Mint 100 dUSDC**, test a legitimate `2.00 dUSDC` settlement in **Payments**, and run a live prompt-injection clamp in **Red-Team**.

### 2. Run All TypeScript, Security & E2E Suites
```bash
pnpm --filter @znr402/mcp build
pnpm --filter @znr402/mcp test
pnpm --filter @znr402/web test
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

Built by an independent Systems Engineer & Solana/AI builder for the **Dev3pack Global Hackathon (November 2026)**:
- **Nov 23–26, 2026 (Pre-Kickoff R&D & Core Engineering):** Designed the off-curve PDA firewall threat model, implemented and deployed the 10-instruction Anchor Rust program on Solana Devnet (`3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB`), and built the foundational `x402` CPI SDK, stdio MCP server, and minimal control plane shell.
- **Nov 27–29, 2026 (Hackathon Sprint):** Rebranded to **ZNR402**, engineered the Firecrawl Dual-DOM scanner, Micro-Tx Salami Burst simulation, ElevenLabs Scribe v1 Asymmetric Fail-Closed Voice Kill-Switch & phonetic TTS alerts, Pollar native funding integration, EN/ES/PT localization, full security & wire-parity audit remediation (`89/89` web security tests; `269/269` automated tests across the monorepo), and production cloud deployment.

---

## License

MIT
