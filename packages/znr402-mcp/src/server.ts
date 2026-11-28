import fs from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Keypair } from "@solana/web3.js";
import { z } from "zod";
import { Znr402Client } from "./client.js";
import { redactSecrets } from "./security.js";
import {
  ZNR402_PROGRAM_ID,
  ZnrConfigError,
  ZnrDestinationAtaMissingError,
  ZnrOnChainError,
  ZnrPolicyViolationError,
  ZnrValidationError,
  type FetchWithZnr402Result,
  type ZnrMode,
} from "./types.js";

export interface CreateZnr402McpServerOptions {
  client?: Znr402Client;
  env?: NodeJS.ProcessEnv;
  name?: string;
  version?: string;
  allowPrivateHosts?: boolean;
  timeoutMs?: number;
  maxResponseBytes?: number;
  onToolRequestSettled?: (requestId: string | number | undefined) => void;
  getRequestAbortSignal?: (
    requestId: string | number | undefined,
  ) => AbortSignal | undefined;
}
export type CreateAegis402McpServerOptions = CreateZnr402McpServerOptions;

function parseBooleanEnv(
  value: string | undefined,
  defaultValue = false,
): boolean {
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
  throw new ZnrConfigError(
    "INVALID_ENV",
    `Invalid boolean environment value "${value}". Expected true/false.`,
  );
}

function parseOptionalPositiveIntEnv(
  value: string | undefined,
  envName: string,
): number | undefined {
  if (value === undefined || value.trim().length === 0) {
    return undefined;
  }
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new ZnrConfigError(
      "INVALID_ENV",
      `Invalid positive integer for ${envName}: "${value}".`,
    );
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new ZnrConfigError(
      "INVALID_ENV",
      `${envName} must be a safe positive integer.`,
    );
  }
  return parsed;
}

