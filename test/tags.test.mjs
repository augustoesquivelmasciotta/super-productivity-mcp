import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { setupTagTools } from '../dist/tools/tags.js';

// The tag tools run against a fake client (the real one needs the app and the bridge plugin, which a unit test never starts).
let calls, replies, client;

const fakeClient = {
  getTags: async () => replies.getTags,
  createTag: async (params) => {
    calls.push(['createTag', params]);
    return 'new-tag';
  },
  updateTag: async (tagId, updates) => {
    calls.push(['updateTag', tagId, updates]);
  },
  setTaskDayAnchor: async (taskIds, anchorId) => {
    calls.push(['setTaskDayAnchor', taskIds, anchorId]);
    if (replies.setTaskDayAnchorError) throw new Error(replies.setTaskDayAnchorError);
    return replies.setTaskDayAnchor;
  },
  setTaskMoment: async (taskIds, momentId, options) => {
    calls.push(options === undefined ? ['setTaskMoment', taskIds, momentId] : ['setTaskMoment', taskIds, momentId, options]);
    if (replies.setTaskMomentError) throw new Error(replies.setTaskMomentError);
    return replies.setTaskMoment;
  },
  momentCard: async (options) => {
    calls.push(['momentCard', options]);
    if (replies.momentCardError) throw new Error(replies.momentCardError);
    return replies.momentCard;
  },
};

const text = (result) => result.content[0].text;

beforeEach(async () => {
  calls = [];
  replies = { getTags: [], setTaskMoment: { success: true, changedTaskIds: [] }, setTaskDayAnchor: { success: true, changedTaskIds: [] }, momentCard: { success: true } };
  const server = new McpServer({ name: 'test', version: '0.0.0' });
  setupTagTools(server, fakeClient);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  client = new Client({ name: 'test-client', version: '0.0.0' });
  await client.connect(clientSide);
});

describe('list_tags', () => {
  it('shows isMoment, false when the tag has none', async () => {
    replies.getTags = [
      { id: 'a', title: 'Morning', isMoment: true },
      { id: 'b', title: 'Plain' },
    ];
    const out = JSON.parse(text(await client.callTool({ name: 'list_tags', arguments: {} })));
    assert.equal(out.count, 2);
    assert.equal(out.tags[0].isMoment, true);
    assert.equal(out.tags[1].isMoment, false);
    assert.equal(out.tags[1].isHighlight, false);
    assert.equal(out.tags[1].isHiddenFromMenu, false);
  });
});

describe('create_tag and update_tag', () => {
  it('create_tag passes isMoment through', async () => {
    await client.callTool({ name: 'create_tag', arguments: { title: 'Evening', isMoment: true } });
    assert.deepEqual(calls, [['createTag', { title: 'Evening', isMoment: true }]]);
  });

  it('update_tag passes isMoment through, true and false', async () => {
    await client.callTool({ name: 'update_tag', arguments: { tagId: 't1', isMoment: true } });
    await client.callTool({ name: 'update_tag', arguments: { tagId: 't1', isMoment: false } });
    assert.deepEqual(calls, [
      ['updateTag', 't1', { isMoment: true }],
      ['updateTag', 't1', { isMoment: false }],
    ]);
  });
});

describe('isWorkingDaysOnly on tags', () => {
  it('list_tags shows it, false when the tag never had the switch', async () => {
    replies.getTags = [
      { id: 'a', title: 'BAISH', isWorkingDaysOnly: true },
      { id: 'b', title: 'Plain' },
    ];
    const out = JSON.parse(text(await client.callTool({ name: 'list_tags', arguments: {} })));
    assert.equal(out.tags[0].isWorkingDaysOnly, true);
    assert.equal(out.tags[1].isWorkingDaysOnly, false);
  });

  it('create_tag and update_tag pass it through, true and false', async () => {
    await client.callTool({ name: 'create_tag', arguments: { title: 'Work', isWorkingDaysOnly: true } });
    await client.callTool({ name: 'update_tag', arguments: { tagId: 't1', isWorkingDaysOnly: true } });
    await client.callTool({ name: 'update_tag', arguments: { tagId: 't1', isWorkingDaysOnly: false } });
    assert.deepEqual(calls, [
      ['createTag', { title: 'Work', isWorkingDaysOnly: true }],
      ['updateTag', 't1', { isWorkingDaysOnly: true }],
      ['updateTag', 't1', { isWorkingDaysOnly: false }],
    ]);
  });

  it('refuses a value that is not true or false before calling the client', async () => {
    const result = await client
      .callTool({ name: 'update_tag', arguments: { tagId: 't1', isWorkingDaysOnly: 'yes' } })
      .catch((e) => ({ isError: true, thrown: e }));
    assert.ok(result.isError);
    assert.deepEqual(calls, []);
  });
});

