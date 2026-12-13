import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregateDeliveryRelease } from '../scripts/scheduling-release-record.mjs';
import { runParity as continuity, referenceRunner as continuityReference } from '../scripts/continuity-parity.mjs';
import { runParity as efficiency, referenceRunner as efficiencyReference } from '../scripts/efficiency-parity.mjs';

test('whole-delivery release cannot infer success from absent continuity or efficiency evidence', () => {
  const report = aggregateDeliveryRelease([]);
  assert.equal(report.status, 'blocked');
  assert.equal(report.mismatches.length, 130);
  assert.ok(report.mismatches.some(row => row.scenario === 'R26'));
  assert.ok(report.mismatches.some(row => row.scenario === 'E12'));
});
test('parity requires an independently supplied host rather than a reference compared to itself', () => {
  for (const [run, reference] of [[continuity, continuityReference], [efficiency, efficiencyReference]]) {
    assert.throws(() => run([{ id: 'one' }]), /Independent host/);
    assert.throws(() => run([{ id: 'one' }], reference), /Independent host/);
  }
});
