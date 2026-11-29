// Checks the review-kind tools end to end without the app: the four MCP tools against a fake client that
// keeps outcomes the way the SP fork's plugin API does (the API's own message returned as it came, an old
// plugin named instead of a timeout) and the plugin's socket handlers run in a sandbox against a fake
// socket and a fake PluginAPI (what reaches each API method, the answers, failures as { error }, a build
// without the methods). Run after `npm run build`:
//   node scripts/test-reviews.mjs [distDir]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const dist = path.resolve(process.argv[2] ?? path.join(root, 'dist'));
const { setupReviewTools } = await import(pathToFileURL(path.join(dist, 'tools', 'reviews.js')).href);
const { z } = await import('zod');

// --- MCP tools ---------------------------------------------------------------------------------

const reading = (kind, over = {}) => ({
  kind,
  trusted: false,
  clean: 0,
  total: 0,
  windowDays: 14,
  reason: 'not trusted: no outcomes yet',
  rate: null,
  ...over,
});

let calls;
let pluginVersion;
let failWith;
const items = new Map();

const reset = () => {
  calls = [];
  pluginVersion = '1.0.12';
  failWith = null;
  items.clear();
};

const refuse = () => {
  if (failWith) throw new Error(failWith);
};

const client = {
  getConnectionStatus: () => ({ connected: true, lastStartup: pluginVersion ? { version: pluginVersion } : null }),
  recordReviewOutcome: async (input) => {
    calls.push({ op: 'record', input });
    refuse();
    const replaced = items.has(input.itemId);
    items.set(input.itemId, input);
    const mine = [...items.values()].filter((i) => i.kind === input.kind);
    return reading(input.kind, { itemId: input.itemId, replaced, total: mine.length, clean: mine.length, rate: 1 });
  },
  getReviewKind: async (kind) => {
    calls.push({ op: 'get', kind });
    refuse();
    return reading(kind);
  },
  listReviewKinds: async () => {
    calls.push({ op: 'list' });
    refuse();
    return [reading('infra-plan', { trusted: true }), reading('revisar')];
  },
  untrustReviewKind: async (kind) => {
    calls.push({ op: 'untrust', kind });
    refuse();
    return reading(kind, { changed: false });
  },
};

const tools = {};
const server = { registerTool: (name, def, handler) => (tools[name] = { def, handler }) };
setupReviewTools(server, client);
assert.deepEqual(Object.keys(tools).sort(), [
  'get_review_kind',
  'list_review_kinds',
  'record_review_outcome',
  'untrust_review_kind',
]);

const run = async (name, input) => {
  const parsed = z.object(tools[name].def.inputSchema).parse(input);
  const res = await tools[name].handler(parsed);
  const text = res.content[0].text;
  return { isError: !!res.isError, text, json: res.isError ? null : JSON.parse(text) };
};
const parseFails = (name, input) =>
  assert.throws(() => z.object(tools[name].def.inputSchema).parse(input), `${name} accepted ${JSON.stringify(input)}`);

const outcome = { kind: 'infra-plan', outcome: 'accepted', itemId: 'rb-0123456789ab', at: '2026-11-28T18:00:00-03:00' };

// Record: the arguments reach the client as given, the answer is the API's reading with success.
reset();
let res = await run('record_review_outcome', outcome);
assert.equal(res.isError, false);
assert.deepEqual(calls, [{ op: 'record', input: outcome }]);
assert.equal(res.json.success, true);
assert.equal(res.json.kind, 'infra-plan');
assert.equal(res.json.replaced, false);
assert.equal(res.json.itemId, 'rb-0123456789ab');
// The same item again is a replay: replaced.
res = await run('record_review_outcome', { ...outcome, outcome: 'edited' });
assert.equal(res.json.replaced, true);
assert.equal(res.json.total, 1);
// The schema takes three outcome words, a kind and the rest as text; nothing else.
parseFails('record_review_outcome', { ...outcome, outcome: 'ok' });
parseFails('record_review_outcome', { kind: 'k', outcome: 'accepted', itemId: 'rb-0123456789ab' });
parseFails('record_review_outcome', {});
// The API's own refusal reaches the caller as it came.
failWith = 'itemId must look like rb- followed by 12 hex characters';
res = await run('record_review_outcome', { ...outcome, itemId: 'nope' });
assert.equal(res.isError, true);
assert.equal(res.text, `Error: ${failWith}`);
failWith = null;

