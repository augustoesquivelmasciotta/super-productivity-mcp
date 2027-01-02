import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { setupMoveTools } from '../dist/tools/move.js';

// A fake of the app's local REST API. The real one (port 3876) is never called.
const TOKEN = 'test-token';

let app, appUrl, tokenDir, tokenPath, client;
let hits, oldBuild;

function route(method, url, body) {
  const reply = (status, data) => ({ status, body: { ok: true, data } });
  const refuse = (status, code, message) => ({ status, body: { ok: false, error: { code, message } } });
  if (oldBuild) return refuse(404, 'NOT_FOUND', 'Route not found');
  const sectionMove = method === 'POST' && url.match(/^\/sections\/([^/]+)\/move$/);
  if (sectionMove) {
    const sectionId = decodeURIComponent(sectionMove[1]);
    if (sectionId === 'nobody') return refuse(404, 'SECTION_NOT_FOUND', 'Section nobody not found.');
    if (body.parentSectionId === sectionId) return refuse(409, 'INVALID_STATE', 'A section cannot go inside itself.');
    if (body.parentSectionId === 'same') return reply(200, { moved: false, section: { id: sectionId }, siblingIds: [sectionId] });
    return reply(200, { moved: true, section: { id: sectionId, parentSectionId: body.parentSectionId }, siblingIds: [sectionId] });
  }
  const undo = method === 'POST' && url.match(/^\/tasks\/([^/]+)\/undo-move$/);
  if (undo) {
    const taskId = decodeURIComponent(undo[1]);
    if (taskId === 'unmoved') return refuse(409, 'INVALID_STATE', 'There is no move of task unmoved to undo.');
    return reply(200, { taskId, projectId: 'p1', parentId: null });
  }
  const move = method === 'POST' && url.match(/^\/tasks\/([^/]+)\/move$/);
  if (!move) return refuse(404, 'NOT_FOUND', 'Route not found');
  const taskId = decodeURIComponent(move[1]);
  if (taskId === 'nobody') return refuse(404, 'TASK_NOT_FOUND', 'Task nobody not found.');
  if (body.parentTaskId === 'repeat') {
    return refuse(409, 'INVALID_STATE', 'This task cannot become a subtask (it repeats or is linked to an issue).');
  }
  if (body.parentTaskId) return reply(200, { taskId, moved: true, projectId: 'p2', parentId: body.parentTaskId, sectionId: null });
  return reply(200, { taskId, moved: true, projectId: body.projectId, parentId: null, sectionId: body.sectionId ?? null });
}

async function call(name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  const text = result.content[0].text;
  return { isError: !!result.isError, text, json: result.isError || !text.startsWith('{') ? null : JSON.parse(text) };
}

before(async () => {
  app = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? JSON.parse(raw) : undefined;
    hits.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
    const answer =
      req.headers.authorization === `Bearer ${TOKEN}`
        ? route(req.method, req.url, body ?? {})
        : { status: 401, body: { ok: false, error: { code: 'UNAUTHORIZED', message: 'Bad token' } } };
    res.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(answer.body));
  });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  appUrl = `http://127.0.0.1:${app.address().port}`;
  tokenDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-move-'));
  tokenPath = path.join(tokenDir, 'local-rest-api-token');

  const server = new McpServer({ name: 'test', version: '1.0.0' });
  setupMoveTools(server);
  client = new Client({ name: 'test', version: '1.0.0' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
});

