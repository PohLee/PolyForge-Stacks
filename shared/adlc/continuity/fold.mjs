import { verifyEvents } from './events.mjs';
import { canonical } from '../scheduling/canonical.mjs';
import { transitionJob } from './jobs.mjs';
import { reduceDecisionHistory } from './decisions.mjs';
import { reduce as reduceQuota } from '../scheduling/quota.mjs';

export function foldDelivery(events, binding, { verifyReconciliationReceipt, authorityStore } = {}) {
  const head = verifyEvents(binding, events);
  const state = { schema: 'polyforge.delivery-state/1', delivery: { ref: structuredClone(binding) }, tickets: {}, waves: {}, attempts: {}, checks: {},
    evidence: {}, decisions: {}, blockers: {}, jobs: {}, costs: {}, archives: {}, reviews: {}, matrix: {}, asks: {}, exports: {}, handoff: {}, delegations: {}, pools: {}, decisionHistory: [], head };
  for (const event of events) {
    const b = event.body;
    let handled = false;
    const singleton = (collection, id, value) => {
      if (typeof id !== 'string' || !id || ['__proto__', 'prototype', 'constructor'].includes(id)) throw new Error('invalid_projection_id');
      const previous = collection[id];
      if (previous && canonical(previous) !== canonical(value)) throw new Error('projection_conflict');
      collection[id] = structuredClone(value);
    };
    if (event.type === 'archive.receipt') { singleton(state.archives, b.archiveId, b); handled = true; }
    if (event.type === 'ask.registered' || event.type === 'ask.added') { singleton(state.asks, b.askId, b); handled = true; }
    if (event.type === 'ask.linked' || event.type === 'ask.withdrawn') {
      if (!Object.hasOwn(state.asks, b.askId)) throw new Error('unknown_ask');
      const ask = state.asks[b.askId];
      state.asks[b.askId] = { ...ask, history: [...(ask.history ?? []), { type: event.type, body: structuredClone(b) }], ...(event.type === 'ask.withdrawn' ? { withdrawn: true } : {}) }; handled = true;
    }
    if (event.type === 'decision.recorded' || event.type === 'decision.approved') {
      const row = b?.row;
      if (!row || row.projectId !== binding.projectId || row.deliveryId !== binding.deliveryId || (event.type === 'decision.approved' && row.status !== 'approved')) throw new Error('invalid_decision_binding');
      state.decisionHistory = reduceDecisionHistory(state.decisionHistory, row, { authorityStore });
      singleton(state.decisions, row.eventId, row); handled = true;
    }
    if (event.type === 'pool.usage_recorded') {
      if (typeof b?.poolId !== 'string' || !b.poolId || ['__proto__', 'prototype', 'constructor'].includes(b.poolId)) throw new Error('invalid_pool');
      for (const [id, pool] of Object.entries(state.pools)) if (id !== b.poolId && pool.usage?.some(item => item.usageKey === b.usageKey)) throw new Error('usage_conflict');
      state.pools[b.poolId] = reduceQuota(state.pools[b.poolId] ?? { poolId: b.poolId }, { ...b, type: event.type, eventId: event.eventId }).state;
      handled = true;
    }
    if (event.type === 'evidence.recorded') { singleton(state.evidence, b.evidenceId, b); handled = true; }
    if (event.type === 'evidence.invalidated') {
      if (!state.evidence[b.evidenceId]) throw new Error('unknown_evidence');
      state.evidence[b.evidenceId] = { ...state.evidence[b.evidenceId], validity: 'invalidated', invalidation: structuredClone(b) }; handled = true;
    }
    if (event.type === 'evidence.replaced') {
      if (!Object.hasOwn(state.evidence, b.from) || !Object.hasOwn(state.evidence, b.to)) throw new Error('unknown_evidence');
      state.evidence[b.from] = { ...state.evidence[b.from], replacedBy: b.to }; handled = true;
    }
    if (['handoff.frozen', 'handoff.issued', 'handoff.cancel_requested', 'handoff.voided', 'handoff.accepted', 'handoff.refused', 'handoff.materials_received'].includes(event.type)) {
      if (!b.handoffId || ['__proto__', 'prototype', 'constructor'].includes(b.handoffId)) throw new Error('invalid_projection_id');
      const prior = state.handoff[b.handoffId] ?? {};
      const key = event.type.slice(8);
      if (prior[key] && canonical(prior[key]) !== canonical(b)) throw new Error('projection_conflict');
      state.handoff[b.handoffId] = { ...prior, [key]: structuredClone(b) }; handled = true;
    }
    if (['archive.verified', 'archive.mismatch', 'review.opinion_isolated', 'review.repeated', 'cost.claimed'].includes(event.type)) {
      const collection = event.type.startsWith('review.') ? state.reviews : event.type.startsWith('archive.') ? state.archives : state.costs;
      singleton(collection, `event:${event.eventId}`, { type: event.type, body: b }); handled = true;
    }
    if (event.type === 'delivery.bound' || event.type === 'delivery.started' || event.type === 'owner.acquire' || event.type === 'cost.recorded' || event.type.startsWith('job.')) handled = true;
    if (!handled) throw new Error(`unsupported_continuity_event:${event.type}`);
    if (event.type === 'delivery.started') { state.delivery.started = structuredClone(b); handled = true; }
    if (event.type === 'delivery.bound') state.delivery.ref = structuredClone(b.ref);
    if (event.type === 'owner.acquire') state.delivery.writer = { instanceId: b.contender.instanceId, epoch: b.epoch, revision: b.revision, mode: 'active' };
    if (event.type === 'job.intent_written') { if (!b.operationId || state.jobs[b.operationId]) throw new Error('job_intent_conflict'); const { state: ignoredState, priorState, everStarted, reconciliationHistory, ...intent } = b; state.jobs[b.operationId] = { ...structuredClone(intent), state: 'intent_written', everStarted: false }; }
    if (event.type.startsWith('job.') && event.type !== 'job.intent_written' && (!b.operationId || !state.jobs[b.operationId])) throw new Error('unknown_job');
    if (event.type.startsWith('job.') && event.type !== 'job.intent_written' && b.operationId && state.jobs[b.operationId]) {
      const job = state.jobs[b.operationId];
      if (event.type === 'job.conflict_quarantined') state.jobs[b.operationId] = transitionJob(job, 'conflict', b.proof, verifyReconciliationReceipt);
      else if (event.type === 'job.late_result_recorded') state.jobs[b.operationId] = { ...job, lateResult: structuredClone(b) };
      else {
        const next = event.type === 'job.transitioned' ? b.state : event.type.slice(4);
        state.jobs[b.operationId] = transitionJob(job, next, b.proof, verifyReconciliationReceipt);
      }
    }
    if (event.type === 'cost.recorded') { if (!b.costKey) throw new Error('invalid_cost'); if (Object.hasOwn(state.costs, b.costKey) && canonical(state.costs[b.costKey]) !== canonical(b)) throw new Error('cost_conflict'); state.costs[b.costKey] = structuredClone(b); }
  }
  return state;
}
