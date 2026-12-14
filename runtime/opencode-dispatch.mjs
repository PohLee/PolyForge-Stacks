import { sha256 } from '../shared/adlc/scheduling/canonical.mjs';

// OpenCode 2.5.1 local API: POST /api/session and POST /api/session/{id}/prompt
// both accept caller-assigned IDs and return the original record when repeated,
// so a deterministic ID per reservation makes dispatch safe to retry.
const idFor = (prefix, parts) => `${prefix}_${sha256(parts).slice(7, 33)}`;
// The project is part of the identity: two projects can reuse run and entry IDs
// against one OpenCode server.
export const dispatchIds = ({ project, runId, entryId }) => ({
  sessionId: idFor('ses', ['polyforge-session', project, runId, entryId]),
  messageId: idFor('msg', ['polyforge-message', project, runId, entryId]),
});

export function createOpenCodeDispatcher({ baseUrl, password, fetchImpl = globalThis.fetch } = {}) {
  if (!/^https?:\/\//.test(baseUrl ?? '')) throw new Error('opencode_url_required');
  const headers = { 'content-type': 'application/json', ...(password ? { authorization: 'Basic ' + Buffer.from(`opencode:${password}`).toString('base64') } : {}) };
  const call = async (method, route, body) => {
    const response = await fetchImpl(new URL(route, baseUrl), { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!response.ok) { const error = new Error(`opencode_http_${response.status}`); error.status = response.status; throw error; }
    return (await response.json()).data;
  };
  return {
    baseUrl: new URL(baseUrl).origin,
    // Proves absence: 404 means no session exists, so no prompt can have been
    // accepted. Any other outcome is uncertain and must not be treated as absence.
    async sessionExists(sessionId) {
      const response = await fetchImpl(new URL(`/api/session/${sessionId}`, baseUrl), { method: 'GET', headers });
      if (response.status === 404) return false;
      if (response.ok) return true;
      throw new Error(`opencode_http_${response.status}`);
    },
    // Returns facts reported by OpenCode itself. The model is what was requested
    // and what the session reports; the reported value may be absent.
    async dispatch({ project, runId, entryId, title, model, agent, text, metadata = {}, resume = true }) {
      const { sessionId, messageId } = dispatchIds({ project, runId, entryId });
      // The stage matters: only a rejected session creation can prove that
      // nothing was ever accepted. A failed prompt may have been accepted.
      let session, message;
      try {
        session = await call('POST', '/api/session', { id: sessionId, title,
          ...(model ? { model: { providerID: model.providerID, id: model.id } } : {}), ...(agent ? { agent } : {}), metadata });
      } catch (error) { error.stage = 'session'; throw error; }
      try { message = await call('POST', `/api/session/${sessionId}/prompt`, { id: messageId, text, metadata, resume }); }
      catch (error) { error.stage = 'prompt'; throw error; }
      return { sessionId: session.id, messageId: message.id, sessionCreatedAt: session.time?.created ?? null,
        messageCreatedAt: message.time?.created ?? null, requestedModel: model ?? null, reportedModel: session.model ?? null };
    },
  };
}
