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
  let state = { ledger: [{ entryId: 'e', state: 'exited', exitVerified: true }] };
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
  state = reduce(state, { eventId: 'b', type: 'entry.termination_proof', entryId: 'e', proof: { entryId: 'e', kind: 'termination' } }, { verifyEvidence: () => true }).state;
  state = reduce(state, { eventId: 'c', type: 'entry.released', entryId: 'e', cause: 'termination_proof' }).state;
  assert.equal(occupies(state.ledger[0]), false);
});

const now = '2026-01-01T00:00:00Z';
const request = (requestId, extra = {}) => ({ requestId, ticketId: requestId, projectId: 'p', pool: 'a', role: 'development', class: 'other-ready', ...extra });
const funded = () => ({ now, ledger: [], writerLease: true, legacyDispatchers: 'drained', eligibility: Object.fromEntries(['a','b'].map(id => [id, { trusted: true, dependenciesSatisfied: true, preReview: { status: 'pass' }, baselineReport: { status: 'accept' }, seatResolvable: true }])), policy: { maxAgentsPerProject: 5, maxAgentsPerProvider: 5, maxStartsPerPoolPerMinute: 5, costEstimate: { 'other-ready': 50, signoff: 10 } }, pools: [{ poolId: 'a', maxAgents: 5, observations: [{ source: 'provider', unit: 'tokens', value: 70, total: 100, observedAt: now, ttlMs: 60000 }] }] });
test('pending reservations consume rolling start limits until started or proved never started', () => {
  const s = funded(); s.pools[0].observations[0].value = 200;
  s.policy.maxStartsPerPoolPerMinute = 1;
  s.requests = [request('a')]; const first = planDispatch(s).reservations[0];
  s.ledger = [{ ...first, reservedAt:'2025-01-01T00:00:00Z', everStarted:false }]; s.requests = [request('b')];
  assert.equal(planDispatch(s).waits[0].cause, 'rate_limit');
  s.policy.maxStartsPerPoolPerMinute = 5; s.pools[0].localBudget = {windowMinutes:60,maxStarts:1};
  assert.equal(planDispatch(s).waits[0].cause, 'local_budget');
  s.pools[0].localBudget.maxStarts = 2;
  s.ledger[0] = {...s.ledger[0], state:'running', everStarted:true, startedAt:now}; s.pools[0].startLog = [now];
  assert.equal(planDispatch(s).reservations.length, 1);
  s.ledger[0] = {...s.ledger[0], state:'released', everStarted:false, startedAt:undefined, costReconciled:true, commitment:{...first.commitment,outstanding:false}, costSettlement:{kind:'no-charge'}}; s.pools[0].startLog = [];
  s.pools[0].localBudget.maxStarts = 1;
  assert.equal(planDispatch(s).reservations.length, 1);
});
test('development requires supported execution and configured pool, and groups are complete', () => {
  const s = funded(); s.pools[0].observations[0].value = 200;
  for (const extra of [{kind:'matrix'}, {kind:'unknown'}, {pool:'missing'}, {pool:null}]) {
    s.requests = [request('a', extra)]; assert.equal(planDispatch(s).reservations.length, 0);
  }
  s.pools[0].observations = []; s.requests = [request('a', {kind:'agent'})];
  const reservation = planDispatch(s).reservations[0];
  assert.equal(reservation.commitment.basis, 'unverified');
  assert.ok(reservation.scopes.includes('company') && reservation.scopes.includes('pool:a'));
  s.pools[0].observations = [{source:'provider',unit:'tokens',value:200,total:200,observedAt:now,ttlMs:60000}];
  s.requests = [request('a',{groupId:'g',groupSize:2})]; assert.equal(planDispatch(s).blocks[0].cause,'coupled_incomplete');
  s.requests.push(request('b',{groupId:'g',groupSize:2})); assert.equal(planDispatch(s).reservations.length,2);
});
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
  state = reduce(state, { eventId: '2', type: 'entry.never_started_proved', entryId: 'e', proof: { entryId: 'e', kind: 'never-started' } }, { verifyEvidence: () => true }).state;
  assert.equal(occupies(state.ledger[0]), true);
  assert.throws(() => reduce(state, { eventId: '3', type: 'entry.sent', entryId: 'e' }), /transition/);
  state = reduce(state, { eventId: '4', type: 'entry.released', entryId: 'e', cause: 'never_started_proved' }).state;
  assert.equal(occupies(state.ledger[0]), false);
  assert.throws(() => reduce({ ledger: [{ entryId: 'e', state: 'running', neverStartedProved: true }] }, { eventId: '5', type: 'entry.released', entryId: 'e', cause: 'never_started_proved' }), /proof/i);
});


