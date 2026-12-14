import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEvent, eventDigest, foldDelivery, verifyEvents } from '../shared/adlc/continuity/index.mjs';
import { initializeDelivery, readDelivery, appendContinuityEvent, takeOwnership, continuityViews } from '../runtime/continuity-store.mjs';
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
  const duplicate = makeEvent([first, cost], { eventId: 'e3', type: 'cost.recorded', body: { costKey: 'c', amount: 3 } });
  const state = foldDelivery([first, cost, duplicate], binding);
  assert.equal(state.jobs.op1.state, 'intent_written');
  assert.equal(state.costs.c.amount, 3);
  assert.deepEqual(state, foldDelivery([first, cost, duplicate], binding));
});
test('INV-HND-01 takeover fences stale append and competing takeover', t => {
  const dir = setup(t);
  const expected = { epoch: 1, revision: 1 };
  const acquired = takeOwnership(dir, expected, { instanceId: 'b', sessionId: 's2' }, { eventId: 'acquire', at: '2026-01-01', actor, authorizeTakeover:()=>true });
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
test('generic portable append cannot forge handoff or owner control events', t => {
  const dir = setup(t);
  for (const type of ['handoff.frozen', 'handoff.voided', 'handoff.accepted', 'owner.freeze', 'owner.thaw', 'owner.acquire']) {
    const event = makeEvent([], { type, body: { handoffId: 'h' } });
    assert.throws(() => appendContinuityEvent(dir, { epoch: 1, revision: 1 }, 'a', event), /epoch or type/);
  }
  assert.equal(readDelivery(dir).events.length, 0);
});
test('empty parity fixture set succeeds', () => assert.deepEqual(runParity([]), []));

test('portable export uses current access checks and fails closed without them', async t => {
  const dir=setup(t), row={schemaVersion:1,seq:1,eventId:'decision',decisionId:'D',atUtc:'2026-01-01T00:00:00Z',projectId:'p',deliveryId:'d',actorRef:'a',role:'agent',action:'scope',status:'proposed'};
  const event=makeEvent([], {type:'decision.recorded',body:{row}});
  appendContinuityEvent(dir,{epoch:1,revision:1},'a',event);
  const scope={kind:'filtered',audience:'reviewer',filterDigest:'access-v1'};
  await assert.rejects(continuityViews(dir,{scope}),/access_required/);
  const denied=await continuityViews(dir,{scope,canView:()=>false}); assert.equal(denied.decisions.sidecar.rowCount,0);
  const allowed=await continuityViews(dir,{scope,canView:(audience)=>audience==='reviewer'}); assert.equal(allowed.decisions.sidecar.rowCount,1);
});
test('conflicting durable cost and unknown job references are rejected',()=>{
  const first=makeEvent([],{type:'cost.recorded',body:{costKey:'c',amount:1}});
  const second=makeEvent([first],{eventId:'second',type:'cost.recorded',body:{costKey:'c',amount:2}});
  assert.throws(()=>foldDelivery([first,second],binding),/cost_conflict/);
  const orphan=makeEvent([],{type:'job.running',body:{operationId:'missing'}});
  assert.throws(()=>foldDelivery([orphan],binding),/unknown_job/);
});

test('supported projections are deep copies and unsupported events fail closed', () => {
 const a=makeEvent([],{type:'archive.receipt',body:{archiveId:'a',files:[{path:'x'}]}}), q=makeEvent([a],{eventId:'q',type:'ask.registered',body:{askId:'q',criteriaRefs:['c']}});
 const state=foldDelivery([a,q],binding); assert.equal(state.archives.a.files[0].path,'x'); assert.deepEqual(state.asks.q.criteriaRefs,['c']); a.body.files[0].path='changed'; assert.equal(state.archives.a.files[0].path,'x');
 assert.throws(()=>foldDelivery([makeEvent([],{type:'unsupported.event',body:{}})],binding),/unsupported_continuity_event/);
});
test('timestamps are normalized before hashing',()=>assert.equal(makeEvent([]).at,'2026-01-01T00:00:00.000Z'));


test('replay rejects noncanonical and invalid timestamps even when rehashed', () => {
 const canonical=makeEvent([]); assert.equal(verifyEvents(binding,[canonical]).seq,1);
 for (const at of ['2026-01-01T00:00:00Z','2026-02-30T00:00:00.000Z','not-a-date',1,null]) {
  const event={...canonical,at}; event.digest=eventDigest(event);
  assert.throws(()=>verifyEvents(binding,[event]),/Invalid continuity event chain/);
 }
});

test('reconciliation requires independent verification across intermediate states and store append', t => {
 const dir=setup(t), subject={ref:'commit'}, observation={subject,evidenceDigests:['e'],exitStatus:0};
 const bodies=[['job.intent_written',{operationId:'op',kind:'check',subject,evidenceDigests:['e']}],['job.reserved',{operationId:'op'}],['job.sent',{operationId:'op'}],['job.accepted',{operationId:'op'}],['job.running',{operationId:'op'}],['job.finished',{operationId:'op'}],['job.blocked',{operationId:'op'}],['job.unknown',{operationId:'op'}]];
 let events=[], revision=1;
 for (const [i,[type,body]] of bodies.entries()) { const event=makeEvent(events,{eventId:`job${i}`,type,body}); const result=appendContinuityEvent(dir,{epoch:1,revision},'a',event); revision=result.owner.revision; events.push(event); }
 const proof={operationId:'op',observedState:'finished',receiptRef:'forged',observation};
 const next=makeEvent(events,{eventId:'reconciled',type:'job.finished',body:{operationId:'op',proof}});
 assert.throws(()=>foldDelivery([...events,next],binding),/invalid_job_transition/);
 const conflict=makeEvent(events,{eventId:'conflict',type:'job.conflict_quarantined',body:{operationId:'op'}});
 assert.throws(()=>foldDelivery([...events,conflict],binding),/invalid_job_transition/);
 assert.throws(()=>appendContinuityEvent(dir,{epoch:1,revision},'a',next),/invalid_job_transition/);
 assert.equal(readDelivery(dir).events.length,events.length);
 const policy={verifyReconciliationReceipt:(p)=>p.receiptRef==='forged'};
 const state=foldDelivery([...events,next],binding,policy); assert.equal(state.jobs.op.state,'finished');
 assert.equal(state.jobs.op.reconciliationHistory.length,2);
 assert.equal(appendContinuityEvent(dir,{epoch:1,revision},'a',next,policy).status,'appended');
 assert.throws(()=>readDelivery(dir),/invalid_job_transition/);
 assert.equal(readDelivery(dir,policy).state.jobs.op.state,'finished');
});

test('decision history enforces proposal, binding and independent authority in replay and export', async t => {
 const dir=setup(t), proposal={schemaVersion:1,seq:1,eventId:'row1',decisionId:'D',atUtc:'2026-01-01T00:00:00Z',projectId:'p',deliveryId:'d',actorRef:'a',role:'agent',action:'scope',status:'proposed'};
 const approved={...proposal,seq:2,eventId:'row2',status:'approved',authorityRef:'approval:A'};
 const a=makeEvent([],{eventId:'a',type:'decision.recorded',body:{row:proposal}}), b=makeEvent([a],{eventId:'b',type:'decision.approved',body:{row:approved}});
 const policy={authorityStore:{verify:ref=>ref==='approval:A'}};
 assert.throws(()=>foldDelivery([makeEvent([],{type:'decision.approved',body:{decisionId:'D'}})],binding),/invalid_decision/);
 const orphan=makeEvent([],{type:'decision.approved',body:{row:{...approved,seq:1}}}); assert.throws(()=>foldDelivery([orphan],binding,policy),/invalid_transition/);
 assert.throws(()=>foldDelivery([a,b],binding),/authority_invalid/);
 assert.throws(()=>foldDelivery([makeEvent([],{type:'decision.recorded',body:{row:{...proposal,projectId:'other'}}})],binding),/invalid_decision_binding/);
 appendContinuityEvent(dir,{epoch:1,revision:1},'a',a);
 assert.throws(()=>appendContinuityEvent(dir,{epoch:1,revision:2},'a',b),/authority_invalid/);
 appendContinuityEvent(dir,{epoch:1,revision:2},'a',b,policy);
 const view=await continuityViews(dir,{...policy,scope:{kind:'owner',audience:'owner',filterDigest:'f'},generatedAt:'now',canView:()=>true});
 assert.equal(view.decisions.sidecar.rowCount,2); assert.match(view.decisions.bytes,/approved/);
});

test('quota replay validates windows and usage identity across pools without double counting',()=>{
 const usage={poolId:'p1',entryRef:'entry',usageKey:'key',units:2,window:{start:'2026-01-01T00:00:00Z',end:'2026-01-02T00:00:00Z'}};
 const a=makeEvent([],{type:'pool.usage_recorded',body:usage});
 const event=body=>makeEvent([a],{eventId:'next',type:'pool.usage_recorded',body});
 assert.equal(foldDelivery([a,event(usage)],binding).pools.p1.usage.length,1);
 for (const body of [{...usage,units:3},{...usage,poolId:'p2'},{...usage,window:1}]) assert.throws(()=>foldDelivery([a,event(body)],binding));
});


test('intent cannot supply reducer progress and observed execution cannot become never-started',()=>{
 const intent=makeEvent([],{type:'job.intent_written',body:{operationId:'op',kind:'check',state:'running',priorState:'finished',everStarted:true,reconciliationHistory:[{fake:true}]}});
 const initial=foldDelivery([intent],binding).jobs.op;
 assert.equal(initial.state,'intent_written'); assert.equal(initial.everStarted,false); assert.equal(initial.priorState,undefined); assert.equal(initial.reconciliationHistory,undefined);
 let events=[intent];
 for (const [i,type] of ['job.reserved','job.sent','job.accepted','job.running','job.unknown','job.blocked','job.unknown'].entries()) events.push(makeEvent(events,{eventId:`progress${i}`,type,body:{operationId:'op'}}));
 const proof={operationId:'op',observedState:'never_started_proved',neverStarted:true,receiptRef:'receipt'};
 events.push(makeEvent(events,{eventId:'never',type:'job.never_started_proved',body:{operationId:'op',proof}}));
 assert.throws(()=>foldDelivery(events,binding,{verifyReconciliationReceipt:()=>true}),/invalid_job_transition/);
});
