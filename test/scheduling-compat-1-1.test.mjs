import test from 'node:test';
import assert from 'node:assert/strict';
import { counters, planDispatch, reduceQuota, poolAdmission, bindingDigest, sha256 } from '../shared/adlc/scheduling/index.mjs';

test('matrix starts charge only the independent matrix counter once', () => {
  assert.deepEqual(counters.classifyEvent({ type: 'matrix_job.started' }), ['matrixRuns']);
  const key = counters.chargeKey({ deliveryKey: 'matrix', category: 'matrixRuns', startId: 'op' });
  const charge = { key, category: 'matrixRuns', startId: 'op' };
  const bucket = counters.charge({ allowance: 3, rulesVersion: 1, charged: {} }, charge);
  assert.equal(Object.keys(bucket.charged).length, 1);
  assert.equal(counters.charge(bucket, charge), bucket);
  assert.equal(bucket.allowance, 3);
  assert.equal(bindingDigest({ seat: 'a' }), sha256({ seat: 'a' }));
  assert.notEqual(bindingDigest({ seat: 'a', mode: 'blind-full' }), bindingDigest({ seat: 'a' }));
});

test('browser jobs share one slot per pool without consuming agent capacity', () => {
  const requests = ['a', 'b', 'c'].map((id, i) => ({ requestId: id, projectId: 'p', kind: 'matrix', pool: i === 2 ? 'q' : 'p', resources: [{ kind: 'browserJob', mode: 'shared' }] }));
  const result = planDispatch({ now: '2026-01-01T00:00:00Z', policy: { maxAgentsPerProject: 1 }, writerLease: true, legacyDispatchers: 'drained', ledger: [{ state: 'running', projectId: 'p', deliveryKey: 'd', pool: 'p' }], eligibility: Object.fromEntries(requests.map(r => [r.requestId, { trusted: true, dependenciesSatisfied: true, baselineReport: { status: 'accept' }, seatResolvable: true }])), requests });
  assert.deepEqual(result.dispatched.map(item => item.requestId), ['a', 'c']);
  assert.equal(result.waits[0].cause, 'resource_unavailable');
});

test('late usage is idempotent and affects only its window budget', () => {
  const event = { eventId: '1', type: 'pool.usage_recorded', poolId: 'p', entryRef: 'e', usageKey: 'u', units: 2, window: { start: '2026-01-01T00:00:00Z', end: '2026-01-01T01:00:00Z' } };
  const pool = reduceQuota({ poolId: 'p', maxAgents: 3, localBudget: { windowMinutes: 60, maxStarts: 2, finishReserveStarts: 0 } }, event).state;
  const replay = reduceQuota(pool, { ...event, eventId: '2' }).state;
  assert.equal(replay.usage.length, 1);
  assert.throws(() => reduceQuota(replay, { ...event, eventId: '3', units: 3 }), /usage_conflict/);
  assert.equal(poolAdmission(replay, {}, { now: '2026-01-01T00:30:00Z' }).cause, 'local_budget');
  assert.equal(poolAdmission(replay, {}, { now: '2026-01-01T01:00:00Z' }).allowed, true);
});
