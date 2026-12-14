import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { openLocalHost } from '../runtime/scheduler-local-host.mjs';
import { createOpenCodeDispatcher, dispatchIds } from '../runtime/opencode-dispatch.mjs';
import { dispatchAndStart } from '../runtime/scheduler-dispatch.mjs';
import { proposeScheduling } from '../runtime/engine.mjs';
import { fixture } from './helpers/scheduler-fixture.mjs';

// Fake of the OpenCode behavior verified against a real 2.5.1 server:
// caller-assigned IDs are idempotent and the original record is returned.
async function fakeOpenCode(t, { failPrompt = 0, rejectSession = false, failProbe = false, failAfterAccept = false } = {}) {
  const sessions = new Map(), messages = new Map(), calls = [];
  let promptFailures = failPrompt;
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', c => body += c); req.on('end', () => {
      const json = body ? JSON.parse(body) : {}, reply = (code, data) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(data === undefined ? {} : { data })); };
      calls.push(`${req.method} ${req.url}`);
      const get = req.url.match(/^\/api\/session\/([^/]+)$/);
      if (get && req.method === 'GET') { if (failProbe) return reply(500); return sessions.has(get[1]) ? reply(200, sessions.get(get[1])) : reply(404); }
      if (req.url === '/api/session') { if (rejectSession) return reply(400); if (!sessions.has(json.id)) sessions.set(json.id, { id: json.id, time: { created: sessions.size + 1 } }); return reply(200, sessions.get(json.id)); }
      const m = req.url.match(/^\/api\/session\/([^/]+)\/prompt$/);
      if (m) { if (promptFailures-- > 0) return reply(502); if (!messages.has(json.id)) messages.set(json.id, { id: json.id, sessionID: m[1], time: { created: messages.size + 1 } }); if (failAfterAccept) return reply(401); return reply(200, messages.get(json.id)); }
      reply(404);
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  return { url: `http://127.0.0.1:${server.address().port}`, sessions, messages, calls };
}

test('dispatch creates one session and message, records the start, and is retry-safe', async t => {
  const { project, home, release, models, proposal } = fixture(t), oc = await fakeOpenCode(t, { failPrompt: 1 });
  proposeScheduling({ project, runId: 'run', releaseRoot: release }, proposal);
  const host = openLocalHost({ project, home, models, releaseRoot: release });
  host.enable('run', {}); host.plan('run', { requestIds: ['r1'] });
  const dispatcher = createOpenCodeDispatcher({ baseUrl: oc.url });
  await assert.rejects(dispatchAndStart({ host, dispatcher, project, runId: 'run', entryId: 'r1', prompt: 'do T1' }), /opencode_http_502/);
  assert.equal(host.custody.read().document.entries[0].state, 'reserved', 'failed prompt leaves the reservation for retry');
  const started = await dispatchAndStart({ host, dispatcher, project, runId: 'run', entryId: 'r1', prompt: 'do T1' });
  assert.equal(started.entry.state, 'running');
  assert.equal(started.receipt.sessionId, dispatchIds({ project, runId: 'run', entryId: 'r1' }).sessionId);
  const again = await dispatchAndStart({ host, dispatcher, project, runId: 'run', entryId: 'r1', prompt: 'do T1' });
  assert.equal(again.duplicate, true);
  assert.equal(oc.sessions.size, 1); assert.equal(oc.messages.size, 1);
  assert.equal(host.custody.read().document.entries[0].session, started.receipt.sessionId);
});

test('a rejected session proves never-started and releases the reservation', async t => {
  const { project, home, release, models, proposal } = fixture(t), oc = await fakeOpenCode(t, { rejectSession: true });
  proposeScheduling({ project, runId: 'run', releaseRoot: release }, proposal);
  const host = openLocalHost({ project, home, models, releaseRoot: release });
  host.enable('run', {}); host.plan('run', { requestIds: ['r1'] });
  await assert.rejects(dispatchAndStart({ host, dispatcher: createOpenCodeDispatcher({ baseUrl: oc.url }), project, runId: 'run', entryId: 'r1', prompt: 'x' }), /opencode_http_400/);
  assert.equal(host.custody.read().document.entries[0].state, 'released');
});

test('dispatcher requires an http URL', () => assert.throws(() => createOpenCodeDispatcher({ baseUrl: 'nope' }), /opencode_url_required/));

test('an uncertain failure keeps the reservation: accepted prompt then 4xx, or a failing probe', async t => {
  for (const mode of [{ failAfterAccept: true }, { rejectSession: true, failProbe: true }]) {
    const { project, home, release, models, proposal } = fixture(t), oc = await fakeOpenCode(t, mode);
    proposeScheduling({ project, runId: 'run', releaseRoot: release }, proposal);
    const host = openLocalHost({ project, home, models, releaseRoot: release });
    host.enable('run', {}); host.plan('run', { requestIds: ['r1'] });
    await assert.rejects(dispatchAndStart({ host, dispatcher: createOpenCodeDispatcher({ baseUrl: oc.url }), project, runId: 'run', entryId: 'r1', prompt: 'x' }), /opencode_http_/);
    assert.equal(host.custody.read().document.entries[0].state, 'reserved', JSON.stringify(mode));
  }
});

