// Checks the plugin's tasks:setMoment handler against fake PluginAPIs: one with setTaskMoment (the fork's,
// which resolves the ids that changed and rejects what it refuses), one without it (an older build, which
// must be answered at once and not left to time out). Run:
//   node scripts/test-set-task-moment.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginDir = path.join(here, '..', 'mcp-bridge-plugin');
const pluginSource = fs.readFileSync(path.join(pluginDir, 'plugin-logic.js'), 'utf8');
const bundled = fs.readFileSync(path.join(pluginDir, 'plugin.js'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8'));

const plain = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

const loadPlugin = (api) => {
  const handlers = {};
  const emitted = [];
  const socket = {
    id: 'sock-1',
    on: (event, fn) => (handlers[event] = fn),
    emit: (event, data) => emitted.push([event, plain(data)]),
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
  const ask = (event, data) =>
    Promise.race([
      new Promise((resolve) => handlers[event](data, (v) => resolve(plain(v)))),
      new Promise((_, reject) => setImmediate(() => setTimeout(() => reject(new Error(`${event}: no answer`)), 200))),
    ]);
  return { ask, handlers, emitted };
};

const base = { registerHook() {}, onUnload() {} };

// Version 1.0.22: the manifest, the startup stamp (plugin-logic.js and the bundled plugin.js) agree.
assert.equal(manifest.version, '1.0.22');
const stamp = (src) => /event:debug:startup", \{ version: "([\d.]+)"/.exec(src)?.[1];
assert.equal(stamp(pluginSource), manifest.version, 'startup stamp in plugin-logic.js');
assert.equal(stamp(bundled), manifest.version, 'startup stamp in plugin.js (run npm run plugin:zip)');
assert.ok(bundled.includes('tasks:setMoment'), 'plugin.js is stale: run npm run plugin:zip');

// A host with the method.
const seen = [];
const withApi = loadPlugin({
  ...base,
  setTaskMoment: async (taskIds, momentId) => {
    seen.push([plain(taskIds), momentId]);
    if (!taskIds.length) throw new Error('No tasks given');
    if (momentId === 'plain-tag') throw new Error('Not a moment');
    return taskIds.filter((id) => id !== 'already');
  },
});
assert.deepEqual(await withApi.ask('tasks:setMoment', { taskIds: ['a', 'already'], momentId: 'm1' }), {
  success: true,
  changedTaskIds: ['a'],
});
assert.deepEqual(await withApi.ask('tasks:setMoment', { taskIds: ['a'], momentId: null }), {
  success: true,
  changedTaskIds: ['a'],
});
// An absent momentId is a removal, never an undefined handed to the app.
await withApi.ask('tasks:setMoment', { taskIds: ['a'] });
assert.deepEqual(seen, [[['a', 'already'], 'm1'], [['a'], null], [['a'], null]]);
// What the app refuses comes back as an error, not as a hang.
assert.deepEqual(await withApi.ask('tasks:setMoment', { taskIds: [], momentId: 'm1' }), { error: 'No tasks given' });
assert.deepEqual(await withApi.ask('tasks:setMoment', { taskIds: ['a'], momentId: 'plain-tag' }), { error: 'Not a moment' });

// A host without the method answers at once with a clear error.
const without = loadPlugin(base);
const answer = await without.ask('tasks:setMoment', { taskIds: ['a'], momentId: 'm1' });
assert.match(answer.error, /no PluginAPI\.setTaskMoment/);

console.log('set_task_moment plugin handler: ok');
