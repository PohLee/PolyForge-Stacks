import { canonical } from './canonical.mjs';
import { observationIdentity } from './quota.mjs';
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
const transitions = { 'entry.sent': ['reserved','sent'], 'entry.started': ['sent','starting','running'], 'entry.exit_confirmed': ['running','cancel-pending','unknown','exited'], 'entry.never_started_proved': ['reserved','sent','starting','unknown'], 'entry.cancel_requested': ['sent','starting','running','unknown','cancel-pending'], 'entry.unknown': ['sent','starting','running','cancel-pending','unknown'] };
// Verification is supplied by the host, never by the serialized event or reservation.
function verified(entry, proof, kind, verifyEvidence) {
  return !!proof && typeof proof === 'object' && !Array.isArray(proof) &&
    proof.entryId === entry.entryId && proof.kind === kind &&
    typeof verifyEvidence === 'function' && verifyEvidence({ entry: structuredClone(entry), proof: structuredClone(proof), kind }) === true;
}
export function reduce(state = {}, event, { verifyEvidence } = {}) {
  if (!event?.eventId || !event.type) throw new TypeError('Event ID and type required');
  const digest = canonical(event), seen = state.events ?? {};
  if (Object.hasOwn(seen, event.eventId)) { if (seen[event.eventId] !== digest) throw new TypeError('event_conflict'); return { state, effects: [], audit: [] }; }
  const next = { ...state, events: { ...seen, [event.eventId]: digest }, ledger: (state.ledger ?? []).map(entry => ({ ...entry })), quarantine: [...(state.quarantine ?? [])] };
  const audit = [], effects = []; let entry = next.ledger.find(item => item.entryId === event.entryId);
  if (event.type === 'entry.reserved') { if (!event.entry?.entryId || next.ledger.some(item => item.entryId === event.entry.entryId)) throw new TypeError('Invalid reservation'); const fields = ['entryId','requestId','ticketId','projectId','deliveryKey','waveId','role','attempt','pool','scopes','holds','resources','executionId','commitment']; const reservation = Object.fromEntries(fields.filter(key => Object.hasOwn(event.entry, key)).map(key => [key, structuredClone(event.entry[key])])); if (reservation.commitment) {
    const c = reservation.commitment;
    if (typeof c !== 'object' || Array.isArray(c) || c.pool !== reservation.pool || typeof c.pool !== 'string' || !c.pool || c.outstanding !== true || !['provider','unverified'].includes(c.basis) || (c.basis === 'provider' ? typeof c.unit !== 'string' || !c.unit || typeof c.amount !== 'number' || !Number.isFinite(c.amount) || c.amount < 0 || c.amount > Number.MAX_SAFE_INTEGER : c.unit !== null || c.amount !== null)) throw new TypeError('Invalid commitment');
    reservation.commitment = { pool: c.pool, amount: c.amount, unit: c.unit, basis: c.basis, outstanding: true };
  }
  next.ledger.push({ ...reservation, state: 'reserved', everStarted: false, releaseCount: 0 }); }
  else if (event.type === 'entry.late_result') { if (!entry || entry.state !== 'settled-abandoned' && !entry.fenced) throw new TypeError('Entry is not fenced'); next.quarantine.push({ entryId: event.entryId, result: event.result }); }
  else if (event.type === 'entry.settle_unknown') {
    if (!entry || entry.state !== 'unknown') throw new TypeError('Entry is not unknown');
    const evidence = event.evidence; if (!evidence || !evidence.lastHeartbeat || !Array.isArray(evidence.processChecks) || !evidence.processChecks.length || !evidence.revocationProof || !evidence.workspaceIsolationProof || !evidence.residualCostRisk) throw new TypeError('Incomplete settlement evidence');
    entry.state = 'settled-abandoned'; entry.fenced = true; entry.fence = (entry.fence ?? 0) + 1; effects.push({ type: 'invalidate-write-rights', entryId: entry.entryId, fence: entry.fence });
  } else if (event.type === 'entry.termination_proof') { if (!entry || entry.state !== 'settled-abandoned' || !verified(entry, event.proof, 'termination', verifyEvidence)) throw new TypeError('Independent termination proof required'); entry.terminationProof = true; }
  // The host must verify that the provider observation used for later admission
  // accounts for this commitment, or that it incurred no charge.
  else if (event.type === 'entry.cost_reconciled') {
    if (!entry?.commitment || !(['released', 'exited', 'never-started-proved'].includes(entry.state) || entry.state === 'settled-abandoned' && entry.terminationProof === true) || !verified(entry, event.proof, 'cost-reconciled', verifyEvidence)) throw new TypeError('Independent reconciliation proof required');
    const observed = event.proof.observation;
    if (event.proof.noCharge === true) entry.costSettlement = { kind: 'no-charge' };
    else {
      if (!observed || observed.pool !== entry.commitment.pool || observed.unit !== entry.commitment.unit || typeof observed.source !== 'string' || !observed.source || typeof observed.observedAt !== 'string' || !Number.isFinite(Date.parse(observed.observedAt)) || !Number.isFinite(observed.value) || observed.value < 0 || !Number.isFinite(observed.total) || observed.total <= 0 || observed.value > observed.total) throw new TypeError('Reconciliation observation required');
      entry.costSettlement = { kind: 'observation', pool: observed.pool, unit: observed.unit, source: observed.source, observedAt: observed.observedAt, observationIdentity: observationIdentity(observed) };
    }
    entry.commitment = { ...entry.commitment, outstanding: false }; entry.costReconciled = true;
  }
  else if (event.type === 'entry.released') {
    if (!entry) throw new TypeError('Unknown entry');
    if (entry.state === 'released') { if (entry.releaseCause !== event.cause) audit.push({ type: 'duplicate_release_rejected', entryId: entry.entryId }); }
    else { const valid = event.cause === 'exit_confirmed' && entry.state === 'exited' && entry.exitVerified === true || event.cause === 'never_started_proved' && entry.state === 'never-started-proved' && entry.neverStartedProved === true || event.cause === 'termination_proof' && entry.state === 'settled-abandoned' && entry.terminationProof === true; if (!valid) throw new TypeError('Release proof required'); entry.state = 'released'; entry.releasedAt = event.at; entry.releaseCause = event.cause; entry.releaseCount = 1; }
  } else if (transitions[event.type]) {
    if (!entry || !transitions[event.type].includes(entry.state)) throw new TypeError('Invalid entry transition');
    if (event.type === 'entry.never_started_proved') { if (entry.everStarted !== false || !verified(entry, event.proof, 'never-started', verifyEvidence)) throw new TypeError('Independent never-started proof required'); entry.neverStartedProved = true; entry.state = 'never-started-proved'; }
    else { if (event.type === 'entry.exit_confirmed' && !verified(entry, event.proof, 'exit', verifyEvidence)) throw new TypeError('Independent exit proof required'); if (event.type === 'entry.started') entry.everStarted = true; if (event.type === 'entry.exit_confirmed') entry.exitVerified = true; entry.state = ({ 'entry.sent': 'sent', 'entry.started': 'running', 'entry.exit_confirmed': 'exited', 'entry.cancel_requested': 'cancel-pending', 'entry.unknown': 'unknown' })[event.type]; }
  } else throw new TypeError(`Unsupported event: ${event.type}`);
  return { state: next, effects, audit };
}
