// Sessions expire and are capped, unknown sessions get 404, the server restarts itself when its memory
// is large and nothing is in flight, and only local clients get in (Host and Origin).
// Run: npm run test:sessions (builds first).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';
import { io } from 'socket.io-client';
import { SessionStore } from '../dist/session-store.js';
import { checkRequest, guardConfigFromEnv, isAllowedOrigin } from '../dist/http-guard.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

const children = [];
after(() => {
  for (const c of children) if (c.exitCode === null) c.kill('SIGKILL');
});

async function startServer(env = {}) {
  const port = await freePort();
  const child = spawn(process.execPath, ['dist/index.js', 'start'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), MCP_HOST: '127.0.0.1', SP_MCP_RESTART_AT_MB: '0', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const exited = new Promise((r) => child.on('exit', (code) => r(code)));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      await fetch(base + '/stats');
      break;
    } catch {
      await sleep(50);
    }
  }
  return { base, port, child, exited, log: () => log };
}

const HDRS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };

async function initSession(base, name = 'test') {
  const r = await fetch(base + '/mcp', {
    method: 'POST',
    headers: HDRS,
    body: JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name, version: '0' } },
    }),
  });
  assert.equal(r.status, 200);
  await r.text();
  const sid = r.headers.get('mcp-session-id');
  assert.ok(sid);
  await fetch(base + '/mcp', {
    method: 'POST',
    headers: { ...HDRS, 'mcp-session-id': sid },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  }).then((x) => x.text());
  return sid;
}

const callTool = (base, sid, name, args = {}) =>
  fetch(base + '/mcp', {
    method: 'POST',
    headers: { ...HDRS, 'mcp-session-id': sid },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } }),
  });

const stats = async (base) => (await fetch(base + '/stats')).json();

// ---------------------------------------------------------------------------

describe('SessionStore', () => {
  const fake = () => {
    const closed = [];
    return { closed, make: (id) => ({ close: async () => closed.push(id) }) };
  };

  it('closes a session idle for the timeout, not a busy one', () => {
    let t = 0;
    const f = fake();
    const s = new SessionStore({ idleMs: 100, maxSessions: 10, now: () => t });
    s.add('a', f.make('a'), 'x', false);
    s.add('b', f.make('b'), 'x', false);
    s.begin('b'); // a GET stream stays open
    t = 99;
    assert.equal(s.sweep(), 0);
    t = 100;
    assert.equal(s.sweep(), 1);
    assert.deepEqual(f.closed, ['a']);
    t = 10_000;
    assert.equal(s.sweep(), 0, 'a session with a request open is never idle');
    s.end('b');
    t = 10_099;
    assert.equal(s.sweep(), 0, 'idle time counts from the end of the last request');
    t = 10_100;
    assert.equal(s.sweep(), 1);
    assert.equal(s.stats().expired, 2);
    assert.equal(s.size, 0);
  });

  it('over the cap, closes the session idle the longest, never a busy one', () => {
    let t = 0;
    const f = fake();
    const s = new SessionStore({ idleMs: 1e9, maxSessions: 2, now: () => t });
    s.add('old', f.make('old'), 'x', false);
    t = 1;
    s.add('busy', f.make('busy'), 'x', true);
    t = 2;
    s.add('new', f.make('new'), 'x', false);
    assert.deepEqual(f.closed, ['old']);
    assert.ok(!s.has('old') && s.has('busy') && s.has('new'));
    s.begin('new');
    t = 3;
    s.add('third', f.make('third'), 'x', true);
    assert.equal(s.size, 3, 'every session busy: the count may pass the cap');
    assert.equal(s.stats().evicted, 1);
  });

  it('counts a close from the client apart from its own closes', () => {
    const f = fake();
    const s = new SessionStore({ idleMs: 0, maxSessions: 5 });
    s.add('a', f.make('a'), 'x', false);
    s.onTransportClosed('a');
    assert.equal(s.stats().closedByClient, 1);
    s.onTransportClosed('a');
    assert.equal(s.stats().closedByClient, 1);
  });
});