test('commitments survive reducer, release and restart until independently reconciled', () => {
  const snapshot = funded(); snapshot.requests = [request('a')];
  const reservation = planDispatch(snapshot).reservations[0];
  assert.deepEqual(reservation.commitment, { pool: 'a', amount: 50, unit: 'tokens', basis: 'provider', outstanding: true });
  let state = reduce({}, { eventId:'reserve', type:'entry.reserved', entry:reservation }).state;
  assert.throws(() => reduce(state, {eventId:'early', type:'entry.cost_reconciled', entryId:'a', proof:{entryId:'a',kind:'cost-reconciled'}}, {verifyEvidence: () => true}), /reconciliation proof/);
  snapshot.requests = [request('b')]; snapshot.ledger = state.ledger;
  assert.equal(planDispatch(snapshot).waits[0].cause, 'finish_reserve');
  const proof = { entryId:'a', kind:'never-started' };
  state = reduce(state, { eventId:'proof', type:'entry.never_started_proved', entryId:'a', proof }, { verifyEvidence: () => true }).state;
  state = reduce(state, { eventId:'release', type:'entry.released', entryId:'a', cause:'never_started_proved' }).state;
  state = JSON.parse(JSON.stringify(state)); snapshot.ledger = state.ledger;
  assert.equal(planDispatch(snapshot).waits[0].cause, 'finish_reserve');
  const event = { eventId:'settle', type:'entry.cost_reconciled', entryId:'a', proof:{entryId:'a',kind:'cost-reconciled',noCharge:true} };
  assert.throws(() => reduce(state, event), /reconciliation proof/);
  state = reduce(state, event, { verifyEvidence: () => true }).state;
  assert.deepEqual(reduce(state, event).state, state);
  snapshot.ledger = JSON.parse(JSON.stringify(state.ledger));
  assert.equal(planDispatch(snapshot).dispatched.length, 1);
  for (const commitment of [{...reservation.commitment, amount:-1}, {...reservation.commitment, unit:'other'}, {...reservation.commitment, outstanding:false}]) {
    snapshot.ledger = [{ ...reservation, state:'released', commitment }];
    assert.equal(planDispatch(snapshot).dispatched.length, 0);
  }
  assert.throws(() => reduce({}, {eventId:'fake',type:'entry.reserved',entry:{...reservation,commitment:{...reservation.commitment,outstanding:false}}}), /commitment/);
  snapshot.ledger = [{...reservation, state:'released', commitment:undefined}];
  assert.equal(planDispatch(snapshot).waits[0].cause, 'reconcile_required');
});

test('contradictory eligibility binding blocks instead of borrowing reserve', () => {
  const snapshot = funded(); snapshot.requests = [request('a', {class:'signoff', role:'review'})];
  snapshot.pools[0].observations[0].value = 20;
  Object.assign(snapshot.eligibility.a, {requestId:'b', class:'signoff', role:'review'});
  assert.equal(planDispatch(snapshot).blocks[0].cause, 'eligibility_unverified');
  delete snapshot.eligibility.a.requestId;
  assert.equal(planDispatch(snapshot).dispatched.length, 1);
});

