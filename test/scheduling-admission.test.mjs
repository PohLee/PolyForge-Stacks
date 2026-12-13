import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planDispatch } from '../shared/adlc/scheduling/admission.mjs';
import { reduce, occupies } from '../shared/adlc/scheduling/ledger.mjs';
for (const id of ['F01','F02','F03','F11','F12','F15']) test(`${id}: deterministic admission`, () => {
  const { initial } = JSON.parse(readFileSync(new URL(`../shared/adlc/scheduling/fixtures/${id}.json`, import.meta.url)));
  const decision = planDispatch(initial); assert.deepEqual(decision.dispatched.map(item => item.requestId), initial.expected); assert.deepEqual(planDispatch(initial), decision);
});
test('F03: releases are idempotent and conflicting causes audited', () => {
  let state = { ledger: [{ entryId: 'e', state: 'exited' }] };
  state = reduce(state, { type: 'entry.released', eventId: '1', entryId: 'e', cause: 'exit_confirmed', at: 'fixed' }).state;
  state = reduce(state, { type: 'entry.released', eventId: '2', entryId: 'e', cause: 'exit_confirmed', at: 'fixed' }).state;
  assert.equal(state.ledger[0].releaseCount, 1);
  assert.equal(reduce(state, { type: 'entry.released', eventId: '3', entryId: 'e', cause: 'termination_proof' }).audit[0].type, 'duplicate_release_rejected');
});
test('F17: unknown executions remain occupied until independent proof', () => {
  let state = { ledger: [{ entryId: 'e', state: 'unknown' }] };
  assert.throws(() => reduce(state, { eventId: 'x', type: 'entry.released', entryId: 'e', cause: 'timeout' }));
  state = reduce(state, { eventId: 'a', type: 'entry.settle_unknown', entryId: 'e', evidence: { lastHeartbeat: 'fixed', processChecks: ['checked'], revocationProof: 'proof', workspaceIsolationProof: 'proof', residualCostRisk: 'known' } }).state;
  assert.equal(occupies(state.ledger[0]), true);
  state = reduce(state, { eventId: 'b', type: 'entry.termination_proof', entryId: 'e', proof: 'proof', independent: true }).state;
  state = reduce(state, { eventId: 'c', type: 'entry.released', entryId: 'e', cause: 'termination_proof' }).state;
  assert.equal(occupies(state.ledger[0]), false);
});
