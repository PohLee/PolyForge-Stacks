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
const verify = args => verifyCandidateObligations({ approvedPlan: plan, report, candidate, receipts, independence, ...args });
test('planned obligations need no future SHA; sealed candidate requires exact receipts', () => {
  assert.equal(report.status, 'planned'); assert.equal(verify().status, 'accept');
  assert.equal(verify({ receipts: receipts.slice(1) }).reason, 'candidate_obligation_missing');
  assert.equal(verify({ receipts: receipts.map(r => ({ ...r, sha: 'b'.repeat(40) })) }).reason, 'candidate_obligation_missing');
  assert.equal(verify({ independence: { ...independence, status: 'unproven' } }).reason, 'review_independence_unproven');
  assert.equal(verify({ candidate: { ...candidate, sha: 'b'.repeat(40) } }).reason, 'review_independence_unproven');
  const body = { ...report, obligations: [...report.obligations, { id: 'mystery', kind: 'mystery', shaBinding: 'candidate' }] }; delete body.reportDigest;
  assert.equal(verify({ report: { ...body, reportDigest: sha256(body) } }).reason, 'approved_obligations_mismatch');
});

test('a recomputed report checksum cannot remove approved obligations', () => {
  const body = { ...report, obligations: [] }; delete body.reportDigest;
  assert.equal(verify({ report: { ...body, reportDigest: sha256(body) }, receipts: [] }).reason, 'approved_obligations_mismatch');
  assert.equal(verify({ approvedPlan: undefined }).reason, 'approved_plan_required');
  assert.equal(verify({ approvedPlan: { ...plan, receipts: ['integration', 'owner'] } }).reason, 'approved_obligations_mismatch');
});

test('a candidate keeps every approved inseparable group intact', () => {
  const approvedPlan = { ...plan, inseparableGroups: [{ id: 'shared-migration', members: ['a', 'b'] }] };
  const groupedReport = plannedCandidateObligations(approvedPlan);
  const groupedCandidate = { ...candidate, planDigest: groupedReport.planDigest };
  const groupedReceipts = receipts.map(r => ({ ...r, planDigest: groupedReport.planDigest }));
  assert.equal(verify({ approvedPlan, report: groupedReport, candidate: groupedCandidate, receipts: groupedReceipts }).status, 'accept');
  assert.equal(verify({ approvedPlan, report: groupedReport, candidate: { ...groupedCandidate, members: ['a'] }, receipts: groupedReceipts }).reason, 'coupled_incomplete');
  assert.equal(plannedCandidateObligations({ ...plan, inseparableGroups: [{ members: ['a', 'missing'] }] }).status, 'unprovable');
});

test('an authoritative failed vote or check cannot be hidden by a passing receipt', () => {
  for (const original of receipts) {
    const conflict = { ...original, status: original.kind.endsWith('review') ? 'rework' : 'fail' };
    assert.equal(verify({ receipts: [...receipts, conflict] }).reason, 'candidate_obligation_conflict');
  }
  assert.equal(verify({ receipts: [...receipts, { ...receipts[0], sha: 'b'.repeat(40), status: 'fail' }] }).status, 'accept');
});

test('independent tickets may form a smaller candidate without dropping its review gates', () => {
  const smaller = { ...candidate, members: ['a'] };
  const current = receipts.filter(r => r.ticketId !== 'b').map(r => ({ ...r, members: smaller.members }));
  assert.equal(verify({ candidate: smaller, receipts: current }).status, 'accept');
  assert.equal(verify({ candidate: smaller, receipts: current.filter(r => r.kind !== 'candidate-review') }).reason, 'candidate_obligation_missing');
});
test('grouped candidate cannot substitute for required ticket review', () => {
  assert.equal(verify({ receipts: receipts.filter(r => r.kind !== 'ticket-review') }).reason, 'candidate_obligation_missing');
  assert.equal(plannedCandidateObligations({ ...plan, candidateReview: { independent: false } }).status, 'unprovable');
});
