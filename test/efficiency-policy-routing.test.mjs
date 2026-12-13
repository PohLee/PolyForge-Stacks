import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeEfficiencyPolicy, withdrawAutomation, rollbackPolicy } from '../shared/adlc/efficiency/policy.mjs';
import { resolveExecutedIdentity, proveSeatIndependence, diversityEligible, routeSeats } from '../shared/adlc/efficiency/routing.mjs';
import { adviseQuota } from '../shared/adlc/efficiency/advice.mjs';
const fixture = id => JSON.parse(readFileSync(new URL(`../shared/adlc/efficiency/fixtures/${id}.json`, import.meta.url), 'utf8').replace(/^\uFEFF/, ''));
const models = [{ modelRef: 'p/a@1', provider: 'p', family: 'a', version: '1', aliases: ['one', 'two', 'three'] }, { modelRef: 'p/b@1', provider: 'p', family: 'b', version: '1' }, { modelRef: 'q/c@1', provider: 'q', family: 'c', version: '1' }];
const inventory = { models, adapters: { host: { reportsModel: true } } };
const identity = model => resolveExecutedIdentity({ source: 'heartbeat', harness: 'host', model }, inventory);
test('E01 attributes executed identity and does not count an unknown verdict', () => {
  const f = fixture('E01');
  const seats = [{ seat: 'a', executed: identity(f.executed) }, { seat: 'b', executed: identity('q/c@1') }, { seat: 'c', executed: identity(f.unknown) }];
  const result = proveSeatIndependence(seats);
  assert.equal(result.seats[0].attributedTo, f.executed);
  assert.equal(result.status, 'unproven'); assert.equal(result.canPromote, false);
  seats[1].executed = identity(f.executed);
  assert.equal(proveSeatIndependence(seats).status, 'violated');
});
test('E02 aliases collapse and an absent pin does not select another model', () => {
  const f = fixture('E02');
  assert.equal(diversityEligible(f.aliases.map(identity)), false);
  const route = routeSeats({ seats: ['review'], candidates: [{ modelRef: models[0].modelRef, agentId: 'a' }], policy: { models, pins: { review: f.pin }, mode: 'automatic', automation: { allowedSeats: ['review'] } } });
  assert.equal(route.seats[0].selected, null); assert.equal(route.seats[0].noEligible.reason, 'pin_conflict');
});
test('E06 proposal never changes cap, including probe and ramp', () => {
  const f = fixture('E06'); const backlog = Array.from({ length: f.waiting }, (_, i) => ({ id: String(i) }));
  for (const [status, expected] of [['probing', 1], ['ramping', 2]]) {
    const result = adviseQuota({ decision: { bindingLimit: f.cap }, pool: { status, rampLimit: 2 }, backlog, recommendation: { proposed: f.recommendation } }, { revision: f.revision });
    assert.equal(result.parallel.effective, expected); assert.equal(result.recommendation.applies, false); assert.equal(result.policyRevision, f.revision);
  }
});
test('E08 withdrawal appends and preserves prior revisions; rollback clamps', () => {
  const f = fixture('E08'); const history = [{ revision: 1, mode: 'advisory', authorityRef: 'owner', pins: f.approvedPins, models, automation: { allowedSeats: ['review'], ceilings: { max: 2 } }, digest: f.reportDigest }, { revision: 2, mode: 'automatic', pins: {}, models, automation: { allowedSeats: ['review'], ceilings: { max: 2 } } }];
  const original = structuredClone(history); const result = withdrawAutomation(history, { actor: 'owner' });
  assert.deepEqual(history, original); assert.equal(result.revision.mode, 'fixed'); assert.deepEqual(result.revision.pins, f.approvedPins); assert.equal(result.preserved[0], f.reportDigest);
  const rolled = rollbackPolicy(history, 1, { modeCeiling: 'fixed', models: [models[0]], automation: { allowedSeats: [], ceilings: { max: 1 } } });
  assert.equal(rolled.revision.mode, 'fixed'); assert.equal(rolled.revision.automation.ceilings.max, 1);
  assert.equal(normalizeEfficiencyPolicy({ modeCeiling: 'advisory', models, automation: { allowedSeats: [] } }, { mode: 'automatic', automation: { allowedSeats: ['review'] } }).mode, 'advisory');
});
test('E10 cooling only delays the pinned seat and fallback needs authority', () => {
  const f = fixture('E10'); const candidate = { modelRef: f.pin, agentId: 'a', identity: identity(f.pin), pool: 'pool' };
  const input = { task: { risk: 'low' }, seats: [{ seat: 'review', fallback: [f.fallback] }], candidates: [candidate], policy: { mode: 'advisory', models: [...models.map(m => ({ ...m, riskCeiling: 'high' })), { modelRef: f.fallback, riskCeiling: 'high' }], pins: { review: f.pin } } };
  const open = routeSeats(input); const cooling = routeSeats({ ...input, pools: { pool: { status: f.pool, retryAt: f.retryAt } } });
  assert.equal(cooling.seats[0].diversityEligible, open.seats[0].diversityEligible); assert.equal(cooling.seats[0].startup.cause, 'cooldown'); assert.deepEqual(cooling.seats[0].fallback.blockedBy, ['fallback_not_authorized']);
});


test('project model metadata cannot forge administrator family or version independence', () => {
  const admin = { models: [{ modelRef: 'a', provider: 'p', family: 'same', version: '1' }, { modelRef: 'b', provider: 'p', family: 'same', version: '1' }] };
  const project = { models: [{ modelRef: 'a', provider: 'q', family: 'other', version: '2' }, { modelRef: 'b', family: 'third', version: '3' }] };
  const normalized = normalizeEfficiencyPolicy(admin, project);
  assert.deepEqual(normalized.models.map(({ modelRef, provider, family, version }) => ({ modelRef, provider, family, version })), admin.models);
  const inv = { models: normalized.models, adapters: { host: { reportsModel: true } } };
  const observed = model => resolveExecutedIdentity({ source: 'heartbeat', harness: 'host', model }, inv);
  assert.equal(proveSeatIndependence(['a', 'b'].map(seat => ({ seat, executed: observed(seat) })), [{ name: 'a', minSeats: 2 }]).status, 'violated');
  assert.equal(diversityEligible([identity('p/a@1'), identity('p/b@1')]), true);
});
