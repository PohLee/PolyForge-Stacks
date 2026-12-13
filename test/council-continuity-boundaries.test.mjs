import test from 'node:test';
import assert from 'node:assert/strict';
import { createEvent, foldDelivery, transitionJob, recordLateResult, analyzeImpact, canPromoteReview, credentialScan, buildExport, appendDecision, chargeMatrixStart } from '../shared/adlc/continuity/index.mjs';
import { reduce } from '../shared/adlc/scheduling/quota.mjs';

test('verified ledger folds job progress and rejects unproved or terminal transitions', () => {
  const binding={deliveryId:'d'}, events=[];
  const add=(type,body)=>events.push(createEvent({binding,events,eventId:`e${events.length}`,type,epoch:1,at:'2026-01-01T00:00:00Z',actor:{id:'a'},body}));
  add('job.intent_written',{operationId:'op',kind:'check',subject:{id:'s'},resources:{}});
  for(const state of ['reserved','sent','accepted','running','finished']) add(`job.${state}`,{operationId:'op'});
  assert.equal(foldDelivery(events,binding).jobs.op.state,'finished');
  assert.throws(()=>transitionJob({operationId:'op',state:'running'},'never_started_proved'),/transition/);
  assert.throws(()=>transitionJob({operationId:'op',state:'running'},'never_started_proved',{operationId:'op',neverStarted:true,receiptRef:'claimed'}),/transition/);
  assert.throws(()=>transitionJob({state:'receipted'},'cancelled'),/transition/);
  assert.equal(transitionJob({state:'running'},'blocked').state,'blocked');
});
test('trusted late usage can enter quota reducer and conflicting replay quarantines',()=>{
  const state={jobs:{op:{}},costs:{}};
  const result={operationId:'op',originalAttemptId:'a',usageEventId:'u',resultDigest:'d',hostReceipt:{usage:{amount:2,unit:'token',poolId:'p',entryRef:'r',units:2,window:{start:'2026-01-01T00:00:00Z',end:'2026-01-02T00:00:00Z'}}}};
  const events=recordLateResult(state,result), usage=events.find(e=>e.type==='pool.usage_recorded');
  assert.equal(reduce({poolId:'p'},{...usage.body,type:usage.type,eventId:'e'}).state.usage[0].units,2);
  const cost=events.find(e=>e.type==='cost.recorded').body; state.costs[cost.costKey]=cost;
  result.hostReceipt.usage.amount=3;
  assert.equal(recordLateResult(state,result)[0].type,'job.conflict_quarantined');
});
test('unknown impacts, deferred blockers and blind export fail closed',()=>{
  assert.equal(analyzeImpact({change:{complete:true,files:[{path:'x',blob:'a'}]},map:{x:'typo'},evidence:[{kind:'review'}]})[0].decision,'re-review-full-blind');
  assert.equal(canPromoteReview({seats:[],verdicts:[],findings:[{status:'deferred',closureCheckedBy:'lead'}],leadId:'lead'}),false);
  assert.throws(()=>buildExport([],{deliveryId:'d',scope:{kind:'filtered',audience:'blind',filterDigest:'x'}}),/access_required/);
  assert.equal(credentialScan({tokenBudget:100}),true);
  assert.equal(chargeMatrixStart({}, {matrixId:'m',operationId:'o',buildDigest:'b'}).status,'waiting');
});
