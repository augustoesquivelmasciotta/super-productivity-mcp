import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { setupFolderTools } from '../dist/tools/folders.js';

// A fake of the app's local REST API. The real one (port 3876) is never called.
const TOKEN = 'test-token';

let app, appUrl, tokenDir, tokenPath, client;
let tree, hits, ignoreWrites;

const freshTree = () => [
  {
    type: 'folder',
    id: 'f-work',
    name: 'Work',
    isExpanded: true,
    children: [{ type: 'project', id: 'p-one', title: 'One', isHiddenFromMenu: false }],
  },
  { type: 'project', id: 'p-two', title: 'Two', isHiddenFromMenu: true },
];

function find(id, nodes = tree, parent = null) {
  for (const node of nodes) {
    if (node.id === id) return { node, siblings: nodes, parentId: parent };
    const found = node.children && find(id, node.children, node.id);
    if (found) return found;
  }
  return undefined;
}

function route(method, url, body) {
  const reply = (status, data) => ({ status, body: { ok: true, data } });
  const refuse = (status, code, message) => ({ status, body: { ok: false, error: { code, message } } });
  if (method === 'GET' && url === '/folders') return reply(200, tree);

  if (method === 'POST' && url === '/folders') {
    const parent = body.parentFolderId ? find(body.parentFolderId) : null;
    if (body.parentFolderId && !parent) return refuse(404, 'FOLDER_NOT_FOUND', 'Parent folder not found');
    const id = 'f-new';
    if (!ignoreWrites) {
      (parent ? parent.node.children : tree).push({
        type: 'folder',
        id,
        name: body.name,
        isExpanded: true,
        isWorkingDaysOnly: body.isWorkingDaysOnly === true,
        children: [],
      });
    }
    return reply(201, {
      id,
      name: body.name,
      parentFolderId: body.parentFolderId ?? null,
      isWorkingDaysOnly: body.isWorkingDaysOnly === true,
    });
  }

  const rename = method === 'PATCH' && url.match(/^\/folders\/([^/]+)$/);
  if (rename) {
    const found = find(decodeURIComponent(rename[1]));
    if (!found) return refuse(404, 'FOLDER_NOT_FOUND', 'Folder not found');
    if (!ignoreWrites) {
      if (body.name !== undefined) found.node.name = body.name;
      if (body.isWorkingDaysOnly !== undefined) found.node.isWorkingDaysOnly = body.isWorkingDaysOnly;
    }
    return reply(200, {
      id: found.node.id,
      name: body.name ?? found.node.name,
      parentFolderId: found.parentId,
      isWorkingDaysOnly: !!(body.isWorkingDaysOnly ?? found.node.isWorkingDaysOnly),
    });
  }

  const move = method === 'POST' && url.match(/^\/projects\/([^/]+)\/folder$/);
  if (move) {
    const projectId = decodeURIComponent(move[1]);
    if (projectId === 'INBOX_PROJECT') return refuse(400, 'INVALID_INPUT', 'The Inbox cannot be moved into a folder');
    const found = find(projectId);
    if (!found) return refuse(404, 'PROJECT_NOT_FOUND', 'Project not found');
    if (!ignoreWrites) {
      found.siblings.splice(found.siblings.indexOf(found.node), 1);
      (body.folderId ? find(body.folderId).node.children : tree).push(found.node);
    }
    return reply(200, { projectId, folderId: body.folderId });
  }

  return refuse(404, 'NOT_FOUND', 'Route not found');
}

async function call(name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  const text = result.content[0].text;
  return { isError: !!result.isError, text, json: result.isError || !text.startsWith('{') ? null : JSON.parse(text) };
}

const writes = () => hits.filter((h) => h.method !== 'GET');

before(async () => {
  app = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? JSON.parse(raw) : undefined;
    hits.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
    const answer =
      req.headers.authorization === `Bearer ${TOKEN}`
        ? route(req.method, req.url, body)
        : { status: 401, body: { ok: false, error: { code: 'UNAUTHORIZED', message: 'Bad token' } } };
    res.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(answer.body));
  });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  appUrl = `http://127.0.0.1:${app.address().port}`;
  tokenDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-folders-'));
  tokenPath = path.join(tokenDir, 'local-rest-api-token');

  const server = new McpServer({ name: 'test', version: '1.0.0' });
  setupFolderTools(server);
  client = new Client({ name: 'test', version: '1.0.0' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
});

beforeEach(() => {
  tree = freshTree();
  hits = [];
  ignoreWrites = false;
  process.env.SP_REST_URL = appUrl;
  process.env.SP_REST_TOKEN_FILE = tokenPath;
  fs.writeFileSync(tokenPath, `${TOKEN}\n`);
});

after(async () => {
  await client.close();
  app.close();
  fs.rmSync(tokenDir, { recursive: true, force: true });
});

