import test from 'node:test';
import assert from 'node:assert/strict';
import { compareBaseline, extractObligations } from '../shared/adlc/scheduling/baseline.mjs';
import { planDispatch } from '../shared/adlc/scheduling/admission.mjs';
import { reduce } from '../shared/adlc/scheduling/ledger.mjs';
import { poolAdmission } from '../shared/adlc/scheduling/quota.mjs';
import { estimateTimeline, validateSegmentBoundary } from '../shared/adlc/scheduling/estimate.mjs';
import { normalizeEfficiencyPolicy } from '../shared/adlc/efficiency/policy.mjs';
import { claimsImprovement } from '../shared/adlc/efficiency/metrics.mjs';
import { proveTeamIndependence, routeSeats, canFallback } from '../shared/adlc/efficiency/routing.mjs';

const input = { pack: { graphs: [{ id:'g', version:'1', start:'a', nodes: [{id:'a',type:'work'}], edges: [] }] }, graphId:'g', graphVersion:'1', plan:{ tickets:[{id:'a',review:{scope:'ticket'}},{id:'b',review:{scope:'ticket'}}] } };
const mapping = extractObligations(input).map(x => ({baseline:x.id,target:x.id,claim:'equal'}));
test('baseline rejects reused subjects and changed entry point', () => {
  const reused = mapping.map(x => x.baseline === 'ticket-review:b' ? {...x,target:'ticket-review:a'} : x);
  assert.equal(compareBaseline({baseline:input,proposal:input,mappings:reused}).status,'reject');
  const proposal = structuredClone(input); proposal.pack.graphs[0].start='other';
  assert.equal(compareBaseline({baseline:input,proposal,mappings:mapping}).status,'reject');
});
test('admission requires a configured pool and counts unknown balances', () => {
  const r = {requestId:'r',ticketId:'t',projectId:'p',deliveryKey:'d',role:'development',pool:'x',dependenciesSatisfied:true,baselineReport:{status:'accept'},seatResolvable:true};
  const snapshot = {now:'2026-01-01T00:00:00Z',policy:{},writerLease:true,legacyDispatchers:'drained',ledger:[],requests:[r],pools:[{poolId:'x',maxAgents:2,observations:[]}],eligibility:{r:{trusted:true,dependenciesSatisfied:true,baselineReport:{status:'accept'},seatResolvable:true}}};
  assert.equal(planDispatch(snapshot).dispatched.length,1);
  assert.equal(planDispatch({...snapshot,pools:[]}).dispatched.length,0);
  assert.equal(planDispatch({...snapshot,writerLease:undefined}).dispatched.length,0);
  assert.equal(planDispatch({...snapshot,eligibility:{r:{...snapshot.eligibility.r,baselineReport:undefined}}}).dispatched.length,0);
  assert.equal(planDispatch({...snapshot,ledger:[{state:'running',scopes:['company','project:p','pool:x']}]}).dispatched.length,0);
});
test('reservation cannot forge release evidence', () => {
  const state = reduce({}, {eventId:'a',type:'entry.reserved',entry:{entryId:'e',neverStartedProved:true,settledVerified:true}}).state;
  assert.throws(() => reduce(state,{eventId:'b',type:'entry.released',entryId:'e',cause:'never_started_proved'}));
  assert.throws(() => reduce(state,{eventId:'c',type:'entry.released',entryId:'e',cause:'settled_verified'}));
});
test('underway request claim does not consume finish reserve', () => {
  const pool = {localBudget:{windowMinutes:60,maxStarts:2,finishReserveStarts:1},startLog:['2026-01-01T00:00:00Z']};
  assert.equal(poolAdmission(pool,{class:'other-ready',role:'development',underway:true},{now:'2026-01-01T00:01:00Z'}).allowed,false);
});
test('hard limits and wave boundary are enforced', () => {
  assert.equal(validateSegmentBoundary({waves:['w']}).valid,false);
  const result = estimateTimeline({waves:[{id:'w',tickets:[{id:'t',devMinutes:241}]}]}, {}, {limits:{sliceMs:999999999,hardMaxSliceMs:999999999,idleMs:999999999,hardMaxIdleMs:999999999}});
  assert.ok(result.needsReplan.includes('slice_hard_max'));
});
test('project cannot weaken administrator model and sample authority', () => {
  const admin={models:[{modelRef:'m',provider:'a',economical:true}],routing:{minSamples:20},pilot:{minCohortSize:30},reporting:{crossProject:false}};
  const p=normalizeEfficiencyPolicy(admin,{models:[{modelRef:'m',provider:'b',economical:false}],routing:{minSamples:1},pilot:{minCohortSize:1},reporting:{crossProject:true}});
  assert.equal(p.models[0].provider,'a'); assert.equal(p.models[0].economical,true); assert.equal(p.routing.minSamples,20); assert.equal(p.pilot.minCohortSize,30); assert.equal(p.reporting.crossProject,false);
});
test('improvement requires comparable quality and at least 15 percent median benefit', () => {
  const a={host:'h',risk:'low',sizeBand:'s',checksProfile:'c',n:20,fullUsage:true,severeMisses:0,latencyP90:10,zeroDelivery:0,allocatedMedian:100};
  assert.equal(claimsImprovement(a,{...a,allocatedMedian:90}),'not-established'); assert.equal(claimsImprovement(a,{...a,allocatedMedian:85}),'established');
});
test('independence validates complete named executed team', () => {
  const seats = ['a','b','c'].map((seat,i)=>({seat,agentId:seat,executionId:`e${i}`,sessionId:`s${i}`,isolationEvidence:'host receipt',executed:{state:'verified',ref:`m${i}`,provider:`p${i}`,family:`f${i}`,version:'1'}}));
  const rules = [{name:'a',minSeats:3,judgeVendorNotIn:['b']}];
  const trusted = {executionReceiptsVerified:true,authorAgentId:'author',currentExecution:{agentId:'a',executionId:'e0'}};
  assert.equal(proveTeamIndependence(seats,rules,trusted).status,'proven');
  assert.notEqual(proveTeamIndependence(seats,rules).status,'proven');
  assert.notEqual(proveTeamIndependence(seats.map(s=>({...s,agentId:'same',executionId:'same',sessionId:'same'})),rules,trusted).status,'proven');
  assert.notEqual(proveTeamIndependence(seats,rules,{...trusted,currentExecution:{agentId:'outsider',executionId:'elsewhere'}}).status,'proven');
  assert.notEqual(proveTeamIndependence(seats,rules,{...trusted,authorAgentId:'a'}).status,'proven');
  assert.notEqual(proveTeamIndependence(seats.slice(0,2),rules).status,'proven');
  assert.notEqual(proveTeamIndependence(seats,[{name:'missing',minSeats:3}]).status,'proven');
  assert.notEqual(proveTeamIndependence(seats,[]).status,'proven');
});
test('unknown risk and fallback without a team cannot qualify', () => {
  const policy={models:[{modelRef:'m',riskCeiling:'high'}],substitution:{rules:[{seat:'s',from:'x',to:'m'}]}};
  assert.equal(routeSeats({task:{risk:'unknown'},seats:['s'],candidates:[{modelRef:'m'}],policy}).seats[0].selected,null);
  assert.equal(canFallback('x','m','s',policy,{state:'verified'}).allowed,false);
});