describe('http guard', () => {
  const cfg = guardConfigFromEnv({}, '127.0.0.1');

  it('lets local clients in', () => {
    for (const h of [{ host: '127.0.0.1:3996' }, { host: 'localhost:3996' }, { host: '[::1]:3996' },
      { host: '127.0.0.1:3996', origin: 'http://localhost:4200' },
      { host: '127.0.0.1:3996', origin: 'http://127.0.0.1:3996' }]) {
      assert.ok(checkRequest(h, cfg).ok, JSON.stringify(h));
    }
  });

  it('keeps foreign Host and Origin out', () => {
    for (const h of [{ host: 'evil.example:3996' }, {}, { host: '127.0.0.1.evil.example' },
      { host: '127.0.0.1:3996', origin: 'https://evil.example' }, { host: '127.0.0.1:3996', origin: 'null' },
      { host: '127.0.0.1:3996', origin: 'file://' },
      { host: '127.0.0.1:3996', origin: 'http://localhost.evil.example' },
      { host: '127.0.0.1:3996', origin: 'http://127.0.0.1.nip.io' }]) {
      assert.equal(checkRequest(h, cfg).ok, false, JSON.stringify(h));
    }
  });

  it('adds origins and hosts from the environment; no Host check on a public bind', () => {
    const c = guardConfigFromEnv({ SP_MCP_ALLOWED_ORIGINS: 'app://sp', SP_MCP_ALLOWED_HOSTS: 'mac.local' }, '127.0.0.1');
    assert.ok(isAllowedOrigin('app://sp', c));
    assert.ok(checkRequest({ host: 'mac.local:3996' }, c).ok);
    const pub = guardConfigFromEnv({}, '0.0.0.0');
    assert.ok(checkRequest({ host: 'vps.example:3000' }, pub).ok);
    assert.equal(checkRequest({ host: 'vps.example:3000', origin: 'https://evil.example' }, pub).ok, false);
  });
});

describe('server: sessions', () => {
  it('closes an idle session; its id then gets 404 on POST, GET and DELETE', async () => {
    const srv = await startServer({ SP_MCP_SESSION_IDLE_MS: '400', SP_MCP_SWEEP_MS: '50' });
    const sid = await initSession(srv.base, 'idle-test');
    assert.equal((await stats(srv.base)).sessions.open, 1);
    await sleep(900);
    const st = await stats(srv.base);
    assert.equal(st.sessions.open, 0);
    assert.equal(st.sessions.expired, 1);
    const post = await callTool(srv.base, sid, 'list_projects');
    assert.equal(post.status, 404);
    assert.match(await post.text(), /Session not found/);
    for (const method of ['GET', 'DELETE']) {
      const r = await fetch(srv.base + '/mcp', { method, headers: { ...HDRS, 'mcp-session-id': sid } });
      assert.equal(r.status, 404, method);
    }
    assert.match(srv.log(), /client=idle-test/);
    srv.child.kill();
  });

  it('keeps a session whose GET stream is open, and closes it once the stream ends', async () => {
    const srv = await startServer({ SP_MCP_SESSION_IDLE_MS: '400', SP_MCP_SWEEP_MS: '50' });
    const sid = await initSession(srv.base);
    const ac = new AbortController();
    const stream = await fetch(srv.base + '/mcp', {
      method: 'GET', headers: { accept: 'text/event-stream', 'mcp-session-id': sid }, signal: ac.signal,
    });
    assert.equal(stream.status, 200);
    await sleep(900);
    assert.equal((await stats(srv.base)).sessions.open, 1);
    ac.abort();
    await sleep(900);
    assert.equal((await stats(srv.base)).sessions.open, 0);
    srv.child.kill();
  });

  it('caps the open sessions, closing the oldest idle ones', async () => {
    const srv = await startServer({ SP_MCP_MAX_SESSIONS: '3' });
    const ids = [];
    for (let i = 0; i < 5; i++) ids.push(await initSession(srv.base));
    await sleep(100);
    const st = await stats(srv.base);
    assert.equal(st.sessions.open, 3);
    assert.equal(st.sessions.evicted, 2);
    assert.equal((await callTool(srv.base, ids[0], 'list_projects')).status, 404);
    assert.equal((await callTool(srv.base, ids[1], 'list_projects')).status, 404);
    const last = await callTool(srv.base, ids[4], 'list_projects');
    assert.equal(last.status, 200);
    await last.text();
    srv.child.kill();
  });

  it('a DELETE from the client frees the session at once', async () => {
    const srv = await startServer();
    const sid = await initSession(srv.base);
    const r = await fetch(srv.base + '/mcp', { method: 'DELETE', headers: { 'mcp-session-id': sid } });
    assert.equal(r.status, 200);
    const st = await stats(srv.base);
    assert.equal(st.sessions.open, 0);
    assert.equal(st.sessions.closedByClient, 1);
    srv.child.kill();
  });
});

