// Who may talk to this server: local clients only.
//
// Until 2027-01-01 any web page open in a browser on this Mac could reach it: /stats and the Socket.IO
// handshake answered `Access-Control-Allow-Origin: *`, a WebSocket is not bound by CORS at all (a page
// could connect to Socket.IO and take the plugin's place, receiving every command), and a page whose
// domain re-resolves to 127.0.0.1 (DNS rebinding) could open an MCP session and call every tool.
//
// The rules, for every HTTP request and every Socket.IO handshake:
// - Host must be a loopback name (127.0.0.1, localhost, [::1], any port). This stops DNS rebinding.
//   Skipped when the server listens on a non-loopback address (Docker, a VPS), where the Host is a real
//   name; SP_MCP_ALLOWED_HOSTS adds names.
// - Origin, when present, must be a loopback http(s) origin or one in SP_MCP_ALLOWED_ORIGINS.
// A request with no Origin passes the Origin rule: curl, sp.py, the gateway, Node clients, and the SP
// fork's plugin and dashboard. The SP app removes Origin from every request its window sends
// (electron/main-window.ts, onBeforeSendHeaders); the live plugin connection showed no Origin on
// 2027-01-01. "file://" is not allowed: any local HTML file opened in a browser sends it.

const LOOPBACK_NAMES = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export interface GuardConfig {
  /** Check the Host header (off when the server listens on a non-loopback address). */
  checkHost: boolean;
  extraHosts: string[];
  extraOrigins: string[];
}

function splitList(v: string | undefined): string[] {
  return (v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function isLoopbackBind(host: string): boolean {
  return LOOPBACK_NAMES.has(host) || /^127\./.test(host);
}

export function guardConfigFromEnv(env: NodeJS.ProcessEnv, bindHost: string): GuardConfig {
  return {
    checkHost: isLoopbackBind(bindHost),
    extraHosts: splitList(env.SP_MCP_ALLOWED_HOSTS).map((h) => h.toLowerCase()),
    extraOrigins: splitList(env.SP_MCP_ALLOWED_ORIGINS),
  };
}

/** The host name of a Host header, without its port. */
function hostName(hostHeader: string): string {
  const h = hostHeader.trim().toLowerCase();
  if (h.startsWith("[")) {
    const end = h.indexOf("]");
    return end === -1 ? h : h.slice(0, end + 1);
  }
  const colon = h.lastIndexOf(":");
  return colon === -1 ? h : h.slice(0, colon);
}

export function isAllowedHost(hostHeader: string | undefined, cfg: GuardConfig): boolean {
  if (!cfg.checkHost) return true;
  if (!hostHeader) return false;
  const name = hostName(hostHeader);
  return LOOPBACK_NAMES.has(name) || cfg.extraHosts.includes(name) || cfg.extraHosts.includes(hostHeader.trim().toLowerCase());
}

export function isAllowedOrigin(origin: string | undefined, cfg: GuardConfig): boolean {
  if (origin === undefined) return true;
  if (cfg.extraOrigins.includes(origin)) return true;
  let u: URL;
  try {
    u = new URL(origin);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  // An origin is scheme://host[:port] and nothing else.
  if (u.pathname !== "/" || u.search || u.hash || u.username || u.password) return false;
  if (origin.endsWith("/")) return false;
  return LOOPBACK_NAMES.has(u.hostname) || u.hostname === "[::1]";
}

export interface GuardVerdict {
  ok: boolean;
  reason?: string;
}

export function checkRequest(
  headers: { host?: string; origin?: string | string[] },
  cfg: GuardConfig,
): GuardVerdict {
  const origin = Array.isArray(headers.origin) ? headers.origin[0] : headers.origin;
  if (!isAllowedHost(headers.host, cfg)) return { ok: false, reason: `host=${headers.host ?? "(none)"}` };
  if (!isAllowedOrigin(origin, cfg)) return { ok: false, reason: `origin=${origin}` };
  return { ok: true };
}
