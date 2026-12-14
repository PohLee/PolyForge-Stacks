import { dispatchIds } from './opencode-dispatch.mjs';

// Dispatch a reserved entry, then record the start. IDs are deterministic, so
// a crash or a failed prompt can be retried without a second session or
// message. A failure before OpenCode accepted anything is proved never-started
// so the reservation is released; later failures leave it reserved for retry.
export async function dispatchAndStart({ host, dispatcher, runId, entryId, prompt, metadata }) {
  const entry = host.custody.read().document.entries.find(e => e.entryId === entryId && e.runId === runId);
  if (!entry) throw new Error('entry_unavailable');
  const { sessionId } = dispatchIds({ runId, entryId });
  let receipt;
  try {
    receipt = await dispatcher.dispatch({ runId, entryId, title: `${runId}:${entry.ticketId ?? entryId}`,
      model: entry.model ? { providerID: entry.vendor, id: entry.model } : undefined, text: prompt,
      metadata: { ...metadata, reservation: entryId, runId } });
  } catch (error) {
    if (!entry.everStarted && !entry.startedAt && String(error.message).startsWith('opencode_http_4'))
      host.neverStarted(runId, { entryId, executionId: sessionId, session: sessionId });
    throw error;
  }
  const started = host.start(runId, { entryId, executionId: receipt.sessionId, session: receipt.sessionId });
  return { ...started, receipt };
}
