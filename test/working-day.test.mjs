import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { setupWorkingDayTools } from '../dist/tools/working-day.js';

// A fake of the app's local REST API; the real one (port 3876) is never called.
const TOKEN = 'test-token';
const TABLE = {
  '2026-12-20': ['weekend', false],
  '2026-12-08': ['holiday', false],
  '2026-12-07': ['bridge', false],
  '2026-12-21': [null, true],
};

let app, appUrl, tokenDir, tokenPath, client, hits;

const call = async (name, args = {}) => {
  const result = await client.callTool({ name, arguments: args });
  const text = result.content[0].text;
  return { isError: !!result.isError, text, json: result.isError || !text.startsWith('{') ? null : JSON.parse(text) };
};

before(async () => {
  app = http.createServer((req, res) => {
    hits.push({ method: req.method, url: req.url });
    const url = new URL(req.url, 'http://x');
    const send = (status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { ok: false, error: { code: 'UNAUTHORIZED', message: 'Bad token' } });
    if (req.method !== 'GET' || url.pathname !== '/working-day') return send(404, { ok: false, error: { code: 'NOT_FOUND', message: 'Route not found' } });
    const date = url.searchParams.get('date') ?? '2026-12-20';
    const row = TABLE[date];
    if (!row) return send(400, { ok: false, error: { code: 'INVALID_INPUT', message: 'date must be a real day' } });
    send(200, {
      ok: true,
      data: { date, isWorkingDay: row[1], reason: row[0], holidaysKnownUntil: '2027-12-31', holidaysCheckedOn: '2026-12-20' },
    });
  });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  appUrl = `http://127.0.0.1:${app.address().port}`;
  tokenDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-working-day-'));
  tokenPath = path.join(tokenDir, 'local-rest-api-token');
  const server = new McpServer({ name: 'test', version: '1.0.0' });
  setupWorkingDayTools(server);
  client = new Client({ name: 'test', version: '1.0.0' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
});

beforeEach(() => {
  hits = [];
  process.env.SP_REST_URL = appUrl;
  process.env.SP_REST_TOKEN_FILE = tokenPath;
  fs.writeFileSync(tokenPath, `${TOKEN}\n`);
});

after(async () => {
  await client.close();
  app.close();
  fs.rmSync(tokenDir, { recursive: true, force: true });
});

describe('get_working_day', () => {
  it('is the only tool and only reads', async () => {
    assert.deepEqual((await client.listTools()).tools.map((t) => t.name), ['get_working_day']);
    await call('get_working_day', { date: '2026-12-20' });
    assert.ok(hits.every((h) => h.method === 'GET'));
  });

  it('answers the four reasons', async () => {
    for (const [date, [reason, isWorkingDay]] of Object.entries(TABLE)) {
      const r = await call('get_working_day', { date });
      assert.equal(r.isError, false, date);
      assert.equal(r.json.reason, reason, date);
      assert.equal(r.json.isWorkingDay, isWorkingDay, date);
      assert.equal(r.json.holidaysKnownUntil, '2027-12-31');
    }
  });

  it('asks for today when no date is given', async () => {
    const r = await call('get_working_day');
    assert.equal(hits[0].url, '/working-day');
    assert.equal(r.json.date, '2026-12-20');
  });

  it('refuses a date that is not YYYY-MM-DD before calling the app', async () => {
    const r = await call('get_working_day', { date: 'tomorrow' });
    assert.equal(r.isError, true);
    assert.equal(hits.length, 0);
  });

  it('passes the app refusal of an impossible date through as an error', async () => {
    const r = await call('get_working_day', { date: '2026-02-30' });
    assert.equal(r.isError, true);
    assert.match(r.text, /real day/);
  });
});
