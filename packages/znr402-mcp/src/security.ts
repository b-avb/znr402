import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { Keypair } from "@solana/web3.js";
import { ZnrValidationError } from "./types.js";

const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_64B_KEY_CANDIDATE_REGEX = /\b[1-9A-HJ-NP-Za-km-z]{80,95}\b/g;
const JSON_64_BYTE_ARRAY_REGEX =
  /\[\s*(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\s*,\s*){63}(?:25[0-5]|2[0-4]\d|1?\d?\d)\s*\]/g;

const SECRET_QUERY_PARAM_REGEX =
  /([?&](?:api[-_]?key|token|access[-_]?token|refresh[-_]?token|id[-_]?token|auth|auth[-_]?token|authorization|key|secret|client[-_]?secret|sig|signature|password|passwd|pwd|jwt|session|session[-_]?id|bearer|x[-_]?api[-_]?key)=)([^&#\s"']+)/gi;

const SENSITIVE_QUERY_KEY_SET = new Set([
  "api-key",
  "api_key",
  "apikey",
  "token",
  "access_token",
  "access-token",
  "refresh_token",
  "refresh-token",
  "id_token",
  "id-token",
  "auth",
  "auth_token",
  "auth-token",
  "authorization",
  "key",
  "secret",
  "client_secret",
  "client-secret",
  "sig",
  "signature",
  "password",
  "passwd",
  "pwd",
  "jwt",
  "session",
  "session_id",
  "session-id",
  "bearer",
  "x-api-key",
  "x_api_key",
]);

function decodeBase58Strict(encoded: string): Uint8Array | null {
  if (encoded.length === 0) {
    return null;
  }
  let leadingZeros = 0;
  for (let i = 0; i < encoded.length && encoded[i] === "1"; i++) {
    leadingZeros += 1;
  }
  let num = 0n;
  for (let i = 0; i < encoded.length; i++) {
    const idx = BASE58_ALPHABET.indexOf(encoded[i]!);
    if (idx === -1) {
      return null;
    }
    num = num * 58n + BigInt(idx);
  }
  const beBytes: number[] = [];
  while (num > 0n) {
    beBytes.push(Number(num & 0xffn));
    num >>= 8n;
  }
  beBytes.reverse();
  const out = new Uint8Array(leadingZeros + beBytes.length);
  for (let i = 0; i < beBytes.length; i++) {
    out[leadingZeros + i] = beBytes[i]!;
  }
  return out;
}

function isBase58SolanaPrivateKey(candidate: string): boolean {
  const decoded = decodeBase58Strict(candidate);
  if (!decoded || decoded.byteLength !== 64) {
    return false;
  }
  try {
    Keypair.fromSecretKey(decoded);
    return true;
  } catch {
    return false;
  }
}

export function isSensitiveQueryParamKey(rawKey: string): boolean {
  let decoded = rawKey;
  try {
    decoded = decodeURIComponent(rawKey);
  } catch {
    // Keep raw key on malformed percent-encoding.
  }
  return SENSITIVE_QUERY_KEY_SET.has(decoded.trim().toLowerCase());
}

export function safeStringify(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (value instanceof Error) {
    return value.message || value.name || "Error";
  }
  const seen = new WeakSet<object>();
  try {
    const serialized = JSON.stringify(value, (_key, current: unknown) => {
      if (typeof current === "bigint") {
        return current.toString(10);
      }
      if (typeof current === "object" && current !== null) {
        if (seen.has(current)) {
          return "[Circular]";
        }
        seen.add(current);
      }
      return current;
    });
    return serialized ?? String(value);
  } catch {
    try {
      return String(value);
    } catch {
      return "[Unserializable]";
    }
  }
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function replaceLiteralAll(
  haystack: string,
  needle: string,
  replacement: string,
): string {
  if (!needle || needle.length < 3) {
    return haystack;
  }
  return haystack.replace(new RegExp(escapeRegExp(needle), "g"), replacement);
}

const NON_SECRET_RPC_TOKENS = new Set([
  "rpc",
  "api",
  "solana",
  "devnet",
  "testnet",
  "mainnet",
  "mainnet-beta",
  "true",
  "false",
]);

export function redactSecrets(text: string, rpcUrl?: string): string {
  if (!text) {
    return text;
  }
  let redacted = text;

  const trimmedRpc = rpcUrl?.trim();
  if (trimmedRpc && trimmedRpc.length > 0) {
    redacted = replaceLiteralAll(redacted, trimmedRpc, "[REDACTED_RPC_URL]");

    // Extract userinfo, path, and query tokens even if rpcUrl has a malformed port or root ?query
    const schemeMatch = /^(?:https?|wss?):\/\/([^/?#\s]+)([/?][^\s"']*)?$/i.exec(
      trimmedRpc,
    );
    if (schemeMatch) {
      const authority = schemeMatch[1] ?? "";
      const atIdx = authority.lastIndexOf("@");
      if (atIdx > 0) {
        const userInfo = authority.slice(0, atIdx);
        redacted = replaceLiteralAll(redacted, userInfo, "[REDACTED]");
        const parts = userInfo.split(":");
        for (let idx = 0; idx < parts.length; idx++) {
          const part = parts[idx]!;
          const minLen = idx > 0 ? 3 : 4;
          if (
            part.length >= minLen &&
            !NON_SECRET_RPC_TOKENS.has(part.toLowerCase())
          ) {
            redacted = replaceLiteralAll(redacted, part, "[REDACTED]");
          }
        }
      }

      const pathAndQuery = schemeMatch[2] ?? "";
      if (pathAndQuery && pathAndQuery !== "/") {
        redacted = replaceLiteralAll(redacted, pathAndQuery, "[REDACTED]");
        const [rawPath = "", rawQuery = ""] = pathAndQuery.split("?", 2);
        if (rawPath && rawPath !== "/") {
          redacted = replaceLiteralAll(redacted, rawPath, "/[REDACTED]");
          for (const seg of rawPath.split("/")) {
            if (
              seg.length >= 4 &&
              !/^v\d+$/i.test(seg) &&
              !NON_SECRET_RPC_TOKENS.has(seg.toLowerCase())
            ) {
              redacted = replaceLiteralAll(redacted, seg, "[REDACTED]");
            }
          }
        }
        if (rawQuery) {
          for (const pair of rawQuery.split("&")) {
            if (pair.length >= 4) {
              redacted = replaceLiteralAll(redacted, pair, "[REDACTED]");
            }
            const eqIdx = pair.indexOf("=");
            const val = eqIdx >= 0 ? pair.slice(eqIdx + 1) : pair;
            if (
              val.length >= 3 &&
              !NON_SECRET_RPC_TOKENS.has(val.toLowerCase())
            ) {
              redacted = replaceLiteralAll(redacted, val, "[REDACTED]");
            }
          }
        }
      }
    }
  }

  // Redact 64-byte JSON secret key arrays
  redacted = redacted.replace(JSON_64_BYTE_ARRAY_REGEX, "[REDACTED_KEYPAIR]");

  // Redact base58-encoded 64-byte Ed25519 keypair secret keys (without matching tx signatures)
  redacted = redacted.replace(BASE58_64B_KEY_CANDIDATE_REGEX, (candidate) =>
    isBase58SolanaPrivateKey(candidate) ? "[REDACTED_KEYPAIR]" : candidate,
  );

  // Strip userinfo from any embedded HTTP/WS URLs
  redacted = redacted.replace(
    /((?:https?|wss?):\/\/)([^/@\s"']+)@/gi,
    "$1[REDACTED]@",
  );

  // Redact sensitive query parameters anywhere in the text
  redacted = redacted.replace(SECRET_QUERY_PARAM_REGEX, "$1[REDACTED]");

  // Redact non-root path or root query segments on embedded HTTP/WS URLs in error messages
  redacted = redacted.replace(
    /((?:https?|wss?):\/\/[^\s/"'<>?]+)((?:\/|\?)[^\s"'<>]+)/gi,
    (_full, origin: string, pathPart: string) => {
      if (pathPart === "/") {
        return `${origin}/`;
      }
      if (pathPart.startsWith("?")) {
        return `${origin}?[REDACTED]`;
      }
      return `${origin}/[REDACTED]`;
    },
  );

  // Redact relative API versioned token paths such as /v2/<secret-token>
  redacted = redacted.replace(
    /(\/v\d+\/)([A-Za-z0-9._~-]{8,})/gi,
    "$1[REDACTED]",
  );

  return redacted;
}

export function sanitizeErrorSecrets(
  err: unknown,
  rpcUrl?: string,
  seen = new WeakSet<object>(),
): unknown {
  if (typeof err === "string") {
    return redactSecrets(err, rpcUrl);
  }
  if (err === null || typeof err !== "object") {
    return err;
  }
  if (seen.has(err)) {
    return err;
  }
  seen.add(err);

  if (err instanceof Error) {
    const redactedMessage = redactSecrets(err.message, rpcUrl);
    const hasCause = "cause" in err && err.cause !== undefined;
    const sanitizedCause = hasCause
      ? sanitizeErrorSecrets(err.cause, rpcUrl, seen)
      : undefined;

    if (
      redactedMessage === err.message &&
      (!hasCause || sanitizedCause === err.cause)
    ) {
      return err;
    }

    if (err instanceof ZnrValidationError) {
      return new ZnrValidationError(err.code, redactedMessage);
    }

    const cloned = new Error(
      redactedMessage,
      hasCause ? { cause: sanitizedCause } : undefined,
    );
    cloned.name = err.name;
    if ("code" in err && (err as { code?: unknown }).code !== undefined) {
      (cloned as { code?: unknown }).code = (err as { code?: unknown }).code;
    }
    return cloned;
  }

  return err;
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) {
      return null;
    }
    octets.push(n);
  }
  return [octets[0]!, octets[1]!, octets[2]!, octets[3]!];
}

export function isPublicIpv4Octets(
  a: number,
  b: number,
  c: number,
  _d: number,
): boolean {
  // 0.0.0.0/8 ("this" network)
  if (a === 0) return false;
  // 10.0.0.0/8 (RFC 1918)
  if (a === 10) return false;
  // 100.64.0.0/10 (CGNAT RFC 6598)
  if (a === 100 && b >= 64 && b <= 127) return false;
  // 127.0.0.0/8 (Loopback)
  if (a === 127) return false;
  // 169.254.0.0/16 (Link-local & Cloud Metadata 169.254.169.254)
  if (a === 169 && b === 254) return false;
  // 172.16.0.0/12 (RFC 1918)
  if (a === 172 && b >= 16 && b <= 31) return false;
  // 192.0.0.0/24 (IETF Protocol Assignments)
  if (a === 192 && b === 0 && c === 0) return false;
  // 192.168.0.0/16 (RFC 1918)
  if (a === 192 && b === 168) return false;
  // 198.18.0.0/15 (RFC 2544 Benchmarking)
  if (a === 198 && (b === 18 || b === 19)) return false;
  // 224.0.0.0/4 (Multicast) & 240.0.0.0/4 (Reserved / Broadcast)
  if (a >= 224) return false;

  return true;
}

function parseIpv6Hextets(rawIpv6: string): number[] | null {
  const withoutBrackets = rawIpv6.replace(/^\[|\]$/g, "");
  // Scoped zone IDs (e.g. fe80::1%eth0) are strictly link-local
  if (withoutBrackets.includes("%")) {
    return null;
  }

  let working = withoutBrackets;
  // Convert trailing embedded IPv4 dotted-quad into two 16-bit hex groups
  const lastColon = working.lastIndexOf(":");
  if (lastColon !== -1 && working.slice(lastColon + 1).includes(".")) {
    const ipv4Part = working.slice(lastColon + 1);
    const octets = parseIpv4Octets(ipv4Part);
    if (!octets) {
      return null;
    }
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    working = `${working.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const doubleColonParts = working.split("::");
  if (doubleColonParts.length > 2) {
    return null;
  }

  const parseGroupList = (segment: string): number[] | null => {
    if (segment.length === 0) {
      return [];
    }
    const items = segment.split(":");
    const nums: number[] = [];
    for (const item of items) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(item)) {
        return null;
      }
      nums.push(Number.parseInt(item, 16));
    }
    return nums;
  };

  if (doubleColonParts.length === 2) {
    const left = parseGroupList(doubleColonParts[0]!);
    const right = parseGroupList(doubleColonParts[1]!);
    if (!left || !right || left.length + right.length >= 8) {
      return null;
    }
    const zeroFill = new Array<number>(8 - left.length - right.length).fill(0);
    return [...left, ...zeroFill, ...right];
  }

  const full = parseGroupList(working);
  if (!full || full.length !== 8) {
    return null;
  }
  return full;
}

function checkEmbeddedIpv4Hextets(hi: number, lo: number): boolean {
  const a = (hi >>> 8) & 0xff;
  const b = hi & 0xff;
  const c = (lo >>> 8) & 0xff;
  const d = lo & 0xff;
  return isPublicIpv4Octets(a, b, c, d);
}

export function isPublicIpAddress(ipLiteral: string): boolean {
  const unbracketed = ipLiteral.replace(/^\[|\]$/g, "");
  if (unbracketed.includes("%")) {
    return false;
  }

  const ipVersion = net.isIP(unbracketed);
  if (ipVersion === 4) {
    const octets = parseIpv4Octets(unbracketed);
    if (!octets) {
      return false;
    }
    return isPublicIpv4Octets(octets[0], octets[1], octets[2], octets[3]);
  }

  if (ipVersion === 6 || ipLiteral.startsWith("[")) {
    const h = parseIpv6Hextets(unbracketed);
    if (!h || h.length !== 8) {
      return false;
    }
    const [h0, h1, h2, h3, h4, h5, h6, h7] = h as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];

    // Unspecified ::/128
    if (h.every((v) => v === 0)) return false;
    // Loopback ::1/128
    if (
      h0 === 0 &&
      h1 === 0 &&
      h2 === 0 &&
      h3 === 0 &&
      h4 === 0 &&
      h5 === 0 &&
      h6 === 0 &&
      h7 === 1
    ) {
      return false;
    }
    // Unique local fc00::/7
    if ((h0 & 0xfe00) === 0xfc00) return false;
    // Link-local fe80::/10
    if ((h0 & 0xffc0) === 0xfe80) return false;
    // Deprecated site-local fec0::/10
    if ((h0 & 0xffc0) === 0xfec0) return false;
    // Multicast ff00::/8
    if ((h0 & 0xff00) === 0xff00) return false;
    // Discard-only 100::/64
    if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) return false;
    // Documentation 2001:db8::/32
    if (h0 === 0x2001 && h1 === 0x0db8) return false;

    // IPv4-mapped ::ffff:0:0/96
    if (
      h0 === 0 &&
      h1 === 0 &&
      h2 === 0 &&
      h3 === 0 &&
      h4 === 0 &&
      h5 === 0xffff
    ) {
      return checkEmbeddedIpv4Hextets(h6, h7);
    }

    // RFC 2765 IPv4-translated ::ffff:0:0:0/96
    if (
      h0 === 0 &&
      h1 === 0 &&
      h2 === 0 &&
      h3 === 0 &&
      h4 === 0xffff &&
      h5 === 0
    ) {
      return checkEmbeddedIpv4Hextets(h6, h7);
    }

    // IPv4-compatible ::/96
    if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
      return checkEmbeddedIpv4Hextets(h6, h7);
    }

    // NAT64 Well-Known Prefix 64:ff9b::/96 & Local-Use 64:ff9b:1::/48
    if (
      h0 === 0x0064 &&
      h1 === 0xff9b &&
      ((h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) || h2 === 0x0001)
    ) {
      return checkEmbeddedIpv4Hextets(h6, h7);
    }

    // 6to4 2002::/16
    if (h0 === 0x2002) {
      return checkEmbeddedIpv4Hextets(h1, h2);
    }

    return true;
  }

  return false;
}

function isBlockedHostnameLabel(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.+$/, "");
  if (
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal") ||
    lower === "metadata.google.internal" ||
    lower === "instance-data"
  ) {
    return true;
  }
  return false;
}

export interface ResolvedTargetAddress {
  address: string;
  family: 4 | 6;
}

export interface ResolvedTargetHttpUrl {
  url: URL;
  resolvedAddresses: ResolvedTargetAddress[];
}

const DEFAULT_DNS_LOOKUP_TIMEOUT_MS = 2_500;

export async function validateTargetHttpUrlWithRecords(
  rawUrl: string,
  options?: {
    allowPrivateHosts?: boolean;
    skipDnsLookup?: boolean;
    dnsTimeoutMs?: number;
  },
): Promise<ResolvedTargetHttpUrl> {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    throw new ZnrValidationError(
      "INVALID_URL",
      "Target URL must be a non-empty http:// or https:// URL.",
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new ZnrValidationError(
      "INVALID_URL",
      `Invalid target URL: "${redactSecrets(rawUrl)}".`,
    );
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ZnrValidationError(
      "INVALID_URL",
      `Unsupported URL scheme "${parsed.protocol}" (only http: and https: are allowed).`,
    );
  }

  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new ZnrValidationError(
      "INVALID_URL",
      "Target URL must not contain embedded userinfo credentials.",
    );
  }

  const hostname = parsed.hostname;
  if (!hostname) {
    throw new ZnrValidationError(
      "INVALID_URL",
      "Target URL must include a valid hostname.",
    );
  }

  if (options?.allowPrivateHosts === true) {
    return { url: parsed, resolvedAddresses: [] };
  }

  if (isBlockedHostnameLabel(hostname)) {
    throw new ZnrValidationError(
      "SSRF_BLOCKED",
      `Target host "${hostname}" is blocked by SSRF policy (loopback/internal host).`,
    );
  }

  const unbracketed = hostname.replace(/^\[|\]$/g, "");
  const ipVersion = net.isIP(unbracketed);
  if (
    hostname.startsWith("[") ||
    ipVersion !== 0 ||
    unbracketed.includes("%")
  ) {
    if (!isPublicIpAddress(hostname)) {
      throw new ZnrValidationError(
        "SSRF_BLOCKED",
        `Target IP "${hostname}" is blocked by SSRF policy (private, loopback, link-local, or reserved range).`,
      );
    }
    const family: 4 | 6 = ipVersion === 6 || hostname.startsWith("[") ? 6 : 4;
    return {
      url: parsed,
      resolvedAddresses: [{ address: unbracketed, family }],
    };
  }

  const resolvedAddresses: ResolvedTargetAddress[] = [];
  if (!options?.skipDnsLookup) {
    const dnsTimeoutMs =
      options?.dnsTimeoutMs !== undefined &&
      Number.isFinite(options.dnsTimeoutMs) &&
      options.dnsTimeoutMs > 0
        ? Math.floor(options.dnsTimeoutMs)
        : DEFAULT_DNS_LOOKUP_TIMEOUT_MS;

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const records = await Promise.race([
        dns.lookup(hostname, { all: true, verbatim: true }),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            reject(
              new ZnrValidationError(
                "REQUEST_TIMEOUT",
                `DNS lookup for "${hostname}" timed out after ${dnsTimeoutMs}ms (fail-closed SSRF policy).`,
              ),
            );
          }, dnsTimeoutMs);
          timer.unref?.();
        }),
      ]);

      for (const rec of records) {
        if (!isPublicIpAddress(rec.address)) {
          throw new ZnrValidationError(
            "SSRF_BLOCKED",
            `Target hostname "${hostname}" resolved to non-public IP "${rec.address}" (blocked by SSRF policy).`,
          );
        }
        resolvedAddresses.push({
          address: rec.address,
          family: rec.family === 6 ? 6 : 4,
        });
      }
    } catch (err: unknown) {
      if (err instanceof ZnrValidationError) {
        throw err;
      }
      // Allow ENOTFOUND/EAI_AGAIN to reach fetchImpl naturally.
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  return { url: parsed, resolvedAddresses };
}

export async function validateTargetHttpUrl(
  rawUrl: string,
  options?: {
    allowPrivateHosts?: boolean;
    skipDnsLookup?: boolean;
    dnsTimeoutMs?: number;
  },
): Promise<URL> {
  const result = await validateTargetHttpUrlWithRecords(rawUrl, options);
  return result.url;
}

const NULL_BODY_STATUSES = new Set([204, 205, 304]);

export async function executePinnedFetch(
  target: ResolvedTargetHttpUrl,
  init: RequestInit,
  signal?: AbortSignal,
): Promise<Response> {
  if (signal?.aborted) {
    throw new ZnrValidationError(
      "REQUEST_TIMEOUT",
      "HTTP request aborted due to timeout or cancellation.",
    );
  }

  const parsed = target.url;
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers);

  let bodyBuffer: Buffer | undefined;
  if (init.body !== undefined && init.body !== null) {
    const bodyProbe = new Response(init.body);
    bodyBuffer = Buffer.from(await bodyProbe.arrayBuffer());
    const inferredContentType = bodyProbe.headers.get("content-type");
    if (inferredContentType && !headers.has("content-type")) {
      headers.set("content-type", inferredContentType);
    }
    if (!headers.has("content-length")) {
      headers.set("content-length", String(bodyBuffer.byteLength));
    }
  }

  const outgoingHeaders: Record<string, string> = {};
  headers.forEach((value, key) => {
    outgoingHeaders[key] = value;
  });

  const transport = parsed.protocol === "https:" ? https : http;

  const pinnedLookup = (
    hostname: string,
    lookupOptions: unknown,
    callback: (...args: unknown[]) => void,
  ): void => {
    const optsObj =
      lookupOptions !== null && typeof lookupOptions === "object"
        ? (lookupOptions as { all?: boolean; family?: number })
        : {};
    const wantAll = optsObj.all === true;
    const requestedFamily =
      optsObj.family === 4 || optsObj.family === 6 ? optsObj.family : undefined;

    const deliver = (addresses: ResolvedTargetAddress[]) => {
      for (const entry of addresses) {
        if (!isPublicIpAddress(entry.address)) {
          callback(
            new ZnrValidationError(
              "SSRF_BLOCKED",
              `Target hostname "${hostname}" resolved to non-public IP "${entry.address}" (blocked by SSRF policy).`,
            ),
          );
          return;
        }
      }
      const filtered =
        requestedFamily !== undefined
          ? addresses.filter((entry) => entry.family === requestedFamily)
          : addresses;
      const effective = filtered.length > 0 ? filtered : addresses;
      if (effective.length === 0) {
        const err = Object.assign(
          new Error(`getaddrinfo ENOTFOUND ${hostname}`),
          { code: "ENOTFOUND", hostname },
        );
        callback(err);
        return;
      }
      if (wantAll) {
        callback(null, effective);
      } else {
        callback(null, effective[0]!.address, effective[0]!.family);
      }
    };

    if (target.resolvedAddresses.length > 0) {
      deliver(target.resolvedAddresses);
      return;
    }

    const unbracketed = hostname.replace(/^\[|\]$/g, "");
    const ipVer = net.isIP(unbracketed);
    if (ipVer !== 0) {
      deliver([{ address: unbracketed, family: ipVer === 6 ? 6 : 4 }]);
      return;
    }

    dns
      .lookup(hostname, { all: true, verbatim: true })
      .then((records) => {
        deliver(
          records.map((r) => ({
            address: r.address,
            family: r.family === 6 ? 6 : 4,
          })),
        );
      })
      .catch((err: unknown) => {
        callback(err);
      });
  };

  return await new Promise<Response>((resolve, reject) => {
    let settled = false;

    const cleanupAbort = () => {
      signal?.removeEventListener("abort", onAbort);
    };

    const fail = (err: unknown) => {
      if (!settled) {
        settled = true;
        cleanupAbort();
        reject(err);
      }
    };

    const req = transport.request(
      parsed,
      {
        method,
        headers: outgoingHeaders,
        agent: false,
        lookup: pinnedLookup as never,
      },
      (res) => {
        const status = res.statusCode ?? 200;
        const responseHeaders = new Headers();
        for (let i = 0; i < res.rawHeaders.length; i += 2) {
          const name = res.rawHeaders[i];
          const value = res.rawHeaders[i + 1];
          if (typeof name === "string" && typeof value === "string") {
            responseHeaders.append(name, value);
          }
        }

        const isNullBody = method === "HEAD" || NULL_BODY_STATUSES.has(status);
        if (isNullBody) {
          res.resume();
          cleanupAbort();
          if (!settled) {
            settled = true;
            resolve(
              new Response(null, {
                status,
                statusText: res.statusMessage ?? "",
                headers: responseHeaders,
              }),
            );
          }
          return;
        }

        let streamClosed = false;
        const bodyStream = new ReadableStream<Uint8Array>({
          start(controller) {
            const onStreamAbort = () => {
              if (!streamClosed) {
                streamClosed = true;
                controller.error(
                  new ZnrValidationError(
                    "REQUEST_TIMEOUT",
                    "HTTP response stream aborted due to timeout or cancellation.",
                  ),
                );
              }
              res.destroy();
            };

            if (signal?.aborted) {
              onStreamAbort();
              return;
            }
            signal?.addEventListener("abort", onStreamAbort, { once: true });

            res.on("data", (chunk: Buffer) => {
              if (streamClosed) return;
              controller.enqueue(new Uint8Array(chunk));
            });
            res.on("end", () => {
              signal?.removeEventListener("abort", onStreamAbort);
              cleanupAbort();
              if (!streamClosed) {
                streamClosed = true;
                controller.close();
              }
            });
            res.on("error", (streamErr) => {
              signal?.removeEventListener("abort", onStreamAbort);
              cleanupAbort();
              if (!streamClosed) {
                streamClosed = true;
                controller.error(
                  signal?.aborted
                    ? new ZnrValidationError(
                        "REQUEST_TIMEOUT",
                        "HTTP response stream aborted due to timeout or cancellation.",
                      )
                    : streamErr,
                );
              }
            });
            res.on("close", () => {
              signal?.removeEventListener("abort", onStreamAbort);
              cleanupAbort();
              if (!streamClosed) {
                streamClosed = true;
                controller.error(
                  signal?.aborted
                    ? new ZnrValidationError(
                        "REQUEST_TIMEOUT",
                        "HTTP response stream aborted due to timeout or cancellation.",
                      )
                    : new Error("HTTP response stream closed prematurely."),
                );
              }
            });
          },
          cancel() {
            streamClosed = true;
            cleanupAbort();
            res.destroy();
          },
        });

        if (!settled) {
          settled = true;
          resolve(
            new Response(bodyStream, {
              status,
              statusText: res.statusMessage ?? "",
              headers: responseHeaders,
            }),
          );
        }
      },
    );

    const onAbort = () => {
      const abortErr = new ZnrValidationError(
        "REQUEST_TIMEOUT",
        "HTTP request aborted due to timeout or cancellation.",
      );
      req.destroy(abortErr);
      fail(abortErr);
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    req.on("socket", (socket) => {
      socket.on("connect", () => {
        if (socket.remoteAddress && !isPublicIpAddress(socket.remoteAddress)) {
          const ssrfErr = new ZnrValidationError(
            "SSRF_BLOCKED",
            `Connected peer IP "${socket.remoteAddress}" is blocked by SSRF policy.`,
          );
          socket.destroy(ssrfErr);
          fail(ssrfErr);
        }
      });
    });

    req.on("error", (err) => {
      if (signal?.aborted) {
        fail(
          new ZnrValidationError(
            "REQUEST_TIMEOUT",
            "HTTP request aborted due to timeout or cancellation.",
          ),
        );
        return;
      }
      fail(err);
    });

    if (bodyBuffer && bodyBuffer.byteLength > 0) {
      req.write(bodyBuffer);
    }
    req.end();
  });
}

export async function readResponseTextBounded(
  response: Response,
  maxBytes: number,
  label = "HTTP response body",
  signal?: AbortSignal,
): Promise<string> {
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader !== null && /^\d+$/.test(contentLengthHeader.trim())) {
    const declaredBytes = Number(contentLengthHeader.trim());
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      void response.body?.cancel().catch(() => {});
      throw new ZnrValidationError(
        "RESPONSE_TOO_LARGE",
        `${label} Content-Length (${declaredBytes} bytes) exceeds maximum allowed size (${maxBytes} bytes).`,
      );
    }
  }

  if (!response.body) {
    if (signal?.aborted) {
      throw new ZnrValidationError(
        "REQUEST_TIMEOUT",
        `${label} read aborted due to timeout or cancellation.`,
      );
    }
    return "";
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    while (true) {
      if (signal?.aborted) {
        throw new ZnrValidationError(
          "REQUEST_TIMEOUT",
          `${label} read aborted due to timeout or cancellation.`,
        );
      }
      let readResult: ReadableStreamReadResult<Uint8Array>;
      try {
        readResult = await reader.read();
      } catch (readErr: unknown) {
        if (
          signal?.aborted ||
          (readErr instanceof Error &&
            (readErr.name === "AbortError" || readErr.name === "TimeoutError"))
        ) {
          throw new ZnrValidationError(
            "REQUEST_TIMEOUT",
            `${label} read aborted due to timeout or cancellation.`,
          );
        }
        throw readErr;
      }
      if (signal?.aborted) {
        throw new ZnrValidationError(
          "REQUEST_TIMEOUT",
          `${label} read aborted due to timeout or cancellation.`,
        );
      }
      const { done, value } = readResult;
      if (done) {
        break;
      }
      if (value && value.byteLength > 0) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new ZnrValidationError(
            "RESPONSE_TOO_LARGE",
            `${label} exceeded maximum allowed size of ${maxBytes} bytes.`,
          );
        }
        chunks.push(value);
      }
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }

  if (chunks.length === 0) {
    return "";
  }
  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8").decode(combined);
}
