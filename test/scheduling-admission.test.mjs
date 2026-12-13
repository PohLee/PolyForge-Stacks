import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planDispatch } from '../shared/adlc/scheduling/admission.mjs';
import { reduce, occupies } from '../shared/adlc/scheduling/ledger.mjs';
for (const id of ['F01','F02','F03','F11','F12','F15']) test(`${id}: deterministic admission`, () => {
  const { initial } = JSON.parse(readFileSync(new URL(`../shared/adlc/scheduling/fixtures/${id}.json`, import.meta.url)));
  initial.now = '2026-01-01T00:00:00Z';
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

const now = '2026-01-01T00:00:00Z';
const request = (requestId, extra = {}) => ({ requestId, ticketId: requestId, projectId: 'p', pool: 'a', role: 'development', class: 'other-ready', ...extra });
const funded = () => ({ now, ledger: [], writerLease: true, legacyDispatchers: 'drained', eligibility: Object.fromEntries(['a','b'].map(id => [id, { trusted: true, dependenciesSatisfied: true, preReview: { status: 'pass' }, baselineReport: { status: 'accept' }, seatResolvable: true }])), policy: { maxAgentsPerProject: 5, maxAgentsPerProvider: 5, maxStartsPerPoolPerMinute: 5, costEstimate: { 'other-ready': 50, signoff: 10 } }, pools: [{ poolId: 'a', maxAgents: 5, observations: [{ source: 'provider', unit: 'tokens', value: 70, total: 100, observedAt: now, ttlMs: 60000 }] }] });
test('admission requires a valid clock even for exhausted pools', () => {
  for (const time of [undefined, null, '', 'bad', NaN, Infinity]) assert.throws(() => planDispatch({ now: time, pools: [{ poolId: 'a', status: 'exhausted' }], requests: [request('a')] }), /Valid time/);
  assert.equal(planDispatch({ now, pools: [{ poolId: 'a', status: 'exhausted' }], requests: [request('a')] }).dispatched.length, 0);
});
test('batch reservations spend the same official balance once', () => {
  const snapshot = { ...funded(), requests: [request('a'), request('b')] };
  assert.deepEqual(planDispatch(snapshot).dispatched.map(x => x.requestId), ['a']);
  snapshot.requests = [request('a', { groupId: 'g' }), request('b', { groupId: 'g' })];
  assert.equal(planDispatch(snapshot).dispatched.length, 0);
  snapshot.pools[0].observations[0].value = 120;
  assert.equal(planDispatch(snapshot).dispatched.length, 2);
});
test('finishing reserve requires separately verified request-bound facts', () => {
  const snapshot = funded(); snapshot.pools[0].observations[0].value = 20;
  snapshot.requests = [request('a', { class: 'signoff', role: 'review', underway: true, verifiedEligibility: { requestId: 'a', class: 'signoff' } })];
  assert.equal(planDispatch(snapshot).dispatched.length, 0);
  snapshot.eligibility.other = { trusted: true, class: 'signoff', role: 'review', underway: true };
  assert.equal(planDispatch(snapshot).dispatched.length, 0);
  Object.assign(snapshot.eligibility.a, { class: 'signoff', role: 'review' });
  assert.equal(planDispatch(snapshot).dispatched.length, 1);
  snapshot.policy.costEstimate.signoff = 21;
  assert.equal(planDispatch(snapshot).dispatched.length, 0);
});
test('unknown pool limits coupled requests to one', () => {
  const snapshot = { ...funded(), pools: [], policy: { maxAgentsPerProject: 5, maxAgentsPerProvider: 5 }, requests: [request('a', { groupId: 'g' }), request('b', { groupId: 'g' })] };
  assert.equal(planDispatch(snapshot).dispatched.length, 0);
});
test('never-started proof is terminal and cannot be supplied in a reservation', () => {
  let state = reduce({}, { eventId: '1', type: 'entry.reserved', entry: { entryId: 'e', neverStartedProved: true, settledVerified: true, terminationProof: 'fake' } }).state;
  for (const cause of ['never_started_proved', 'settled_verified', 'termination_proof']) assert.throws(() => reduce(state, { eventId: `bad-${cause}`, type: 'entry.released', entryId: 'e', cause }), /proof/i);
  state = reduce(state, { eventId: '2', type: 'entry.never_started_proved', entryId: 'e', proof: 'receipt' }).state;
  assert.equal(occupies(state.ledger[0]), true);
  assert.throws(() => reduce(state, { eventId: '3', type: 'entry.sent', entryId: 'e' }), /transition/);
  state = reduce(state, { eventId: '4', type: 'entry.released', entryId: 'e', cause: 'never_started_proved' }).state;
  assert.equal(occupies(state.ledger[0]), false);
  assert.throws(() => reduce({ ledger: [{ entryId: 'e', state: 'running', neverStartedProved: true }] }, { eventId: '5', type: 'entry.released', entryId: 'e', cause: 'never_started_proved' }), /proof/i);
});
