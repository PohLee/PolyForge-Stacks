import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openLocalHost } from '../runtime/scheduler-local-host.mjs';
import { createOpenCodeDispatcher, dispatchIds } from '../runtime/opencode-dispatch.mjs';
import { dispatchAndStart } from '../runtime/scheduler-dispatch.mjs';
import { fixture } from './helpers/scheduler-fixture.mjs';

// Fake of the OpenCode behavior verified against a real 2.5.1 server:
// caller-assigned IDs are idempotent and the original record is returned.
async function fakeOpenCode(t, { failPrompt = 0, rejectSession = false } = {}) {
  const sessions = new Map(), messages = new Map(), calls = [];
  let promptFailures = failPrompt;
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', c => body += c); req.on('end', () => {
      const json = body ? JSON.parse(body) : {}, reply = (code, data) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(data === undefined ? {} : { data })); };
      calls.push(`${req.method} ${req.url}`);
      if (req.url === '/api/session') { if (rejectSession) return reply(400); if (!sessions.has(json.id)) sessions.set(json.id, { id: json.id, time: { created: sessions.size + 1 } }); return reply(200, sessions.get(json.id)); }
      const m = req.url.match(/^\/api\/session\/([^/]+)\/prompt$/);
      if (m) { if (promptFailures-- > 0) return reply(502); if (!messages.has(json.id)) messages.set(json.id, { id: json.id, sessionID: m[1], time: { created: messages.size + 1 } }); return reply(200, messages.get(json.id)); }
      reply(404);
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  return { url: `http://127.0.0.1:${server.address().port}`, sessions, messages, calls };
}

test('dispatch creates one session and message, records the start, and is retry-safe', async t => {
  const { project, home, release, models } = fixture(t), oc = await fakeOpenCode(t, { failPrompt: 1 });
  const host = openLocalHost({ project, home, models, releaseRoot: release });
  host.enable('run', {}); host.plan('run', { requestIds: ['r1'] });
  const dispatcher = createOpenCodeDispatcher({ baseUrl: oc.url });
  await assert.rejects(dispatchAndStart({ host, dispatcher, runId: 'run', entryId: 'r1', prompt: 'do T1' }), /opencode_http_502/);
  assert.equal(host.custody.read().document.entries[0].state, 'reserved', 'failed prompt leaves the reservation for retry');
  const started = await dispatchAndStart({ host, dispatcher, runId: 'run', entryId: 'r1', prompt: 'do T1' });
  assert.equal(started.entry.state, 'running');
  assert.equal(started.receipt.sessionId, dispatchIds({ runId: 'run', entryId: 'r1' }).sessionId);
  const again = await dispatchAndStart({ host, dispatcher, runId: 'run', entryId: 'r1', prompt: 'do T1' });
  assert.equal(again.duplicate, true);
  assert.equal(oc.sessions.size, 1); assert.equal(oc.messages.size, 1);
  assert.equal(host.custody.read().document.entries[0].session, started.receipt.sessionId);
});

test('a rejected session proves never-started and releases the reservation', async t => {
  const { project, home, release, models } = fixture(t), oc = await fakeOpenCode(t, { rejectSession: true });
  const host = openLocalHost({ project, home, models, releaseRoot: release });
  host.enable('run', {}); host.plan('run', { requestIds: ['r1'] });
  await assert.rejects(dispatchAndStart({ host, dispatcher: createOpenCodeDispatcher({ baseUrl: oc.url }), runId: 'run', entryId: 'r1', prompt: 'x' }), /opencode_http_400/);
  assert.equal(host.custody.read().document.entries[0].state, 'released');
});

test('dispatcher requires an http URL', () => assert.throws(() => createOpenCodeDispatcher({ baseUrl: 'nope' }), /opencode_url_required/));
