// Checks the plugin's day handlers (days:get, days:setOrder, tasks:setMomentParent) against fake
// PluginAPIs: the fork's, and an older build's, which must be answered at once. Run:
//   node scripts/test-day-handlers.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginSource = fs.readFileSync(path.join(here, '..', 'mcp-bridge-plugin', 'plugin-logic.js'), 'utf8');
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
  return (event, data) =>
    new Promise((resolve) => handlers[event](data, (v) => resolve(plain(v))));
};

const base = { registerHook() {}, onUnload() {} };
const calls = [];
const withApi = loadPlugin({
  ...base,
  getDay: async (day) => (calls.push(['getDay', day]), { day: '2026-12-23', areas: [] }),
  setDayOrder: async (...args) => (calls.push(['setDayOrder', ...plain(args)]), { day: args[0], sectionId: null, taskIds: ['b', 'a'] }),
  setTaskMomentParent: async (ids, parent) => {
    calls.push(['setTaskMomentParent', plain(ids), parent]);
    if (parent === 'bad') throw new Error('nothing written: b OTHER_BLOCK');
    return ids;
  },
});

assert.deepEqual(await withApi('days:get', { day: 'today' }), { day: '2026-12-23', areas: [] });
assert.deepEqual(await withApi('days:setOrder', { day: 'today', taskIds: ['b'], options: { sectionId: 's1' } }), {
  day: 'today',
  sectionId: null,
  taskIds: ['b', 'a'],
});
assert.deepEqual(await withApi('tasks:setMomentParent', { taskIds: ['b'], parentTaskId: null }), {
  success: true,
  taskIds: ['b'],
  parentTaskId: null,
  changedTaskIds: ['b'],
});
assert.deepEqual(await withApi('tasks:setMomentParent', { taskIds: ['b'], parentTaskId: 'bad' }), {
  error: 'nothing written: b OTHER_BLOCK',
});
assert.deepEqual(calls.slice(0, 3), [
  ['getDay', 'today'],
  ['setDayOrder', 'today', ['b'], { sectionId: 's1' }],
  ['setTaskMomentParent', ['b'], null],
]);

const without = loadPlugin(base);
for (const [event, name] of [
  ['days:get', 'getDay'],
  ['days:setOrder', 'setDayOrder'],
  ['tasks:setMomentParent', 'setTaskMomentParent'],
]) {
  const answer = await without(event, { day: 'today', taskIds: ['a'], parentTaskId: null });
  assert.match(answer.error, new RegExp(`no PluginAPI\\.${name};`));
}

console.log('day plugin handlers: ok');
