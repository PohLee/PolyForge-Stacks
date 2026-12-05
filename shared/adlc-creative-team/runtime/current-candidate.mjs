import { isDeepStrictEqual } from 'node:util';

function identity(ref) {
  if (ref?.id != null && ref.artifactId != null && ref.id !== ref.artifactId) return undefined;
  return ref?.id ?? ref?.artifactId;
}

// Each namespace stores one payload per kind. Revision order comes from the
// envelopes in the producing attempt, never from sorting version strings.
function currentRevision(state, namespace, kind, id) {
  const attempt = state?.attempts?.at(-1);
  const matches = item => item.kind === kind && (id === undefined || identity(item) === id);
  const recorded = state?.artifacts?.findLast(matches);
  const submitted = attempt?.artifacts?.findLast(matches);
  const payload = attempt?.output?.[namespace]?.[kind];
  const recordedId = identity(recorded);
  if (!recordedId || !recorded.version || identity(submitted) !== recordedId || submitted.version !== recorded.version ||
      identity(payload) !== recordedId || payload.version !== recorded.version) return null;
  if (state.output !== undefined && !isDeepStrictEqual(state.output?.[namespace]?.[kind], payload)) return null;
  return payload;
}

export function currentAttemptPayload(run, ref, namespace) {
  const id = identity(ref);
  if (!id || !ref.version) return null;
  const states = ref.nodeId ? [run.nodeStates[ref.nodeId]] : Object.values(run.nodeStates);
  const matches = [];
  for (const state of states) {
    const kinds = ref.kind ? [ref.kind] : new Set(state?.artifacts?.filter(item => identity(item) === id).map(item => item.kind));
    for (const kind of kinds) {
      const payload = currentRevision(state, namespace, kind, id);
      if (payload?.version === ref.version) matches.push(payload);
    }
  }
  return matches.length === 1 ? matches[0] : null;
}

export function currentNodePayload(run, nodeId, kind, namespace) {
  return currentRevision(run.nodeStates[nodeId], namespace, kind);
}