describe('folder tools', () => {
  it('registers five tools and no delete', async () => {
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      'create_folder',
      'list_folders',
      'move_project_to_folder',
      'rename_folder',
      'set_folder_working_days_only',
    ]);
  });

  it('set_folder_working_days_only switches the folder on and reads it back', async () => {
    const r = await call('set_folder_working_days_only', { folderId: 'f-work', isWorkingDaysOnly: true });
    assert.equal(r.isError, false);
    assert.equal(r.json.isWorkingDaysOnly, true);
    assert.deepEqual(writes()[0].body, { isWorkingDaysOnly: true });
    assert.equal(find('f-work').node.isWorkingDaysOnly, true);
    const off = await call('set_folder_working_days_only', { folderId: 'f-work', isWorkingDaysOnly: false });
    assert.equal(off.json.isWorkingDaysOnly, false);
    assert.equal(find('f-work').node.name, 'Work');
  });

  it('set_folder_working_days_only fails when the tree does not show the change', async () => {
    ignoreWrites = true;
    const r = await call('set_folder_working_days_only', { folderId: 'f-work', isWorkingDaysOnly: true });
    assert.equal(r.isError, true);
    assert.match(r.text, /Read-back failed/);
  });

  it('set_folder_working_days_only passes an unknown folder through as an error', async () => {
    const r = await call('set_folder_working_days_only', { folderId: 'nope', isWorkingDaysOnly: true });
    assert.equal(r.isError, true);
    assert.match(r.text, /Folder not found/);
  });

  it('create_folder passes isWorkingDaysOnly and checks it took', async () => {
    const r = await call('create_folder', { name: 'BAISH', isWorkingDaysOnly: true });
    assert.equal(r.isError, false);
    assert.equal(r.json.isWorkingDaysOnly, true);
    assert.deepEqual(writes()[0].body, { name: 'BAISH', isWorkingDaysOnly: true });
    assert.equal(find('f-new').node.isWorkingDaysOnly, true);
  });

  it('lists the tree, sending the trimmed token', async () => {
    const r = await call('list_folders');
    assert.equal(r.isError, false);
    assert.deepEqual(r.json.folders, tree);
    assert.equal(hits[0].auth, `Bearer ${TOKEN}`);
  });

  it('reads the token again on every request', async () => {
    fs.writeFileSync(tokenPath, 'rotated');
    const r = await call('list_folders');
    assert.equal(r.isError, true);
    assert.match(r.text, /HTTP 401: Bad token/);
  });

  it('creates a folder at the root and in a parent, reading it back', async () => {
    const root = await call('create_folder', { name: 'Home' });
    assert.deepEqual(root.json, {
      success: true,
      id: 'f-new',
      name: 'Home',
      parentFolderId: null,
      isWorkingDaysOnly: false,
    });
    assert.deepEqual(writes()[0].body, { name: 'Home' });
    assert.equal(hits.at(-1).method, 'GET');

    tree = freshTree();
    const nested = await call('create_folder', { name: 'Sub', parentFolderId: 'f-work' });
    assert.equal(nested.json.parentFolderId, 'f-work');
    assert.equal(find('f-new').parentId, 'f-work');
  });

  it('renames a folder', async () => {
    const r = await call('rename_folder', { folderId: 'f-work', name: 'Job' });
    assert.equal(r.json.name, 'Job');
    assert.equal(find('f-work').node.name, 'Job');
    assert.equal(hits.at(-1).method, 'GET');
  });

  it('moves a project into a folder and back to the root', async () => {
    const into = await call('move_project_to_folder', { projectId: 'p-two', folderId: 'f-work' });
    assert.deepEqual(into.json, { success: true, projectId: 'p-two', folderId: 'f-work' });
    assert.equal(find('p-two').parentId, 'f-work');

    const out = await call('move_project_to_folder', { projectId: 'p-two', folderId: null });
    assert.equal(out.isError, false);
    assert.equal(find('p-two').parentId, null);
    assert.deepEqual(writes().at(-1).body, { folderId: null });
  });

  it('fails when a write does not read back', async () => {
    ignoreWrites = true;
    for (const [name, args] of [
      ['create_folder', { name: 'Ghost' }],
      ['rename_folder', { folderId: 'f-work', name: 'Job' }],
      ['move_project_to_folder', { projectId: 'p-two', folderId: 'f-work' }],
      ['move_project_to_folder', { projectId: 'p-one', folderId: null }],
    ]) {
      const r = await call(name, args);
      assert.equal(r.isError, true, name);
      assert.match(r.text, /Read-back failed/, name);
    }
  });

  it('names a missing token file and sends nothing', async () => {
    fs.rmSync(tokenPath);
    const r = await call('list_folders');
    assert.equal(r.isError, true);
    assert.ok(r.text.includes(tokenPath));
    assert.match(r.text, /ENOENT/);
    assert.equal(hits.length, 0);
  });

  it("surfaces the app's refusals with its message", async () => {
    const inbox = await call('move_project_to_folder', { projectId: 'INBOX_PROJECT', folderId: 'f-work' });
    assert.equal(inbox.isError, true);
    assert.equal(inbox.text, 'Error: The app answered HTTP 400: The Inbox cannot be moved into a folder');

    const unknown = await call('rename_folder', { folderId: 'nope', name: 'X' });
    assert.match(unknown.text, /HTTP 404: Folder not found/);
  });

  it('says the app is closed when the connection is refused', async () => {
    const closed = http.createServer();
    await new Promise((r) => closed.listen(0, '127.0.0.1', r));
    const { port } = closed.address();
    await new Promise((r) => closed.close(r));
    process.env.SP_REST_URL = `http://127.0.0.1:${port}`;
    const r = await call('create_folder', { name: 'Home' });
    assert.equal(r.isError, true);
    assert.match(r.text, /refused the connection.*closed/);
  });

  it('refuses a blank name before sending anything', async () => {
    const r = await call('create_folder', { name: '   ' });
    assert.equal(r.isError, true);
    assert.match(r.text, /name must not be empty/);
    assert.equal(hits.length, 0);
  });
});
