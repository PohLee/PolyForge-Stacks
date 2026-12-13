import test from 'node:test';
import assert from 'node:assert/strict';
import * as kernel from '../shared/adlc/scheduling/index.mjs';
test('kernel exports deterministic API and catalogs', () => {
  assert.equal(kernel.KERNEL_VERSION, '1.1.0'); assert.equal(kernel.DECISION_SCHEMA, 'polyforge.scheduling-decision/1');
  assert.equal(kernel.canonical({ z: 1, a: [true] }), '{"a":[true],"z":1}');
  assert.equal(kernel.sha256('abc'), 'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.ok(kernel.REASONS.includes('reconcile_required')); assert.ok(kernel.NEXT_ACTIONS.includes('confirm-start'));
  assert.equal(typeof kernel.clocks.overlapMs, 'function'); assert.equal(typeof kernel.counters.charge, 'function');
});
test('comparison aliases local identifiers and sorts sets', () => {
  assert.deepEqual(kernel.normalizeForCompare([{ at: '2026-01-01', decision: { ready: [{ id: 'b' }, { id: 'a' }], entryId: 'local', prose: 'ignored' } }]), [{ at: 'e#1', decision: { entryId: 'entry#1', ready: [{ id: 'a' }, { id: 'b' }] } }]);
});
