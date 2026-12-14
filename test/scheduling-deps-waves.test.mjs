import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readySet, preflightGaps, writesOverlap } from '../shared/adlc/scheduling/deps.mjs';
import { sealCandidate, promotionQueue, promotionKey, canPromote, bindingDigest } from '../shared/adlc/scheduling/waves.mjs';
const fixture = id => JSON.parse(readFileSync(new URL(`../shared/adlc/scheduling/fixtures/${id}.json`, import.meta.url))).initial;

test('F06: amendment requires authority and preserves dependency history', () => {
  const plan = fixture('F06');
  const amendment = { edge: { ticketId: 'DART', upstreamId: 'I2' }, from: { legacy: true, technical: [] }, to: { legacy: false, technical: [{ type: 'implementation-prerequisite', ticketId: 'A202', gate: 'ticket.verified' }] }, reason: 'split', evidence: 'comparison', effectiveVersion: 2 };
  assert(!readySet(plan, { completedIds: ['A202'], amendments: [amendment], accessibleIds: ['A202'] }).ready.includes('DART'));
  amendment.authority = { decisionType: 'scheduling-amendment', approvedBy: 'pe' };
  const result = readySet(plan, { completedIds: ['A202'], amendments: [amendment], accessibleIds: ['A202'] });
  assert(result.ready.includes('DART')); assert(!result.ready.includes('I3')); assert.deepEqual(plan.tickets[3].blockers, ['I2']);
});
test('F09: shared gaps group by baseline, write conflicts use path boundaries', () => {
  const gaps = preflightGaps(fixture('F09').contracts, []); assert.equal(gaps.length, 1); assert.deepEqual(gaps[0].epics, ['E1', 'E2']); assert.equal(gaps[0].release.kind, 'recheck');
  assert(writesOverlap(['Src/Foo'], ['src/foo/a'])); assert(!writesOverlap(['src/foo'], ['src/foobar']));
});
function reviewContext(candidate) {
  const binding = { kind: 'internal', deliveryKey: candidate.deliveryKey, candidateId: candidate.candidateId, base: candidate.base, sha: candidate.sha, round: 1, seat: 'a' };
  const requiredSeats = ['a','b','c'];
  return { binding, round: 1, requiredSeats, votes: requiredSeats.map(seat => ({ seat, round: 1, candidateId: candidate.candidateId, sha: candidate.sha, bindingDigest: bindingDigest({ ...binding, seat }), combined: 'pass', ticketVerdicts: candidate.members.map(ticketId => ({ ticketId, verdict: 'pass' })) })), promotedTip: candidate.base, preReview: 'pass', regression: { status: 'pass', sha: candidate.sha }, focusedChecks: candidate.members.map(ticketId => ({ ticketId, status: 'pass', sha: candidate.sha })), crossTicketAcceptance: { status: 'pass', sha: candidate.sha }, mandatoryVerification: 'pass', convergenceStatus: 'active', policyRevision: 1, approvedPolicyRevision: 1, blockers: [] };
}

test('write-conflict exceptions require typed boundary refs and a named combined check on both tickets', () => {
  const base = { id:'a', deliverable:'feature', owner:'dev', verification:'test', blockers:[], writes:['src/shared'], boundaries:['approved-ref'], combinedCheck:'joint-check' };
  const other = { ...base, id:'b' };
  assert.deepEqual(readySet({ tickets:[base] }, { activeTickets:[other] }).ready, ['a']);
  for (const boundaries of [{length:1}, 'approved-ref', [null], [''], [], null, new Array(1), [, 'approved-ref']]) {
    assert.equal(readySet({ tickets:[base] }, { activeTickets:[{...other,boundaries}] }).ready.length, 0);
    assert.equal(readySet({ tickets:[{...base,boundaries}] }, { activeTickets:[other] }).ready.length, 0);
  }
  for (const combinedCheck of [1, true, '', {name:'joint-check'}]) {
    assert.equal(readySet({ tickets:[{...base,combinedCheck}] }, { activeTickets:[{...other,combinedCheck}] }).ready.length, 0);
  }
});
test('unknown sparse write sets never establish disjoint work or ready tickets', () => {
  const ticket={id:'a',deliverable:'feature',owner:'dev',verification:'test',blockers:[],writes:['src/shared']};
  for(const writes of [new Array(1), [, 'elsewhere'], [null], ['   '], null]) {
    const result=readySet({tickets:[ticket]}, {activeTickets:[{id:'b',writes}]});
    assert.deepEqual(result.ready,[]);assert.equal(result.blocks[0].reasons[0].cause,'dependency_facts_missing');
    assert.deepEqual(readySet({tickets:[{...ticket,writes}]}).ready,[]);
    assert.equal(writesOverlap(ticket.writes,writes),true);
  }
  const sparse=readySet({tickets:[ticket]}, {activeTickets:new Array(1)});
  assert.deepEqual(sparse.ready,[]);assert.equal(sparse.blocks[0].reasons[0].cause,'dependency_facts_missing');
  assert.deepEqual(readySet({tickets:[ticket]}, {activeTickets:[{id:'b',writes:[]}]}).ready,['a']);
});
test('F07 and F08: full per-ticket votes and fresh internal binding are required', () => {
  const candidate = { candidateId:'c1', waveId:'w', repositoryId:'repo', targetBranch:'delivery/d/integration', deliveryKey:'d', members:fixture('F07').members, ...fixture('F08'), requestedAt: 1, status:'sealed' };
  const ctx = reviewContext(candidate); assert(canPromote(candidate, ctx));
  assert(!canPromote({ ...candidate, sha: 'sha2' }, ctx));
  assert(!canPromote(candidate, { ...ctx, promotedTip:'new-base' }));
  assert(!canPromote(candidate, { ...ctx, binding:{ ...ctx.binding, kind:'official-pr' } }));
  ctx.votes[0].ticketVerdicts.pop(); assert(!canPromote(candidate, ctx));
});
test('F15: queue is ordered, seals on current tip, and promotion key is stable', () => {
  const wave = { waveId:'w', status:'open', members:['a','b'], maxTickets:2 };
  const a = { candidateId:'a', waveId:'w', members:['a'], sha:'s', base:'base', repositoryId:'r', targetBranch:'delivery/d/integration', requestedAt:1 };
  const b = { ...a, candidateId:'b', members:['b'], requestedAt:2 };
  assert.equal(promotionQueue([b,a], 'r', a.targetBranch)[0].candidateId, 'a');
  assert.equal(sealCandidate({ wave, candidate:b, candidates:[a], promotedTip:'base' }).cause, 'awaiting_predecessor');
  assert(sealCandidate({ wave, candidate:a, promotedTip:'base' }).ok);
  assert.equal(promotionKey(a), promotionKey({ ...a })); assert.notEqual(promotionKey(a), promotionKey({ ...a, sha:'changed' }));
  assert.equal(sealCandidate({ wave, candidate:a, promotedTip:'base', groups:[{ members:['a','b'] }] }).cause, 'coupled_incomplete');
});