// Get: one kind; an unseen one is not an error.
reset();
res = await run('get_review_kind', { kind: 'never-seen' });
assert.deepEqual(calls, [{ op: 'get', kind: 'never-seen' }]);
assert.equal(res.json.trusted, false);
assert.equal(res.json.total, 0);
assert.equal(res.json.rate, null);
parseFails('get_review_kind', {});
failWith = 'Timeout waiting for plugin response for event reviews:getKind';
res = await run('get_review_kind', { kind: 'k' });
assert.equal(res.isError, true);
assert.equal(res.text, `Error: ${failWith}`);
failWith = null;

// List: count and kinds in the order the app gave.
reset();
res = await run('list_review_kinds', {});
assert.deepEqual(calls, [{ op: 'list' }]);
assert.equal(res.json.count, 2);
assert.deepEqual(res.json.kinds.map((k) => k.kind), ['infra-plan', 'revisar']);

// Untrust: the kind goes through, changed comes back.
reset();
res = await run('untrust_review_kind', { kind: 'infra-plan' });
assert.deepEqual(calls, [{ op: 'untrust', kind: 'infra-plan' }]);
assert.equal(res.json.changed, false);
parseFails('untrust_review_kind', {});
// There is no tool that grants trust.
assert.equal(Object.keys(tools).some((n) => /^(trust|grant)/.test(n)), false);

// An older plugin is named, and nothing is sent.
reset();
pluginVersion = '1.0.11';
const oneOfEach = [
  ['record_review_outcome', outcome],
  ['get_review_kind', { kind: 'k' }],
  ['list_review_kinds', {}],
  ['untrust_review_kind', { kind: 'k' }],
];
for (const [name, input] of oneOfEach) {
  res = await run(name, input);
  assert.equal(res.isError, true, name);
  assert.match(res.text, /1\.0\.11; review kinds need 1\.0\.12.*mcp-bridge-plugin\.zip/, name);
}
assert.equal(calls.length, 0);
for (const v of ['1.0.2', '1.0.9', '0.9.9']) {
  pluginVersion = v;
  res = await run('list_review_kinds', {});
  assert.equal(res.isError, true, v);
}
assert.equal(calls.length, 0);
// The same version, a newer one, and one the server has not heard from yet are let through.
for (const v of ['1.0.12', '1.1.0', '2.0.0', null]) {
  pluginVersion = v;
  res = await run('list_review_kinds', {});
  assert.equal(res.isError, false, String(v));
}

// --- Plugin handlers ---------------------------------------------------------------------------

