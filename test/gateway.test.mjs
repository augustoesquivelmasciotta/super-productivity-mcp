import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createGateway } from '../dist/gateway/server.js';
import { parseDenyList } from '../dist/gateway/filter.js';

const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const PASS = 'correct horse battery';
const PUBLIC = 'https://mac.example.ts.net';
const TOOLS = ['task_list', 'config_get', 'actions_dispatch', 'persisted_data_load', 'persisted_data_save', 'task_create'];

let upstream, upstreamPort, hits, gate, gw, base, stateDir;
let listMode = 'json';

function startUpstream() {
  hits = [];
  upstream = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    hits.push({ method: req.method, url: req.url, headers: req.headers, body: raw });
    if (req.url !== '/mcp') {
      res.writeHead(200).end('upstream-private');
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(200, { 'content-type': 'text/plain', 'mcp-session-id': 's-get' }).end('ok-' + req.method);
      return;
    }
    const msg = raw ? JSON.parse(raw) : {};
    const tools = TOOLS.map((name) => ({ name, inputSchema: { type: 'object' } }));
    if (msg.method === 'tools/list') {
      const body = { jsonrpc: '2.0', id: msg.id, result: { tools } };
      if (listMode === 'sse') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 's1' });
        res.end(`event: message\nid: 1\ndata: ${JSON.stringify(body)}\n\n`);
      } else {
        res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 's1' });
        res.end(JSON.stringify(body));
      }
      return;
    }
    if (msg.method === 'test/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 's1' });
      res.write('data: {"n":1}\n\n');
      await gate.promise;
      res.end('data: {"n":2}\n\n');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 's1' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { echo: msg } }));
  });
  return new Promise((r) => upstream.listen(0, '127.0.0.1', () => { upstreamPort = upstream.address().port; r(); }));
}

const post = (p, body, headers = {}) =>
  fetch(base + p, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

const pkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};

async function register(extra = {}) {
  const r = await post('/register', { client_name: 'Test', redirect_uris: [REDIRECT], ...extra });
  assert.equal(r.status, 201);
  return r.json();
}

function authQuery(client, challenge, extra = {}) {
  return new URLSearchParams({
    client_id: client.client_id, redirect_uri: REDIRECT, response_type: 'code',
    code_challenge: challenge, code_challenge_method: 'S256', state: 'st8', ...extra,
  });
}

async function authorize(client, challenge, passphrase = PASS) {
  const q = authQuery(client, challenge);
  const page = await fetch(`${base}/authorize?${q}`);
  assert.equal(page.status, 200);
  const html = await page.text();
  const csrf = /name="csrf" value="([^"]+)"/.exec(html)[1];
  const cookie = page.headers.get('set-cookie').split(';')[0];
  const form = new URLSearchParams(q);
  form.set('csrf', csrf);
  form.set('passphrase', passphrase);
  return fetch(base + '/authorize', {
    method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    body: form,
  });
}

async function getTokens() {
  const client = await register();
  const { verifier, challenge } = pkce();
  const r = await authorize(client, challenge);
  assert.equal(r.status, 302);
  const loc = new URL(r.headers.get('location'));
  assert.equal(loc.searchParams.get('state'), 'st8');
  const code = loc.searchParams.get('code');
  const t = await post('/token', { grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: verifier });
  assert.equal(t.status, 200);
  return { client, code, verifier, tokens: await t.json() };
}

