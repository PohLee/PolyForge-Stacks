import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { pack } from '../shared/adlc/index.mjs';
import { extractObligations, compareBaseline } from '../shared/adlc/scheduling/baseline.mjs';

const baseline = { pack, graphId: 'implementation', graphVersion: '0.1.11', plan: { tickets: [] } };
test('F27 resolves the installed graph and rejects unavailable pinned versions', () => {
  const obligations = extractObligations(baseline);
  const mappings = obligations.map(({ id }) => ({ baseline: id, target: id, claim: 'equal' }));
  assert.equal(compareBaseline({ baseline, proposal: baseline, mappings }).status, 'accept');
  const result = compareBaseline({ baseline: { ...baseline, graphVersion: '0.1.14' }, proposal: baseline, mappings });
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
