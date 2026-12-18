import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { setupDocChipTools } from '../dist/tools/doc-chips.js';

// A fake of the app's local REST API. The real one (port 3876) is never called.
const TOKEN = 'test-token';

let app, appUrl, tokenDir, tokenPath, client;
let tasks, hits, ignoreWrites, oldBuild;

const freshTasks = () => ({
  parent: [
    { id: 'c1', type: 'FILE', title: 'Review', path: '/p/review.md', icon: 'smart_toy', isDocChip: true, docChip: { kind: 'roughdraft', turn: null } },
    { id: 'lnk', type: 'LINK', title: 'Site', path: 'https://example.com', icon: 'link', isDocChip: false, docChip: null },
  ],
});

function route(method, url) {
  const reply = (status, data) => ({ status, body: { ok: true, data } });
  const refuse = (status, code, message) => ({ status, body: { ok: false, error: { code, message } } });
  if (oldBuild) return refuse(404, 'NOT_FOUND', 'Route not found');

  const list = method === 'GET' && url.match(/^\/tasks\/([^/]+)\/attachments$/);
  if (list) {
    const id = decodeURIComponent(list[1]);
    return tasks[id] ? reply(200, tasks[id]) : refuse(404, 'TASK_NOT_FOUND', `Task ${id} not found.`);
  }

  const unlink = method === 'POST' && url.match(/^\/tasks\/([^/]+)\/attachments\/([^/]+)\/unlink$/);
  if (unlink) {
    const taskId = decodeURIComponent(unlink[1]);
    const attachmentId = decodeURIComponent(unlink[2]);
    if (!tasks[taskId]) return refuse(404, 'TASK_NOT_FOUND', `Task ${taskId} not found.`);
    const att = tasks[taskId].find((a) => a.id === attachmentId);
    if (!att) return refuse(404, 'ATTACHMENT_NOT_FOUND', `Task ${taskId} has no attachment ${attachmentId}.`);
    if (!att.isDocChip) {
      return refuse(409, 'NOT_A_DOC_CHIP', `Attachment ${attachmentId} of task ${taskId} is not a document chip, so it is not unlinked here.`);
    }
    if (!ignoreWrites) tasks[taskId] = tasks[taskId].filter((a) => a.id !== attachmentId);
    return reply(200, { taskId, attachmentId, title: att.title, path: att.path, recordDropped: true });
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
    hits.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: raw ? JSON.parse(raw) : undefined });
    const answer =
      req.headers.authorization === `Bearer ${TOKEN}`
        ? route(req.method, req.url)
        : { status: 401, body: { ok: false, error: { code: 'UNAUTHORIZED', message: 'Bad token' } } };
    res.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(answer.body));
  });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  appUrl = `http://127.0.0.1:${app.address().port}`;
  tokenDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-doc-chips-'));
  tokenPath = path.join(tokenDir, 'local-rest-api-token');

  const server = new McpServer({ name: 'test', version: '1.0.0' });
  setupDocChipTools(server);
  client = new Client({ name: 'test', version: '1.0.0' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
});

beforeEach(() => {
  tasks = freshTasks();
  hits = [];
  ignoreWrites = false;
  oldBuild = false;
  process.env.SP_REST_URL = appUrl;
  process.env.SP_REST_TOKEN_FILE = tokenPath;
  fs.writeFileSync(tokenPath, `${TOKEN}\n`);
});

after(async () => {
  await client.close();
  app.close();
  fs.rmSync(tokenDir, { recursive: true, force: true });
});