export function loadKeypairFromEnvValue(raw: string): Keypair {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new ZnrConfigError(
      "INVALID_KEYPAIR",
      "ZNR402_AGENT_KEYPAIR must not be empty.",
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
      throw new ZnrConfigError(
        "INVALID_KEYPAIR",
        `Failed to read ZNR402_AGENT_KEYPAIR file (${errCode}). Provide a valid keypair file path or a 64-byte JSON array.`,
      );
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonContent);
  } catch {
    throw new ZnrConfigError(
      "INVALID_KEYPAIR",
      "ZNR402_AGENT_KEYPAIR must contain a JSON array of 64 secret key bytes.",
    );
  }

  if (
    !Array.isArray(parsed) ||
    parsed.length !== 64 ||
    !parsed.every(
      (n) => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 255,
    )
  ) {
    throw new ZnrConfigError(
      "INVALID_KEYPAIR",
      "ZNR402_AGENT_KEYPAIR must be a 64-element byte array.",
    );
  }

  try {
    return Keypair.fromSecretKey(Uint8Array.from(parsed));
  } catch (err: unknown) {
    throw new ZnrConfigError(
      "INVALID_KEYPAIR",
      `Invalid Solana keypair secret bytes: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export function createClientFromEnv(
  env: NodeJS.ProcessEnv,
  options: {
    requireAgentKeypair: boolean;
    vaultPolicyOverride?: string;
    allowPrivateHosts?: boolean;
    timeoutMs?: number;
    maxResponseBytes?: number;
  },
): Znr402Client {
  const rpcUrl =
    env.SOLANA_RPC_URL?.trim() ||
    env.NEXT_PUBLIC_SOLANA_RPC_URL?.trim() ||
    "https://api.devnet.solana.com";

  const programId =
    env.ZNR402_PROGRAM_ID?.trim() ||
    env.NEXT_PUBLIC_ZNR402_PROGRAM_ID?.trim() ||
    env.AEGIS402_PROGRAM_ID?.trim() ||
    env.NEXT_PUBLIC_AEGIS402_PROGRAM_ID?.trim() ||
    ZNR402_PROGRAM_ID.toBase58();

  const vaultPolicy =
    options.vaultPolicyOverride?.trim() ||
    env.ZNR402_VAULT_POLICY?.trim() ||
    env.AEGIS402_VAULT_POLICY?.trim() ||
    undefined;

  const owner =
    env.ZNR402_OWNER?.trim() ||
    env.ZNR402_OWNER_PUBKEY?.trim() ||
    env.AEGIS402_OWNER?.trim() ||
    env.AEGIS402_OWNER_PUBKEY?.trim() ||
    undefined;

  const rawVaultName =
    env.ZNR402_VAULT_NAME !== undefined && env.ZNR402_VAULT_NAME.length > 0
      ? env.ZNR402_VAULT_NAME
      : env.AEGIS402_VAULT_NAME;
  if (
    !vaultPolicy &&
    rawVaultName !== undefined &&
    rawVaultName.length > 0 &&
    rawVaultName.trim().length === 0
  ) {
    throw new ZnrValidationError(
      "INVALID_VAULT_NAME",
      "ZNR402_VAULT_NAME must not be whitespace-only.",
    );
  }
  const vaultName =
    rawVaultName !== undefined && rawVaultName.trim().length > 0
      ? rawVaultName
      : undefined;

  if (!vaultPolicy && (!owner || !vaultName)) {
    throw new ZnrConfigError(
      "MISSING_CONFIG",
      "Vault configuration is missing. Set ZNR402_VAULT_POLICY or both ZNR402_OWNER and ZNR402_VAULT_NAME.",
    );
  }

  // Lazy-load agent keypair ONLY when signing is required (R2-M6)
  let agentKeypair: Keypair | undefined;
  if (options.requireAgentKeypair) {
    const rawKeypair =
      env.ZNR402_AGENT_KEYPAIR?.trim() || env.AEGIS402_AGENT_KEYPAIR?.trim();
    if (rawKeypair) {
      agentKeypair = loadKeypairFromEnvValue(rawKeypair);
    } else {
      throw new ZnrConfigError(
        "MISSING_CONFIG",
        "ZNR402_AGENT_KEYPAIR is required to sign on-chain transactions.",
      );
    }
  }

  const rawAutoQuarantine =
    env.ZNR402_AUTO_QUARANTINE ?? env.AEGIS402_AUTO_QUARANTINE;
  const autoQuarantineFlag = parseBooleanEnv(rawAutoQuarantine, false);
  const rawMode = (env.ZNR402_MODE ?? env.AEGIS402_MODE)?.trim();

  let defaultMode: ZnrMode = autoQuarantineFlag
    ? "auto-quarantine"
    : "enforce";
  if (rawMode) {
    if (
      rawMode !== "enforce" &&
      rawMode !== "auto-quarantine" &&
      rawMode !== "red-team"
    ) {
      throw new ZnrConfigError(
        "INVALID_ENV",
        `Invalid ZNR402_MODE "${rawMode}". Expected "enforce", "auto-quarantine", or "red-team".`,
      );
    }
    defaultMode = rawMode;
  }

  const createMissingDestinationAta = parseBooleanEnv(
    env.ZNR402_CREATE_MISSING_ATA ?? env.AEGIS402_CREATE_MISSING_ATA,
    false,
  );

  const allowPrivateHosts =
    options.allowPrivateHosts ??
    parseBooleanEnv(
      env.ZNR402_ALLOW_PRIVATE_HOSTS ?? env.AEGIS402_ALLOW_PRIVATE_HOSTS,
      false,
    );

  const timeoutMs =
    options.timeoutMs ??
    parseOptionalPositiveIntEnv(
      env.ZNR402_HTTP_TIMEOUT_MS ?? env.AEGIS402_HTTP_TIMEOUT_MS,
      "ZNR402_HTTP_TIMEOUT_MS",
    );

  const maxResponseBytes =
    options.maxResponseBytes ??
    parseOptionalPositiveIntEnv(
      env.ZNR402_MAX_RESPONSE_BYTES ?? env.AEGIS402_MAX_RESPONSE_BYTES,
      "ZNR402_MAX_RESPONSE_BYTES",
    );

  return new Znr402Client({
    rpcUrl,
    programId,
    vaultPolicy,
    owner,
    vaultName,
    agentKeypair,
    defaultMode,
    createMissingDestinationAta,
    allowPrivateHosts,
    timeoutMs,
    maxResponseBytes,
  });
}

function serializeErrorResult(err: unknown, rpcUrl?: string) {
  if (err instanceof ZnrConfigError) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: true,
            code: err.code,
            message: redactSecrets(err.message, rpcUrl),
          }),
        },
      ],
      isError: true,
    };
  }
  if (err instanceof ZnrValidationError) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: true,
            code: err.code,
            message: redactSecrets(err.message, rpcUrl),
          }),
        },
      ],
      isError: true,
    };
  }
  if (err instanceof ZnrPolicyViolationError) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: true,
            code: err.code,
            violation: err.violation,
            message: redactSecrets(err.message, rpcUrl),
          }),
        },
      ],
      isError: true,
    };
  }
  if (err instanceof ZnrDestinationAtaMissingError) {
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
            message: redactSecrets(err.message, rpcUrl),
          }),
        },
      ],
      isError: true,
    };
  }
  if (err instanceof ZnrOnChainError) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: true,
            code: err.errorCode,
            errorNumber: err.errorNumber,
            vector: err.vector,
            logs: err.logs.map((l) => redactSecrets(l, rpcUrl)),
            message: redactSecrets(err.message, rpcUrl),
          }),
        },
      ],
      isError: true,
    };
  }

  const rawMsg = err instanceof Error ? err.message : String(err);
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({
          error: true,
          code: "INTERNAL_ERROR",
          message: redactSecrets(rawMsg, rpcUrl),
        }),
      },
    ],
    isError: true,
  };
}

function stripResponseForJson(result: FetchWithZnr402Result) {
  const { response: _unusedResponse, ...serializable } = result;
  return serializable;
}

function combineOptionalSignals(
  a?: AbortSignal,
  b?: AbortSignal,
): AbortSignal | undefined {
  if (a && b) {
    return AbortSignal.any([a, b]);
  }
  return a ?? b;
}

export function createZnr402McpServer(
  options: CreateZnr402McpServerOptions = {},
): McpServer {
  const env = options.env ?? process.env;
  const server = new McpServer({
    name: options.name ?? "znr402-mcp",
    version: options.version ?? "0.1.0",
  });

  const getConfiguredRpcUrl = (client?: Znr402Client): string | undefined =>
    client?.rpcUrl ||
    env.SOLANA_RPC_URL?.trim() ||
    env.NEXT_PUBLIC_SOLANA_RPC_URL?.trim() ||
    undefined;

  const resolveAllowPrivateHosts = (): boolean => {
    if (options.allowPrivateHosts !== undefined) {
      return options.allowPrivateHosts;
    }
    const rawEnvVal =
      env.ZNR402_ALLOW_PRIVATE_HOSTS ?? env.AEGIS402_ALLOW_PRIVATE_HOSTS;
    if (rawEnvVal !== undefined && rawEnvVal.trim().length > 0) {
      return parseBooleanEnv(rawEnvVal, false);
    }
    if (options.client !== undefined) {
      return options.client.allowPrivateHosts;
    }
    return false;
  };

  const resolveClient = (params: {
    requireAgentKeypair: boolean;
    vaultPolicyOverride?: string;
    allowPrivateHosts?: boolean;
  }): { client: Znr402Client; ephemeral: boolean } => {
    if (options.client) {
      return { client: options.client, ephemeral: false };
    }
    return {
      client: createClientFromEnv(env, {
        ...params,
        timeoutMs: options.timeoutMs,
        maxResponseBytes: options.maxResponseBytes,
      }),
      ephemeral: true,
    };
  };

  server.registerTool(
    "get_vault_status",
    {
      title: "Get ZNR402 Vault Status",
      description:
        "Fetch live ZNR402 PDA vault dUSDC balance, 24-hour rolling remaining budget, recipient allowlist, and emergency freeze state.",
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
    async (args, extra) => {
      let client: Znr402Client | undefined;
      let ephemeral = false;
      try {
        const resolved = resolveClient({
          requireAgentKeypair: false,
          vaultPolicyOverride: args.vaultPolicy,
        });
        client = resolved.client;
        ephemeral = resolved.ephemeral;
        const requestSignal = combineOptionalSignals(
          extra?.signal,
          options.getRequestAbortSignal?.(extra?.requestId),
        );
        const status = await client.getVaultStatus(args.vaultPolicy, {
          signal: requestSignal,
        });
        return {
          content: [{ type: "text", text: JSON.stringify(status, null, 2) }],
          isError: false,
        };
      } catch (err: unknown) {
        return serializeErrorResult(err, getConfiguredRpcUrl(client));
      } finally {
        if (ephemeral && client) {
          try {
            await client.close();
          } catch {
            // Preserve original tool result/error on disposal failure.
          }
        }
        options.onToolRequestSettled?.(extra?.requestId);
      }
    },
  );

  server.registerTool(
    "pay_x402_url",
    {
      title: "Pay x402 URL via ZNR402 Firewall",
      description:
        "Fetch an HTTP/HTTPS resource protected by an x402 payment challenge through the ZNR402 on-chain PDA firewall, settling compliant requests with an X-PAYMENT proof or optionally quarantining / red-testing violations.",
      inputSchema: {
        url: z
          .string()
          .min(1)
          .describe("Target HTTP/HTTPS x402 resource URL"),
        method: z
          .preprocess(
            (val) =>
              typeof val === "string" ? val.trim().toUpperCase() : val,
            z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]),
          )
          .optional()
          .describe("HTTP method (default GET)"),
        headers: z
          .record(z.string(), z.string())
          .optional()
          .describe("Optional HTTP request headers"),
        body: z
          .string()
          .optional()
          .describe("Optional HTTP request body string (disallowed for GET/HEAD)"),
        vaultPolicy: z
          .string()
          .min(32)
          .max(44)
          .optional()
          .describe(
            "Optional base58 VaultPolicy PDA address override. Defaults to configured vault.",
          ),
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
        timeoutMs: z
          .number()
          .int()
          .safe()
          .positive()
          .max(120_000)
          .optional()
          .describe("Optional HTTP request timeout in milliseconds"),
      },
    },
    async (args, extra) => {
      let client: Znr402Client | undefined;
      let ephemeral = false;
      try {
        const method = (args.method ?? "GET").toUpperCase();
        if (
          (method === "GET" || method === "HEAD") &&
          args.body !== undefined
        ) {
          throw new ZnrValidationError(
            "INVALID_HTTP_REQUEST",
            `HTTP ${method} requests cannot include a request body.`,
          );
        }

        const allowPrivateHosts = resolveAllowPrivateHosts();
        const resolved = resolveClient({
          requireAgentKeypair: true,
          vaultPolicyOverride: args.vaultPolicy,
          allowPrivateHosts,
        });
        client = resolved.client;
        ephemeral = resolved.ephemeral;

        const requestSignal = combineOptionalSignals(
          extra?.signal,
          options.getRequestAbortSignal?.(extra?.requestId),
        );

        const result = await client.fetchWithZnr402(
          args.url,
          {
            method,
            headers: args.headers,
            body: args.body,
            signal: requestSignal,
          },
          {
            autoQuarantine: args.autoQuarantine,
            redTeam: args.redTeam,
            redTeamVector: args.redTeamVector,
            quarantineReason: args.quarantineReason,
            vaultPolicyOverride: args.vaultPolicy,
            allowPrivateHosts,
            timeoutMs: args.timeoutMs ?? options.timeoutMs,
            maxResponseBytes: options.maxResponseBytes,
          },
        );
        const payload = stripResponseForJson(result);
        const isToolError =
          result.outcome === "policy_blocked" ||
          ((result.outcome === "passthrough" || result.outcome === "settled") &&
            !result.ok);
        return {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
          isError: isToolError,
        };
      } catch (err: unknown) {
        return serializeErrorResult(err, getConfiguredRpcUrl(client));
      } finally {
        if (ephemeral && client) {
          try {
            await client.close();
          } catch {
            // Preserve original tool result/error on disposal failure.
          }
        }
        options.onToolRequestSettled?.(extra?.requestId);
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
            z.number().int().safe().positive(),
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
          .union([
            z.string().regex(/^\d+$/),
            z.number().int().safe().positive(),
          ])
          .optional()
          .describe(
            "Optional explicit u64 request ID (>= 1); defaults to next sequential vault quarantine ID",
          ),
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
    async (args, extra) => {
      let client: Znr402Client | undefined;
      let ephemeral = false;
      try {
        const resolved = resolveClient({
          requireAgentKeypair: true,
          vaultPolicyOverride: args.vaultPolicy,
        });
        client = resolved.client;
        ephemeral = resolved.ephemeral;
        const requestSignal = combineOptionalSignals(
          extra?.signal,
          options.getRequestAbortSignal?.(extra?.requestId),
        );
        const result = await client.requestQuarantineApproval({
          proposedRecipient: args.proposedRecipient,
          amount: args.amount,
          reason: args.reason,
          invoiceHash: args.invoiceHash,
          resourceUri: args.resourceUri,
          requestId: args.requestId,
          vaultPolicyOverride: args.vaultPolicy,
          signal: requestSignal,
        });
        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          isError: false,
        };
      } catch (err: unknown) {
        return serializeErrorResult(err, getConfiguredRpcUrl(client));
      } finally {
        if (ephemeral && client) {
          try {
            await client.close();
          } catch {
            // Preserve original tool result/error on disposal failure.
          }
        }
        options.onToolRequestSettled?.(extra?.requestId);
      }
    },
  );

  return server;
}
export { createZnr402McpServer as createAegis402McpServer };
