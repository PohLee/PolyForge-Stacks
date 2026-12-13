import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { plannedCandidateObligations, verifyCandidateObligations } from '../shared/adlc/scheduling/candidate-obligations.mjs';
import { sha256 } from '../shared/adlc/scheduling/canonical.mjs';
const plan = { tickets: ['a','b'].map(id => ({ id, review: { scope: 'ticket', seats: 3 } })), candidateReview: { independent: true, blind: true, seats: 3, exactSha: true }, regressionCheck: ['full'], receipts: ['integration'] };
const report = plannedCandidateObligations(plan);
const candidate = { candidateId: 'c', sha: 'a'.repeat(40), planDigest: report.planDigest, members: ['a','b'] };
const seats = ['x','y','z'].map(seat => ({ seat, executionId: seat }));
const independence = { status: 'proven', candidateId: 'c', sha: candidate.sha, seats };
const receipts = report.obligations.flatMap(o => ['ticket-review','candidate-review'].includes(o.kind) ? seats.map(s => ({ ...s, obligationId: o.id, kind: o.kind, candidateId: 'c', sha: candidate.sha, planDigest: report.planDigest, status: 'pass', blind: true, ticketId: o.ticketId, members: candidate.members })) : [{ obligationId: o.id, kind: o.kind, candidateId: 'c', sha: candidate.sha, planDigest: report.planDigest, status: 'pass', check: o.check, receipt: o.receipt }]);
const verify = args => verifyCandidateObligations({ report, candidate, receipts, independence, ...args });
test('planned obligations need no future SHA; sealed candidate requires exact receipts', () => {
  assert.equal(report.status, 'planned'); assert.equal(verify().status, 'accept');
  assert.equal(verify({ receipts: receipts.slice(1) }).reason, 'candidate_obligation_missing');
  assert.equal(verify({ receipts: receipts.map(r => ({ ...r, sha: 'b'.repeat(40) })) }).reason, 'candidate_obligation_missing');
  assert.equal(verify({ independence: { ...independence, status: 'unproven' } }).reason, 'review_independence_unproven');
  assert.equal(verify({ candidate: { ...candidate, sha: 'b'.repeat(40) } }).reason, 'review_independence_unproven');
  const body = { ...report, obligations: [...report.obligations, { id: 'mystery', kind: 'mystery', shaBinding: 'candidate' }] }; delete body.reportDigest;
  assert.equal(verify({ report: { ...body, reportDigest: sha256(body) } }).reason, 'unknown_obligation_kind');
});
test('grouped candidate cannot substitute for required ticket review', () => {
  assert.equal(verify({ receipts: receipts.filter(r => r.kind !== 'ticket-review') }).reason, 'candidate_obligation_missing');
  assert.equal(plannedCandidateObligations({ ...plan, candidateReview: { independent: false } }).status, 'unprovable');
});
