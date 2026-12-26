// Checks the repeat-config writes end to end without the app: the four MCP tools against a fake
// client (fields passed through, null kept, an old plugin named instead of a timeout, the move tool's
// target check and its 1.0.18 gate) and the plugin's
// socket handlers run in a sandbox against a fake socket and a fake PluginAPI (each answer carries
// the stored config, failures come back as { error }). Run after `npm run build`:
//   node scripts/test-repeat-cfgs.mjs [distDir]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(process.argv[2] ?? path.join(here, '..', 'dist'));
const { setupRepeatCfgTools } = await import(
  pathToFileURL(path.join(dist, 'tools', 'repeat-cfgs.js')).href
);
const { z } = await import('zod');

// --- MCP tools ---------------------------------------------------------------------------------

const tools = {};
const server = { registerTool: (name, def, handler) => (tools[name] = { def, handler }) };
const calls = [];
let pluginVersion = '1.0.9';
let failWith = null;
const client = {
  getConnectionStatus: () => ({ connected: true, lastStartup: pluginVersion ? { version: pluginVersion } : null }),
  addTaskRepeatCfg: async (taskId, cfg) => {
    calls.push({ op: 'add', taskId, cfg });
    if (failWith) throw new Error(failWith);
    return { repeatCfgId: 'cfg-new', repeatCfg: { id: 'cfg-new', ...cfg } };
  },
  updateTaskRepeatCfg: async (repeatCfgId, changes) => {
    calls.push({ op: 'update', repeatCfgId, changes });
    return { repeatCfgId, repeatCfg: { id: repeatCfgId, ...changes } };
  },
  deleteTaskRepeatCfg: async (repeatCfgId) => {
    calls.push({ op: 'delete', repeatCfgId });
    return { repeatCfgId, deleted: true };
  },
  moveTaskRepeatCfgToParent: async (repeatCfgId, target) => {
    calls.push({ op: 'move', repeatCfgId, target });
    if (failWith) throw new Error(failWith);
    return moveAnswer;
  },
};
const moveAnswer = {
  repeatCfgId: 'c1',
  repeatCfg: { id: 'c1', parentTaskId: 'p1', parentRepeatCfgId: 'pc1' },
  parentTaskId: 'p1',
  movedCopy: { fromId: 'rpt_c1_2026-12-17', toId: 'rpt_c1_ins_2026-12-17' },
  copyLeft: null,
};
setupRepeatCfgTools(server, client);
assert.deepEqual(Object.keys(tools).sort(), [
  'create_task_repeat_cfg',
  'delete_task_repeat_cfg',
  'move_task_repeat_cfg_to_parent',
  'update_task_repeat_cfg',
]);

const run = async (name, input) => {
  const parsed = z.object(tools[name].def.inputSchema).parse(input);
  const res = await tools[name].handler(parsed);
  const text = res.content[0].text;
  return { isError: !!res.isError, text, json: res.isError ? null : JSON.parse(text) };
};
const parseFails = (name, input) =>
  assert.throws(() => z.object(tools[name].def.inputSchema).parse(input), `${name} accepted ${JSON.stringify(input)}`);

// Create: only the fields given reach the client, null kept (it removes a time in the app).
let res = await run('create_task_repeat_cfg', {
  taskId: '7n_TCj6E-6Ih2sq0RhHFK',
  quickSetting: 'MONTHLY_CURRENT_DATE',
  startTime: null,
});
assert.equal(res.isError, false);
assert.deepEqual(calls.pop(), {
  op: 'add',
  taskId: '7n_TCj6E-6Ih2sq0RhHFK',
  cfg: { quickSetting: 'MONTHLY_CURRENT_DATE', startTime: null },
});
assert.equal(res.json.success, true);
assert.equal(res.json.repeatCfgId, 'cfg-new');

// A full routine: weekdays, time, reminder, subtasks.
await run('create_task_repeat_cfg', {
  taskId: 't1',
  repeatCycle: 'WEEKLY',
  monday: true,
  thursday: true,
  startTime: '18:30',
  remindAt: 'AtStart',
  shouldInheritSubtasks: true,
  startDate: '2026-10-26',
});
assert.deepEqual(calls.pop().cfg, {
  repeatCycle: 'WEEKLY',
  monday: true,
  thursday: true,
  startTime: '18:30',
  remindAt: 'AtStart',
  shouldInheritSubtasks: true,
  startDate: '2026-10-26',
});

