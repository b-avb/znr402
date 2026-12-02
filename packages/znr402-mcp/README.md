# `@znr402/mcp`

TypeScript `x402` (`HTTP 402 Payment Required`) CPI client SDK and runnable Model Context Protocol (`MCP`) stdio server for the **ZNR402** on-chain Rust PDA firewall on Solana.

- **Deployed Solana Devnet Program ID:** `3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB`

---

## Why `@znr402/mcp` Exists

Standard `x402` and Solana agent toolkits expect an `Ed25519` private key holding funds directly in an EOA token account. Moving treasury funds into an **off-curve Solana Program Derived Address (`VaultAuthority` PDA)** eliminates single-key wallet drains, but breaks standard `spl_token::transfer` callers.

`@znr402/mcp` bridges `HTTP 402` challenges and MCP-compatible agents (Claude Desktop, Cursor, custom Node/TypeScript runtimes) directly to ZNR402's on-chain instructions:

1. **`get_vault_status`** — Reads live `VaultPolicy` limits, `dUSDC` / `Token-2022` vault balance, remaining 24-hour budget (resets after `> 24h` without payments via `Clock` or immediately via owner `reset_daily_window`), inline + `WhitelistEntry` PDA merchant allowlist (including v2 `89`-byte per-merchant `maxPerTx` sub-caps in `merchantCaps`), freeze state, and off-curve status (`isOnCurve == false`).
2. **`pay_x402_url`** — Validates the target HTTP(S) URL against SSRF, requests an `HTTP 402` protected resource (`redirect: "error"`, bounded streaming body reads, configurable timeout), parses the cryptographic `invoiceHash` challenge, auto-detects `SPL Token` vs. `Token-2022` (`PYUSD` / `USDG`) mints, executes `execute_x402_payment` via the bounded `agent_signer` session key (enforcing global `max_per_tx` and per-merchant `O(1)` sub-caps `6029 ExceedsMerchantCap`), writes an immutable `PaymentReceipt` PDA on Solana, and retries the HTTP request with a base64 `X-PAYMENT` proof header. Supports automatic `QuarantineRequest` fallback (`autoQuarantine: true`) and validator-rejection auditing (`redTeam: true`).
3. **`request_quarantine_approval`** — Parks an out-of-policy or unwhitelisted transfer inside an on-chain `QuarantineRequest` PDA (`0` tokens moved) for isolated human `owner` review.

---

## Quickstart: Claude Desktop / Cursor MCP Server

Add the published `@znr402/mcp` stdio server directly to your `claude_desktop_config.json` or `.cursor/mcp.json` (or point `"command": "node"` to `./packages/znr402-mcp/dist/cli.js` after running `pnpm --filter @znr402/mcp build`):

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
        "ZNR402_AGENT_KEYPAIR": "/path/to/agent-session-keypair.json"
      }
    }
  }
}
```

### Environment Variables

*(Legacy `AEGIS402_*` environment variables are automatically supported as fallbacks when `ZNR402_*` is unset.)*

| Variable | Required | Description |
| :--- | :--- | :--- |
| `SOLANA_RPC_URL` | Optional | Solana RPC endpoint (defaults to `https://api.devnet.solana.com`; redacted in all errors). |
| `ZNR402_PROGRAM_ID` | Optional | Deployed ZNR402 program ID (defaults to `3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB`). |
| `ZNR402_VAULT_POLICY` | Conditional | Base58 `VaultPolicy` PDA address (required unless `ZNR402_OWNER` + `ZNR402_VAULT_NAME` are provided). |
| `ZNR402_OWNER` | Conditional | Human `owner` base58 public key used to deterministically derive `VaultPolicy`. |
| `ZNR402_VAULT_NAME` | Conditional | Non-whitespace UTF-8 vault identifier (`1..=32` bytes) paired with `ZNR402_OWNER`. |
| `ZNR402_AGENT_KEYPAIR` | For writes | Path to a 64-byte Solana keypair JSON file or inline JSON byte array for the bounded `agent_signer` delegate. |
| `ZNR402_MODE` | Optional | Default execution mode: `"enforce"` (default), `"auto-quarantine"`, or `"red-team"`. |
| `ZNR402_AUTO_QUARANTINE` | Optional | Set `"true"` to automatically park policy-violating `402` challenges in `QuarantineRequest` PDAs. |
| `ZNR402_ALLOW_PRIVATE_HOSTS` | Optional | Set `"true"` only in local development/test harnesses targeting `127.0.0.1`/`localhost` (defaults to `"false"`). |
| `ZNR402_HTTP_TIMEOUT_MS` | Optional | HTTP request timeout in milliseconds (defaults to `15000`). |

---

## Programmatic TypeScript SDK Usage

```ts
import { Znr402Client, deriveVaultAddresses } from "@znr402/mcp";
import { Keypair, PublicKey } from "@solana/web3.js";

const owner = new PublicKey("<OWNER_WALLET_PUBKEY>");
const { vaultPolicy, vaultAuthority, isOffCurve } = deriveVaultAddresses(
  owner,
  "prod-agent-01",
);
console.assert(isOffCurve === true, "VaultAuthority must be off-curve");

const client = new Znr402Client({
  rpcUrl: "https://api.devnet.solana.com",
  vaultPolicy,
  agentKeypair: Keypair.fromSecretKey(Uint8Array.from(/* 64-byte session key */ [])),
});

const response = await client.fetchWithZnr402(
  "https://merchant.example/api/x402/alpha-feed",
  undefined,
  { autoQuarantine: true },
);

console.log(response.outcome, response.settlement?.receiptPda);
```

---

## Testing

```bash
# Unit, security & stdio JSON-RPC framing suite
npm --prefix packages/znr402-mcp test

# Full opaque-box E2E SDK & MCP stdio harness
npm --prefix tests/e2e test
```
