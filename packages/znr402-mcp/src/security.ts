import dns from "node:dns/promises";
import net from "node:net";
import { ZnrValidationError } from "./types.js";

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

export function redactSecrets(text: string, rpcUrl?: string): string {
  if (!text) {
    return text;
  }
  let redacted = text;

  const trimmedRpc = rpcUrl?.trim();
  if (trimmedRpc && trimmedRpc.length > 0) {
    redacted = replaceLiteralAll(redacted, trimmedRpc, "[REDACTED_RPC_URL]");

    // Extract userinfo, path, and query tokens even if rpcUrl has a malformed port (e.g. :badport)
    const schemeMatch = /^(?:https?|wss?):\/\/([^/?#\s]+)(\/[^\s"']*)?$/i.exec(
      trimmedRpc,
    );
    if (schemeMatch) {
      const authority = schemeMatch[1] ?? "";
      const atIdx = authority.lastIndexOf("@");
      if (atIdx > 0) {
        const userInfo = authority.slice(0, atIdx);
        redacted = replaceLiteralAll(redacted, userInfo, "[REDACTED]");
        for (const part of userInfo.split(":")) {
          if (part.length >= 4) {
            redacted = replaceLiteralAll(redacted, part, "[REDACTED]");
          }
        }
      }

      const pathAndQuery = schemeMatch[2] ?? "";
      if (pathAndQuery && pathAndQuery !== "/") {
        redacted = replaceLiteralAll(redacted, pathAndQuery, "/[REDACTED]");
        const [rawPath = "", rawQuery = ""] = pathAndQuery.split("?", 2);
        if (rawPath && rawPath !== "/") {
          redacted = replaceLiteralAll(redacted, rawPath, "/[REDACTED]");
          for (const seg of rawPath.split("/")) {
            if (
              seg.length >= 6 &&
              !/^v\d+$/i.test(seg) &&
              seg.toLowerCase() !== "rpc" &&
              seg.toLowerCase() !== "api"
            ) {
              redacted = replaceLiteralAll(redacted, seg, "[REDACTED]");
            }
          }
        }
        if (rawQuery) {
          for (const pair of rawQuery.split("&")) {
            const eqIdx = pair.indexOf("=");
            const val = eqIdx >= 0 ? pair.slice(eqIdx + 1) : pair;
            if (val.length >= 4) {
              redacted = replaceLiteralAll(redacted, val, "[REDACTED]");
            }
          }
        }
      }
    }
  }

  // Strip userinfo from any embedded HTTP/WS URLs
  redacted = redacted.replace(
    /((?:https?|wss?):\/\/)([^/@\s"']+)@/gi,
    "$1[REDACTED]@",
  );

  // Redact sensitive query parameters anywhere in the text
  redacted = redacted.replace(SECRET_QUERY_PARAM_REGEX, "$1[REDACTED]");

  // Redact non-root path/query segments on embedded HTTP/WS URLs in error messages
  redacted = redacted.replace(
    /((?:https?|wss?):\/\/[^\s/"'<>]+)(\/[^\s"'<>]+)/gi,
    (_full, origin: string, pathPart: string) => {
      if (pathPart === "/") {
        return `${origin}/`;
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
    // Multicast ff00::/8
    if ((h0 & 0xff00) === 0xff00) return false;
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
  const lower = hostname.toLowerCase().replace(/\.$/, "");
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

export async function validateTargetHttpUrl(
  rawUrl: string,
  options?: { allowPrivateHosts?: boolean; skipDnsLookup?: boolean },
): Promise<URL> {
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
    return parsed;
  }

  if (isBlockedHostnameLabel(hostname)) {
    throw new ZnrValidationError(
      "SSRF_BLOCKED",
      `Target host "${hostname}" is blocked by SSRF policy (loopback/internal host).`,
    );
  }

  const unbracketed = hostname.replace(/^\[|\]$/g, "");
  if (
    hostname.startsWith("[") ||
    net.isIP(unbracketed) !== 0 ||
    unbracketed.includes("%")
  ) {
    if (!isPublicIpAddress(hostname)) {
      throw new ZnrValidationError(
        "SSRF_BLOCKED",
        `Target IP "${hostname}" is blocked by SSRF policy (private, loopback, link-local, or reserved range).`,
      );
    }
    return parsed;
  }

  if (!options?.skipDnsLookup) {
    try {
      const records = await Promise.race([
        dns.lookup(hostname, { all: true, verbatim: true }),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 2_500)),
      ]);
      if (Array.isArray(records)) {
        for (const rec of records) {
          if (!isPublicIpAddress(rec.address)) {
            throw new ZnrValidationError(
              "SSRF_BLOCKED",
              `Target hostname "${hostname}" resolved to non-public IP "${rec.address}" (blocked by SSRF policy).`,
            );
          }
        }
      }
    } catch (err: unknown) {
      if (err instanceof ZnrValidationError) {
        throw err;
      }
      // Allow ENOTFOUND/EAI_AGAIN to reach fetchImpl naturally.
    }
  }

  return parsed;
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
      const { done, value } = await reader.read();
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
