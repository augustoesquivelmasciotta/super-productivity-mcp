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

// Version 1.0.25: the manifest, the startup stamp (plugin-logic.js and the bundled plugin.js) agree.
assert.equal(manifest.version, '1.0.25');
const stamp = (src) => /event:debug:startup", \{ version: "([\d.]+)"/.exec(src)?.[1];
assert.equal(stamp(pluginSource), manifest.version, 'startup stamp in plugin-logic.js');
assert.equal(stamp(bundled), manifest.version, 'startup stamp in plugin.js (run npm run plugin:zip)');
assert.ok(bundled.includes('tasks:setMoment'), 'plugin.js is stale: run npm run plugin:zip');
assert.ok(bundled.includes('moments:card'), 'plugin.js is stale: run npm run plugin:zip');

// A host with the method.
const seen = [];
const cardCalls = [];
const withApi = loadPlugin({
  ...base,
  getTasks: async () => [{ id: 'b', momentCardId: 'fresh' }],
  momentCard: async (options) => {
    cardCalls.push(plain(options));
    if (options.action === 'remove') throw new Error('Card c1 holds tasks');
    return options.action === 'place' ? { cardId: 'new1' } : {};
  },
  setTaskMoment: async (taskIds, momentId, options) => {
    seen.push(options === undefined ? [plain(taskIds), momentId] : [plain(taskIds), momentId, plain(options)]);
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

// With a card: the options reach the app as the third argument; without one the call keeps its two arguments.
await withApi.ask('tasks:setMoment', { taskIds: ['b'], momentId: 'm1', cardId: 'c1' });
await withApi.ask('tasks:setMoment', { taskIds: ['b'], momentId: 'm1', newCard: true });
assert.deepEqual(seen.slice(-2), [[['b'], 'm1', { cardId: 'c1' }], [['b'], 'm1', { newCard: true }]]);
// The answer names the card: the one given, or the new one read back from the task.
assert.equal((await withApi.ask('tasks:setMoment', { taskIds: ['b'], momentId: 'm1', cardId: 'c1' })).cardId, 'c1');
assert.equal((await withApi.ask('tasks:setMoment', { taskIds: ['b'], momentId: 'm1', newCard: true })).cardId, 'fresh');
// What the app refuses of a card comes back as an error.
assert.deepEqual(await withApi.ask('tasks:setMoment', { taskIds: [], momentId: 'm1', newCard: true }), { error: 'No tasks given' });

// A place (B3') reaches the app as it came, null included.
await withApi.ask('tasks:setMoment', { taskIds: ['b'], momentId: 'm1', afterTaskId: null, parentTaskId: 'a' });
assert.deepEqual(seen.at(-1), [['b'], 'm1', { afterTaskId: null, parentTaskId: 'a' }]);

// moments:card hands the request to PluginAPI.momentCard as it came and answers the new card's id for place.
assert.deepEqual(await withApi.ask('moments:card', { action: 'place', momentId: 'm1', day: '2026-12-21', sectionId: 's1' }), {
  success: true,
  cardId: 'new1',
});
assert.deepEqual(await withApi.ask('moments:card', { action: 'fold', momentId: 'm1', day: '2026-12-21', cardId: 'c1' }), {
  success: true,
});
assert.deepEqual(cardCalls, [
  { action: 'place', momentId: 'm1', day: '2026-12-21', sectionId: 's1' },
  { action: 'fold', momentId: 'm1', day: '2026-12-21', cardId: 'c1' },
]);
assert.deepEqual(await withApi.ask('moments:card', { action: 'remove', momentId: 'm1', day: '2026-12-21', cardId: 'c1' }), {
  error: 'Card c1 holds tasks',
});

// A host without the method answers at once with a clear error.
const without = loadPlugin(base);
const answer = await without.ask('tasks:setMoment', { taskIds: ['a'], momentId: 'm1' });
assert.match(answer.error, /no PluginAPI\.setTaskMoment/);
const noCard = await without.ask('moments:card', { action: 'place', momentId: 'm1', day: '2026-12-21' });
assert.match(noCard.error, /no PluginAPI\.momentCard/);

console.log('set_task_moment and moments:card plugin handlers: ok');