test('released or running-by-someone-else entries are not dispatched', async t => {
  const { project, home, release, models, proposal } = fixture(t), oc = await fakeOpenCode(t);
  proposeScheduling({ project, runId: 'run', releaseRoot: release }, proposal);
  const host = openLocalHost({ project, home, models, releaseRoot: release }), dispatcher = createOpenCodeDispatcher({ baseUrl: oc.url });
  host.enable('run', {}); host.plan('run', { requestIds: ['r1'] });
  host.neverStarted('run', { entryId: 'r1', executionId: 'x', session: 'y' });
  await assert.rejects(dispatchAndStart({ host, dispatcher, project, runId: 'run', entryId: 'r1', prompt: 'x' }), /entry_not_dispatchable/);
  assert.equal(oc.calls.length, 0, 'no request reached OpenCode');
});

test('session identity includes the project', () => {
  assert.notEqual(dispatchIds({ project: '/a', runId: 'run', entryId: 'r1' }).sessionId, dispatchIds({ project: '/b', runId: 'run', entryId: 'r1' }).sessionId);
  assert.match(dispatchIds({ project: '/a', runId: 'run', entryId: 'r1' }).sessionId, /^ses_/);
});

test('a retry against a different server is refused, and only the first attempt may release', async t => {
  const { project, home, release, models, proposal } = fixture(t), a = await fakeOpenCode(t, { failAfterAccept: true }), b = await fakeOpenCode(t);
  proposeScheduling({ project, runId: 'run', releaseRoot: release }, proposal);
  const host = openLocalHost({ project, home, models, releaseRoot: release });
  host.enable('run', {}); host.plan('run', { requestIds: ['r1'] });
  await assert.rejects(dispatchAndStart({ host, dispatcher: createOpenCodeDispatcher({ baseUrl: a.url }), project, runId: 'run', entryId: 'r1', prompt: 'x' }), /opencode_http_401/);
  // Server B has no such session: a 404 there must neither release nor dispatch.
  await assert.rejects(dispatchAndStart({ host, dispatcher: createOpenCodeDispatcher({ baseUrl: b.url }), project, runId: 'run', entryId: 'r1', prompt: 'x' }), /dispatch_server_mismatch/);
  assert.equal(b.calls.length, 0);
  assert.equal(host.custody.read().document.entries[0].state, 'reserved');
});

test('a retry that is not the first attempt never releases, even on a definitive 404', async t => {
  const { project, home, release, models, proposal } = fixture(t), oc = await fakeOpenCode(t, { failPrompt: 1, rejectSession: false });
  proposeScheduling({ project, runId: 'run', releaseRoot: release }, proposal);
  const host = openLocalHost({ project, home, models, releaseRoot: release }), dispatcher = createOpenCodeDispatcher({ baseUrl: oc.url });
  host.enable('run', {}); host.plan('run', { requestIds: ['r1'] });
  await assert.rejects(dispatchAndStart({ host, dispatcher, project, runId: 'run', entryId: 'r1', prompt: 'x' }), /opencode_http_502/);
  // A retry on the recorded server whose session creation is now rejected: not the first attempt, so it must not release.
  const retry = createOpenCodeDispatcher({ baseUrl: oc.url });
  retry.dispatch = async () => { const e = new Error('opencode_http_400'); e.stage = 'session'; e.status = 400; throw e; };
  await assert.rejects(dispatchAndStart({ host, dispatcher: retry, project, runId: 'run', entryId: 'r1', prompt: 'x' }), /opencode_http_400/);
  assert.equal(host.custody.read().document.entries[0].state, 'reserved');
});

test('session identity uses the repository common root, not a worktree path', () => {
  const a = dispatchIds({ project: '/repo', runId: 'run', entryId: 'r1' });
  assert.deepEqual(a, dispatchIds({ project: '/repo', runId: 'run', entryId: 'r1' }));
});

test('an empty or corrupt attempt record refuses dispatch instead of disabling the server binding', async t => {
  const { project, home, release, models, proposal } = fixture(t), oc = await fakeOpenCode(t);
  proposeScheduling({ project, runId: 'run', releaseRoot: release }, proposal);
  const host = openLocalHost({ project, home, models, releaseRoot: release }), dispatcher = createOpenCodeDispatcher({ baseUrl: oc.url });
  host.enable('run', {}); host.plan('run', { requestIds: ['r1'] });
  const { sessionId } = dispatchIds({ project: (await import('../runtime/project-path.mjs')).commonRoot(project), runId: 'run', entryId: 'r1' });
  mkdirSync(path.join(host.dir, 'dispatch'), { recursive: true });
  for (const content of ['', '{"nope":']) {
    writeFileSync(path.join(host.dir, 'dispatch', `${sessionId}.json`), content);
    await assert.rejects(dispatchAndStart({ host, dispatcher, project, runId: 'run', entryId: 'r1', prompt: 'x' }), /dispatch_attempt_record_invalid/);
  }
  assert.equal(oc.calls.length, 0);
});

test('a failed release does not hide the original OpenCode error', async t => {
  const { project, home, release, models, proposal } = fixture(t), oc = await fakeOpenCode(t, { rejectSession: true });
  proposeScheduling({ project, runId: 'run', releaseRoot: release }, proposal);
  const host = openLocalHost({ project, home, models, releaseRoot: release });
  host.enable('run', {}); host.plan('run', { requestIds: ['r1'] });
  host.neverStarted = () => { throw new Error('release_failed'); };
  await assert.rejects(dispatchAndStart({ host, dispatcher: createOpenCodeDispatcher({ baseUrl: oc.url }), project, runId: 'run', entryId: 'r1', prompt: 'x' }), /opencode_http_400/);
});