// skipNonWorkingDays is passed through both ways, false included; a wrong type is refused.
await run('create_task_repeat_cfg', { taskId: 't1', skipNonWorkingDays: true });
assert.deepEqual(calls.pop().cfg, { skipNonWorkingDays: true });
await run('update_task_repeat_cfg', { repeatCfgId: 'c1', skipNonWorkingDays: false });
assert.deepEqual(calls.pop().changes, { skipNonWorkingDays: false });
parseFails('create_task_repeat_cfg', { taskId: 't1', skipNonWorkingDays: 'yes' });

// projectId moves a config: update passes it through, with or without other fields, an empty one is
// refused, and create still drops it (the config belongs to its task's project).
await run('update_task_repeat_cfg', { repeatCfgId: 'c1', projectId: 'p2' });
assert.deepEqual(calls.pop(), { op: 'update', repeatCfgId: 'c1', changes: { projectId: 'p2' } });
await run('update_task_repeat_cfg', { repeatCfgId: 'c1', projectId: 'INBOX_PROJECT', skipOverdue: true });
assert.deepEqual(calls.pop().changes, { projectId: 'INBOX_PROJECT', skipOverdue: true });
parseFails('update_task_repeat_cfg', { repeatCfgId: 'c1', projectId: '' });
parseFails('update_task_repeat_cfg', { repeatCfgId: 'c1', projectId: null });
assert.equal('projectId' in tools.create_task_repeat_cfg.def.inputSchema, false);

// Keys the app keeps for itself never reach it.
await run('create_task_repeat_cfg', { taskId: 't1', projectId: 'p2', subTaskTemplates: [] });
assert.deepEqual(calls.pop().cfg, {});

// Shapes refused before the app: bad cycle, bad date, bad time, repeatEvery < 1, bad weekday.
parseFails('create_task_repeat_cfg', { taskId: 't1', repeatCycle: 'HOURLY' });
parseFails('create_task_repeat_cfg', { taskId: 't1', startDate: '22/10/2026' });
parseFails('create_task_repeat_cfg', { taskId: 't1', startTime: '7pm' });
parseFails('create_task_repeat_cfg', { taskId: 't1', repeatEvery: 0 });
parseFails('create_task_repeat_cfg', { taskId: 't1', monthlyWeekday: 7 });
parseFails('create_task_repeat_cfg', {});

// M1: a subtask id is passed through like any task id and the answer comes back (the server holds no
// refusal of its own, and the description no longer says subtasks are refused).
res = await run('create_task_repeat_cfg', { taskId: 'subtask-1', quickSetting: 'DAILY' });
assert.equal(res.isError, false);
assert.deepEqual(calls.pop(), { op: 'add', taskId: 'subtask-1', cfg: { quickSetting: 'DAILY' } });
assert.equal(res.json.repeatCfgId, 'cfg-new');
assert.doesNotMatch(tools.create_task_repeat_cfg.def.description, /[Rr]efused for subtasks|cannot repeat/);
assert.match(tools.create_task_repeat_cfg.def.description, /subtask is accepted/);
assert.match(tools.create_task_repeat_cfg.def.description, /parentRepeatCfgId/);
assert.match(tools.create_task_repeat_cfg.def.description, /issue/);

// An error from the app comes back as a tool error.
failWith = 'Task t1 already repeats (repeat config c1). Change it with updateTaskRepeatCfg().';
res = await run('create_task_repeat_cfg', { taskId: 't1' });
assert.equal(res.isError, true);
assert.match(res.text, /already repeats/);
calls.pop();
failWith = null;

// Update: pause, resume, and nothing-to-change refused.
res = await run('update_task_repeat_cfg', { repeatCfgId: 'c1', isPaused: true });
assert.equal(res.isError, false);
assert.deepEqual(calls.pop(), { op: 'update', repeatCfgId: 'c1', changes: { isPaused: true } });
await run('update_task_repeat_cfg', { repeatCfgId: 'c1', isPaused: false, monthlyWeekOfMonth: null, monthlyWeekday: null });
assert.deepEqual(calls.pop().changes, { isPaused: false, monthlyWeekOfMonth: null, monthlyWeekday: null });
res = await run('update_task_repeat_cfg', { repeatCfgId: 'c1' });
assert.equal(res.isError, true);
assert.match(res.text, /Nothing to change/);
assert.equal(calls.length, 0);