describe('document chip tools', () => {
  it('registers the two tools', async () => {
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['list_task_attachments', 'unlink_doc_chip']);
  });

  it("lists a task's attachments as the app answers them, sending the trimmed token", async () => {
    const r = await call('list_task_attachments', { taskId: 'parent' });
    assert.equal(r.isError, false);
    assert.deepEqual(r.json, { success: true, taskId: 'parent', attachments: tasks.parent });
    assert.equal(hits.length, 1);
    assert.equal(hits[0].method, 'GET');
    assert.equal(hits[0].url, '/tasks/parent/attachments');
    assert.equal(hits[0].auth, `Bearer ${TOKEN}`);
  });

  it('escapes the ids in the route', async () => {
    await call('list_task_attachments', { taskId: 'a/b c' });
    assert.equal(hits[0].url, '/tasks/a%2Fb%20c/attachments');
  });

  it('unlinks a chip, then reads the list back', async () => {
    const r = await call('unlink_doc_chip', { taskId: 'parent', attachmentId: 'c1' });
    assert.equal(r.isError, false);
    assert.deepEqual(r.json, {
      success: true,
      taskId: 'parent',
      attachmentId: 'c1',
      title: 'Review',
      path: '/p/review.md',
      recordDropped: true,
    });
    assert.equal(writes().length, 1);
    assert.equal(writes()[0].method, 'POST');
    assert.equal(writes()[0].url, '/tasks/parent/attachments/c1/unlink');
    assert.equal(writes()[0].body, undefined);
    assert.equal(hits.at(-1).method, 'GET');
    assert.deepEqual(
      tasks.parent.map((a) => a.id),
      ['lnk'],
    );
  });

  it('fails when the attachment is still listed after the unlink', async () => {
    ignoreWrites = true;
    const r = await call('unlink_doc_chip', { taskId: 'parent', attachmentId: 'c1' });
    assert.equal(r.isError, true);
    assert.match(r.text, /Read-back failed: attachment c1 is still on task parent/);
  });

  it("surfaces the app's refusals word for word, and changes nothing", async () => {
    const plain = await call('unlink_doc_chip', { taskId: 'parent', attachmentId: 'lnk' });
    assert.equal(plain.isError, true);
    assert.equal(
      plain.text,
      'Error: The app answered HTTP 409: Attachment lnk of task parent is not a document chip, so it is not unlinked here.',
    );
    const missing = await call('unlink_doc_chip', { taskId: 'parent', attachmentId: 'zzz' });
    assert.equal(missing.text, 'Error: The app answered HTTP 404: Task parent has no attachment zzz.');
    const nobody = await call('unlink_doc_chip', { taskId: 'nobody', attachmentId: 'c1' });
    assert.equal(nobody.text, 'Error: The app answered HTTP 404: Task nobody not found.');
    const listed = await call('list_task_attachments', { taskId: 'nobody' });
    assert.match(listed.text, /HTTP 404: Task nobody not found\./);
    assert.deepEqual(
      tasks.parent.map((a) => a.id),
      ['c1', 'lnk'],
    );
  });

  it('says the installed build lacks the route when the app does not know it', async () => {
    oldBuild = true;
    for (const [name, args] of [
      ['list_task_attachments', { taskId: 'parent' }],
      ['unlink_doc_chip', { taskId: 'parent', attachmentId: 'c1' }],
    ]) {
      const r = await call(name, args);
      assert.equal(r.isError, true, name);
      assert.match(r.text, /This build of the app has no (GET|POST) \/tasks\/parent\/attachments.* route \(the attachment tools need Super Productivity Fork v20\.3\.2-35 or later\)/, name);
    }
  });

  it('names a missing token file and sends nothing', async () => {
    fs.rmSync(tokenPath);
    const r = await call('unlink_doc_chip', { taskId: 'parent', attachmentId: 'c1' });
    assert.equal(r.isError, true);
    assert.ok(r.text.includes(tokenPath));
    assert.match(r.text, /ENOENT/);
    assert.equal(hits.length, 0);
  });

  it('says the app is closed when the connection is refused', async () => {
    const closed = http.createServer();
    await new Promise((r) => closed.listen(0, '127.0.0.1', r));
    const { port } = closed.address();
    await new Promise((r) => closed.close(r));
    process.env.SP_REST_URL = `http://127.0.0.1:${port}`;
    const r = await call('list_task_attachments', { taskId: 'parent' });
    assert.equal(r.isError, true);
    assert.match(r.text, /refused the connection.*closed/);
  });

  it('refuses an empty id before sending anything', async () => {
    const r = await call('unlink_doc_chip', { taskId: 'parent', attachmentId: '' });
    assert.equal(r.isError, true);
    assert.equal(hits.length, 0);
  });
});
