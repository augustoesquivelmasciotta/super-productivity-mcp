// Checks the app-setting tools end to end without the app: the two MCP tools against a fake client that
// behaves like the SP fork's plugin API (an old plugin is named instead of a timeout) and the plugin's
// socket handlers run in a sandbox against a fake socket and a fake PluginAPI. Run after `npm run build`:
//   node scripts/test-settings.mjs [distDir]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const dist = path.resolve(process.argv[2] ?? path.join(root, 'dist'));
const { setupSettingTools } = await import(pathToFileURL(path.join(dist, 'tools', 'settings.js')).href);
const { z } = await import('zod');

// --- MCP tools ---------------------------------------------------------------------------------

let calls;
let pluginVersion;
let value;
let failWith;

const reset = () => {
  calls = [];
  pluginVersion = '1.0.14';
  value = false;
  failWith = null;
};

const client = {
  getConnectionStatus: () => ({ connected: true, lastStartup: pluginVersion ? { version: pluginVersion } : null }),
  getNoDefaultDateInToday: async () => {
    calls.push({ op: 'get' });
    if (failWith) throw new Error(failWith);
    return { enabled: value };
  },
  setNoDefaultDateInToday: async (enabled) => {
    calls.push({ op: 'set', enabled });
    if (failWith) throw new Error(failWith);
    const changed = value !== enabled;
    value = enabled;
    return { enabled, changed };
  },
};

const tools = {};
const server = { registerTool: (name, def, handler) => (tools[name] = { def, handler }) };
setupSettingTools(server, client);
assert.deepEqual(Object.keys(tools).sort(), ['get_no_default_date_in_today', 'set_no_default_date_in_today']);

const run = async (name, input) => {
  const parsed = z.object(tools[name].def.inputSchema).parse(input);
  const res = await tools[name].handler(parsed);
  const text = res.content[0].text;
  return { isError: !!res.isError, text, json: res.isError ? null : JSON.parse(text) };
};
const parseFails = (input) =>
  assert.throws(() => z.object(tools.set_no_default_date_in_today.def.inputSchema).parse(input), JSON.stringify(input));

reset();
let res = await run('get_no_default_date_in_today', {});
assert.deepEqual(res.json, { success: true, enabled: false });
res = await run('set_no_default_date_in_today', { enabled: true });
assert.deepEqual(res.json, { success: true, enabled: true, changed: true });
res = await run('set_no_default_date_in_today', { enabled: true });
assert.deepEqual(res.json, { success: true, enabled: true, changed: false });
res = await run('get_no_default_date_in_today', {});
assert.deepEqual(res.json, { success: true, enabled: true });
parseFails({});
parseFails({ enabled: 'yes' });
parseFails({ enabled: 1 });

// A failure of the app reaches the caller as it came.
failWith = 'Timeout waiting for plugin response';
res = await run('get_no_default_date_in_today', {});
assert.equal(res.isError, true);
assert.equal(res.text, `Error: ${failWith}`);

// An older plugin is named, and nothing is sent.
reset();
pluginVersion = '1.0.13';
for (const [name, input] of [
  ['get_no_default_date_in_today', {}],
  ['set_no_default_date_in_today', { enabled: true }],
]) {
  res = await run(name, input);
  assert.equal(res.isError, true, name);
  assert.match(res.text, /1\.0\.13; the Today date tools need 1\.0\.14.*mcp-bridge-plugin\.zip/, name);
}
assert.equal(calls.length, 0);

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
const plugin = loadPlugin({
  registerHook() {},
  onUnload() {},
  getNoDefaultDateInToday: async (...args) => {
    apiCalls.push(['get', ...args]);
    return { enabled: false };
  },
  setNoDefaultDateInToday: async (...args) => {
    apiCalls.push(['set', ...args]);
    if (typeof args[0] !== 'boolean') throw new Error('enabled must be true or false');
    return { enabled: args[0], changed: true };
  },
});

// The heartbeat carries the version of manifest.json (package.json says the same), 1.0.14 or later.
plugin.handlers.connect();
assert.equal(plugin.emitted.find((e) => e.event === 'event:debug:startup').payload.version, manifest.version);
assert.equal(pluginPackage.version, manifest.version);
assert.ok(Number(manifest.version.split('.')[2]) >= 14, `plugin ${manifest.version} is older than the setting tools`);

// plugin.js is what SP loads: socket.io.min.js + plugin-logic.js.
assert.ok(
  Buffer.concat([fs.readFileSync(path.join(pluginDir, 'socket.io.min.js')), Buffer.from(pluginSource)]).equals(
    fs.readFileSync(path.join(pluginDir, 'plugin.js')),
  ),
  'plugin.js is stale: run `npm run build:plugin` in mcp-bridge-plugin',
);

// The server's socket client emits exactly the events the plugin answers.
const serverSource = fs.readFileSync(path.join(root, 'src', 'index.ts'), 'utf8');
const emittedEvents = [...serverSource.matchAll(/emitWithAck\(\s*["'](settings:[A-Za-z]+)["']/g)].map((m) => m[1]).sort();
const handledEvents = Object.keys(plugin.handlers).filter((e) => e.startsWith('settings:')).sort();
assert.deepEqual(handledEvents, ['settings:getNoDefaultDateInToday', 'settings:setNoDefaultDateInToday']);
assert.deepEqual(emittedEvents, handledEvents);

assert.deepEqual(await plugin.ask('settings:getNoDefaultDateInToday', {}), { enabled: false });
assert.deepEqual(apiCalls.pop(), ['get']);
assert.deepEqual(await plugin.ask('settings:setNoDefaultDateInToday', { enabled: true, extra: 'dropped' }), {
  enabled: true,
  changed: true,
});
assert.deepEqual(apiCalls.pop(), ['set', true]);
assert.deepEqual(await plugin.ask('settings:setNoDefaultDateInToday', { enabled: 'yes' }), {
  error: 'enabled must be true or false',
});

// A build without the methods says so instead of hanging.
const bare = loadPlugin({ registerHook() {}, onUnload() {} });
for (const [event, data] of [
  ['settings:getNoDefaultDateInToday', {}],
  ['settings:setNoDefaultDateInToday', { enabled: true }],
]) {
  const answer = await bare.ask(event, data);
  assert.match(answer.error, /is not available in this Super Productivity build.*add-task-no-default-today/, event);
}

console.log('test-settings: all checks passed');
