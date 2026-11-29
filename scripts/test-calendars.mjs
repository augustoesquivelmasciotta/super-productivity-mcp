// Checks the calendar tools end to end without the app: the two MCP tools against a fake client that behaves
// like the SP fork's plugin API (the URL never comes back, an id that is not a calendar is refused, an old
// plugin is named instead of a timeout) and the plugin's socket handlers run in a sandbox against a fake
// socket and a fake PluginAPI. Run after `npm run build`:
//   node scripts/test-calendars.mjs [distDir]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const dist = path.resolve(process.argv[2] ?? path.join(root, 'dist'));
const { setupCalendarTools } = await import(pathToFileURL(path.join(dist, 'tools', 'calendars.js')).href);
const { z } = await import('zod');

// --- MCP tools ---------------------------------------------------------------------------------

const cal = (id, over = {}) => ({
  id,
  host: 'calendar.example.com',
  isEnabled: true,
  defaultProjectId: 'proj-1',
  isReferenceCalendar: false,
  isAutoImportForCurrentDay: false,
  isAutoImportUpcoming: false,
  ...over,
});

let calls;
let pluginVersion;
let failWith;
const calendars = new Map();

const reset = () => {
  calls = [];
  pluginVersion = '1.0.13';
  failWith = null;
  calendars.clear();
  calendars.set('cal-1', cal('cal-1'));
  calendars.set('cal-2', cal('cal-2', { isReferenceCalendar: true }));
};

const client = {
  getConnectionStatus: () => ({ connected: true, lastStartup: pluginVersion ? { version: pluginVersion } : null }),
  listCalendars: async () => {
    calls.push({ op: 'list' });
    if (failWith) throw new Error(failWith);
    return [...calendars.values()];
  },
  setCalendarAutoImportUpcoming: async (calendarId, enabled) => {
    calls.push({ op: 'set', calendarId, enabled });
    if (failWith) throw new Error(failWith);
    const current = calendars.get(calendarId);
    if (!current) throw new Error(`"${calendarId}" is not the id of a calendar provider`);
    const changed = current.isAutoImportUpcoming !== enabled;
    const next = { ...current, isAutoImportUpcoming: enabled };
    calendars.set(calendarId, next);
    return { ...next, changed };
  },
};

const tools = {};
const server = { registerTool: (name, def, handler) => (tools[name] = { def, handler }) };
setupCalendarTools(server, client);
assert.deepEqual(Object.keys(tools).sort(), ['list_calendars', 'set_calendar_auto_import_upcoming']);

const run = async (name, input) => {
  const parsed = z.object(tools[name].def.inputSchema).parse(input);
  const res = await tools[name].handler(parsed);
  const text = res.content[0].text;
  return { isError: !!res.isError, text, json: res.isError ? null : JSON.parse(text) };
};
const parseFails = (name, input) =>
  assert.throws(() => z.object(tools[name].def.inputSchema).parse(input), `${name} accepted ${JSON.stringify(input)}`);

