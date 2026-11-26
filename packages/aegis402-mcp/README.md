# `@aegis402/mcp`

TypeScript `x402` (`HTTP 402 Payment Required`) CPI client SDK and runnable Model Context Protocol (`MCP`) stdio server for the **Aegis402** on-chain Rust PDA firewall on Solana.

- **Deployed Solana Devnet Program ID:** `3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB`

---

## Why `@aegis402/mcp` Exists

Standard `x402` and Solana agent toolkits expect an `Ed25519` private key holding funds directly in an EOA token account. Moving treasury funds into an **off-curve Solana Program Derived Address (`VaultAuthority` PDA)** eliminates single-key wallet drains, but breaks standard `spl_token::transfer` callers.

`@aegis402/mcp` bridges `HTTP 402` challenges and MCP-compatible agents (Claude Desktop, Cursor, custom Node/TypeScript runtimes) directly to Aegis402's on-chain instructions:

1. **`get_vault_status`** — Reads live `VaultPolicy` limits, `dUSDC` vault balance, rolling 24-hour remaining budget (`Clock`), merchant allowlist, freeze state, and verify-off-curve status (`isOnCurve == false`).
2. **`pay_x402_url`** — Requests an `HTTP 402` protected URL, parses the cryptographic `invoiceHash` challenge, executes `execute_x402_payment` via the bounded `agent_signer` session key, writes an immutable `PaymentReceipt` PDA on Solana, and retries the HTTP request with a base64 `X-PAYMENT` proof header. Supports automatic `QuarantineRequest` fallback (`autoQuarantine: true`) and validator-rejection auditing (`redTeam: true`).
3. **`request_quarantine_approval`** — Parks an out-of-policy or unwhitelisted transfer inside an on-chain `QuarantineRequest` PDA (`0` tokens moved) for isolated human `owner` review.

---

## Quickstart: Claude Desktop / Cursor MCP Server

Build the workspace package from the repository root:

```bash
pnpm install
pnpm --filter @aegis402/mcp build
```

Add the stdio server to your `claude_desktop_config.json` or `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "aegis402": {
      "command": "node",
      "args": ["/absolute/path/to/aegis402/packages/aegis402-mcp/dist/cli.js"],
      "env": {
        "SOLANA_RPC_URL": "https://api.devnet.solana.com",
        "AEGIS402_PROGRAM_ID": "3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB",
        "AEGIS402_VAULT_POLICY": "<YOUR_VAULT_POLICY_PDA>",
        "AEGIS402_AGENT_KEYPAIR": "/path/to/agent-session-keypair.json"
      }
    }
  }
}
```

### Environment Variables

| Variable | Required | Description |
| :--- | :--- | :--- |
| `SOLANA_RPC_URL` | Optional | Solana RPC endpoint (defaults to `https://api.devnet.solana.com`). |
| `AEGIS402_PROGRAM_ID` | Optional | Deployed Aegis402 program ID (defaults to `3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB`). |
| `AEGIS402_VAULT_POLICY` | Conditional | Base58 `VaultPolicy` PDA address (required unless `AEGIS402_OWNER_PUBKEY` + `AEGIS402_VAULT_NAME` are provided). |
| `AEGIS402_OWNER_PUBKEY` | Conditional | Human `owner` base58 public key used to deterministically derive `VaultPolicy`. |
| `AEGIS402_VAULT_NAME` | Conditional | UTF-8 vault identifier (`1..=32` bytes) paired with `AEGIS402_OWNER_PUBKEY`. |
| `AEGIS402_AGENT_KEYPAIR` | For writes | Path to a 64-byte Solana keypair JSON file or inline JSON byte array for the bounded `agent_signer` delegate. |
| `AEGIS402_MODE` | Optional | Default execution mode: `"enforce"` (default), `"auto-quarantine"`, or `"red-team"`. |
| `AEGIS402_AUTO_QUARANTINE` | Optional | Set `"true"` to automatically park policy-violating `402` challenges in `QuarantineRequest` PDAs. |

---

## Programmatic TypeScript SDK Usage

```ts
import { Aegis402Client, deriveVaultAddresses } from "@aegis402/mcp";
import { Keypair, PublicKey } from "@solana/web3.js";

const owner = new PublicKey("<OWNER_WALLET_PUBKEY>");
const { vaultPolicy, vaultAuthority, isOffCurve } = deriveVaultAddresses(
  owner,
  "prod-agent-01",
);
console.assert(isOffCurve === true, "VaultAuthority must be off-curve");

const client = new Aegis402Client({
  rpcUrl: "https://api.devnet.solana.com",
  vaultPolicy,
  agentKeypair: Keypair.fromSecretKey(Uint8Array.from(/* 64-byte session key */ [])),
});

const response = await client.fetchWithAegis402(
  "http://localhost:3402/api/x402/alpha-feed",
  undefined,
  { autoQuarantine: true },
);

console.log(response.outcome, response.settlement?.receiptPda);
```

---

## Testing

```bash
# Unit & stdio JSON-RPC framing suite (27/27 tests)
pnpm --filter @aegis402/mcp test

# Full opaque-box E2E SDK & MCP stdio harness (104/104 tests)
npm --prefix ../../tests/e2e test
```
