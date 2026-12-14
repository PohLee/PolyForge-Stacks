import { readyWorkTickets } from '../evidence-contracts.mjs';

const compare = (a, b) => String(a).localeCompare(String(b), 'en');
export function validatePlan(plan) { readyWorkTickets(plan, []); return true; }

export function applyAmendments(plan, amendments = []) {
  let result = structuredClone(plan);
  const history = [];
  for (const amendment of amendments) {
    const authorized = amendment.authority?.decisionType === 'scheduling-amendment' && amendment.authority?.approvedBy && amendment.reason && amendment.evidence && amendment.effectiveVersion != null;
    if (!authorized) { history.push({ amendment, applied: false }); continue; }
    const ticket = result.tickets.find(t => t.id === amendment.edge?.ticketId);
    if (!ticket || !amendment.edge?.upstreamId || !Array.isArray(ticket.blockers) || !amendment.from || !amendment.to) { history.push({ amendment, applied: false }); continue; }
    const id = amendment.edge.upstreamId;
    const present = ticket.blockers.includes(id);
    if (amendment.from.legacy !== present || !Array.isArray(amendment.from.technical) || !Array.isArray(amendment.to.technical) || typeof amendment.to.legacy !== 'boolean' || JSON.stringify(ticket.blockedBy ?? []) !== JSON.stringify(amendment.from.technical)) { history.push({ amendment, applied: false }); continue; }
    ticket.blockers = ticket.blockers.filter(x => x !== id);
    if (amendment.to.legacy) ticket.blockers.push(id);
    ticket.blockedBy = structuredClone(amendment.to.technical);
    try { validatePlan(result); } catch { result = structuredClone(plan); for (const h of history.filter(h => h.applied)) result = applyAmendments(result, [h.amendment]).plan; history.push({ amendment, applied: false }); continue; }
    history.push({ amendment: structuredClone(amendment), applied: true });
  }
  return { plan: result, history };
}

const path = value => String(value).replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
const reference = value => typeof value === 'string' && value.trim().length > 0;
export const validWritePaths = value => Array.isArray(value) && Array.from(value).every(reference);
export const validActiveTickets = value => Array.isArray(value) && Array.from(value).every(ticket =>
  !!ticket && typeof ticket === 'object' && !Array.isArray(ticket) && reference(ticket.id) && validWritePaths(ticket.writes));
export function writesOverlap(a = [], b = []) {
  // Unknown write sets cannot establish that two executions are disjoint.
  if (!validWritePaths(a) || !validWritePaths(b)) return true;
  return a.some(x => b.some(y => { const p = path(x), q = path(y); return p === q || p.startsWith(`${q}/`) || q.startsWith(`${p}/`); }));
}
export function validWriteBoundaryEvidence(ticket) {
  return !!ticket && typeof ticket === 'object' && !Array.isArray(ticket) &&
    (ticket.boundaries === undefined || Array.isArray(ticket.boundaries) && Array.from(ticket.boundaries).every(reference)) &&
    (ticket.combinedCheck === undefined || reference(ticket.combinedCheck));
}
const hasWriteBoundary = ticket => validWriteBoundaryEvidence(ticket) && Array.isArray(ticket.boundaries) && ticket.boundaries.length > 0 && reference(ticket.combinedCheck);
export function readySet(plan, { completedIds = [], promotedIds = [], accessibleIds = [], amendments = [], activeTickets = [] } = {}) {
  const effective = applyAmendments(plan, amendments).plan;
  if (!validActiveTickets(activeTickets) || effective.tickets.some(t => t.writes !== undefined && !validWritePaths(t.writes))) {
    return {ready:[],integrable:[],blocks:effective.tickets.filter(t=>!completedIds.includes(t.id)).map(t=>({id:t.id,state:'dependency-wait',reasons:[{cause:'dependency_facts_missing',owner:'pe'}]})),plan:effective};
  }
  const legacy = new Set(readyWorkTickets(effective, completedIds));
  const done = new Set(completedIds), promoted = new Set(promotedIds), accessible = new Set(accessibleIds);
  const ready = [], blocks = [], integrable = [];
  for (const ticket of effective.tickets) {
    if (done.has(ticket.id)) continue;
    const reasons = [];
    if (!legacy.has(ticket.id)) reasons.push({ cause: 'dependency', by: ticket.blockers.filter(id => !done.has(id)), owner: 'pe' });
    let integrationReady = true;
    for (const edge of ticket.blockedBy ?? []) {
      const id = edge.ticketId;
      if (!effective.tickets.some(t => t.id === id) || !['implementation-prerequisite', 'integration-prerequisite', 'write-conflict', 'resource-conflict'].includes(edge.type)) { reasons.push({ cause: 'dependency', by: [id], owner: 'pe' }); continue; }
      if (edge.type === 'implementation-prerequisite' && !((edge.gate === 'candidate.promoted' ? promoted.has(id) : edge.gate === 'ticket.verified' && done.has(id)) && accessible.has(id))) reasons.push({ cause: 'dependency', by: [id], owner: 'pe' });
      if (edge.type === 'integration-prerequisite' && !promoted.has(id)) { integrationReady = false; if (!(edge.frozenInterface?.ref && edge.frozenInterface?.digest)) reasons.push({ cause: 'integration_prerequisite_pending', by: [id], owner: 'pe' }); }
    }
    for (const active of activeTickets) if (active.id !== ticket.id && writesOverlap(ticket.writes, active.writes) && !(hasWriteBoundary(ticket) && hasWriteBoundary(active) && ticket.combinedCheck === active.combinedCheck)) reasons.push({ cause: 'write_conflict', by: [active.id], owner: ticket.owner });
    if (reasons.length) blocks.push({ id: ticket.id, state: 'dependency-wait', reasons });
    else { ready.push(ticket.id); if (integrationReady) integrable.push(ticket.id); }
  }
  return { ready, integrable, blocks, plan: effective };
}
export function preflightGaps(contracts, observations) {
  const groups = new Map();
  for (const contract of contracts) {
    const observation = observations.find(o => o.id === contract.id);
    if (observation?.status === 'pass') continue;
    const key = contract.baseline;
    if (!groups.has(key)) groups.set(key, { baseline: key, state: 'blocked', status: 'unverified', owner: contract.owner, epics: [], gaps: [], release: { kind: 'recheck', check: contract.recoveryCheck } });
    const group = groups.get(key); if (!group.epics.includes(contract.epic)) group.epics.push(contract.epic); group.gaps.push(contract.id);
  }
  return [...groups.values()].map(g => ({ ...g, epics: g.epics.sort(compare), gaps: g.gaps.sort(compare) })).sort((a,b) => compare(a.baseline,b.baseline));
}
export function earlyStarts(plan) { return plan.tickets.flatMap(t => (t.blockedBy ?? []).filter(e => e.type === 'integration-prerequisite' && !(e.frozenInterface?.ref && e.frozenInterface?.digest)).map(e => ({ ticketId: t.id, upstreamId: e.ticketId, required: 'frozenInterface' }))); }