// M2: the move tool. Neither or both targets are refused before anything is sent.
pluginVersion = '1.0.18';
res = await run('move_task_repeat_cfg_to_parent', { repeatCfgId: 'c1' });
assert.equal(res.isError, true);
assert.match(res.text, /exactly one target.*none was given/);
res = await run('move_task_repeat_cfg_to_parent', { repeatCfgId: 'c1', parentTaskId: 'p1', parentRepeatCfgId: 'pc1' });
assert.equal(res.isError, true);
assert.match(res.text, /exactly one target.*more than one/);
parseFails('move_task_repeat_cfg_to_parent', { parentTaskId: 'p1' });
// unlink is a target of its own: with another one it is refused, unlink false is "not given".
res = await run('move_task_repeat_cfg_to_parent', { repeatCfgId: 'c1', unlink: true, parentTaskId: 'p1' });
assert.equal(res.isError, true);
assert.match(res.text, /exactly one target.*more than one/);
res = await run('move_task_repeat_cfg_to_parent', { repeatCfgId: 'c1', unlink: true, parentRepeatCfgId: 'pc1' });
assert.equal(res.isError, true);
res = await run('move_task_repeat_cfg_to_parent', { repeatCfgId: 'c1', unlink: false });
assert.equal(res.isError, true);
assert.match(res.text, /exactly one target.*none was given/);
parseFails('move_task_repeat_cfg_to_parent', { repeatCfgId: 'c1', unlink: 'yes' });
assert.equal(calls.length, 0);

// Plugins 1.0.15 and 1.0.17 are named with the installed and the required version, nothing is sent.
for (const v of ['1.0.15', '1.0.17']) {
  pluginVersion = v;
  res = await run('move_task_repeat_cfg_to_parent', { repeatCfgId: 'c1', parentTaskId: 'p1' });
  assert.equal(res.isError, true, v);
  assert.match(res.text, new RegExp(`is ${v.replace(/\./g, '\\.')}; moving a repeat series needs 1\\.0\\.18 or later.*mcp-bridge-plugin\\.zip`), v);
}
assert.equal(calls.length, 0);

// A 1.0.18 plugin gets the call with the arguments, and the app's answer comes back unchanged.
pluginVersion = '1.0.18';
res = await run('move_task_repeat_cfg_to_parent', { repeatCfgId: 'c1', parentTaskId: 'p1' });
assert.equal(res.isError, false);
assert.deepEqual(calls.pop(), { op: 'move', repeatCfgId: 'c1', target: { parentTaskId: 'p1' } });
const { success, ...answerBody } = res.json;
assert.equal(success, true);
assert.deepEqual(answerBody, moveAnswer);
res = await run('move_task_repeat_cfg_to_parent', { repeatCfgId: 'c1', parentRepeatCfgId: 'pc1' });
assert.deepEqual(calls.pop(), { op: 'move', repeatCfgId: 'c1', target: { parentRepeatCfgId: 'pc1' } });
// unlink: true sends parentTaskId null (the app's unlink), and the plugin passes it on.
res = await run('move_task_repeat_cfg_to_parent', { repeatCfgId: 'c1', unlink: true });
assert.equal(res.isError, false);
assert.deepEqual(calls.pop(), { op: 'move', repeatCfgId: 'c1', target: { parentTaskId: null } });
pluginVersion = '1.0.17';
res = await run('move_task_repeat_cfg_to_parent', { repeatCfgId: 'c1', unlink: true });
assert.equal(res.isError, true, 'the unlink needs the same 1.0.18 plugin');
assert.match(res.text, /needs 1\.0\.18 or later/);
assert.equal(calls.length, 0);
pluginVersion = '1.0.18';
// A copy left in place reports why.
const savedAnswer = { ...moveAnswer };
moveAnswer.movedCopy = null;
moveAnswer.copyLeft = { id: 'rpt_c1_2026-12-17', reason: 'progress' };
res = await run('move_task_repeat_cfg_to_parent', { repeatCfgId: 'c1', parentTaskId: 'p1' });
assert.deepEqual(res.json.copyLeft, { id: 'rpt_c1_2026-12-17', reason: 'progress' });
assert.equal(res.json.movedCopy, null);
calls.pop();
Object.assign(moveAnswer, savedAnswer);
// An app error comes back as a tool error.
failWith = 'Parent series has no live copy to move under.';
res = await run('move_task_repeat_cfg_to_parent', { repeatCfgId: 'c1', parentRepeatCfgId: 'pc1' });
assert.equal(res.isError, true);
assert.match(res.text, /no live copy/);
calls.pop();
failWith = null;
// The other repeat tools keep their 1.0.9 gate: a 1.0.15 plugin still writes.
pluginVersion = '1.0.15';
res = await run('delete_task_repeat_cfg', { repeatCfgId: 'c1' });
assert.equal(res.isError, false);
calls.pop();
pluginVersion = '1.0.9';

