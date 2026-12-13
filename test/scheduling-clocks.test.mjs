import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeIntervals, overlapMs, allPathsInControlledWait, absenceElapsed, recordProgress } from '../shared/adlc/scheduling/clocks.mjs';

test('overlapping and open waits are counted once, including after a restart', () => {
  const waits = [{ from: 10, to: 30 }, { from: 20, to: 40 }, { from: 50 }];
  assert.deepEqual(mergeIntervals(waits, 70), [{ from: 10, to: 40 }, { from: 50, to: 70 }]);
  assert.equal(overlapMs(waits, 25, 60), 25);
  assert.equal(absenceElapsed(0, 70, waits), 20);
});

test('only wholly controlled idle paths pause the clock', () => {
  assert.equal(allPathsInControlledWait([{ controlled: true, reason: 'quota' }], []), true);
  assert.equal(allPathsInControlledWait([{ controlled: true, reason: 'quota' }], [{ state: 'unknown' }]), false);
  assert.equal(allPathsInControlledWait([{ controlled: true, reason: 'dependency:build', upstreamState: 'running' }], []), false);
  assert.equal(allPathsInControlledWait([], []), false);
});

test('progress is limited to defined receipts and deduplicated across levels', () => {
  const receipt = { kind: 'verified-repair', scopeKey: 'ticket-1', round: 1, at: 95 };
  const records = recordProgress([], receipt);
  assert.equal(recordProgress(records, { ...receipt, at: 100 }), records);
  assert.throws(() => recordProgress(records, { kind: 'heartbeat' }), /Invalid/);
});
