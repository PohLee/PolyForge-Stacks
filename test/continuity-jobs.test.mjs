import test from 'node:test';
import assert from 'node:assert/strict';
import { operationId, jobIntent, transitionJob, verifyJobReceipt, resumePlan, previewReconciliation, validateReconciliation, recordLateResult, acquireOwner, lifecycleOf } from '../shared/adlc/continuity/jobs.mjs';

const subject = { type: 'sha', ref: 'abc', version: '1', digest: 'abc' };
test('R01 intent, uncertain outcomes and merge recovery never blindly resend', () => {
  const id = operationId({ projectId: 'p', runId: 'r', nodeId: 'n', ticketOrBatchId: 't', attempt: 1, action: 'dispatch', candidateId: 'c' });
  const intent = jobIntent({ operationId: id, kind: 'dispatch', subject, resources: [] });
  assert.equal(intent.type, 'job.intent_written');
  assert.equal(transitionJob({ state: 'intent_written' }, 'reserved').state, 'reserved');
  assert.throws(() => transitionJob({ state: 'unknown' }, 'sent'));
  for (const state of ['sent', 'accepted', 'running', 'unknown']) assert.equal(resumePlan({ state }).action, 'find-by-operation');
  assert.equal(resumePlan({ state: 'pending_reconciliation', kind: 'merge' }).action, 'verify-then-backfill');
  assert.equal(verifyJobReceipt({ subject, evidenceDigests: ['d'] }, { subject, evidenceDigests: ['d'] }), false);
  assert.equal(verifyJobReceipt({ subject, evidenceDigests: ['d'] }, { subject, evidenceDigests: ['d'], exitStatus: 0 }), true);
});
test('R02 takeover fences stale owners; preview is a read-only value', () => {
  const owner = { state: 'active', writerInstanceId: 'a', sessionId: 'old', epoch: 1, revision: 1 };
  assert.throws(() => acquireOwner(owner, { epoch: 1, revision: 1 }, { instanceId: 'b', sessionId: 'new' }), /takeover_authority_required/);
  assert.throws(() => acquireOwner({ ...owner, freeze: {} }, { epoch: 1, revision: 1 }, { instanceId: 'b', sessionId: 'new' },()=>true), /stale_writer/);
  const next = acquireOwner(owner, { epoch: 1, revision: 1 }, { instanceId: 'b', sessionId: 'new' },()=>true);
  assert.throws(() => acquireOwner(next, { epoch: 1, revision: 1 }, { instanceId: 'c', sessionId: 'c' }), /stale_writer/);
  const state = { head: { seq: 1, digest: 'd' }, jobs: { op: { operationId: 'op', state: 'unknown' } } };
  const before = structuredClone(state), report = previewReconciliation({ state, observations: {}, limits: {} });
  assert.deepEqual(state, before); assert.equal('effects' in report, false);
  assert.equal(validateReconciliation(report, state, next, { epoch: 2, revision: 2 }, 'b'), true);
  assert.throws(() => validateReconciliation(report, { ...state, head: { seq: 2, digest: 'e' } }, next, { epoch: 2, revision: 2 }, 'b'), /report_stale/);
});
test('R03 and R12 transfer collection and count trusted historical usage once', () => {
  assert.equal(resumePlan({ state: 'running' }, { agentFinished: true, checkRunning: true }).action, 'transfer-collection');
  const state = { jobs: { op: { subject } }, costs: {}, attempts: { current: 'new' }, seats: ['a'], signoff: 'yes', retries: 2 };
  const before = structuredClone(state);
  const result = { operationId: 'op', originalAttemptId: 'old', usageEventId: 'u', resultDigest: 'd', subject, hostReceipt: { usage: { amount: 2, unit: 'token', poolId: 'p', entryRef: 'entry', units: 2, window: { start: '2026-01-01T00:00:00Z', end: '2026-01-02T00:00:00Z' } } } };
  const events = recordLateResult(state, result), cost = events.find(e => e.type === 'cost.recorded');
  assert.deepEqual(state, before); assert.equal(events.filter(e => e.type === 'pool.usage_recorded').length, 1);
  state.costs[cost.body.costKey] = cost.body;
  assert.equal(recordLateResult(state, result).length, 1);
  assert.equal(lifecycleOf({ paused: true, blocked: false }), 'paused');
});

test('recovery requires verified receipt and prior progress', () => {
 const job={operationId:'op',state:'intent_written',subject,evidenceDigests:['d']};
 const proof={operationId:'op',observedState:'verified',receiptRef:'r',observation:{subject,evidenceDigests:['d'],exitStatus:0}};
 assert.throws(()=>transitionJob(transitionJob(job,'blocked'),'verified',proof),/invalid_job_transition/);
 const blocked=transitionJob({...job,state:'finished'},'blocked');
 assert.throws(()=>transitionJob(blocked,'verified'),/invalid_job_transition/);
 assert.throws(()=>transitionJob(blocked,'verified',proof),/invalid_job_transition/);
 assert.equal(transitionJob(blocked,'verified',proof,()=>true).state,'verified');
});
test('late quota identity and window are validated', () => {
 const state={jobs:{op:{subject}},costs:{}}, usage={amount:2,unit:'token',poolId:'p',entryRef:'e',units:2,window:{start:'2026-01-01T00:00:00Z',end:'2026-01-02T00:00:00Z'}};
 const result={operationId:'op',originalAttemptId:'a',usageEventId:'u',resultDigest:'d',hostReceipt:{usage}};
 assert.throws(()=>recordLateResult(state,{...result,hostReceipt:{usage:{...usage,window:1}}}),/invalid_quota_usage/);
 const cost=recordLateResult(state,result).find(e=>e.type==='cost.recorded').body; state.costs[cost.costKey]=cost;
 assert.equal(recordLateResult(state,{...result,hostReceipt:{usage:{...usage,units:3}}})[0].type,'job.conflict_quarantined');
});
