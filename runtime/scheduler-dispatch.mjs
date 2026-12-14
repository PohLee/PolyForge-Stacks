import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { commonRoot } from './project-path.mjs';
import { dispatchIds } from './opencode-dispatch.mjs';

const dispatchable = new Set(['reserved', 'sent', 'starting']);

// Dispatch a reserved entry, then record the start. IDs are deterministic
// (project common root, run, entry), so a crash or a failed prompt can be
// retried without a second session or message.
//
// Before the first request an attempt record is created exclusively. It binds
// the reservation to one OpenCode server, so a retry against another server is
// refused. Only the call that created the record may release the reservation,
// and only when session creation itself was rejected and the session is proved
// absent (404). Every other failure leaves it reserved for an explicit retry.
// Concurrent dispatches of one entry are not serialized; run one lead per run.
export async function dispatchAndStart({ host, dispatcher, project, runId, entryId, prompt, metadata }) {
  const entry = host.custody.read().document.entries.find(e => e.entryId === entryId && e.runId === runId);
  if (!entry) throw new Error('entry_unavailable');
  const { sessionId } = dispatchIds({ project: commonRoot(project), runId, entryId });
  if (entry.state === 'running' && entry.session === sessionId) return { status: 'start', duplicate: true, entry };
  if (!dispatchable.has(entry.state)) throw new Error('entry_not_dispatchable');

  const dir = path.join(host.dir, 'dispatch'), file = path.join(dir, `${sessionId}.json`);
  mkdirSync(dir, { recursive: true });
  // The record is written whole to a temp file and linked into place, so it is
  // never visible empty. link fails if the record exists: that call is a retry.
  let creator = false;
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify({ server: dispatcher.baseUrl, entryId, runId }), { mode: 0o600 });
  try { linkSync(temp, file); creator = true; }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  finally { unlinkSync(temp); }
  if (!creator) {
    let recorded;
    try { recorded = JSON.parse(readFileSync(file, 'utf8')); } catch { recorded = null; }
    if (typeof recorded?.server !== 'string') throw new Error('dispatch_attempt_record_invalid');
    if (recorded.server !== dispatcher.baseUrl) throw new Error('dispatch_server_mismatch');
  }
  let receipt;
  try {
    receipt = await dispatcher.dispatch({ project: commonRoot(project), runId, entryId, title: `${runId}:${entry.ticketId ?? entryId}`,
      model: entry.model ? { providerID: entry.vendor, id: entry.model } : undefined, text: prompt,
      metadata: { ...metadata, reservation: entryId, runId } });
  } catch (error) {
    let absent = false;
    if (creator && error.stage === 'session' && error.status >= 400 && error.status < 500) {
      try { absent = (await dispatcher.sessionExists(sessionId)) === false; } catch { /* uncertain: keep the reservation */ }
    }
    // Never let a failed release hide the original dispatch error.
    if (absent) { try { host.neverStarted(runId, { entryId, executionId: sessionId, session: sessionId }); } catch { /* reservation stays; the dispatch error below is the cause */ } }
    throw error;
  }
  const started = host.start(runId, { entryId, executionId: receipt.sessionId, session: receipt.sessionId });
  return { ...started, receipt };
}