beforeEach(() => {
  hits = [];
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

describe('move_task_to_location', () => {
  it('registers the tool', async () => {
    const names = (await client.listTools()).tools.map((t) => t.name);
    assert.deepEqual(names, ['move_task_to_location', 'undo_task_move', 'move_section']);
  });

  it('moves to the top of a project: one POST with the project only', async () => {
    const r = await call('move_task_to_location', { taskId: 't1', projectId: 'p2' });
    assert.equal(r.isError, false);
    assert.deepEqual(r.json, { success: true, taskId: 't1', moved: true, projectId: 'p2', parentId: null, sectionId: null });
    assert.equal(hits.length, 1);
    assert.equal(hits[0].method, 'POST');
    assert.equal(hits[0].url, '/tasks/t1/move');
    assert.equal(hits[0].auth, `Bearer ${TOKEN}`);
    assert.deepEqual(hits[0].body, { projectId: 'p2' });
  });

  it('moves to the top of a section of a project', async () => {
    const r = await call('move_task_to_location', { taskId: 't1', projectId: 'p2', sectionId: 's9' });
    assert.equal(r.json.sectionId, 's9');
    assert.deepEqual(hits[0].body, { projectId: 'p2', sectionId: 's9' });
  });

  it('moves under a task', async () => {
    const r = await call('move_task_to_location', { taskId: 't1', parentTaskId: 'b' });
    assert.equal(r.json.parentId, 'b');
    assert.deepEqual(hits[0].body, { parentTaskId: 'b' });
  });

  it('escapes the id in the route', async () => {
    await call('move_task_to_location', { taskId: 'a/b c', projectId: 'p2' });
    assert.equal(hits[0].url, '/tasks/a%2Fb%20c/move');
  });

  it('refuses a call with no place, two places or a section without a project, sending nothing', async () => {
    for (const args of [
      { taskId: 't1' },
      { taskId: 't1', projectId: 'p2', parentTaskId: 'b' },
      { taskId: 't1', sectionId: 's9', parentTaskId: 'b' },
    ]) {
      const r = await call('move_task_to_location', args);
      assert.equal(r.isError, true, JSON.stringify(args));
    }
    assert.equal(hits.length, 0);
  });

  it("surfaces the app's refusals word for word", async () => {
    const repeat = await call('move_task_to_location', { taskId: 't1', parentTaskId: 'repeat' });
    assert.equal(
      repeat.text,
      'Error: The app answered HTTP 409: This task cannot become a subtask (it repeats or is linked to an issue).',
    );
    const nobody = await call('move_task_to_location', { taskId: 'nobody', projectId: 'p2' });
    assert.equal(nobody.text, 'Error: The app answered HTTP 404: Task nobody not found.');
  });

  it('says the installed build lacks the route when the app does not know it', async () => {
    oldBuild = true;
    const r = await call('move_task_to_location', { taskId: 't1', projectId: 'p2' });
    assert.equal(r.isError, true);
    assert.match(r.text, /This build of the app has no POST \/tasks\/t1\/move.* route \(move_task_to_location needs a Super Productivity Fork build with the move-to-project-menu feature\)/);
  });

  it('names a missing token file and sends nothing', async () => {
    fs.rmSync(tokenPath);
    const r = await call('move_task_to_location', { taskId: 't1', projectId: 'p2' });
    assert.equal(r.isError, true);
    assert.ok(r.text.includes(tokenPath));
    assert.equal(hits.length, 0);
  });

  it('refuses an empty id before sending anything', async () => {
    const r = await call('move_task_to_location', { taskId: '', projectId: 'p2' });
    assert.equal(r.isError, true);
    assert.equal(hits.length, 0);
  });
});

describe('undo_task_move', () => {
  it('asks the app to take the move back and answers where the task is', async () => {
    const r = await call('undo_task_move', { taskId: 'a/b' });
    assert.deepEqual(r.json, { success: true, taskId: 'a/b', projectId: 'p1', parentId: null });
    assert.equal(hits.length, 1);
    assert.equal(hits[0].method, 'POST');
    assert.equal(hits[0].url, '/tasks/a%2Fb/undo-move');
  });

  it("surfaces the app's refusal, and a build without the route", async () => {
    const none = await call('undo_task_move', { taskId: 'unmoved' });
    assert.equal(none.text, 'Error: The app answered HTTP 409: There is no move of task unmoved to undo.');
    oldBuild = true;
    const old = await call('undo_task_move', { taskId: 't1' });
    assert.match(old.text, /undo_task_move needs a Super Productivity Fork build/);
  });
});

describe('move_section', () => {
  it('moves a section inside another: one POST with the parent and the anchor', async () => {
    const r = await call('move_section', { sectionId: 's1', parentSectionId: 's2', afterSectionId: 's3' });
    assert.equal(r.isError, false);
    assert.equal(r.json.moved, true);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].method, 'POST');
    assert.equal(hits[0].url, '/sections/s1/move');
    assert.equal(hits[0].auth, `Bearer ${TOKEN}`);
    assert.deepEqual(hits[0].body, { parentSectionId: 's2', afterSectionId: 's3' });
  });

  it('takes a null parent as the top level and a null anchor as first', async () => {
    await call('move_section', { sectionId: 's1', parentSectionId: null, afterSectionId: null });
    assert.deepEqual(hits[0].body, { parentSectionId: null, afterSectionId: null });
  });

  it('leaves the anchor out of the body when it is not given (last)', async () => {
    await call('move_section', { sectionId: 's1', parentSectionId: 's2' });
    assert.deepEqual(hits[0].body, { parentSectionId: 's2' });
  });

  it('escapes the id in the route and answers moved: false word for word', async () => {
    const r = await call('move_section', { sectionId: 'a/b c', parentSectionId: 'same' });
    assert.equal(hits[0].url, '/sections/a%2Fb%20c/move');
    assert.equal(r.json.moved, false);
  });

  it("surfaces the app's refusals word for word", async () => {
    const itself = await call('move_section', { sectionId: 's1', parentSectionId: 's1' });
    assert.equal(itself.text, 'Error: The app answered HTTP 409: A section cannot go inside itself.');
    const nobody = await call('move_section', { sectionId: 'nobody', parentSectionId: null });
    assert.equal(nobody.text, 'Error: The app answered HTTP 404: Section nobody not found.');
  });

  it('says the installed build lacks the route when the app does not know it', async () => {
    oldBuild = true;
    const r = await call('move_section', { sectionId: 's1', parentSectionId: null });
    assert.equal(r.isError, true);
    assert.match(r.text, /move_section needs a Super Productivity Fork build with the section-drag-nesting feature/);
  });

  it('requires a parent (null for the top level) and refuses an empty id before sending anything', async () => {
    for (const args of [{ sectionId: 's1' }, { sectionId: '', parentSectionId: null }]) {
      const r = await call('move_section', args);
      assert.equal(r.isError, true, JSON.stringify(args));
    }
    assert.equal(hits.length, 0);
  });
});
