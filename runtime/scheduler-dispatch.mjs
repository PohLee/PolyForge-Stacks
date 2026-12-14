import { dispatchIds } from './opencode-dispatch.mjs';

const dispatchable = new Set(['reserved', 'sent', 'starting']);

// Dispatch a reserved entry, then record the start. IDs are deterministic, so a
// crash or a failed prompt can be retried without a second session or message.
// A failure releases the reservation only when OpenCode proves no session
// exists; any uncertain outcome leaves it reserved for an explicit retry.
export async function dispatchAndStart({ host, dispatcher, project, runId, entryId, prompt, metadata }) {
  const entry = host.custody.read().document.entries.find(e => e.entryId === entryId && e.runId === runId);
  if (!entry) throw new Error('entry_unavailable');
  const { sessionId } = dispatchIds({ project, runId, entryId });
  if (entry.state === 'running' && entry.session === sessionId)
    return { status: 'start', duplicate: true, entry };
  if (!dispatchable.has(entry.state)) throw new Error('entry_not_dispatchable');
  let receipt;
  try {
    receipt = await dispatcher.dispatch({ project, runId, entryId, title: `${runId}:${entry.ticketId ?? entryId}`,
      model: entry.model ? { providerID: entry.vendor, id: entry.model } : undefined, text: prompt,
      metadata: { ...metadata, reservation: entryId, runId } });
  } catch (error) {
    let absent = false;
    try { absent = (await dispatcher.sessionExists(sessionId)) === false; } catch { /* uncertain: keep the reservation */ }
    if (absent) host.neverStarted(runId, { entryId, executionId: sessionId, session: sessionId });
    throw error;
  }
  const started = host.start(runId, { entryId, executionId: receipt.sessionId, session: receipt.sessionId });
  return { ...started, receipt };
}
