import test from 'node:test';
import assert from 'node:assert/strict';
import { rational, add, divide, mean, median, p90, roundHalfEven, bucketOf, comparable, assertScope, REASON_CODES, explain, INVARIANTS } from '../shared/adlc/efficiency/index.mjs';

test('exact arithmetic and nearest-rank statistics', () => {
  assert.deepEqual(add(rational(100, 3), rational(200, 3)), rational(100));
  assert.deepEqual(divide(100, 3), { num: 100n, den: 3n });
  assert.deepEqual(median([1, 2, 3, 4]), rational(5, 2));
  assert.deepEqual(mean([]), { state: 'no-sample' });
  for (const n of [1, 9, 10, 11, 20]) assert.deepEqual(p90(Array.from({ length: n }, (_, i) => i + 1)), rational(Math.ceil(n * 0.9)));
  assert.equal(roundHalfEven(rational(125, 100), 1), '1.2');
  assert.equal(roundHalfEven(rational(135, 100), 1), '1.4');
  assert.throws(() => rational(1, 0));
});
test('window boundaries are UTC and sources do not mix', () => {
  const before = bucketOf('1969-12-31T23:59:59Z'), at = bucketOf('1970-01-01T00:00:00Z');
  assert.equal(before.index, -1); assert.equal(at.index, 0);
  assert.equal(before.end, at.start); assert.equal(comparable(before, at), false);
  assert.equal(comparable(at, { ...at, source: 'provider-window' }), false);
  assert.equal(bucketOf('2026-03-08T02:30:00-05:00').start, '2026-03-08T05:00:00.000Z');
});
test('scope fails closed and catalogs are closed', () => {
  const scope = { companyId: 'c', projectId: 'p' };
  assert.doesNotThrow(() => assertScope(scope, [{ scope }]));
  assert.throws(() => assertScope(scope, [{ scope: { ...scope, projectId: 'other' } }]), /scope_violation/);
  assert.throws(() => assertScope(scope, [{}]), /scope_violation/);
  for (const codes of Object.values(REASON_CODES)) for (const code of codes) assert.ok(explain(code));
  assert.throws(() => explain('unknown')); assert.equal(INVARIANTS.length, 27);
});
