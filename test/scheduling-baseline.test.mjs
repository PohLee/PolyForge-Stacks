import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { pack } from '../shared/adlc/index.mjs';
import { extractObligations, compareBaseline } from '../shared/adlc/scheduling/baseline.mjs';

const baseline = { pack, graphId: 'implementation', graphVersion: '0.1.11', plan: { tickets: [] } };
test('F27 resolves the installed graph and rejects unavailable pinned versions', () => {
  const obligations = extractObligations(baseline);
  const mappings = obligations.map(({ id }) => ({ baseline: id, target: id, claim: 'equal' }));
  assert.equal(compareBaseline({ baseline, proposal: baseline, mappings }).status, 'accept');
  const result = compareBaseline({ baseline: { ...baseline, graphVersion: '0.1.99' }, proposal: baseline, mappings });
  assert.equal(result.status, 'reject');
  assert.equal(result.findings[0].verdict, 'unprovable');
  assert.match(result.reportDigest, /^sha256:[a-f0-9]{64}$/);
});

test('F27 compares seat and retry strength independently of claims', () => {
  const input = { ...baseline, deliveryLimits: { fixRounds: 3 } };
  const candidate = { ...input, deliveryLimits: { fixRounds: 2 } };
  const mappings = extractObligations(input).map(({ id }) => ({ baseline: id, target: id, claim: id === 'retry-limit:delivery:fixRounds' ? 'stronger' : 'equal' }));
  assert.equal(compareBaseline({ baseline: input, proposal: candidate, mappings }).status, 'accept');
  const weaker = compareBaseline({ baseline: input, proposal: { ...input, deliveryLimits: { fixRounds: 4 } }, mappings });
  assert.equal(weaker.status, 'reject');
  assert.equal(weaker.findings.find(x => x.baseline === 'retry-limit:delivery:fixRounds').verdict, 'weaker');
});

test('F27 rejects added exceptions and changed legacy counters', () => {
  const input = { ...baseline, projectConfig: { counterRules: { full_regression: 'fullRegressions' } } };
  const mappings = extractObligations(input).map(({ id }) => ({ baseline: id, target: id, claim: 'equal' }));
  const result = compareBaseline({ baseline: input, proposal: { ...input, projectConfig: { counterRules: { full_regression: 'other' }, exceptions: { waiver: true } } }, mappings });
  assert.equal(result.status, 'reject');
  assert.ok(result.findings.some(x => x.reason === 'counterRelabel'));
  assert.ok(result.findings.some(x => x.reason === 'new exception'));
});

test('F27 preserves reachable gates, every obligation, unique subjects and independent grouped reviews', () => {
  const input = { pack: { graphs: [{ id: 'g', version: '1', start: 'start', nodes: [{ id: 'start', type: 'task' }, { id: 'gate', type: 'decision', decisionType: 'approval', role: 'owner' }, { id: 'end', type: 'end' }], edges: [{ from: 'start', to: 'gate' }, { from: 'gate', to: 'end' }] }], decisionRules: [{ type: 'approval', mode: 'approve', requiresHuman: true }] }, graphId: 'g', graphVersion: '1', plan: { tickets: [{ id: 'one', review: { scope: 'ticket', beforeCandidateReview: true } }, { id: 'two', review: { scope: 'ticket', beforeCandidateReview: true } }], candidateReview: { independent: true } } };
  const mappings = extractObligations(input).map(({ id }) => ({ baseline: id, target: id, claim: 'equal' }));
  assert.equal(compareBaseline({ baseline: input, proposal: structuredClone(input), mappings }).status, 'accept');
  assert.equal(compareBaseline({ baseline: input, proposal: input, mappings: mappings.slice(1) }).status, 'reject');
  const disconnected = structuredClone(input); disconnected.pack.graphs[0].edges = [{ from: 'start', to: 'end' }];
  assert.equal(compareBaseline({ baseline: input, proposal: disconnected, mappings }).status, 'reject');
  const bypass = structuredClone(input); bypass.pack.graphs[0].edges.push({ from: 'start', to: 'end' });
  assert.equal(compareBaseline({ baseline: input, proposal: bypass, mappings }).status, 'reject');
  const duplicate = structuredClone(input); duplicate.plan.tickets[1].id = 'one';
  assert.equal(compareBaseline({ baseline: input, proposal: duplicate, mappings }).status, 'reject');
  const grouped = structuredClone(input); delete grouped.plan.tickets[1].review;
  assert.equal(compareBaseline({ baseline: input, proposal: grouped, mappings }).status, 'reject');
});


test('F27 grouped candidate scope requires independent blind three-seat exact-SHA internal review', () => {
  const input = { pack, graphId: 'implementation', graphVersion: '0.1.14', plan: { tickets: ['one', 'two'].map(id => ({ id, review: { scope: 'candidate', groupable: true } })) } };
  input.plan.candidates = [{ candidateId: 'c', sha: 'a'.repeat(40), members: ['one', 'two'] }];
  const mappings = extractObligations(input).map(({ id }) => ({ baseline: id, target: id, claim: 'equal' }));
  const review = { reviewers: ['a', 'b', 'c'].map(seat => ({ seat, agentId: seat, independent: true, blind: true })), binding: { kind: 'internal', candidateId: 'c', sha: 'a'.repeat(40) } };
  assert.equal(compareBaseline({ baseline: input, proposal: input, mappings }).status, 'reject');
  for (const invalid of [{ independent: false, seats: 1, blind: false }, { ...review, binding: { ...review.binding, sha: 'wrong' } }, { ...review, binding: { kind: 'pr_head' } }])
    assert.equal(compareBaseline({ baseline: input, proposal: { ...input, plan: { ...input.plan, candidateReview: invalid } }, mappings }).status, 'reject');
  assert.equal(compareBaseline({ baseline: input, proposal: { ...input, plan: { ...input.plan, candidateReview: review } }, mappings }).status, 'accept');
});
