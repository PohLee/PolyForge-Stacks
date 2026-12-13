import { canonical, sha256, normalizeForCompare } from './canonical.mjs';

// The transition and action generators are supplied by the model. Breadth-first
// traversal returns the shortest trace and reports the actual bounds explored.
export function explore(spec) {
  const { initial, actions, transition, invariant, depth = 8, invId, revision = 1, actors = [], assumptions = [] } = spec;
  if (!Number.isSafeInteger(depth) || depth < 0) throw new TypeError('Invalid exploration depth');
  const queue = [{ state: initial, trace: [] }], seen = new Set([sha256(initial)]);
  let transitions = 0, truncated = false;
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i];
    const failures = invariant(current.state, current.previous) ?? [];
    if (failures.length) return { invId, revision, depth, actors, states: seen.size, transitions, truncated, coverage: { actions: transitions }, violations: [{ trace: current.trace, state: current.state, failures }], assumptions };
    const available = typeof actions === 'function' ? actions(current.state) : actions;
    if (current.trace.length === depth) { if (available.length) truncated = true; continue; }
    for (const action of available) {
      const next = transition(current.state, action);
      if (next == null) continue;
      transitions++;
      const failures = invariant(next, current.state) ?? [];
      if (failures.length) return { invId, revision, depth, actors, states: seen.size, transitions, truncated, coverage: { actions: transitions }, violations: [{ trace: [...current.trace, action], state: next, failures }], assumptions };
      const key = sha256(next);
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push({ state: next, previous: current.state, trace: [...current.trace, action] });
    }
  }
  return { invId, revision, depth, actors, states: seen.size, transitions, truncated, coverage: { actions: transitions }, violations: [], assumptions };
}

export async function replay(trace, adapter, model) {
  let state = model.initial;
  for (let step = 0; step < trace.length; step++) {
    state = model.transition(state, trace[step]);
    await adapter.apply(trace[step]);
    const expected = normalizeForCompare(model.project ? model.project(state) : state);
    const actual = normalizeForCompare(await adapter.observe());
    if (canonical(expected) !== canonical(actual)) return { ok: false, step, expected, actual };
  }
  return { ok: true, steps: trace.length };
}
