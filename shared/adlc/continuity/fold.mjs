import { verifyEvents } from './events.mjs';
import { canonical } from '../scheduling/canonical.mjs';
import { transitionJob } from './jobs.mjs';

export function foldDelivery(events, binding) {
  const head = verifyEvents(binding, events);
  const state = { schema: 'polyforge.delivery-state/1', delivery: { ref: binding }, tickets: {}, waves: {}, attempts: {}, checks: {},
    evidence: {}, decisions: {}, blockers: {}, jobs: {}, costs: {}, archives: {}, reviews: {}, matrix: {}, asks: {}, exports: {}, handoff: {}, delegations: {}, head };
  for (const event of events) {
    const b = event.body;
    if (event.type === 'delivery.bound') state.delivery.ref = structuredClone(b.ref);
    if (event.type === 'owner.acquire') state.delivery.writer = { instanceId: b.contender.instanceId, epoch: b.epoch, revision: b.revision, mode: 'active' };
    if (event.type === 'job.intent_written') { if (!b.operationId || state.jobs[b.operationId]) throw new Error('job_intent_conflict'); state.jobs[b.operationId] = { ...structuredClone(b), state: 'intent_written' }; }
    if (event.type.startsWith('job.') && event.type !== 'job.intent_written' && (!b.operationId || !state.jobs[b.operationId])) throw new Error('unknown_job');
    if (event.type.startsWith('job.') && event.type !== 'job.intent_written' && b.operationId && state.jobs[b.operationId]) {
      const job = state.jobs[b.operationId];
      if (event.type === 'job.conflict_quarantined') state.jobs[b.operationId] = { ...job, state: 'conflict' };
      else if (event.type === 'job.late_result_recorded') state.jobs[b.operationId] = { ...job, lateResult: structuredClone(b) };
      else {
        const next = event.type === 'job.transitioned' ? b.state : event.type.slice(4);
        state.jobs[b.operationId] = transitionJob(job, next, b.proof);
      }
    }
    if (event.type === 'cost.recorded') { if (!b.costKey) throw new Error('invalid_cost'); if (Object.hasOwn(state.costs, b.costKey) && canonical(state.costs[b.costKey]) !== canonical(b)) throw new Error('cost_conflict'); state.costs[b.costKey] = structuredClone(b); }
  }
  return state;
}
