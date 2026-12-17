// Checks get_task_repeat_cfgs' parent links against a fake client: a config that follows a parent
// series gets parentSeries with that series' newest live copy, a config linked to one task gets
// parentTask, an unlinked one gets neither, and a missing parent comes back null. Run after
// `npm run build`:
//   node scripts/test-repeat-cfg-parents.mjs [distDir]
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(process.argv[2] ?? path.join(here, '..', 'dist'));
const { setupTaskTools } = await import(pathToFileURL(path.join(dist, 'tools', 'tasks.js')).href);

const tools = {};
const server = { registerTool: (name, def, handler) => (tools[name] = { def, handler }) };
let cfgs = [];
let tasks = [];
let taskReads = 0;
const client = {
  getTaskRepeatCfgs: async () => cfgs,
  getTasks: async () => {
    taskReads++;
    return tasks;
  },
};
setupTaskTools(server, client);

const read = async () => {
  const res = await tools.get_task_repeat_cfgs.handler({});
  assert.ok(!res.isError, res.content[0].text);
  const body = JSON.parse(res.content[0].text);
  assert.equal(body.count, body.repeatCfgs.length);
  return Object.fromEntries(body.repeatCfgs.map((c) => [c.id, c]));
};

cfgs = [
  { id: 'sup', title: 'Suplementos', repeatCycle: 'DAILY' },
  { id: 'b12', title: 'B12', repeatCycle: 'DAILY', repeatEvery: 2, parentTaskId: 'sup-old', parentRepeatCfgId: 'sup' },
  { id: 'lone', title: 'Child of a plain task', parentTaskId: 'plain' },
  { id: 'gone', title: 'Parent no longer live', parentTaskId: 'missing' },
  { id: 'noparent', title: 'Top level' },
  { id: 'orphan', title: 'Parent series deleted', parentRepeatCfgId: 'deleted-series' },
];
tasks = [
  { id: 'sup-old', title: 'Suplementos', isDone: true, created: 100, repeatCfgId: 'sup' },
  { id: 'sup-new', title: 'Suplementos', isDone: false, created: 200, repeatCfgId: 'sup' },
  { id: 'other', title: 'Unrelated', isDone: false, created: 300, repeatCfgId: 'noparent' },
  { id: 'plain', title: 'Plain parent', isDone: false, created: 50 },
];

let out = await read();
assert.deepEqual(out.b12.parentSeries, {
  repeatCfgId: 'sup',
  title: 'Suplementos',
  currentCopy: { id: 'sup-new', title: 'Suplementos', isDone: false },
});
assert.ok(!('parentTask' in out.b12), 'a series-following config gets no parentTask');
assert.equal(out.b12.parentTaskId, 'sup-old', 'the config comes back as stored');
assert.equal(out.b12.parentRepeatCfgId, 'sup');
assert.deepEqual(out.lone.parentTask, { id: 'plain', title: 'Plain parent', repeatCfgId: null, isDone: false });
assert.ok(!('parentSeries' in out.lone));
assert.equal(out.gone.parentTask, null, 'a parent that is not live reads null');
for (const id of ['sup', 'noparent']) {
  assert.ok(!('parentSeries' in out[id]) && !('parentTask' in out[id]), `${id} has neither key`);
}
assert.deepEqual(out.orphan.parentSeries, { repeatCfgId: 'deleted-series', title: null, currentCopy: null });

// The parent series' copies all gone: currentCopy null. A parent task that repeats shows its repeatCfgId.
tasks = [{ id: 'plain', title: 'Plain parent', isDone: true, created: 50, repeatCfgId: 'rc' }];
out = await read();
assert.equal(out.b12.parentSeries.currentCopy, null);
assert.deepEqual(out.lone.parentTask, { id: 'plain', title: 'Plain parent', repeatCfgId: 'rc', isDone: true });

// Nothing linked: the task list is not even read, and the configs come back as they are.
cfgs = [{ id: 'a', title: 'A' }];
taskReads = 0;
out = await read();
assert.deepEqual(out.a, { id: 'a', title: 'A' });
assert.equal(taskReads, 0);

console.log('repeat config parents: ok');
