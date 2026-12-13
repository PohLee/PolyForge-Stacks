import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEvent, foldDelivery, verifyEvents } from '../shared/adlc/continuity/index.mjs';
import { initializeDelivery, readDelivery, appendContinuityEvent, takeOwnership } from '../runtime/continuity-store.mjs';
import { runParity } from '../scripts/continuity-parity.mjs';

const binding = { projectId: 'p', deliveryId: 'd', deliveryKey: 'k', runIds: ['r'] };
const actor = { ref: 'a', kind: 'agent' };
const makeEvent = (events, options = {}) => createEvent({ binding, events, eventId: 'e1', type: 'job.intent_written', epoch: 1, at: '2026-01-01T00:00:00Z', actor, body: { operationId: 'op1', kind: 'check' }, ...options });
function setup(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'continuity-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  initializeDelivery(dir, binding, { instanceId: 'a', sessionId: 's1' });
  return dir;
}
test('event chain verifies sequence, binding, hashes and tampering', () => {
  const first = makeEvent([]);
  const second = makeEvent([first], { eventId: 'e2' });
  assert.equal(verifyEvents(binding, [first, second]).seq, 2);
  assert.throws(() => verifyEvents(binding, [{ ...first, body: {} }, second]));
  assert.throws(() => verifyEvents(binding, [second]));
});
test('fold deterministically projects intent and deduplicates cost', () => {
  const first = makeEvent([]);
  const cost = makeEvent([first], { eventId: 'e2', type: 'cost.recorded', body: { costKey: 'c', amount: 3 } });
  const duplicate = makeEvent([first, cost], { eventId: 'e3', type: 'cost.recorded', body: { costKey: 'c', amount: 9 } });
  const state = foldDelivery([first, cost, duplicate], binding);
  assert.equal(state.jobs.op1.state, 'intent_written');
  assert.equal(state.costs.c.amount, 3);
  assert.deepEqual(state, foldDelivery([first, cost, duplicate], binding));
});
test('INV-HND-01 takeover fences stale append and competing takeover', t => {
  const dir = setup(t);
  const expected = { epoch: 1, revision: 1 };
  const acquired = takeOwnership(dir, expected, { instanceId: 'b', sessionId: 's2' }, { eventId: 'acquire', at: '2026-01-01', actor });
  assert.equal(acquired.owner.epoch, 2);
  assert.throws(() => appendContinuityEvent(dir, expected, 'a', makeEvent([])), /stale_writer/);
  assert.throws(() => takeOwnership(dir, expected, { instanceId: 'c', sessionId: 's3' }, { eventId: 'other', at: '2026-01-01', actor }), /stale_writer/);
  assert.equal(readDelivery(dir).events.length, 1);
});
test('conflicting event IDs are quarantined without changing the ledger', t => {
  const dir = setup(t);
  const event = makeEvent([]);
  const result = appendContinuityEvent(dir, { epoch: 1, revision: 1 }, 'a', event);
  const expected = { epoch: 1, revision: result.owner.revision };
  assert.equal(appendContinuityEvent(dir, expected, 'a', event).status, 'duplicate');
  const conflict = makeEvent([], { body: { operationId: 'different' } });
  assert.equal(appendContinuityEvent(dir, expected, 'a', conflict).status, 'event_conflict');
  assert.equal(readdirSync(path.join(dir, 'quarantine')).length, 1);
  assert.deepEqual(readDelivery(dir).events, [event]);
});
test('empty parity fixture set succeeds', () => assert.deepEqual(runParity([]), []));
