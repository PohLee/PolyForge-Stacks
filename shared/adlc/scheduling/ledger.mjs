import { canonical } from './canonical.mjs';
export const OCCUPYING_STATES = Object.freeze(['reserved','sent','starting','running','cancel-pending','unknown','settled-abandoned','never-started-proved']);
export const occupies = entry => OCCUPYING_STATES.includes(entry.state);
export function importLegacyOccupancy(entries, legacyDispatchers) {
  if (legacyDispatchers !== 'drained' && !(Number.isSafeInteger(legacyDispatchers?.isolated?.maxAgents) && legacyDispatchers.isolated.maxAgents > 0)) return { entries: [], reason: 'legacy_snapshot_insufficient' };
  const executions = new Set(), attempts = new Set(), result = [];
  for (const entry of entries) {
    const attempt = entry.attemptKey ?? JSON.stringify([entry.ticketId, entry.role, entry.attempt]);
    if ((entry.executionId && executions.has(entry.executionId)) || attempts.has(attempt)) continue;
    if (entry.executionId) executions.add(entry.executionId); attempts.add(attempt);
    result.push({ ...entry, state: entry.state ?? 'running', legacy: true });
  }
  return { entries: result, reason: null };
}
const transitions = { 'entry.sent': ['reserved','sent'], 'entry.started': ['sent','starting','running'], 'entry.exit_confirmed': ['running','cancel-pending','unknown','exited'], 'entry.never_started_proved': ['reserved','sent','starting','unknown','settled-abandoned'], 'entry.cancel_requested': ['sent','starting','running','unknown','cancel-pending'], 'entry.unknown': ['sent','starting','running','cancel-pending','unknown'] };
export function reduce(state = {}, event) {
  if (!event?.eventId || !event.type) throw new TypeError('Event ID and type required');
  const digest = canonical(event), seen = state.events ?? {};
  if (Object.hasOwn(seen, event.eventId)) { if (seen[event.eventId] !== digest) throw new TypeError('event_conflict'); return { state, effects: [], audit: [] }; }
  const next = { ...state, events: { ...seen, [event.eventId]: digest }, ledger: (state.ledger ?? []).map(entry => ({ ...entry })), quarantine: [...(state.quarantine ?? [])] };
  const audit = [], effects = []; let entry = next.ledger.find(item => item.entryId === event.entryId);
  if (event.type === 'entry.reserved') { if (!event.entry?.entryId || next.ledger.some(item => item.entryId === event.entry.entryId)) throw new TypeError('Invalid reservation'); const fields = ['entryId','requestId','ticketId','projectId','deliveryKey','waveId','role','attempt','pool','scopes','holds','resources','executionId']; const reservation = Object.fromEntries(fields.filter(key => Object.hasOwn(event.entry, key)).map(key => [key, structuredClone(event.entry[key])])); next.ledger.push({ ...reservation, state: 'reserved', releaseCount: 0 }); }
  else if (event.type === 'entry.late_result') { if (!entry || entry.state !== 'settled-abandoned' && !entry.fenced) throw new TypeError('Entry is not fenced'); next.quarantine.push({ entryId: event.entryId, result: event.result }); }
  else if (event.type === 'entry.settle_unknown') {
    if (!entry || entry.state !== 'unknown') throw new TypeError('Entry is not unknown');
    const evidence = event.evidence; if (!evidence || !evidence.lastHeartbeat || !Array.isArray(evidence.processChecks) || !evidence.processChecks.length || !evidence.revocationProof || !evidence.workspaceIsolationProof || !evidence.residualCostRisk) throw new TypeError('Incomplete settlement evidence');
    entry.state = 'settled-abandoned'; entry.fenced = true; entry.fence = (entry.fence ?? 0) + 1; effects.push({ type: 'invalidate-write-rights', entryId: entry.entryId, fence: entry.fence });
  } else if (event.type === 'entry.termination_proof') { if (!entry || entry.state !== 'settled-abandoned' || !event.proof || event.independent !== true) throw new TypeError('Independent termination proof required'); entry.terminationProof = event.proof; }
  else if (event.type === 'entry.released') {
    if (!entry) throw new TypeError('Unknown entry');
    if (entry.state === 'released') { if (entry.releaseCause !== event.cause) audit.push({ type: 'duplicate_release_rejected', entryId: entry.entryId }); }
    else { const valid = event.cause === 'exit_confirmed' && entry.state === 'exited' || event.cause === 'never_started_proved' && entry.state === 'never-started-proved' && entry.neverStartedProved || event.cause === 'termination_proof' && entry.state === 'settled-abandoned' && entry.terminationProof; if (!valid) throw new TypeError('Release proof required'); entry.state = 'released'; entry.releasedAt = event.at; entry.releaseCause = event.cause; entry.releaseCount = 1; }
  } else if (transitions[event.type]) {
    if (!entry || !transitions[event.type].includes(entry.state)) throw new TypeError('Invalid entry transition');
    if (event.type === 'entry.never_started_proved') { if (!event.proof) throw new TypeError('Proof required'); entry.neverStartedProved = true; entry.state = 'never-started-proved'; }
    else entry.state = ({ 'entry.sent': 'sent', 'entry.started': 'running', 'entry.exit_confirmed': 'exited', 'entry.cancel_requested': 'cancel-pending', 'entry.unknown': 'unknown' })[event.type];
  } else throw new TypeError(`Unsupported event: ${event.type}`);
  return { state: next, effects, audit };
}