describe('set_task_moment', () => {
  it('gives tasks a moment and returns what changed', async () => {
    replies.setTaskMoment = { success: true, changedTaskIds: ['x'] };
    const result = await client.callTool({ name: 'set_task_moment', arguments: { taskIds: ['x', 'y'], momentId: 'm1' } });
    assert.ok(!result.isError);
    assert.deepEqual(calls, [['setTaskMoment', ['x', 'y'], 'm1']]);
    const out = JSON.parse(text(result));
    assert.deepEqual(out, { success: true, taskIds: ['x', 'y'], momentId: 'm1', changedTaskIds: ['x'] });
  });

  it('takes null to remove the moment', async () => {
    const result = await client.callTool({ name: 'set_task_moment', arguments: { taskIds: ['x'], momentId: null } });
    assert.ok(!result.isError);
    assert.deepEqual(calls, [['setTaskMoment', ['x'], null]]);
    assert.equal(JSON.parse(text(result)).momentId, null);
  });

  it('refuses an empty list or a missing momentId before calling the client', async () => {
    for (const args of [{ taskIds: [], momentId: 'm1' }, { taskIds: ['x'] }]) {
      const result = await client.callTool({ name: 'set_task_moment', arguments: args }).catch((e) => ({ isError: true, thrown: e }));
      assert.ok(result.isError);
    }
    assert.deepEqual(calls, []);
  });

  it('turns an error of the app into a tool error', async () => {
    replies.setTaskMomentError = 'This build of Super Productivity Fork has no PluginAPI.setTaskMoment; install a newer build.';
    const result = await client.callTool({ name: 'set_task_moment', arguments: { taskIds: ['x'], momentId: 'm1' } });
    assert.equal(result.isError, true);
    assert.match(text(result), /no PluginAPI\.setTaskMoment/);
  });
});

describe('set_task_moment with a card', () => {
  it('passes cardId through and shows it in the answer', async () => {
    replies.setTaskMoment = { success: true, changedTaskIds: ['x'] };
    const result = await client.callTool({ name: 'set_task_moment', arguments: { taskIds: ['x'], momentId: 'm1', cardId: 'c1' } });
    assert.ok(!result.isError);
    assert.deepEqual(calls, [['setTaskMoment', ['x'], 'm1', { cardId: 'c1' }]]);
    assert.deepEqual(JSON.parse(text(result)), { success: true, taskIds: ['x'], momentId: 'm1', cardId: 'c1', changedTaskIds: ['x'] });
  });

  it('passes newCard through', async () => {
    await client.callTool({ name: 'set_task_moment', arguments: { taskIds: ['x', 'y'], momentId: 'm1', newCard: true } });
    assert.deepEqual(calls, [['setTaskMoment', ['x', 'y'], 'm1', { newCard: true }]]);
  });

  it('calls the client with no options when no card is asked for (the B1 call)', async () => {
    await client.callTool({ name: 'set_task_moment', arguments: { taskIds: ['x'], momentId: 'm1' } });
    assert.deepEqual(calls, [['setTaskMoment', ['x'], 'm1']]);
  });

  it('turns the refusal of a card into a tool error', async () => {
    replies.setTaskMomentError = 'Card nope not found for moment m1 on 2026-12-21';
    const result = await client.callTool({ name: 'set_task_moment', arguments: { taskIds: ['x'], momentId: 'm1', cardId: 'nope' } });
    assert.equal(result.isError, true);
    assert.match(text(result), /Card nope not found/);
  });
});

