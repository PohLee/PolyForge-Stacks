import test from 'node:test';
import assert from 'node:assert/strict';
import { projectSchedulingForTransfer, schedulingStateDigest } from '../shared/adlc/scheduling/index.mjs';

test('transfer projection is stable across host paths, IDs and ordering', () => {
  const state = { policy: { revision: 2 }, delivery: { deliveryKey: 'd', counters: { matrixRuns: { allowance: 3, charged: 1 } }, candidates: [{ entryId: 'local-a', path: '/one', sha: 'a' }], clocks: { pausedMs: 5 } }, ledger: [] };
  const other = structuredClone(state); other.delivery.candidates[0].entryId = 'local-b'; other.delivery.candidates[0].path = 'C:/two';
  const before = structuredClone(state);
  assert.equal(schedulingStateDigest(projectSchedulingForTransfer(state)), schedulingStateDigest(projectSchedulingForTransfer(other)));
  assert.deepEqual(state, before);
  other.delivery.counters.matrixRuns.charged = 2;
  assert.notEqual(schedulingStateDigest(projectSchedulingForTransfer(state)), schedulingStateDigest(projectSchedulingForTransfer(other)));
  state.ledger.push({ entryId: 'e', deliveryKey: 'd', state: 'unknown' });
  assert.throws(() => projectSchedulingForTransfer(state), /scheduler_unsettled/);
});
