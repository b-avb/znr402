import fs from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Keypair } from "@solana/web3.js";
import { z } from "zod";
import { Aegis402Client } from "./client.js";
import {
  AEGIS402_PROGRAM_ID,
  AegisConfigError,
  AegisDestinationAtaMissingError,
  AegisOnChainError,
  AegisPolicyViolationError,
  AegisValidationError,
  type AegisMode,
  type FetchWithAegis402Result,
} from "./types.js";

export interface CreateAegis402McpServerOptions {
  client?: Aegis402Client;
  env?: NodeJS.ProcessEnv;
  name?: string;
  version?: string;
}

function parseBooleanEnv(value: string | undefined, defaultValue = false): boolean {
  if (value === undefined || value.trim().length === 0) {
    return defaultValue;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1" || normalized === "yes") {
    return true;
  }
  if (normalized === "false" || normalized === "0" || normalized === "no") {
    return false;
  }
  throw new AegisConfigError(
    "INVALID_ENV",
    `Invalid boolean environment value "${value}". Expected true/false.`,
  );
}

export function loadKeypairFromEnvValue(raw: string): Keypair {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new AegisConfigError(
      "INVALID_KEYPAIR",
      "AEGIS402_AGENT_KEYPAIR must not be empty.",
    );
  }

  let jsonContent = trimmed;
  if (!trimmed.startsWith("[")) {
    try {
      jsonContent = fs.readFileSync(trimmed, "utf8");
    } catch (err: unknown) {
      const errCode =
        typeof err === "object" && err !== null && "code" in err
          ? String((err as { code?: unknown }).code ?? "READ_ERROR")
          : "READ_ERROR";
      throw new AegisConfigError(
        "INVALID_KEYPAIR",
        `Failed to read AEGIS402_AGENT_KEYPAIR file (${errCode}). Provide a valid keypair file path or a 64-byte JSON array.`,
      );
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonContent);
  } catch {
    throw new AegisConfigError(
      "INVALID_KEYPAIR",
      "AEGIS402_AGENT_KEYPAIR must contain a JSON array of 64 secret key bytes.",
    );
  }

  if (
    !Array.isArray(parsed) ||
    parsed.length !== 64 ||
    !parsed.every(
      (n) => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 255,
    )
  ) {
    throw new AegisConfigError(
      "INVALID_KEYPAIR",
      "AEGIS402_AGENT_KEYPAIR must be a 64-element byte array.",
    );
  }

  try {
    return Keypair.fromSecretKey(Uint8Array.from(parsed));
  } catch (err: unknown) {
    throw new AegisConfigError(
      "INVALID_KEYPAIR",
      `Invalid Solana keypair secret bytes: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export function createClientFromEnv(
  env: NodeJS.ProcessEnv,
  options: { requireAgentKeypair: boolean; vaultPolicyOverride?: string },
): Aegis402Client {
  const rpcUrl =
    env.SOLANA_RPC_URL?.trim() ||
    env.NEXT_PUBLIC_SOLANA_RPC_URL?.trim() ||
    "https://api.devnet.solana.com";

  const programId =
    env.AEGIS402_PROGRAM_ID?.trim() ||
    env.NEXT_PUBLIC_AEGIS402_PROGRAM_ID?.trim() ||
    AEGIS402_PROGRAM_ID.toBase58();

  const vaultPolicy =
    options.vaultPolicyOverride?.trim() ||
    env.AEGIS402_VAULT_POLICY?.trim() ||
    undefined;
  const owner = env.AEGIS402_OWNER_PUBKEY?.trim() || undefined;
  const vaultName = env.AEGIS402_VAULT_NAME?.trim() || undefined;

  if (!vaultPolicy && (!owner || !vaultName)) {
    throw new AegisConfigError(
      "MISSING_CONFIG",
      "Vault configuration is missing. Set AEGIS402_VAULT_POLICY or both AEGIS402_OWNER_PUBKEY and AEGIS402_VAULT_NAME.",
    );
  }

  let agentKeypair: Keypair | undefined;
  const rawKeypair = env.AEGIS402_AGENT_KEYPAIR?.trim();
  if (rawKeypair) {
    agentKeypair = loadKeypairFromEnvValue(rawKeypair);
  } else if (options.requireAgentKeypair) {
    throw new AegisConfigError(
      "MISSING_CONFIG",
      "AEGIS402_AGENT_KEYPAIR is required to sign on-chain transactions.",
    );
  }

  const autoQuarantineFlag = parseBooleanEnv(
    env.AEGIS402_AUTO_QUARANTINE,
    false,
  );
  const rawMode = env.AEGIS402_MODE?.trim();
  let defaultMode: AegisMode = autoQuarantineFlag
    ? "auto-quarantine"
    : "enforce";
  if (rawMode) {
    if (
      rawMode !== "enforce" &&
      rawMode !== "auto-quarantine" &&
      rawMode !== "red-team"
    ) {
      throw new AegisConfigError(
        "INVALID_ENV",
        `Invalid AEGIS402_MODE "${rawMode}". Expected "enforce", "auto-quarantine", or "red-team".`,
      );
    }
    defaultMode = rawMode;
  }

  const createMissingDestinationAta = parseBooleanEnv(
    env.AEGIS402_CREATE_MISSING_ATA,
    false,
  );

  return new Aegis402Client({
    rpcUrl,
    programId,
    vaultPolicy,
    owner,
    vaultName,
    agentKeypair,
    defaultMode,
    createMissingDestinationAta,
  });
}

function serializeErrorResult(err: unknown) {
  if (err instanceof AegisConfigError) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: true,
            code: err.code,
            message: err.message,
          }),
        },
      ],
      isError: true,
    };
  }
  if (err instanceof AegisValidationError) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: true,
            code: err.code,
            message: err.message,
          }),
        },
      ],
      isError: true,
    };
  }
  if (err instanceof AegisPolicyViolationError) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: true,
            code: err.code,
            violation: err.violation,
            message: err.message,
          }),
        },
      ],
      isError: true,
    };
  }
  if (err instanceof AegisDestinationAtaMissingError) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: true,
            code: err.code,
            recipient: err.recipient,
            mint: err.mint,
            expectedAta: err.expectedAta,
            message: err.message,
          }),
        },
      ],
      isError: true,
    };
  }
  if (err instanceof AegisOnChainError) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: true,
            code: err.errorCode,
            errorNumber: err.errorNumber,
            vector: err.vector,
            logs: err.logs,
            message: err.message,
          }),
        },
      ],
      isError: true,
    };
  }

  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({
          error: true,
          code: "INTERNAL_ERROR",
          message: err instanceof Error ? err.message : String(err),
        }),
      },
    ],
    isError: true,
  };
}

function stripResponseForJson(result: FetchWithAegis402Result) {
  const { response: _unusedResponse, ...serializable } = result;
  return serializable;
}

export function createAegis402McpServer(
  options: CreateAegis402McpServerOptions = {},
): McpServer {
  const env = options.env ?? process.env;
  const server = new McpServer({
    name: options.name ?? "aegis402-mcp",
    version: options.version ?? "0.1.0",
  });

  const resolveClient = (params: {
    requireAgentKeypair: boolean;
    vaultPolicyOverride?: string;
  }): { client: Aegis402Client; ephemeral: boolean } => {
    if (options.client) {
      return { client: options.client, ephemeral: false };
    }
    return { client: createClientFromEnv(env, params), ephemeral: true };
  };

  server.registerTool(
    "get_vault_status",
    {
      title: "Get Aegis402 Vault Status",
      description:
        "Fetch live Aegis402 PDA vault dUSDC balance, 24-hour rolling remaining budget, recipient allowlist, and emergency freeze state.",
      inputSchema: {
        vaultPolicy: z
          .string()
          .min(32)
          .max(44)
          .optional()
          .describe(
            "Optional base58 VaultPolicy PDA address override. Defaults to configured vault.",
          ),
      },
    },
    async (args) => {
      let client: Aegis402Client | undefined;
      let ephemeral = false;
      try {
        const resolved = resolveClient({
          requireAgentKeypair: false,
          vaultPolicyOverride: args.vaultPolicy,
        });
        client = resolved.client;
        ephemeral = resolved.ephemeral;
        const status = await client.getVaultStatus(args.vaultPolicy);
        return {
          content: [{ type: "text", text: JSON.stringify(status, null, 2) }],
          isError: false,
        };
      } catch (err: unknown) {
        return serializeErrorResult(err);
      } finally {
        if (ephemeral && client) {
          try {
            await client.close();
          } catch {
            // Preserve original tool result/error on disposal failure.
          }
        }
      }
    },
  );

  server.registerTool(
    "pay_x402_url",
    {
      title: "Pay x402 URL via Aegis402 Firewall",
      description:
        "Fetch an HTTP/HTTPS resource protected by an x402 payment challenge through the Aegis402 on-chain PDA firewall, settling compliant requests with an X-PAYMENT proof or optionally quarantining / red-testing violations.",
      inputSchema: {
        url: z.string().url().describe("Target HTTP/HTTPS x402 resource URL"),
        method: z
          .enum(["GET", "POST", "PUT", "PATCH", "DELETE"])
          .optional()
          .describe("HTTP method (default GET)"),
        headers: z
          .record(z.string(), z.string())
          .optional()
          .describe("Optional HTTP request headers"),
        body: z.string().optional().describe("Optional HTTP request body string"),
        autoQuarantine: z
          .boolean()
          .optional()
          .describe(
            "Park out-of-policy requests in Quarantine PDA instead of failing",
          ),
        redTeam: z
          .boolean()
          .optional()
          .describe(
            "Bypass client pre-check and submit on-chain to capture validator rejection",
          ),
        redTeamVector: z
          .enum(["program", "raw-spl"])
          .optional()
          .describe("Red-Team attack vector ('program' or 'raw-spl')"),
        quarantineReason: z
          .string()
          .optional()
          .describe("Optional quarantine reason (truncated to 128 UTF-8 bytes)"),
      },
    },
    async (args) => {
      let client: Aegis402Client | undefined;
      let ephemeral = false;
      try {
        const resolved = resolveClient({ requireAgentKeypair: true });
        client = resolved.client;
        ephemeral = resolved.ephemeral;
        const result = await client.fetchWithAegis402(
          args.url,
          {
            method: args.method ?? "GET",
            headers: args.headers,
            body: args.body,
          },
          {
            autoQuarantine: args.autoQuarantine,
            redTeam: args.redTeam,
            redTeamVector: args.redTeamVector,
            quarantineReason: args.quarantineReason,
          },
        );
        const payload = stripResponseForJson(result);
        return {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
          isError: result.outcome === "policy_blocked",
        };
      } catch (err: unknown) {
        return serializeErrorResult(err);
      } finally {
        if (ephemeral && client) {
          try {
            await client.close();
          } catch {
            // Preserve original tool result/error on disposal failure.
          }
        }
      }
    },
  );

  server.registerTool(
    "request_quarantine_approval",
    {
      title: "Request Quarantine Approval",
      description:
        "Park an out-of-policy x402 invoice in an on-chain QuarantineRequest PDA (0 tokens moved) for isolated out-of-band human owner approval.",
      inputSchema: {
        proposedRecipient: z
          .string()
          .min(32)
          .max(44)
          .describe("Base58 Solana wallet public key of the proposed recipient"),
        amount: z
          .union([
            z
              .string()
              .regex(
                /^\d+$/,
                "Must be a positive integer string in base token units",
              ),
            z.number().int().positive(),
          ])
          .describe(
            "Payment amount in base token units (e.g. 25000000 for 25.00 dUSDC)",
          ),
        reason: z
          .string()
          .min(1)
          .describe(
            "Reason for out-of-band human owner review (max 128 UTF-8 bytes)",
          ),
        invoiceHash: z
          .string()
          .optional()
          .describe(
            "Optional 64-char hex hash or string to SHA-256 into 32-byte invoice hash",
          ),
        resourceUri: z
          .string()
          .optional()
          .describe("Optional x402 resource URI"),
        requestId: z
          .union([z.string().regex(/^\d+$/), z.number().int().nonnegative()])
          .optional()
          .describe(
            "Optional explicit u64 request ID; defaults to next sequential vault quarantine ID",
          ),
      },
    },
    async (args) => {
      let client: Aegis402Client | undefined;
      let ephemeral = false;
      try {
        const resolved = resolveClient({ requireAgentKeypair: true });
        client = resolved.client;
        ephemeral = resolved.ephemeral;
        const result = await client.requestQuarantineApproval({
          proposedRecipient: args.proposedRecipient,
          amount: args.amount,
          reason: args.reason,
          invoiceHash: args.invoiceHash,
          resourceUri: args.resourceUri,
          requestId: args.requestId,
        });
        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          isError: false,
        };
      } catch (err: unknown) {
        return serializeErrorResult(err);
      } finally {
        if (ephemeral && client) {
          try {
            await client.close();
          } catch {
            // Preserve original tool result/error on disposal failure.
          }
        }
      }
    },
  );

  return server;
}