test('charged reconciliation cannot authorize replay of an older or conflicting balance', () => {
  const snapshot = funded(); snapshot.requests = [request('a')];
  let state = reduce({}, {eventId:'r',type:'entry.reserved',entry:planDispatch(snapshot).reservations[0]}).state;
  state = reduce(state,{eventId:'n',type:'entry.never_started_proved',entryId:'a',proof:{entryId:'a',kind:'never-started'}},{verifyEvidence:()=>true}).state;
  state = reduce(state,{eventId:'release',type:'entry.released',entryId:'a',cause:'never_started_proved'}).state;
  const observation={pool:'a',source:'provider',unit:'tokens',value:20,total:100,observedAt:'2026-01-01T00:00:01Z'};
  const reconcile={eventId:'settle',type:'entry.cost_reconciled',entryId:'a',proof:{entryId:'a',kind:'cost-reconciled',observation}};
  assert.throws(()=>reduce(state,{...reconcile,proof:{entryId:'a',kind:'cost-reconciled'}},{verifyEvidence:()=>true}),/observation/);
  state=reduce(state,reconcile,{verifyEvidence:()=>true}).state;
  snapshot.ledger=JSON.parse(JSON.stringify(state.ledger)); snapshot.requests=[request('b')]; snapshot.now='2026-01-01T00:00:02Z';
  assert.equal(planDispatch(snapshot).waits[0].cause,'reconcile_required');
  Object.assign(snapshot.pools[0].observations[0],observation);
  assert.equal(planDispatch(snapshot).waits[0].cause,'finish_reserve');
  snapshot.pools[0].observations[0].value=70;
  assert.equal(planDispatch(snapshot).waits[0].cause,'reconcile_required');
  snapshot.pools[0].observations[0].observedAt='2026-01-01T00:00:02Z';
  assert.equal(planDispatch(snapshot).dispatched.length,1);
});

test('terminal proofs require host verification and cannot erase known execution', () => {
  const verifyEvidence = ({proof}) => proof.receipt === 'host';
  const options = { verifyEvidence };
  let state = reduce({}, {eventId:'r',type:'entry.reserved',entry:{entryId:'e'}}).state;
  for (const proof of ['host', {}, {entryId:'other',kind:'never-started',receipt:'host'}, {entryId:'e',kind:'never-started',receipt:'fake'}])
    assert.throws(() => reduce(state,{eventId:'bad',type:'entry.never_started_proved',entryId:'e',proof},options), /proof/);
  for (const [eventId,type] of [['s','entry.sent'],['start','entry.started'],['u','entry.unknown']]) state = reduce(state,{eventId,type,entryId:'e'}).state;
  state = JSON.parse(JSON.stringify(state));
  assert.throws(() => reduce(state,{eventId:'n',type:'entry.never_started_proved',entryId:'e',proof:{entryId:'e',kind:'never-started',receipt:'host'}},options), /proof/);
  state = reduce(state,{eventId:'settle',type:'entry.settle_unknown',entryId:'e',evidence:{lastHeartbeat:'t',processChecks:['p'],revocationProof:'r',workspaceIsolationProof:'i',residualCostRisk:'known'}}).state;
  assert.throws(() => reduce(state,{eventId:'n2',type:'entry.never_started_proved',entryId:'e',proof:{entryId:'e',kind:'never-started',receipt:'host'}},options), /transition/);
  assert.throws(() => reduce(state,{eventId:'term',type:'entry.termination_proof',entryId:'e',proof:{entryId:'e',kind:'termination',receipt:'host'}}), /proof/);
  state = reduce(state,{eventId:'term',type:'entry.termination_proof',entryId:'e',proof:{entryId:'e',kind:'termination',receipt:'host'}},options).state;
  state = reduce(state,{eventId:'release',type:'entry.released',entryId:'e',cause:'termination_proof'}).state;
  assert.equal(state.ledger[0].releaseCount,1);
  let other = reduce({}, {eventId:'r2',type:'entry.reserved',entry:{entryId:'x'}}).state;
  other = reduce(other,{eventId:'s2',type:'entry.sent',entryId:'x'}).state;
  other = reduce(other,{eventId:'u2',type:'entry.unknown',entryId:'x'}).state;
  const never = {eventId:'n3',type:'entry.never_started_proved',entryId:'x',proof:{entryId:'x',kind:'never-started',receipt:'host'}};
  other = reduce(other,never,options).state;
  assert.deepEqual(reduce(other,never).state,other);
  other = reduce(other,{eventId:'rel2',type:'entry.released',entryId:'x',cause:'never_started_proved'}).state;
  assert.equal(other.ledger[0].releaseCount,1);
  assert.throws(() => reduce({ledger:[{entryId:'x',state:'unknown'}]},never,options), /proof/);
  assert.throws(() => reduce({ledger:[{entryId:'x',state:'running'}]},{eventId:'exit',type:'entry.exit_confirmed',entryId:'x',proof:{}},options), /proof/);
  assert.throws(() => reduce({ledger:[{entryId:'x',state:'exited'}]},{eventId:'release3',type:'entry.released',entryId:'x',cause:'exit_confirmed'}), /proof/);
});
