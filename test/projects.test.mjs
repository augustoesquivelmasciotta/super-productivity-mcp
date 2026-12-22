import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { setupProjectTools } from '../dist/tools/projects.js';

// The project tools run against a fake client (the real one needs the app and the bridge plugin).
let calls, projects, client;

const fakeClient = {
  getProjects: async () => projects,
  createProject: async (params) => {
    calls.push(['createProject', params]);
    return 'new-project';
  },
  updateProject: async (projectId, updates) => {
    calls.push(['updateProject', projectId, updates]);
  },
};

const text = (result) => result.content[0].text;

beforeEach(async () => {
  calls = [];
  projects = [];
  const server = new McpServer({ name: 'test', version: '0.0.0' });
  setupProjectTools(server, fakeClient);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  client = new Client({ name: 'test-client', version: '0.0.0' });
  await client.connect(clientSide);
});

describe('isWorkingDaysOnly on projects', () => {
  it('list_projects shows it, false when the project never had the switch', async () => {
    projects = [
      { id: 'a', title: 'BAISH', isWorkingDaysOnly: true },
      { id: 'b', title: 'Plain' },
    ];
    const out = JSON.parse(text(await client.callTool({ name: 'list_projects', arguments: {} })));
    assert.equal(out.projects[0].isWorkingDaysOnly, true);
    assert.equal(out.projects[1].isWorkingDaysOnly, false);
    assert.equal(out.projects[1].title, 'Plain');
  });

  it('create_project and update_project pass it through, true and false', async () => {
    await client.callTool({ name: 'create_project', arguments: { title: 'Work', isWorkingDaysOnly: true } });
    await client.callTool({ name: 'update_project', arguments: { projectId: 'p1', isWorkingDaysOnly: true } });
    await client.callTool({ name: 'update_project', arguments: { projectId: 'p1', isWorkingDaysOnly: false } });
    assert.equal(calls[0][0], 'createProject');
    assert.equal(calls[0][1].isWorkingDaysOnly, true);
    assert.deepEqual(calls.slice(1), [
      ['updateProject', 'p1', { isWorkingDaysOnly: true }],
      ['updateProject', 'p1', { isWorkingDaysOnly: false }],
    ]);
  });

  it('refuses a value that is not true or false before calling the client', async () => {
    const result = await client
      .callTool({ name: 'update_project', arguments: { projectId: 'p1', isWorkingDaysOnly: 'yes' } })
      .catch((e) => ({ isError: true, thrown: e }));
    assert.ok(result.isError);
    assert.deepEqual(calls, []);
  });
});
