import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  GatewayStore,
  safeEqualStr,
  type ClientRec,
} from './store.js';
import {
  filterToolsListJson,
  filterToolsListSse,
  inspectRequest,
  parseDenyList,
} from './filter.js';

export const BODY_LIMIT = 5 * 1024 * 1024;

export const DEFAULT_REDIRECT_URIS = [
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
];

export interface GatewayConfig {
  /** Public origin, no trailing slash, e.g. https://mac.tailnet.ts.net */
  publicUrl: string;
  upstreamUrl: string;
  stateDir: string;
  denyTools: Set<string>;
  extraRedirectUris: string[];
  /** What the login page says the client wants to use, e.g. "your Super Productivity tasks". */
  serviceName?: string;
  now?: () => number;
}

export function configFromEnv(env: NodeJS.ProcessEnv): GatewayConfig {
  const home = env.HOME ?? '';
  return {
    publicUrl: (env.PUBLIC_URL ?? '').replace(/\/+$/, ''),
    upstreamUrl: (env.UPSTREAM_URL ?? 'http://127.0.0.1:3996').replace(/\/+$/, ''),
    stateDir: env.GATEWAY_STATE_DIR ?? `${home}/.config/sp-mcp-gateway`,
    denyTools: parseDenyList(env.GATEWAY_DENY_TOOLS),
    serviceName: env.GATEWAY_SERVICE_NAME || undefined,
    extraRedirectUris: (env.GATEWAY_EXTRA_REDIRECT_URIS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  };
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function readBody(req: IncomingMessage, limit = BODY_LIMIT): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let failed = false;
    req.on('data', (c: Buffer) => {
      if (failed) return;
      size += c.length;
      if (size > limit) {
        failed = true;
        reject(new HttpError(413, 'request body too large'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => !failed && resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function parseForm(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of new URLSearchParams(text)) out[k] = v;
  return out;
}

async function readParams(req: IncomingMessage): Promise<Record<string, unknown>> {
  const body = (await readBody(req, 1024 * 1024)).toString('utf8');
  const type = (req.headers['content-type'] ?? '').toLowerCase();
  if (type.includes('application/json')) {
    try {
      const v = JSON.parse(body);
      return typeof v === 'object' && v && !Array.isArray(v) ? v : {};
    } catch {
      throw new HttpError(400, 'invalid JSON');
    }
  }
  return parseForm(body);
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(data),
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(data);
}

const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'content-security-policy':
    "default-src 'none'; style-src 'unsafe-inline'; form-action *; frame-ancestors 'none'; base-uri 'none'",
};

function page(title: string, inner: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>body{font:16px system-ui,sans-serif;max-width:26rem;margin:4rem auto;padding:0 1rem;color:#222}input,button{font:inherit;padding:.6rem;width:100%;box-sizing:border-box;margin:.4rem 0}button{cursor:pointer}.err{color:#b00020}</style></head><body><h1>${esc(title)}</h1>${inner}</body></html>`;
}

function sendPage(res: ServerResponse, status: number, title: string, inner: string, extra: Record<string, string | string[]> = {}): void {
  const html = page(title, inner);
  res.writeHead(status, {
    ...PAGE_HEADERS,
    'content-length': Buffer.byteLength(html),
    ...extra,
  });
  res.end(html);
}

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

const FORWARD_REQUEST_HEADERS = [
  'content-type',
  'accept',
  'mcp-session-id',
  'mcp-protocol-version',
  'last-event-id',
];

function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  const computed = createHash('sha256').update(verifier).digest('base64url');
  return safeEqualStr(computed, challenge);
}

export interface Gateway {
  server: http.Server;
  store: GatewayStore;
  listen(port: number, host: string): Promise<number>;
  close(): Promise<void>;
}

export function createGateway(config: GatewayConfig): Gateway {
  const store = new GatewayStore(config.stateDir, config.now);
  const publicUrl = config.publicUrl;
  const upstream = new URL(config.upstreamUrl);
  const allowedRedirects = new Set([...DEFAULT_REDIRECT_URIS, ...config.extraRedirectUris]);
  const secureCookie = publicUrl.startsWith('https://');
  const mcpResource = `${publicUrl}/mcp`;
  // Path the public URL is mounted under (e.g. /calendar behind a Funnel path mount), '' at the root.
  const basePath = publicUrl ? new URL(publicUrl).pathname.replace(/\/+$/, '') : '';

  const resourceMetadata = {
    resource: mcpResource,
    authorization_servers: [publicUrl],
  };
  const asMetadata = {
    issuer: publicUrl,
    authorization_endpoint: `${publicUrl}/authorize`,
    token_endpoint: `${publicUrl}/token`,
    registration_endpoint: `${publicUrl}/register`,
    revocation_endpoint: `${publicUrl}/revoke`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
  };

  function oauthError(res: ServerResponse, status: number, error: string, description?: string): void {
    sendJson(res, status, { error, error_description: description }, status === 401 ? { 'www-authenticate': 'Basic realm="token"' } : {});
  }

  // ---- /register ----
  async function handleRegister(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readParams(req);
    const uris = body.redirect_uris;
    if (!Array.isArray(uris) || uris.length === 0 || !uris.every((u) => typeof u === 'string')) {
      return oauthError(res, 400, 'invalid_redirect_uri', 'redirect_uris is required');
    }
    if (!(uris as string[]).every((u) => allowedRedirects.has(u))) {
      return oauthError(res, 400, 'invalid_redirect_uri', 'redirect_uri is not allowed');
    }
    const method = (body.token_endpoint_auth_method as string | undefined) ?? 'none';
    if (!['none', 'client_secret_post', 'client_secret_basic'].includes(method)) {
      return oauthError(res, 400, 'invalid_client_metadata', 'unsupported token_endpoint_auth_method');
    }
    const name = typeof body.client_name === 'string' ? body.client_name.slice(0, 100) : undefined;
    const { client, secret } = store.registerClient({
      name,
      redirectUris: uris as string[],
      authMethod: method as ClientRec['authMethod'],
    });
    sendJson(res, 201, {
      client_id: client.id,
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
      client_id_issued_at: Math.floor(client.createdAt / 1000),
      client_name: name,
      redirect_uris: client.redirectUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: method,
    });
  }

  // ---- /authorize ----
  interface AuthParams {
    client: ClientRec;
    redirectUri: string;
    state?: string;
    challenge: string;
    resource?: string;
  }

  function validateAuthorize(q: Record<string, string | undefined>): AuthParams | string {
    const client = store.getClient(q.client_id);
    if (!client) return 'Unknown client.';
    if (!q.redirect_uri || !client.redirectUris.includes(q.redirect_uri)) {
      return 'The redirect address does not match the one registered for this client.';
    }
    if (q.response_type !== 'code') return 'Only response_type=code is supported.';
    if (!q.code_challenge || q.code_challenge_method !== 'S256') {
      return 'PKCE with code_challenge_method=S256 is required.';
    }
    if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(q.code_challenge)) return 'Invalid code_challenge.';
    if (q.resource) {
      const r = q.resource.replace(/\/+$/, '');
      if (r !== mcpResource && r !== publicUrl) return 'Unknown resource.';
    }
    return {
      client,
      redirectUri: q.redirect_uri,
      state: q.state,
      challenge: q.code_challenge,
      resource: q.resource,
    };
  }

  function authorizeForm(p: AuthParams, csrf: string, message?: string): string {
    const hidden = (k: string, v: string | undefined) =>
      v === undefined ? '' : `<input type="hidden" name="${k}" value="${esc(v)}">`;
    return `<p><b>${esc(p.client.name ?? 'An application')}</b> wants to use ${esc(config.serviceName ?? 'your Super Productivity tasks')} through the remote connector.</p>${
      message ? `<p class="err">${esc(message)}</p>` : ''
    }<form method="post" action="${basePath}/authorize">${hidden('client_id', p.client.id)}${hidden('redirect_uri', p.redirectUri)}${hidden('state', p.state)}${hidden('code_challenge', p.challenge)}${hidden('code_challenge_method', 'S256')}${hidden('resource', p.resource)}${hidden('response_type', 'code')}${hidden('csrf', csrf)}<label>Passphrase<input type="password" name="passphrase" autocomplete="current-password" autofocus required></label><button type="submit">Approve</button></form>`;
  }

  function cookieFor(csrf: string): string {
    return `gw_csrf=${csrf}; Path=${basePath}/authorize; HttpOnly; SameSite=Strict; Max-Age=900${secureCookie ? '; Secure' : ''}`;
  }

  function newCsrf(): string {
    return randomBytes(24).toString('base64url');
  }

  async function handleAuthorizeGet(url: URL, res: ServerResponse): Promise<void> {
    if (!store.isPassphraseSet()) {
      return sendPage(res, 503, 'Not configured', '<p>No passphrase is set on this gateway, so nothing can be authorized. Run <code>set-passphrase</code> on the host.</p>');
    }
    const q: Record<string, string | undefined> = {};
    for (const [k, v] of url.searchParams) q[k] = v;
    const p = validateAuthorize(q);
    if (typeof p === 'string') return sendPage(res, 400, 'Cannot authorize', `<p class="err">${esc(p)}</p>`);
    const csrf = newCsrf();
    sendPage(res, 200, 'Authorize access', authorizeForm(p, csrf), { 'set-cookie': cookieFor(csrf) });
  }

  async function handleAuthorizePost(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!store.isPassphraseSet()) {
      return sendPage(res, 503, 'Not configured', '<p>No passphrase is set on this gateway, so nothing can be authorized.</p>');
    }
    const form = parseForm((await readBody(req, 64 * 1024)).toString('utf8'));
    const p = validateAuthorize(form);
    if (typeof p === 'string') return sendPage(res, 400, 'Cannot authorize', `<p class="err">${esc(p)}</p>`);

    const cookie = /(?:^|;\s*)gw_csrf=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
    if (!cookie || !form.csrf || !safeEqualStr(cookie, form.csrf)) {
      return sendPage(res, 403, 'Cannot authorize', '<p class="err">The form expired. Go back to the application and start again.</p>');
    }
    const locked = store.lockedSeconds();
    if (locked > 0) {
      return sendPage(res, 429, 'Too many attempts', `<p class="err">Too many wrong passphrases. Try again in ${Math.ceil(locked / 60)} minutes.</p>`, { 'retry-after': String(locked) });
    }
    const ok = await store.verifyPassphrase(form.passphrase ?? '');
    if (!ok) {
      store.recordFailure();
      const nowLocked = store.lockedSeconds() > 0;
      const csrf = newCsrf();
      return sendPage(
        res,
        nowLocked ? 429 : 401,
        'Authorize access',
        nowLocked
          ? '<p class="err">Too many wrong passphrases. Try again in 15 minutes.</p>'
          : authorizeForm(p, csrf, 'Wrong passphrase.'),
        { 'set-cookie': cookieFor(csrf) },
      );
    }
    store.recordSuccess();
    const code = store.issueCode({
      clientId: p.client.id,
      redirectUri: p.redirectUri,
      challenge: p.challenge,
      resource: p.resource,
    });
    const target = new URL(p.redirectUri);
    target.searchParams.set('code', code);
    if (p.state !== undefined) target.searchParams.set('state', p.state);
    res.writeHead(302, {
      location: target.toString(),
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
    });
    res.end();
  }

  // ---- /token and /revoke ----
  function clientCredentials(req: IncomingMessage, body: Record<string, unknown>): { id?: string; secret?: string } {
    const auth = req.headers.authorization;
    if (auth?.toLowerCase().startsWith('basic ')) {
      const decoded = Buffer.from(auth.slice(6), 'base64').toString('utf8');
      const i = decoded.indexOf(':');
      if (i > 0) {
        return {
          id: decodeURIComponent(decoded.slice(0, i)),
          secret: decodeURIComponent(decoded.slice(i + 1)),
        };
      }
    }
    return {
      id: typeof body.client_id === 'string' ? body.client_id : undefined,
      secret: typeof body.client_secret === 'string' ? body.client_secret : undefined,
    };
  }

  function authenticateClient(req: IncomingMessage, res: ServerResponse, body: Record<string, unknown>): ClientRec | undefined {
    const cred = clientCredentials(req, body);
    const client = store.getClient(cred.id);
    if (!client || !store.clientAuthenticates(client, cred.secret)) {
      oauthError(res, 401, 'invalid_client', 'client authentication failed');
      return undefined;
    }
    return client;
  }

  async function handleToken(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readParams(req);
    const client = authenticateClient(req, res, body);
    if (!client) return;
    const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string) : undefined);

    if (body.grant_type === 'authorization_code') {
      const code = str('code');
      const rec = code ? store.consumeCode(code) : undefined;
      if (
        !rec ||
        rec.clientId !== client.id ||
        rec.redirectUri !== str('redirect_uri') ||
        !str('code_verifier') ||
        !pkceMatches(str('code_verifier') as string, rec.challenge)
      ) {
        return oauthError(res, 400, 'invalid_grant', 'invalid authorization code');
      }
      return sendJson(res, 200, store.issueTokens(client.id));
    }
    if (body.grant_type === 'refresh_token') {
      const rt = str('refresh_token');
      const result = rt ? store.refresh(rt, client.id) : 'invalid';
      if (result === 'invalid' || result === 'reuse') {
        return oauthError(res, 400, 'invalid_grant', 'invalid refresh token');
      }
      return sendJson(res, 200, result);
    }
    oauthError(res, 400, 'unsupported_grant_type');
  }

  async function handleRevoke(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readParams(req);
    const client = authenticateClient(req, res, body);
    if (!client) return;
    if (typeof body.token === 'string') store.revoke(body.token, client.id);
    res.writeHead(200, { 'cache-control': 'no-store', 'content-length': 0 });
    res.end();
  }

  // ---- /mcp proxy ----
  function unauthorized(res: ServerResponse): void {
    sendJson(
      res,
      401,
      { error: 'unauthorized' },
      { 'www-authenticate': `Bearer resource_metadata="${publicUrl}/.well-known/oauth-protected-resource"` },
    );
  }

  async function handleMcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '');
    if (!m || !store.isAccessTokenValid(m[1])) return unauthorized(res);

    const method = req.method ?? 'GET';
    let body: Buffer | undefined;
    let filterList = false;
    if (method === 'POST') {
      body = await readBody(req);
      try {
        const insp = inspectRequest(JSON.parse(body.toString('utf8')), config.denyTools);
        if (insp.reply !== undefined) return sendJson(res, 200, insp.reply);
        filterList = insp.hasToolsList;
      } catch {
        // Not JSON: refuse here, so nothing the denylist cannot read reaches the upstream.
        return sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      }
    }

    const headers: Record<string, string> = {};
    for (const h of FORWARD_REQUEST_HEADERS) {
      const v = req.headers[h];
      if (typeof v === 'string') headers[h] = v;
    }
    if (body) headers['content-length'] = String(body.length);

    const up = http.request(
      {
        protocol: upstream.protocol,
        hostname: upstream.hostname,
        port: upstream.port,
        path: '/mcp',
        method,
        headers,
      },
      (ur) => {
        const out: Record<string, string | string[]> = {};
        for (const [k, v] of Object.entries(ur.headers)) {
          if (v === undefined || HOP_BY_HOP.has(k)) continue;
          out[k] = v;
        }
        const type = String(ur.headers['content-type'] ?? '');
        const canFilter =
          filterList &&
          (ur.statusCode ?? 0) === 200 &&
          (type.includes('application/json') || type.includes('text/event-stream'));
        if (!canFilter) {
          res.writeHead(ur.statusCode ?? 502, out);
          res.flushHeaders();
          ur.pipe(res);
          ur.on('error', () => res.destroy());
          return;
        }
        const chunks: Buffer[] = [];
        ur.on('data', (c: Buffer) => chunks.push(c));
        ur.on('error', () => res.destroy());
        ur.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          const filtered = type.includes('text/event-stream')
            ? filterToolsListSse(text, config.denyTools)
            : filterToolsListJson(text, config.denyTools);
          delete out['content-length'];
          out['content-length'] = String(Buffer.byteLength(filtered));
          res.writeHead(200, out);
          res.end(filtered);
        });
      },
    );
    up.on('error', () => {
      if (!res.headersSent) sendJson(res, 502, { error: 'upstream unavailable' });
      else res.destroy();
    });
    res.on('close', () => up.destroy());
    up.end(body);
  }

  // ---- router ----
  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://gateway.local');
    const p = url.pathname;
    const method = req.method ?? 'GET';

    if (method === 'GET' && (p === '/.well-known/oauth-protected-resource' || p === '/.well-known/oauth-protected-resource/mcp')) {
      return sendJson(res, 200, resourceMetadata, { 'cache-control': 'public, max-age=300' });
    }
    if (method === 'GET' && (p === '/.well-known/oauth-authorization-server' || p === '/.well-known/openid-configuration')) {
      return sendJson(res, 200, asMetadata, { 'cache-control': 'public, max-age=300' });
    }
    if (p === '/register' && method === 'POST') return handleRegister(req, res);
    if (p === '/authorize' && method === 'GET') return handleAuthorizeGet(url, res);
    if (p === '/authorize' && method === 'POST') return handleAuthorizePost(req, res);
    if (p === '/token' && method === 'POST') return handleToken(req, res);
    if (p === '/revoke' && method === 'POST') return handleRevoke(req, res);
    if (p === '/mcp' && (method === 'POST' || method === 'GET' || method === 'DELETE')) {
      return handleMcp(req, res);
    }
    sendJson(res, 404, { error: 'not found' });
  }

  const server = http.createServer((req, res) => {
    const started = Date.now();
    const path = (req.url ?? '/').split('?')[0];
    res.on('close', () => {
      console.log(`${req.method} ${path} ${res.statusCode} ${Date.now() - started}ms`);
    });
    route(req, res).catch((err: unknown) => {
      if (res.headersSent) return res.destroy();
      if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message });
      sendJson(res, 500, { error: 'internal error' });
    });
  });

  return {
    server,
    store,
    listen: (port, host) =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          const addr = server.address();
          resolve(typeof addr === 'object' && addr ? addr.port : port);
        });
      }),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}