const pluginDir = path.join(root, 'mcp-bridge-plugin');
const pluginSource = fs.readFileSync(path.join(pluginDir, 'plugin-logic.js'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8'));
const pluginPackage = JSON.parse(fs.readFileSync(path.join(pluginDir, 'package.json'), 'utf8'));

const plain = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

const loadPlugin = (api) => {
  const handlers = {};
  const emitted = [];
  const socket = {
    id: 'sock-1',
    on: (event, fn) => (handlers[event] = fn),
    emit: (event, payload) => emitted.push({ event, payload }),
    removeAllListeners() {},
    disconnect() {},
    io: { on() {}, engine: null },
  };
  const context = vm.createContext({
    io: () => socket,
    PluginAPI: api,
    console: { log() {}, warn() {}, error() {} },
    setTimeout: () => 0,
    clearTimeout() {},
    Promise,
  });
  vm.runInContext(pluginSource, context);
  const ask = (event, data) => new Promise((resolve) => handlers[event](data, (v) => resolve(plain(v))));
  return { handlers, emitted, ask };
};

const apiCalls = [];
const rec =
  (method, impl = () => undefined) =>
  async (...args) => {
    apiCalls.push([method, ...structuredClone(args)]);
    return impl(...args);
  };
const api = {
  registerHook() {},
  onUnload() {},
  recordReviewOutcome: rec('recordReviewOutcome', (o) => {
    if (o.itemId === 'bad') throw new Error('itemId must look like rb- followed by 12 hex characters');
    return reading(o.kind, { itemId: o.itemId, replaced: false });
  }),
  getReviewKind: rec('getReviewKind', (kind) => reading(kind)),
  listReviewKinds: rec('listReviewKinds', () => [reading('a'), reading('b')]),
  untrustReviewKind: rec('untrustReviewKind', (kind) => reading(kind, { changed: true })),
};
const plugin = loadPlugin(api);

// The heartbeat carries the version of manifest.json (and package.json says the same), 1.0.12 or later
// for these tools; the tools let the plugin of this very tree through.
plugin.handlers.connect();
assert.equal(plugin.emitted.find((e) => e.event === 'event:debug:startup').payload.version, manifest.version);
assert.equal(pluginPackage.version, manifest.version);
// 1.0.12 brought the review tools; later plugin versions keep them
assert.match(manifest.version, /^1\.0\.\d+$/);
assert.ok(Number(manifest.version.split('.')[2]) >= 12, `plugin ${manifest.version} is older than the review tools`);
reset();
pluginVersion = manifest.version;
res = await run('list_review_kinds', {});
assert.equal(res.isError, false, `the tools refuse the plugin they ship with (${manifest.version})`);

// plugin.js is what SP loads: socket.io.min.js + plugin-logic.js.
assert.ok(
  Buffer.concat([fs.readFileSync(path.join(pluginDir, 'socket.io.min.js')), Buffer.from(pluginSource)]).equals(
    fs.readFileSync(path.join(pluginDir, 'plugin.js')),
  ),
  'plugin.js is stale: run `npm run build:plugin` in mcp-bridge-plugin',
);

// The server's socket client emits exactly the events the plugin answers.
const serverSource = fs.readFileSync(path.join(root, 'src', 'index.ts'), 'utf8');
const emittedEvents = [...serverSource.matchAll(/emitWithAck\(\s*["'](reviews:[A-Za-z]+)["']/g)].map((m) => m[1]).sort();
const handledEvents = Object.keys(plugin.handlers).filter((e) => e.startsWith('reviews:')).sort();
assert.deepEqual(handledEvents, ['reviews:getKind', 'reviews:list', 'reviews:recordOutcome', 'reviews:untrust']);
assert.deepEqual(emittedEvents, handledEvents);

// Each handler: what reaches the API, and the API's answer as it is.
let answer = await plugin.ask('reviews:recordOutcome', { ...outcome, extra: 'dropped' });
assert.deepEqual(apiCalls.pop(), ['recordReviewOutcome', outcome]);
assert.equal(answer.kind, 'infra-plan');
assert.equal(answer.replaced, false);
answer = await plugin.ask('reviews:getKind', { kind: 'k' });
assert.deepEqual(apiCalls.pop(), ['getReviewKind', 'k']);
assert.equal(answer.trusted, false);
answer = await plugin.ask('reviews:list', {});
assert.deepEqual(apiCalls.pop(), ['listReviewKinds']);
assert.deepEqual(answer.map((k) => k.kind), ['a', 'b']);
answer = await plugin.ask('reviews:untrust', { kind: 'k' });
assert.deepEqual(apiCalls.pop(), ['untrustReviewKind', 'k']);
assert.equal(answer.changed, true);
// A call with no data at all still reaches the API (the API refuses the missing fields, not the plugin).
answer = await plugin.ask('reviews:getKind', undefined);
assert.deepEqual(apiCalls.pop(), ['getReviewKind', undefined]);

// A refusal comes back as { error } with the API's own words.
answer = await plugin.ask('reviews:recordOutcome', { ...outcome, itemId: 'bad' });
assert.deepEqual(answer, { error: 'itemId must look like rb- followed by 12 hex characters' });

// A build without the methods says so instead of hanging.
const bare = loadPlugin({ registerHook() {}, onUnload() {} });
for (const [event, data] of [
  ['reviews:recordOutcome', outcome],
  ['reviews:getKind', { kind: 'k' }],
  ['reviews:list', {}],
  ['reviews:untrust', { kind: 'k' }],
]) {
  answer = await bare.ask(event, data);
  assert.match(answer.error, /is not available in this Super Productivity build.*earned-autonomy/, event);
}

console.log('test-reviews: all checks passed');
