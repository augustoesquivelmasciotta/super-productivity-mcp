import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { setupDayTools } from '../dist/tools/days.js';

// The day tools run against a fake client (the real one needs the app and the bridge plugin, which a unit test never starts).
let calls, fail, client;

const record = async (name, args, answer) => {
  calls.push([name, ...args]);
  if (fail) throw new Error(fail);
  return answer;
};
const fakeClient = {
  getDay: (...args) => record('getDay', args, { day: '2026-12-23', areas: [] }),
  setDayOrder: (...args) => record('setDayOrder', args, { day: '2026-12-23', sectionId: null, taskIds: ['b', 'a'] }),
  setTaskMomentParent: (...args) => record('setTaskMomentParent', args, { success: true, changedTaskIds: ['b'] }),
};

const out = (result) => JSON.parse(result.content[0].text);
const call = (name, args) => client.callTool({ name, arguments: args });

beforeEach(async () => {
  calls = [];
  fail = undefined;
  const server = new McpServer({ name: 'test', version: '0.0.0' });
  setupDayTools(server, fakeClient);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  client = new Client({ name: 'test-client', version: '0.0.0' });
  await client.connect(clientSide);
});

describe('get_day', () => {
  it('reads today when no day is given', async () => {
    assert.deepEqual(out(await call('get_day', {})), { day: '2026-12-23', areas: [] });
    assert.deepEqual(calls, [['getDay', 'today']]);
  });

  it('refuses what is not a day', async () => {
    const result = await call('get_day', { day: 'tomorrow' }).catch((e) => ({ isError: true, e }));
    assert.ok(result.isError);
    assert.deepEqual(calls, []);
  });
});

describe('set_day_order', () => {
  it('passes only the options given', async () => {
    await call('set_day_order', { day: 'today', taskIds: ['b', 'a'] });
    await call('set_day_order', { day: '2026-12-23', taskIds: ['b'], momentId: 'm', cardId: 'default', afterTaskId: 'a' });
    assert.deepEqual(calls, [
      ['setDayOrder', 'today', ['b', 'a'], undefined],
      ['setDayOrder', '2026-12-23', ['b'], { afterTaskId: 'a', momentId: 'm', cardId: 'default' }],
    ]);
  });

  it("answers the app's refusal as an error", async () => {
    fail = '2026-01-01 is a past day: its order is not changed';
    const result = await call('set_day_order', { day: '2026-01-01', taskIds: ['a'] });
    assert.ok(result.isError);
    assert.match(result.content[0].text, /past day/);
  });
});

describe('set_task_moment_parent', () => {
  it('nests and takes off', async () => {
    assert.deepEqual(out(await call('set_task_moment_parent', { taskIds: ['b'], parentTaskId: 'a' })), {
      success: true,
      changedTaskIds: ['b'],
    });
    await call('set_task_moment_parent', { taskIds: ['b'], parentTaskId: null });
    assert.deepEqual(calls, [
      ['setTaskMomentParent', ['b'], 'a'],
      ['setTaskMomentParent', ['b'], null],
    ]);
  });
});