describe('server: self-restart', () => {
  it('exits 0 over the memory limit, only once no call is in flight', async () => {
    const srv = await startServer({
      SP_MCP_RESTART_AT_MB: '1',
      SP_MCP_RESTART_CHECK_MS: '50',
      SP_MCP_RESTART_MIN_UPTIME_MS: '2500',
    });
    const plugin = io(srv.base, { transports: ['websocket'], reconnection: false });
    plugin.on('projects:get', (_data, ack) => setTimeout(() => ack([{ id: 'p1', title: 'P' }]), 3000));
    await new Promise((r) => plugin.on('connect', r));
    const sid = await initSession(srv.base);
    let answeredAt = 0;
    const call = callTool(srv.base, sid, 'list_projects').then(async (r) => {
      const text = await r.text();
      answeredAt = Date.now();
      return { status: r.status, text };
    });
    await sleep(2800); // past the minimum uptime, with the call still waiting on the plugin
    const mid = await stats(srv.base);
    assert.equal(srv.child.exitCode, null, 'must not exit while a call is in flight');
    assert.ok(mid.callsInFlight >= 1 && mid.pluginCallsPending === 1, JSON.stringify(mid));
    assert.ok(mid.memory.usedMB > 1 && typeof mid.memory.rssMB === 'number');
    const res = await call;
    assert.equal(res.status, 200);
    assert.match(res.text, /p1/);
    const code = await Promise.race([srv.exited, sleep(5000).then(() => 'still running')]);
    assert.equal(code, 0);
    const exitedAt = Date.now();
    assert.ok(answeredAt > 0 && answeredAt <= exitedAt);
    assert.match(srv.log(), /Self-restart: usedMB=/);
    plugin.close();
  });

  it('exits at once when idle and over the limit', async () => {
    const srv = await startServer({
      SP_MCP_RESTART_AT_MB: '1', SP_MCP_RESTART_CHECK_MS: '20', SP_MCP_RESTART_MIN_UPTIME_MS: '0',
    });
    const code = await Promise.race([srv.exited, sleep(5000).then(() => 'still running')]);
    assert.equal(code, 0);
  });
});

describe('server: local clients only', () => {
  it('refuses a foreign Origin or Host on /stats, /mcp and Socket.IO, and lets local ones in', async () => {
    const srv = await startServer();
    const evil = { origin: 'https://evil.example' };

    let r = await fetch(srv.base + '/stats', { headers: evil });
    assert.equal(r.status, 403);
    assert.equal(r.headers.get('access-control-allow-origin'), null);

    r = await fetch(srv.base + '/mcp', {
      method: 'POST', headers: { ...HDRS, ...evil },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    assert.equal(r.status, 403);

    r = await fetch(srv.base + '/socket.io/?EIO=4&transport=polling', { headers: evil });
    assert.equal(r.status, 403);

    // DNS rebinding: a page on evil.example resolved to 127.0.0.1 sends its own Host.
    const { request } = await import('node:http');
    const rebound = await new Promise((resolve) => {
      request({ host: '127.0.0.1', port: srv.port, path: '/stats', headers: { host: `evil.example:${srv.port}` } },
        (res) => { res.resume(); resolve(res.statusCode); }).end();
    });
    assert.equal(rebound, 403);

    // A foreign page's WebSocket cannot take the plugin's place.
    const bad = io(srv.base, { transports: ['websocket'], extraHeaders: evil, reconnection: false });
    const badResult = await new Promise((resolve) => {
      bad.on('connect', () => resolve('connected'));
      bad.on('connect_error', () => resolve('refused'));
    });
    bad.close();
    assert.equal(badResult, 'refused');
    assert.equal((await stats(srv.base)).connected, false);

    // Local clients: no Origin (the plugin sends none: the SP app strips it) and a loopback origin.
    r = await fetch(srv.base + '/stats', { headers: { origin: 'http://localhost:4200' } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('access-control-allow-origin'), 'http://localhost:4200');
    for (const origin of [undefined, 'http://127.0.0.1:4200']) {
      const ok = io(srv.base, { transports: ['websocket'], extraHeaders: origin ? { origin } : {}, reconnection: false });
      const res = await new Promise((resolve) => {
        ok.on('connect', () => resolve('connected'));
        ok.on('connect_error', (e) => resolve('refused ' + e.message));
      });
      ok.close();
      assert.equal(res, 'connected', String(origin));
    }
    const sid = await initSession(srv.base);
    assert.ok(sid);
    srv.child.kill();
  });
});
