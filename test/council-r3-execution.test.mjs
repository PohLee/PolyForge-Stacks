import test from 'node:test';
import assert from 'node:assert/strict';
import { canFallback, routeSeats, proveTeamIndependence } from '../shared/adlc/efficiency/routing.mjs';
import { normalizeEfficiencyPolicy } from '../shared/adlc/efficiency/policy.mjs';
import { extractObligations, compareBaseline } from '../shared/adlc/scheduling/baseline.mjs';
import { pack } from '../shared/adlc/index.mjs';

const identity = n => ({ state:'verified', ref:n, provider:n, family:n, version:'1' });
test('fallback is prospective and requires an authorized complete diverse named team', () => {
  const model = n => ({modelRef:n,provider:n,riskCeiling:'high',dataScope:['local']});
  const policy = { models:['a','b','c'].map(model), pins:{one:'a',two:'b'}, declarations:[{name:'one'},{name:'two'}], substitution:{rules:[{seat:'one',allow:[{from:'a',to:'c',on:['infrastructure']}]}]} };
  const group = [{seat:'two', identity:identity('b')}];
  assert.equal(canFallback('a','c','one',policy,identity('c'),group).allowed,true);
  assert.equal(canFallback('a','c','one',policy,identity('b'),group).allowed,false);
  assert.equal(canFallback('a','c','one',policy,identity('c')).allowed,false);
  assert.equal(canFallback('a','c','one',policy,{state:'unknown'},group).allowed,false);
  assert.equal(canFallback('b','c','one',policy,identity('c'),group).allowed,false);
  const rows = routeSeats({ task:{risk:'low',dataScope:'local'}, seats:[{seat:'one',fallback:['c']},{seat:'two'}], policy, candidates:['a','b','c'].map(n=>({modelRef:n,agentId:n,identity:identity(n)})) }).seats;
  assert.deepEqual(rows[0].fallback.available,['c']);
  assert.equal(proveTeamIndependence([{seat:'one',executed:identity('c')}, {seat:'two',executed:identity('b')}],policy.declarations).canPromote,false);
});
test('project policy cannot turn on pilot, export, or automation authority', () => {
  const admin = {mode:'fixed', pilot:{enabled:false,minCohortSize:20,owner:'admin'},reporting:{export:false,crossProject:false,owner:'admin'},automation:{enabled:false,allowedSeats:['a'],owner:'admin'}};
  const p = normalizeEfficiencyPolicy(admin,{pilot:{enabled:true,minCohortSize:1},reporting:{export:true,crossProject:true},automation:{enabled:true,allowedSeats:['a']}});
  assert.equal(p.pilot.enabled,false); assert.equal(p.pilot.owner,'admin'); assert.equal(p.reporting.export,false); assert.equal(p.reporting.crossProject,false); assert.equal(p.automation.enabled,false);
});
test('actual candidate grouping requires matching binding and three distinct blind reviewers', () => {
  const plan={tickets:[{id:'a',review:{scope:'ticket'}},{id:'b',review:{scope:'ticket'}}],candidates:[{candidateId:'c',sha:'a'.repeat(40),members:['a','b']}],candidateReview:{binding:{kind:'internal',candidateId:'c',sha:'a'.repeat(40)},reviewers:['x','y','z'].map(x=>({seat:x,agentId:x,blind:true,independent:true}))}};
  const input={pack,graphId:'implementation',graphVersion:'0.1.14',plan};
  const check = obj => compareBaseline({baseline:obj,proposal:obj,mappings:extractObligations(obj).map(({id})=>({baseline:id,target:id,claim:'equal'}))});
  assert.equal(check(input).status,'accept');
  for (const mutate of [p=>p.candidateReview.binding.sha='other',p=>p.candidateReview.reviewers[1].agentId='x',p=>delete p.candidateReview,p=>p.tickets[0].review.scope='candidate-group']) {
    const copy=structuredClone(input); mutate(copy.plan); assert.equal(check(copy).status,'reject');
  }
  const ordinary=structuredClone(input); delete ordinary.plan.candidates; delete ordinary.plan.candidateReview; assert.equal(check(ordinary).status,'accept');
});

test('planned waves declare future exact-SHA review without inventing candidate executions', () => {
  const plan = { tickets: ['a','b'].map(id => ({id,review:{scope:'ticket'}})), waves:[{id:'w',members:['a','b']}], candidateReview:{independent:true,blind:true,seats:3,exactSha:true,binding:{kind:'internal'}} };
  const input={pack,graphId:'implementation',graphVersion:'0.1.14',plan};
  const check = obj => compareBaseline({baseline:obj,proposal:obj,mappings:extractObligations(obj).map(({id})=>({baseline:id,target:id,claim:'equal'}))});
  assert.equal(check(input).status,'accept');
  for (const mutate of [p=>p.candidateReview.seats=2,p=>p.candidateReview.blind=false,p=>p.candidateReview.exactSha=false,p=>p.tickets[0].review.scope='candidate-group']) {
    const copy=structuredClone(input); mutate(copy.plan); assert.equal(check(copy).status,'reject');
  }
  const sealed=structuredClone(input); sealed.plan.candidates=[{candidateId:'c',sha:'a'.repeat(40),members:['a','b']}];
  assert.equal(check(sealed).status,'reject');
  sealed.plan.candidateReview={binding:{kind:'internal',candidateId:'c',sha:'b'.repeat(40)},reviewers:['x','y','z'].map(x=>({seat:x,agentId:x,blind:true,independent:true}))};
  assert.equal(check(sealed).status,'reject');
});

test('identity mappings cannot make an unknown review scope acceptable', () => {
  const plan={tickets:['a','b'].map(id=>({id,review:{scope:'candidate-group'}}))};
  const input={pack,graphId:'implementation',graphVersion:'0.1.14',plan};
  const mappings=extractObligations(input).map(({id})=>({baseline:id,target:id,claim:'equal'}));
  const result=compareBaseline({baseline:input,proposal:input,mappings});
  assert.equal(result.status,'reject');
  assert.ok(result.findings.some(f=>f.reason==='candidate_grouping_unprovable'));
});