describe('moment_card', () => {
  const day = '2026-12-21';

  it('places a card with its section and task and shows the new card id', async () => {
    replies.momentCard = { cardId: 'new1' };
    const result = await client.callTool({
      name: 'moment_card',
      arguments: { action: 'place', momentId: 'm1', day, sectionId: 's1', afterTaskId: 't1' },
    });
    assert.ok(!result.isError);
    assert.deepEqual(calls, [['momentCard', { action: 'place', momentId: 'm1', day, sectionId: 's1', afterTaskId: 't1' }]]);
    assert.deepEqual(JSON.parse(text(result)), { success: true, action: 'place', momentId: 'm1', day, cardId: 'new1' });
  });

  it('folds, unfolds and removes a card by its id', async () => {
    for (const action of ['fold', 'unfold', 'remove']) {
      const result = await client.callTool({ name: 'moment_card', arguments: { action, momentId: 'm1', day, cardId: 'c1' } });
      assert.ok(!result.isError);
      assert.deepEqual(JSON.parse(text(result)), { success: true, action, momentId: 'm1', day, cardId: 'c1' });
    }
    assert.deepEqual(calls.map((c) => c[1].action), ['fold', 'unfold', 'remove']);
  });

  it('refuses a bad action or a bad day before calling the client', async () => {
    for (const args of [
      { action: 'delete', momentId: 'm1', day, cardId: 'c1' },
      { action: 'fold', momentId: 'm1', day: '21-12-2026', cardId: 'c1' },
      { action: 'fold', day, cardId: 'c1' },
      { action: 'fold', momentId: '', day, cardId: 'c1' },
    ]) {
      const result = await client.callTool({ name: 'moment_card', arguments: args }).catch((e) => ({ isError: true, thrown: e }));
      assert.ok(result.isError);
    }
    assert.deepEqual(calls, []);
  });

  it('turns an error of the app into a tool error', async () => {
    replies.momentCardError = 'Card c1 holds tasks: move them to another card first';
    const result = await client.callTool({ name: 'moment_card', arguments: { action: 'remove', momentId: 'm1', day, cardId: 'c1' } });
    assert.equal(result.isError, true);
    assert.match(text(result), /holds tasks/);
  });
});

describe('set_task_day_anchor', () => {
  it('draws tasks under the anchor and returns what changed', async () => {
    replies.setTaskDayAnchor = { success: true, changedTaskIds: ['x'] };
    const result = await client.callTool({ name: 'set_task_day_anchor', arguments: { taskIds: ['x', 'y'], anchorId: 'a1' } });
    assert.ok(!result.isError);
    assert.deepEqual(calls, [['setTaskDayAnchor', ['x', 'y'], 'a1']]);
    assert.deepEqual(JSON.parse(text(result)), { success: true, taskIds: ['x', 'y'], anchorId: 'a1', changedTaskIds: ['x'] });
  });

  it('takes null to remove the link', async () => {
    const result = await client.callTool({ name: 'set_task_day_anchor', arguments: { taskIds: ['x'], anchorId: null } });
    assert.ok(!result.isError);
    assert.deepEqual(calls, [['setTaskDayAnchor', ['x'], null]]);
    assert.equal(JSON.parse(text(result)).anchorId, null);
  });

  it('refuses an empty list or a missing anchorId before calling the client', async () => {
    for (const args of [{ taskIds: [], anchorId: 'a1' }, { taskIds: ['x'] }]) {
      const result = await client.callTool({ name: 'set_task_day_anchor', arguments: args }).catch((e) => ({ isError: true, thrown: e }));
      assert.ok(result.isError);
    }
    assert.deepEqual(calls, []);
  });

  it('turns an error of the app into a tool error', async () => {
    replies.setTaskDayAnchorError = 'This build of Super Productivity Fork has no PluginAPI.setTaskDayAnchor; install a newer build.';
    const result = await client.callTool({ name: 'set_task_day_anchor', arguments: { taskIds: ['x'], anchorId: 'a1' } });
    assert.equal(result.isError, true);
    assert.match(text(result), /no PluginAPI\.setTaskDayAnchor/);
  });
});
