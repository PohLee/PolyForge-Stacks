import { sha256 } from '../shared/adlc/scheduling/canonical.mjs';

// OpenCode 2.5.1 local API: POST /api/session and POST /api/session/{id}/prompt
// both accept caller-assigned IDs and return the original record when repeated,
// so a deterministic ID per reservation makes dispatch safe to retry.
const idFor = (prefix, parts) => `${prefix}_${sha256(parts).slice(7, 33)}`;
export const dispatchIds = ({ runId, entryId }) => ({
  sessionId: idFor('ses', ['polyforge-session', runId, entryId]),
  messageId: idFor('msg', ['polyforge-message', runId, entryId]),
});

export function createOpenCodeDispatcher({ baseUrl, password, fetchImpl = globalThis.fetch } = {}) {
  if (!/^https?:\/\//.test(baseUrl ?? '')) throw new Error('opencode_url_required');
  const headers = { 'content-type': 'application/json', ...(password ? { authorization: 'Basic ' + Buffer.from(`opencode:${password}`).toString('base64') } : {}) };
  const call = async (method, route, body) => {
    const response = await fetchImpl(new URL(route, baseUrl), { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!response.ok) throw new Error(`opencode_http_${response.status}`);
    return (await response.json()).data;
  };
  return {
    // Returns facts reported by OpenCode itself. The model is what was requested
    // and what the session reports; the reported value may be absent.
    async dispatch({ runId, entryId, title, model, agent, text, metadata = {}, resume = true }) {
      const { sessionId, messageId } = dispatchIds({ runId, entryId });
      const session = await call('POST', '/api/session', { id: sessionId, title,
        ...(model ? { model: { providerID: model.providerID, id: model.id } } : {}), ...(agent ? { agent } : {}), metadata });
      const message = await call('POST', `/api/session/${sessionId}/prompt`, { id: messageId, text, metadata, resume });
      return { sessionId: session.id, messageId: message.id, sessionCreatedAt: session.time?.created ?? null,
        messageCreatedAt: message.time?.created ?? null, requestedModel: model ?? null, reportedModel: session.model ?? null };
    },
  };
}