// List: count and calendars as the app gave them; nothing that looks like a URL.
reset();
let res = await run('list_calendars', {});
assert.deepEqual(calls, [{ op: 'list' }]);
assert.equal(res.json.success, true);
assert.equal(res.json.count, 2);
assert.deepEqual(res.json.calendars.map((c) => c.id), ['cal-1', 'cal-2']);
assert.equal(res.json.calendars[0].isAutoImportUpcoming, false);
assert.equal(/icalUrl|https?:\/\//.test(res.text), false);

// Set: the arguments reach the client as given; the reading after the change comes back with changed.
reset();
res = await run('set_calendar_auto_import_upcoming', { calendarId: 'cal-1', enabled: true });
assert.deepEqual(calls, [{ op: 'set', calendarId: 'cal-1', enabled: true }]);
assert.equal(res.json.isAutoImportUpcoming, true);
assert.equal(res.json.changed, true);
res = await run('set_calendar_auto_import_upcoming', { calendarId: 'cal-1', enabled: true });
assert.equal(res.json.changed, false);
res = await run('set_calendar_auto_import_upcoming', { calendarId: 'cal-1', enabled: false });
assert.equal(res.json.isAutoImportUpcoming, false);
assert.equal(res.json.changed, true);
parseFails('set_calendar_auto_import_upcoming', { calendarId: 'cal-1' });
parseFails('set_calendar_auto_import_upcoming', { calendarId: 'cal-1', enabled: 'yes' });
parseFails('set_calendar_auto_import_upcoming', { enabled: true });

// An id that is not a calendar is refused with the app's own words.
res = await run('set_calendar_auto_import_upcoming', { calendarId: 'jira-1', enabled: true });
assert.equal(res.isError, true);
assert.equal(res.text, 'Error: "jira-1" is not the id of a calendar provider');

// A failure of the app reaches the caller as it came.
failWith = 'Timeout waiting for plugin response for event calendars:list';
res = await run('list_calendars', {});
assert.equal(res.isError, true);
assert.equal(res.text, `Error: ${failWith}`);

// An older plugin is named, and nothing is sent.
reset();
pluginVersion = '1.0.12';
for (const [name, input] of [
  ['list_calendars', {}],
  ['set_calendar_auto_import_upcoming', { calendarId: 'cal-1', enabled: true }],
]) {
  res = await run(name, input);
  assert.equal(res.isError, true, name);
  assert.match(res.text, /1\.0\.12; calendar settings need 1\.0\.13.*mcp-bridge-plugin\.zip/, name);
}
assert.equal(calls.length, 0);
for (const v of ['1.0.2', '1.0.9', '0.9.9']) {
  pluginVersion = v;
  res = await run('list_calendars', {});
  assert.equal(res.isError, true, v);
}
assert.equal(calls.length, 0);
for (const v of ['1.0.13', '1.1.0', '2.0.0', null]) {
  pluginVersion = v;
  res = await run('list_calendars', {});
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
  listCalendars: rec('listCalendars', () => [cal('cal-1'), cal('cal-2')]),
  setCalendarAutoImportUpcoming: rec('setCalendarAutoImportUpcoming', (id, enabled) => {
    if (id === 'bad') throw new Error('"bad" is not the id of a calendar provider');
    return { ...cal(id, { isAutoImportUpcoming: enabled }), changed: true };
  }),
};
const plugin = loadPlugin(api);

// The heartbeat carries the version of manifest.json (package.json says the same), 1.0.13 or later.
plugin.handlers.connect();
assert.equal(plugin.emitted.find((e) => e.event === 'event:debug:startup').payload.version, manifest.version);
assert.equal(pluginPackage.version, manifest.version);
assert.ok(Number(manifest.version.split('.')[2]) >= 13, `plugin ${manifest.version} is older than the calendar tools`);
reset();
pluginVersion = manifest.version;
res = await run('list_calendars', {});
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
const emittedEvents = [...serverSource.matchAll(/emitWithAck\(\s*["'](calendars:[A-Za-z]+)["']/g)].map((m) => m[1]).sort();
const handledEvents = Object.keys(plugin.handlers).filter((e) => e.startsWith('calendars:')).sort();
assert.deepEqual(handledEvents, ['calendars:list', 'calendars:setAutoImportUpcoming']);
assert.deepEqual(emittedEvents, handledEvents);

// Each handler: what reaches the API, and the API's answer as it is.
let answer = await plugin.ask('calendars:list', {});
assert.deepEqual(apiCalls.pop(), ['listCalendars']);
assert.deepEqual(answer.map((c) => c.id), ['cal-1', 'cal-2']);
answer = await plugin.ask('calendars:setAutoImportUpcoming', { calendarId: 'cal-1', enabled: true, extra: 'dropped' });
assert.deepEqual(apiCalls.pop(), ['setCalendarAutoImportUpcoming', 'cal-1', true]);
assert.equal(answer.isAutoImportUpcoming, true);
assert.equal(answer.changed, true);

// A refusal comes back as { error } with the API's own words.
answer = await plugin.ask('calendars:setAutoImportUpcoming', { calendarId: 'bad', enabled: true });
assert.deepEqual(answer, { error: '"bad" is not the id of a calendar provider' });

// A build without the methods says so instead of hanging.
const bare = loadPlugin({ registerHook() {}, onUnload() {} });
for (const [event, data] of [
  ['calendars:list', {}],
  ['calendars:setAutoImportUpcoming', { calendarId: 'cal-1', enabled: true }],
]) {
  answer = await bare.ask(event, data);
  assert.match(answer.error, /is not available in this Super Productivity build.*calendar-autoimport/, event);
}

console.log('test-calendars: all checks passed');