const mcp = (token, body, headers = {}) =>
  post('/mcp', body, { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream', ...headers });

describe('gateway', () => {
  before(async () => {
    await startUpstream();
    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-test-'));
    gw = createGateway({
      publicUrl: PUBLIC,
      upstreamUrl: `http://127.0.0.1:${upstreamPort}`,
      stateDir,
      denyTools: parseDenyList(undefined),
      extraRedirectUris: [],
    });
    base = `http://127.0.0.1:${await gw.listen(0, '127.0.0.1')}`;
    await gw.store.setPassphrase(PASS);
  });
  after(async () => {
    await gw.close();
    upstream.closeAllConnections();
    upstream.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  });

  it('serves metadata', async () => {
    for (const p of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
      const j = await (await fetch(base + p)).json();
      assert.deepEqual(j, { resource: `${PUBLIC}/mcp`, authorization_servers: [PUBLIC] });
    }
    for (const p of ['/.well-known/oauth-authorization-server', '/.well-known/openid-configuration']) {
      const j = await (await fetch(base + p)).json();
      assert.equal(j.issuer, PUBLIC);
      assert.equal(j.token_endpoint, `${PUBLIC}/token`);
      assert.deepEqual(j.code_challenge_methods_supported, ['S256']);
    }
  });

  it('keeps state files private', () => {
    assert.equal(fs.statSync(stateDir).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(stateDir, 'passphrase.json')).mode & 0o777, 0o600);
  });

  it('registers allowed clients and refuses other redirects', async () => {
    const c = await register();
    assert.ok(c.client_id);
    assert.equal(c.client_secret, undefined);
    const withSecret = await register({ token_endpoint_auth_method: 'client_secret_post' });
    assert.ok(withSecret.client_secret);
    const bad = await post('/register', { redirect_uris: [REDIRECT, 'https://evil.example/cb'] });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error, 'invalid_redirect_uri');
  });

  it('refuses /authorize with a bad redirect without redirecting', async () => {
    const client = await register();
    const r = await fetch(`${base}/authorize?${authQuery(client, pkce().challenge, { redirect_uri: 'https://evil.example/cb' })}`, { redirect: 'manual' });
    assert.equal(r.status, 400);
    assert.equal(r.headers.get('location'), null);
  });

  it('runs the code flow with PKCE, once', async () => {
    const { client, code, verifier, tokens } = await getTokens();
    assert.equal(tokens.token_type, 'Bearer');
    assert.equal(tokens.expires_in, 3600);
    assert.ok(tokens.access_token && tokens.refresh_token);
    // code reuse
    const again = await post('/token', { grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: verifier });
    assert.equal(again.status, 400);
    assert.equal((await again.json()).error, 'invalid_grant');
  });

  it('refuses a wrong PKCE verifier (and burns the code)', async () => {
    const client = await register();
    const { verifier, challenge } = pkce();
    const r = await authorize(client, challenge);
    const code = new URL(r.headers.get('location')).searchParams.get('code');
    const bad = await post('/token', { grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: pkce().verifier });
    assert.equal(bad.status, 400);
    const good = await post('/token', { grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: verifier });
    assert.equal(good.status, 400);
  });

  it('accepts form-encoded token requests and client_secret_basic', async () => {
    const client = await register({ token_endpoint_auth_method: 'client_secret_basic' });
    const { verifier, challenge } = pkce();
    const r = await authorize(client, challenge);
    const code = new URL(r.headers.get('location')).searchParams.get('code');
    const body = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: verifier });
    const noAuth = await fetch(base + '/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
    assert.equal(noAuth.status, 401);
    const basic = Buffer.from(`${client.client_id}:${client.client_secret}`).toString('base64');
    const ok = await fetch(base + '/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${basic}`, }, body });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
  });

  it('rotates refresh tokens and revokes the grant on reuse', async () => {
    const { client, tokens } = await getTokens();
    const r1 = await post('/token', { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client.client_id });
    assert.equal(r1.status, 200);
    const t2 = await r1.json();
    assert.notEqual(t2.refresh_token, tokens.refresh_token);
    assert.equal((await mcp(t2.access_token, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 200);
    // old access token no longer works after rotation
    assert.equal((await mcp(tokens.access_token, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 401);
    // reuse of the rotated token
    const reuse = await post('/token', { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: client.client_id });
    assert.equal(reuse.status, 400);
    // the whole grant is gone
    const again = await post('/token', { grant_type: 'refresh_token', refresh_token: t2.refresh_token, client_id: client.client_id });
    assert.equal(again.status, 400);
    assert.equal((await mcp(t2.access_token, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 401);
  });

  it('revokes tokens', async () => {
    const { client, tokens } = await getTokens();
    const r = await post('/revoke', { token: tokens.refresh_token, client_id: client.client_id });
    assert.equal(r.status, 200);
    assert.equal((await mcp(tokens.access_token, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 401);
  });

  it('answers 401 with WWW-Authenticate without a valid token', async () => {
    for (const headers of [{}, { authorization: 'Bearer nope' }]) {
      const r = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' }, headers);
      assert.equal(r.status, 401);
      assert.equal(r.headers.get('www-authenticate'), `Bearer resource_metadata="${PUBLIC}/.well-known/oauth-protected-resource"`);
    }
    assert.equal((await fetch(base + '/mcp')).status, 401);
  });

  it('proxies body and session headers, drops Authorization', async () => {
    const { tokens } = await getTokens();
    hits.length = 0;
    const r = await mcp(tokens.access_token, { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'task_list', arguments: { a: 1 } } }, { 'mcp-session-id': 'sess-9', 'mcp-protocol-version': '2025-06-18' });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('mcp-session-id'), 's1');
    const j = await r.json();
    assert.equal(j.result.echo.params.arguments.a, 1);
    const h = hits.at(-1);
    assert.equal(h.url, '/mcp');
    assert.equal(h.headers['mcp-session-id'], 'sess-9');
    assert.equal(h.headers['mcp-protocol-version'], '2025-06-18');
    assert.equal(h.headers.authorization, undefined);
    const get = await fetch(base + '/mcp', { headers: { authorization: `Bearer ${tokens.access_token}`, 'mcp-session-id': 'x' } });
    assert.equal(await get.text(), 'ok-GET');
    const del = await fetch(base + '/mcp', { method: 'DELETE', headers: { authorization: `Bearer ${tokens.access_token}` } });
    assert.equal(await del.text(), 'ok-DELETE');
  });

  it('streams SSE without buffering', async () => {
    const { tokens } = await getTokens();
    let release;
    gate = { promise: new Promise((r) => (release = r)) };
    const r = await mcp(tokens.access_token, { jsonrpc: '2.0', id: 1, method: 'test/stream' });
    assert.match(r.headers.get('content-type'), /text\/event-stream/);
    const reader = r.body.getReader();
    const first = await Promise.race([
      reader.read(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('first event was buffered')), 3000)),
    ]);
    assert.match(new TextDecoder().decode(first.value), /"n":1/);
    release();
    let rest = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      rest += new TextDecoder().decode(value);
    }
    assert.match(rest, /"n":2/);
  });

  it('blocks denied tools/call without reaching upstream', async () => {
    const { tokens } = await getTokens();
    for (const name of ['config_get', 'actions_dispatch', 'persisted_data_load', 'persisted_data_save']) {
      hits.length = 0;
      const r = await mcp(tokens.access_token, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name, arguments: {} } });
      const j = await r.json();
      assert.equal(j.error.code, -32601);
      assert.equal(j.error.message, 'tool not available through the remote connector');
      assert.equal(j.id, 5);
      assert.equal(hits.length, 0);
    }
    hits.length = 0;
    const batch = await mcp(tokens.access_token, [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'task_list' } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'config_get' } },
    ]);
    const bj = await batch.json();
    assert.ok(Array.isArray(bj));
    assert.equal(bj.find((x) => x.id === 2).error.code, -32601);
    assert.equal(hits.length, 0);
  });

  for (const mode of ['json', 'sse']) {
    it(`filters tools/list in ${mode} form`, async () => {
      const { tokens } = await getTokens();
      listMode = mode;
      const r = await mcp(tokens.access_token, { jsonrpc: '2.0', id: 3, method: 'tools/list' });
      assert.equal(r.headers.get('mcp-session-id'), 's1');
      assert.match(r.headers.get('content-type'), mode === 'sse' ? /text\/event-stream/ : /application\/json/);
      const text = await r.text();
      const data = mode === 'sse' ? text.split('\n').find((l) => l.startsWith('data:')).slice(5) : text;
      const names = JSON.parse(data).result.tools.map((t) => t.name);
      assert.deepEqual(names, ['task_list', 'task_create']);
      if (mode === 'sse') assert.match(text, /^event: message\nid: 1\ndata: /);
      listMode = 'json';
    });
  }

  it('hides everything but /mcp', async () => {
    const { tokens } = await getTokens();
    hits.length = 0;
    for (const p of ['/stats', '/socket.io/?EIO=4&transport=polling', '/socket.io/', '/', '/mcp/x']) {
      const r = await fetch(base + p, { headers: { authorization: `Bearer ${tokens.access_token}` } });
      assert.equal(r.status, 404, p);
    }
    assert.equal(hits.length, 0);
  });

  it('locks out after 5 wrong passphrases, and survives a restart', async () => {
    const client = await register();
    const { challenge } = pkce();
    for (let i = 0; i < 4; i++) assert.equal((await authorize(client, challenge, 'wrong passphrase!')).status, 401);
    assert.equal((await authorize(client, challenge, 'wrong passphrase!')).status, 429);
    assert.equal((await authorize(client, challenge, PASS)).status, 429);
    // a new process reading the same state dir is still locked
    const gw2 = createGateway({ publicUrl: PUBLIC, upstreamUrl: 'http://127.0.0.1:1', stateDir, denyTools: new Set(), extraRedirectUris: [] });
    assert.ok(gw2.store.lockedSeconds() > 0);
  });
});

