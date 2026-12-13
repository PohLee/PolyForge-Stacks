import { verifyEvents } from './events.mjs';

export function foldDelivery(events, binding) {
  const head = verifyEvents(binding, events);
  const state = { schema: 'polyforge.delivery-state/1', delivery: { ref: binding }, tickets: {}, waves: {}, attempts: {}, checks: {},
    evidence: {}, decisions: {}, blockers: {}, jobs: {}, costs: {}, archives: {}, reviews: {}, matrix: {}, asks: {}, exports: {}, handoff: {}, delegations: {}, head };
  for (const event of events) {
    const b = event.body;
    if (event.type === 'delivery.bound') state.delivery.ref = structuredClone(b.ref);
    if (event.type === 'owner.acquire') state.delivery.writer = { instanceId: b.contender.instanceId, epoch: b.epoch, revision: b.revision, mode: 'active' };
    if (event.type === 'job.intent_written') state.jobs[b.operationId] = { ...structuredClone(b), state: 'intent_written' };
    if (event.type === 'cost.recorded' && !Object.hasOwn(state.costs, b.costKey)) state.costs[b.costKey] = structuredClone(b);
  }
  return state;
}