// Delete.
res = await run('delete_task_repeat_cfg', { repeatCfgId: 'c1' });
assert.equal(res.isError, false);
assert.deepEqual(calls.pop(), { op: 'delete', repeatCfgId: 'c1' });
assert.equal(res.json.deleted, true);

// A plugin older than 1.0.9 is named, and nothing is sent to it.
pluginVersion = '1.0.8';
for (const [name, input] of [
  ['create_task_repeat_cfg', { taskId: 't1' }],
  ['update_task_repeat_cfg', { repeatCfgId: 'c1', isPaused: true }],
  ['delete_task_repeat_cfg', { repeatCfgId: 'c1' }],
]) {
  res = await run(name, input);
  assert.equal(res.isError, true, name);
  assert.match(res.text, /1\.0\.8.*1\.0\.9.*mcp-bridge-plugin\.zip/, name);
}
assert.equal(calls.length, 0);
// A newer one, and one the server has not heard from yet, are let through.
for (const v of ['1.0.10', '1.1.0', null]) {
  pluginVersion = v;
  res = await run('delete_task_repeat_cfg', { repeatCfgId: 'c1' });
  assert.equal(res.isError, false, String(v));
  calls.pop();
}

// --- Plugin handlers ---------------------------------------------------------------------------

const pluginSource = fs.readFileSync(path.join(here, '..', 'mcp-bridge-plugin', 'plugin-logic.js'), 'utf8');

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
  // A callback-style handler as a promise of its single answer, as plain data: objects made inside
  // the sandbox have its own Object prototype, which deepStrictEqual would hold against them.
  const ask = (event, data) =>
    new Promise((resolve) => handlers[event](data, (v) => resolve(plain(v))));
  return { handlers, emitted, ask };
};

const stored = {
  'cfg-1': { id: 'cfg-1', repeatCycle: 'MONTHLY', quickSetting: 'MONTHLY_CURRENT_DATE' },
};
const apiCalls = [];
const api = {
  registerHook() {},
  onUnload() {},
  getAppState: async () => ({ taskRepeatCfgs: stored }),
  addTaskRepeatCfg: async (taskId, cfg) => {
    apiCalls.push(['add', taskId, cfg]);
    if (taskId === 'issue-task') throw new Error('A task linked to an issue cannot repeat.');
    return 'cfg-1';
  },
  moveTaskRepeatCfgToParent: async (id, target) => {
    apiCalls.push(['move', id, target]);
    if (target.parentTaskId === 'bad') throw new Error('The target is inside the copy\'s own branch.');
    return { repeatCfgId: id, repeatCfg: { id, stale: true }, parentTaskId: target.parentTaskId ?? 'resolved-copy', movedCopy: null, copyLeft: { id: 'c-1', reason: 'done' } };
  },
  updateTaskRepeatCfg: async (id, changes) => void apiCalls.push(['update', id, changes]),
  deleteTaskRepeatCfg: async (id) => void apiCalls.push(['delete', id]),
};
const plugin = loadPlugin(api);

// The heartbeat carries the version in manifest.json, which is what the server's check reads.
const manifest = JSON.parse(fs.readFileSync(path.join(here, '..', 'mcp-bridge-plugin', 'manifest.json'), 'utf8'));
plugin.handlers.connect();
assert.deepEqual(plain(plugin.emitted.find((e) => e.event === 'event:debug:startup').payload), {
  version: manifest.version,
  socketId: 'sock-1',
});

let answer = await plugin.ask('repeatCfgs:create', { taskId: 't1', cfg: { quickSetting: 'MONTHLY_CURRENT_DATE' } });
assert.deepEqual(plain(apiCalls.pop()), ['add', 't1', { quickSetting: 'MONTHLY_CURRENT_DATE' }]);
assert.deepEqual(answer, { repeatCfgId: 'cfg-1', repeatCfg: stored['cfg-1'] });

