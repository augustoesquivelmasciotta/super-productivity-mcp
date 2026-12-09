// Checks the plugin's actions:dispatch handler against a fake PluginAPI that behaves like the SP fork's
// (19.0.1, read from the installed bundle): dispatchAction(action) takes ONE object {type, ...props},
// returns nothing, and throws at once when SP's plugin whitelist refuses the type. Run:
//   node scripts/test-actions-dispatch.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginDir = path.join(here, '..', 'mcp-bridge-plugin');
const pluginSource = fs.readFileSync(path.join(pluginDir, 'plugin-logic.js'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8'));

const plain = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

const loadPlugin = (api) => {
  const handlers = {};
  const socket = {
    id: 'sock-1',
    on: (event, fn) => (handlers[event] = fn),
    emit() {},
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
  // Fails the test when the handler never answers, which is the bug this guards (a timeout in production).
  const ask = (event, data) =>
    Promise.race([
      new Promise((resolve) => handlers[event](data, (v) => resolve(plain(v)))),
      new Promise((_, reject) => setImmediate(() => setTimeout(() => reject(new Error(`${event}: no answer`)), 200))),
    ]);
  return { ask };
};

const dispatched = [];
const WHITELIST = new Set(['[Task] SetCurrentTask']);
const plugin = loadPlugin({
  registerHook() {},
  onUnload() {},
  dispatchAction(...args) {
    if (args.length !== 1 || typeof args[0] !== 'object') throw new Error('dispatchAction takes one object');
    const action = args[0];
    if (!WHITELIST.has(action.type)) throw new Error(`Action type '${action.type}' is not allowed for plugins`);
    dispatched.push(plain(action)); // plain: objects built inside the sandbox have its own prototype
    // returns undefined, like the real one
  },
});

assert.ok(Number(manifest.version.split('.')[2]) >= 15, `plugin ${manifest.version} is older than the dispatch fix`);
assert.ok(
  Buffer.concat([fs.readFileSync(path.join(pluginDir, 'socket.io.min.js')), Buffer.from(pluginSource)]).equals(
    fs.readFileSync(path.join(pluginDir, 'plugin.js')),
  ),
  'plugin.js is stale: run `npm run build:plugin` in mcp-bridge-plugin',
);

// Start and stop tracking: one object, type merged with the props, a plain answer.
assert.deepEqual(await plugin.ask('actions:dispatch', { action: '[Task] SetCurrentTask', payload: { id: 'abc' } }), {
  success: true,
});
assert.deepEqual(dispatched.pop(), { type: '[Task] SetCurrentTask', id: 'abc' });
assert.deepEqual(await plugin.ask('actions:dispatch', { action: '[Task] SetCurrentTask', payload: { id: null } }), {
  success: true,
});
assert.deepEqual(dispatched.pop(), { type: '[Task] SetCurrentTask', id: null });

// An action without props; a type the payload cannot override.
assert.deepEqual(await plugin.ask('actions:dispatch', { action: '[Task] SetCurrentTask' }), { success: true });
assert.deepEqual(dispatched.pop(), { type: '[Task] SetCurrentTask' });
await plugin.ask('actions:dispatch', { action: '[Task] SetCurrentTask', payload: { type: 'evil', id: 'x' } });
assert.deepEqual(dispatched.pop(), { type: '[Task] SetCurrentTask', id: 'x' });

// Refusals answer with an error (they used to time out).
assert.deepEqual(await plugin.ask('actions:dispatch', { action: '[Task] DeleteTask', payload: { id: 'abc' } }), {
  error: "Action type '[Task] DeleteTask' is not allowed for plugins",
});
assert.equal(dispatched.length, 0);
assert.match((await plugin.ask('actions:dispatch', { action: '[Task] SetCurrentTask', payload: 'abc' })).error, /payload must be an object/);
assert.match((await plugin.ask('actions:dispatch', { action: '[Task] SetCurrentTask', payload: ['abc'] })).error, /payload must be an object/);
assert.match((await plugin.ask('actions:dispatch', { payload: { id: 'abc' } })).error, /action must be a non-empty/);
assert.match((await plugin.ask('actions:dispatch', {})).error, /action must be a non-empty/);
assert.equal(dispatched.length, 0);

// A build whose dispatchAction returns a promise (it may in a later release) works too, and a rejection is an error.
const async_ = loadPlugin({
  registerHook() {},
  onUnload() {},
  dispatchAction: async (a) => {
    if (a.id === 'bad') throw new Error('rejected');
  },
});
assert.deepEqual(await async_.ask('actions:dispatch', { action: 'x', payload: { id: 'ok' } }), { success: true });
assert.deepEqual(await async_.ask('actions:dispatch', { action: 'x', payload: { id: 'bad' } }), { error: 'rejected' });

console.log('test-actions-dispatch: all checks passed');
