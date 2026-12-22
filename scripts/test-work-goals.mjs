// Checks the three work goal tools end to end without the app: the MCP tools against a fake of the app's
// local REST API (the real one, on port 3876, is never called). Run after `npm run build`:
//   node scripts/test-work-goals.mjs [distDir]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(process.argv[2] ?? path.join(here, '..', 'dist'));
const { setupWorkGoalTools } = await import(pathToFileURL(path.join(dist, 'tools', 'work-goals.js')).href);

const TOKEN = 'test-token';
const HOUR = 60 * 60 * 1000;
let hits = [];
let hasRoutes = true;

const app = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (chunk) => (raw += chunk));
  req.on('end', () => {
    const body = raw ? JSON.parse(raw) : undefined;
    hits.push({ method: req.method, url: req.url, body });
    const send = (status, payload) =>
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(payload));
    const fail = (status, code, message) => send(status, { ok: false, error: { code, message } });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return fail(401, 'UNAUTHORIZED', 'Bad token');
    if (!hasRoutes) return fail(404, 'NOT_FOUND', 'Route not found');
    if (req.method === 'GET' && req.url === '/work-goals') {
      return send(200, { ok: true, data: { mode: { presetId: null, period: null }, presets: [] } });
    }
    if (req.method === 'PATCH' && req.url === '/work-goals/presets/p1') {
      return send(200, { ok: true, data: { id: 'p1', weekGoal: body.weekGoal ?? 40 * HOUR, changed: true } });
    }
    if (req.method === 'PATCH' && req.url === '/work-goals/mode') {
      return send(200, {
        ok: true,
        data: { presetId: body.presetId, period: body.presetId ? body.period ?? 'day' : null, changed: true },
      });
    }
    return fail(404, 'WORK_GOAL_NOT_FOUND', 'No work goal preset has that id');
  });
});
await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
const tokenDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-work-goals-'));
process.env.SP_REST_URL = `http://127.0.0.1:${app.address().port}`;
process.env.SP_REST_TOKEN_FILE = path.join(tokenDir, 'local-rest-api-token');
fs.writeFileSync(process.env.SP_REST_TOKEN_FILE, `${TOKEN}\n`);

const server = new McpServer({ name: 'test', version: '1.0.0' });
setupWorkGoalTools(server);
const client = new Client({ name: 'test', version: '1.0.0' });
const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
await Promise.all([server.connect(serverSide), client.connect(clientSide)]);

const call = async (name, args = {}) => {
  hits = [];
  const result = await client.callTool({ name, arguments: args });
  const text = result.content[0].text;
  return { isError: !!result.isError, text, json: text.startsWith('{') ? JSON.parse(text) : null };
};

try {
  assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), [
    'get_work_goals',
    'set_work_goal_mode',
    'set_work_goal_week_goal',
  ]);

  const read = await call('get_work_goals');
  assert.equal(read.isError, false);
  assert.deepEqual(read.json.mode, { presetId: null, period: null });
  assert.deepEqual(hits.map((h) => h.method), ['GET']);

  const set = await call('set_work_goal_week_goal', { id: 'p1', hours: 37.5 });
  assert.equal(set.json.changed, true);
  assert.deepEqual(hits[0].body, { weekGoal: 37.5 * HOUR });
  await call('set_work_goal_week_goal', { id: 'p1', hours: null });
  assert.deepEqual(hits[0].body, { weekGoal: null });

  for (const hours of [0, -1, 200, '30']) {
    const refused = await call('set_work_goal_week_goal', { id: 'p1', hours });
    assert.equal(refused.isError, true, `hours ${hours}`);
    assert.equal(hits.length, 0, `hours ${hours} reached the app`);
  }

  const missing = await call('set_work_goal_week_goal', { id: 'gone', hours: 1 });
  assert.equal(missing.isError, true);
  assert.match(missing.text, /404: No work goal preset has that id/);

  const week = await call('set_work_goal_mode', { presetId: 'p1', period: 'week' });
  assert.deepEqual(hits[0].body, { presetId: 'p1', period: 'week' });
  assert.equal(week.json.period, 'week');
  await call('set_work_goal_mode', { presetId: null });
  assert.deepEqual(hits[0].body, { presetId: null });
  const badPeriod = await call('set_work_goal_mode', { presetId: 'p1', period: 'month' });
  assert.equal(badPeriod.isError, true);
  assert.equal(hits.length, 0);

  hasRoutes = false;
  const old = await call('get_work_goals');
  assert.equal(old.isError, true);
  assert.match(old.text, /has no GET \/work-goals route/);

  console.log('work goal tools: all checks passed');
} finally {
  await client.close();
  app.close();
  fs.rmSync(tokenDir, { recursive: true, force: true });
}