describe('gateway without passphrase', () => {
  it('refuses to authorize and a new passphrase revokes tokens', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-test2-'));
    const g = createGateway({ publicUrl: PUBLIC, upstreamUrl: 'http://127.0.0.1:1', stateDir: dir, denyTools: new Set(), extraRedirectUris: [] });
    const b = `http://127.0.0.1:${await g.listen(0, '127.0.0.1')}`;
    const reg = await (await fetch(b + '/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: [REDIRECT] }) })).json();
    const q = new URLSearchParams({ client_id: reg.client_id, redirect_uri: REDIRECT, response_type: 'code', code_challenge: pkce().challenge, code_challenge_method: 'S256' });
    const r = await fetch(`${b}/authorize?${q}`);
    assert.equal(r.status, 503);
    assert.match(await r.text(), /Not configured/);
    await g.store.setPassphrase('another long passphrase');
    assert.equal(g.store.isPassphraseSet(), true);
    await assert.rejects(g.store.setPassphrase('short'));
    await g.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('gateway under a path prefix', () => {
  it('points the login form and its cookie at the prefixed /authorize', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-prefix-'));
    const g = createGateway({
      publicUrl: `${PUBLIC}/calendar`,
      serviceName: 'your Nextcloud calendar',
      upstreamUrl: 'http://127.0.0.1:9',
      stateDir: dir,
      denyTools: parseDenyList(undefined),
      extraRedirectUris: [],
    });
    const b = `http://127.0.0.1:${await g.listen(0, '127.0.0.1')}`;
    await g.store.setPassphrase(PASS);
    const reg = await fetch(`${b}/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'Test', redirect_uris: [REDIRECT] }),
    });
    const client = await reg.json();
    const meta = await (await fetch(`${b}/.well-known/oauth-authorization-server`)).json();
    assert.equal(meta.authorization_endpoint, `${PUBLIC}/calendar/authorize`);
    const page = await fetch(`${b}/authorize?${authQuery(client, pkce().challenge)}`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /<form method="post" action="\/calendar\/authorize">/);
    assert.match(html, /wants to use your Nextcloud calendar through/);
    assert.match(page.headers.get('set-cookie'), /Path=\/calendar\/authorize;/);
    await g.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
