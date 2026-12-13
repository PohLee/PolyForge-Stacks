import test from 'node:test';
import assert from 'node:assert/strict';
import { reduce, poolAdmission } from '../shared/adlc/scheduling/quota.mjs';
const now = '2026-01-01T00:00:00.000Z';
test('F04 freezes a pool and requires one probe', () => {
  let p = reduce({maxAgents: 3}, {eventId:'1',type:'pool.rate_limited',at:now,jitter:0}).state;
  assert.equal(poolAdmission(p, {}, {now}).cause, 'cooldown');
  assert.equal(poolAdmission(p, {}, {now:'2026-01-01T00:01:00.000Z'}).allowed, true);
  p = reduce(p, {eventId:'2',type:'pool.start',at:'2026-01-01T00:01:00.000Z'}).state;
  assert.equal(poolAdmission(p, {}, {now:'2026-01-01T00:01:00.000Z'}).allowed, false);
  p = reduce(p, {eventId:'3',type:'pool.probe_succeeded'}).state;
  assert.equal(p.rampLimit, 2);
  p = reduce(p, {eventId:'4',type:'pool.exhausted',resetAt:null}).state;
  assert.equal(poolAdmission(p, {}, {now}).cause, 'reset-unknown');
});
test('F05 unknown balance permits one and known reserve protects finishing', () => {
  const p = {maxAgents:3}; assert.equal(poolAdmission(p, {}, {now,occupied:1}).allowed,false);
  p.observations=[{source:'provider',unit:'tokens',value:20,total:100,observedAt:now,ttlMs:10000}];
  const policy={finishReservePercent:20,costEstimate:{'other-ready':1,signoff:1}};
  assert.equal(poolAdmission(p,{role:'development',class:'other-ready'},{now,policy}).allowed,false);
  assert.equal(poolAdmission(p,{requestId:'r',role:'review',class:'signoff'},{now,policy,verifiedEligibility:{trusted:true,requestId:'r',role:'review',class:'signoff'}}).allowed,true);
});
test('F13 local budget retains starts and suspends on gaps', () => {
  const p={maxAgents:3,localBudget:{windowMinutes:300,maxStarts:8,finishReserveStarts:2},startLog:Array.from({length:6},()=>now)};
  assert.equal(poolAdmission(p,{role:'development'},{now}).cause,'local_budget');
  assert.equal(poolAdmission(p,{requestId:'r',role:'review'},{now,verifiedEligibility:{trusted:true,requestId:'r',role:'review'}}).allowed,true);
  p.historyGap={from:now}; assert.equal(poolAdmission(p,{requestId:'r',role:'review'},{now,verifiedEligibility:{trusted:true,requestId:'r',role:'review'}}).cause,'history_gap');
});

test('invalid estimates never create spendable balance', () => {
  const p = { observations: [{ source: 'provider', unit: 'tokens', value: 70, total: 100, observedAt: now, ttlMs: 10000 }] };
  for (const cost of [-1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, null, '1']) assert.throws(() => poolAdmission(p, {}, { now, policy: { costEstimate: { 'other-ready': cost } } }), /Invalid cost/);
  assert.throws(() => poolAdmission({ ...p, settledCosts: { 'other-ready': [1, -1] } }, {}, { now }), /Invalid cost/);
});
