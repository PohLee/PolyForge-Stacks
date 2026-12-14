import { costKey } from './ids.mjs';
import { canonical } from '../scheduling/canonical.mjs';
export { operationId } from './ids.mjs';
export { acquireOwner } from './fence.mjs';

const kinds = new Set(['dispatch', 'check', 'merge', 'archive', 'export', 'matrix']);
const order = ['intent_written', 'reserved', 'sent', 'accepted', 'running', 'finished', 'verified', 'receipted'];
const side = new Set(['unknown', 'never_started_proved', 'cancelled', 'conflict', 'historical']);
export function jobIntent(body) {
  if (!body?.operationId || !kinds.has(body.kind) || !body.subject || !body.resources) throw new Error('invalid_job_intent');
  return { type: 'job.intent_written', body: structuredClone(body) };
}
export function transitionJob(job, next, proof, verifyReconciliationReceipt) {
  const from = order.indexOf(job.state), to = order.indexOf(next);
  const terminal = ['receipted', 'cancelled', 'conflict', 'historical', 'never_started_proved'].includes(job.state);
  const everStarted = job.everStarted === true || order.indexOf(job.state) >= order.indexOf('running') || order.indexOf(job.priorState) >= order.indexOf('running');
  const proved = next !== 'never_started_proved' || (!everStarted && proof?.neverStarted === true && proof.operationId === job.operationId && !!proof.receiptRef);
  const uncertain = ['unknown', 'blocked', 'pending_reconciliation'];
  const leaving = uncertain.includes(job.state) && !uncertain.includes(next);
  const verified = proof?.operationId === job.operationId && proof?.observedState === next && !!proof.receiptRef &&
    typeof verifyReconciliationReceipt === 'function' && verifyReconciliationReceipt(proof, job, next) === true &&
    (!['finished', 'verified', 'receipted'].includes(next) || verifyJobReceipt(job, proof.observation));
  const progress = order.indexOf(job.priorState);
  const allowed = !terminal && ((from >= 0 && to === from + 1) ||
    (['intent_written', 'reserved', 'sent', 'accepted', 'running', 'finished', 'verified', ...uncertain].includes(job.state) && [...uncertain, 'conflict', 'historical'].includes(next)) ||
    (['intent_written', 'reserved', 'unknown'].includes(job.state) && next === 'cancelled') ||
    (['reserved', 'sent', 'accepted', 'unknown'].includes(job.state) && next === 'never_started_proved') ||
    (uncertain.includes(job.state) && ['accepted', 'running', 'finished', 'verified'].includes(next) &&
      (next !== 'verified' || progress >= order.indexOf('finished'))));
  if (!allowed || !proved || (leaving && !verified)) throw new Error('invalid_job_transition');
  const history = [...(job.reconciliationHistory ?? [])];
  if (uncertain.includes(next)) history.push({ from: job.state, to: next });
  return { ...job, state: next, everStarted: everStarted || order.indexOf(next) >= order.indexOf('running'), ...(history.length ? { reconciliationHistory: history } : {}),
    ...(uncertain.includes(next) && order.includes(job.state) ? { priorState: job.state } : {}) };
}
export function verifyJobReceipt(job, observation) {
  if (!observation || observation.exitStatus == null || canonical(job.subject) !== canonical(observation.subject)) return false;
  const expected = job.evidenceDigests;
  return Array.isArray(expected) && Array.isArray(observation.evidenceDigests) && expected.every(d => observation.evidenceDigests.includes(d));
}
export function resumePlan(job, observation = {}) {
  if (job.state === 'conflict' || observation.conflict) return { action: 'quarantine', reasonCode: 'event_conflict' };
  if (job.state === 'historical') return { action: 'record-historical', reasonCode: 'late_result_historical' };
  if (job.kind === 'merge' && job.state === 'pending_reconciliation') return { action: 'verify-then-backfill', reasonCode: 'merge_unverified' };
  if (job.state === 'blocked' || observation.authorityRevoked) return { action: 'collect-only', reasonCode: 'authority_revoked' };
  if (observation.agentFinished && observation.checkRunning) return { action: 'transfer-collection', reasonCode: null };
  if (job.state === 'reserved') return { action: 'ask-host', reasonCode: 'never_started_unproven' };
  if (['sent', 'accepted', 'running', 'unknown'].includes(job.state)) return { action: 'find-by-operation', reasonCode: 'unknown_outcome' };
  if (job.state === 'finished') return { action: 'verify-receipt', reasonCode: 'receipt_lost' };
  if (job.state === 'never_started_proved') return { action: 'retry-same-operation', reasonCode: null };
  return { action: 'none', reasonCode: null };
}
export function previewReconciliation({ state, observations = {}, limits = {}, now }) {
  const items = Object.values(state.jobs ?? {}).sort((a, b) => a.operationId.localeCompare(b.operationId)).flatMap(job => {
    const plan = resumePlan(job, observations[job.operationId]);
    if (plan.action === 'none') return [];
    const kind = plan.action === 'quarantine' ? 'conflict' : plan.action === 'verify-receipt' ? 'missing_result' : 'resumable';
    return [{ kind, ref: job.operationId, reasonCode: plan.reasonCode, owner: job.owner ?? 'lead-engineer', proposed: [], firstSideEffect: null, action: plan.action }];
  });
  return { schema: 'polyforge.reconciliation-report/1', basis: { eventSeq: state.head?.seq ?? 0, eventDigest: state.head?.digest ?? null, schedulerSeq: state.schedulerSeq ?? 0 }, items, limitsReapplied: structuredClone(limits), firstSideEffect: null };
}
export function validateReconciliation(report, state, owner, expected, instanceId) {
  if (report.basis.eventSeq !== state.head?.seq || report.basis.eventDigest !== state.head?.digest) throw new Error('report_stale');
  if (!owner || owner.state !== 'active' || owner.writerInstanceId !== instanceId || owner.epoch !== expected?.epoch || owner.revision !== expected?.revision) throw new Error('stale_writer');
  return true;
}
export function recordLateResult(state, result) {
  if (!result.operationId || !result.originalAttemptId || !result.usageEventId || !result.resultDigest) throw new Error('invalid_late_result');
  const job = state.jobs?.[result.operationId];
  if (job?.subject && result.subject && canonical(job.subject) !== canonical(result.subject)) return [{ type: 'job.conflict_quarantined', body: { operationId: result.operationId, digests: [job.subject, result.subject] } }];
  if (job?.lateResult && (job.lateResult.resultDigest !== result.resultDigest || job.lateResult.originalAttemptId !== result.originalAttemptId || job.lateResult.usageEventId !== result.usageEventId)) return [{ type: 'job.conflict_quarantined', body: { operationId: result.operationId, reasonCode: 'result_conflict' } }];
  const key = costKey(result.originalAttemptId, result.usageEventId);
  const events = [{ type: 'job.late_result_recorded', body: { operationId: result.operationId, originalAttemptId: result.originalAttemptId, usageEventId: result.usageEventId, resultDigest: result.resultDigest } }];
  const usage = result.hostReceipt?.usage;
  const quota = usage && (usage.poolId != null || usage.entryRef != null || usage.units != null || usage.window != null);
  if (quota && (!usage.poolId || !usage.entryRef || !Number.isSafeInteger(usage.units) || usage.units < 1 || !usage.window || typeof usage.window !== 'object' || !Number.isFinite(Date.parse(usage.window.start)) || !Number.isFinite(Date.parse(usage.window.end)) || Date.parse(usage.window.start) >= Date.parse(usage.window.end))) throw new Error('invalid_quota_usage');
  const quotaIdentity = quota ? { poolId: usage.poolId, entryRef: usage.entryRef, units: usage.units, window: structuredClone(usage.window) } : null;
  if (state.costs?.[key]) {
    const previous = state.costs[key];
    if (usage && (previous.amount !== usage.amount || previous.unit !== usage.unit || canonical(previous.quota ?? null) !== canonical(quotaIdentity))) return [{ type: 'job.conflict_quarantined', body: { operationId: result.operationId, reasonCode: 'usage_conflict', costKey: key } }];
    return events;
  }
  if (!usage || !Number.isFinite(usage.amount) || usage.amount < 0 || !usage.unit) {
    if (result.claimedUsage) events.push({ type: 'cost.claimed', body: { costKey: key, attemptId: result.originalAttemptId, usageEventId: result.usageEventId, ...structuredClone(result.claimedUsage), trusted: false } });
    return events;
  }
  events.push({ type: 'cost.recorded', body: { costKey: key, attemptId: result.originalAttemptId, usageEventId: result.usageEventId, amount: usage.amount, unit: usage.unit, trusted: true, quota: quotaIdentity } });
  if (usage.poolId && usage.entryRef && Number.isSafeInteger(usage.units) && usage.units > 0 && usage.window != null) events.push({ type: 'pool.usage_recorded', body: { poolId: usage.poolId, entryRef: usage.entryRef, usageKey: key, units: usage.units, window: structuredClone(usage.window) } });
  return events;
}
export function lifecycleOf(entity) {
  if (entity.frozen) return 'frozen';
  if (entity.paused) return 'paused';
  if (entity.blocked || entity.state === 'conflict') return 'blocked';
  return ['unknown', 'failed', 'waiting', 'running', 'complete'].includes(entity.state) ? entity.state : 'unknown';
}