answer = await plugin.ask('repeatCfgs:create', { taskId: 't1' });
assert.deepEqual(plain(apiCalls.pop()), ['add', 't1', {}]);

// M1 (plugin side): a subtask id reaches the plugin API like any other; the app decides.
answer = await plugin.ask('repeatCfgs:create', { taskId: 'sub', cfg: {} });
assert.deepEqual(plain(apiCalls.pop()), ['add', 'sub', {}]);
assert.deepEqual(answer, { repeatCfgId: 'cfg-1', repeatCfg: stored['cfg-1'] });

answer = await plugin.ask('repeatCfgs:create', { taskId: 'issue-task', cfg: {} });
apiCalls.pop();
assert.deepEqual(answer, { error: 'A task linked to an issue cannot repeat.' });

answer = await plugin.ask('repeatCfgs:update', { repeatCfgId: 'cfg-1', changes: { isPaused: true } });
assert.deepEqual(plain(apiCalls.pop()), ['update', 'cfg-1', { isPaused: true }]);
assert.deepEqual(answer, { repeatCfgId: 'cfg-1', repeatCfg: stored['cfg-1'] });

answer = await plugin.ask('repeatCfgs:update', { repeatCfgId: 'gone', changes: { isPaused: true } });
apiCalls.pop();
assert.deepEqual(answer, { repeatCfgId: 'gone', repeatCfg: null });

answer = await plugin.ask('repeatCfgs:delete', { repeatCfgId: 'cfg-1' });
assert.deepEqual(plain(apiCalls.pop()), ['delete', 'cfg-1']);
assert.deepEqual(answer, { repeatCfgId: 'cfg-1', deleted: true });

// M4: repeatCfgs:moveToParent calls the plugin API method with one target, reads the config back,
// and returns the rest of the app's answer unchanged.
answer = await plugin.ask('repeatCfgs:moveToParent', { repeatCfgId: 'cfg-1', parentTaskId: 'p1' });
assert.deepEqual(plain(apiCalls.pop()), ['move', 'cfg-1', { parentTaskId: 'p1' }]);
assert.deepEqual(answer, {
  repeatCfgId: 'cfg-1',
  repeatCfg: stored['cfg-1'],
  parentTaskId: 'p1',
  movedCopy: null,
  copyLeft: { id: 'c-1', reason: 'done' },
});
answer = await plugin.ask('repeatCfgs:moveToParent', { repeatCfgId: 'cfg-1', parentRepeatCfgId: 'pc-1' });
assert.deepEqual(plain(apiCalls.pop()), ['move', 'cfg-1', { parentRepeatCfgId: 'pc-1' }]);
assert.equal(answer.parentTaskId, 'resolved-copy');
// unlink: a null parentTaskId reaches the plugin API as null (JSON keeps it).
answer = await plugin.ask('repeatCfgs:moveToParent', { repeatCfgId: 'cfg-1', parentTaskId: null });
assert.deepEqual(plain(apiCalls.pop()), ['move', 'cfg-1', { parentTaskId: null }]);
assert.equal(answer.repeatCfgId, 'cfg-1');
// A refusal of the app comes back as { error }.
answer = await plugin.ask('repeatCfgs:moveToParent', { repeatCfgId: 'cfg-1', parentTaskId: 'bad' });
apiCalls.pop();
assert.deepEqual(answer, { error: "The target is inside the copy's own branch." });

// A Super Productivity build without the methods says so instead of throwing in the handler.
const stock = loadPlugin({ registerHook() {}, onUnload() {}, getAppState: api.getAppState });
for (const [event, method] of [
  ['repeatCfgs:create', 'addTaskRepeatCfg'],
  ['repeatCfgs:update', 'updateTaskRepeatCfg'],
  ['repeatCfgs:delete', 'deleteTaskRepeatCfg'],
  ['repeatCfgs:moveToParent', 'moveTaskRepeatCfgToParent'],
]) {
  answer = await stock.ask(event, { taskId: 't1', repeatCfgId: 'cfg-1' });
  assert.match(answer.error, new RegExp(`${method} is not available`), event);
}

// The read handler is untouched.
answer = await plugin.ask('repeatCfgs:get', {});
assert.deepEqual(answer, [stored['cfg-1']]);

console.log('repeat config writes: ok');
