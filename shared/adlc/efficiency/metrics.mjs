import { sha256, canonical } from '../scheduling/canonical.mjs';
import { assertScope } from './scope.mjs';
import { rational, sum, divide, median, mean, compare } from './stats.mjs';
const none = () => ({ state: 'no-sample' });
const ratio = (a,b) => b ? divide(a,b) : none();
const body = e => e.body ?? e;
const unique = (items, key) => [...new Map(items.map(x => [key(x), x])).values()];
export function buildFacts(input) {
  const { scope } = input;
  for (const key of ['events', 'attempts', 'tickets', 'memberships', 'windows', 'slices', 'matrixRows', 'findings', 'closures']) assertScope(scope, input[key] ?? []);
  return structuredClone(input);
}
export function deriveUsageLedger(facts) {
  for (const key of ['events', 'attempts', 'tickets', 'memberships', 'windows', 'slices', 'matrixRows', 'findings', 'closures']) assertScope(facts.scope, facts[key] ?? []);
  const attempts = facts.attempts ?? [], rows = new Map(), claims = [];
  for (const event of facts.events ?? []) {
    const b = body(event);
    if (event.type === 'cost.claimed') { claims.push({ ...b, state: 'claimed' }); continue; }
    if (event.type !== 'cost.recorded' || b.trusted !== true || !b.costKey) continue;
    const row = { ...b, usageKey: b.costKey, state: 'recorded' };
    const previous = rows.get(b.costKey);
    if (previous && (previous.amount !== row.amount || previous.unit !== row.unit)) rows.set(b.costKey, { ...previous, state: 'conflicting', amount: null });
    else if (!previous) rows.set(b.costKey, row);
  }
  const missing = attempts.filter(a => ![...rows.values()].some(r => r.attemptId === a.attemptId)).map(a => ({ attemptId: a.attemptId, amount: null, state: 'missing' }));
  return { facts: [...rows.values(), ...missing], unverifiedUsage: claims };
}
export function allocateUsage(facts, ledger = deriveUsageLedger(facts)) {
  const attempts = new Map((facts.attempts ?? []).map(a => [a.attemptId, a]));
  const allocations = [], unattributed = [];
  for (const row of ledger.facts.filter(r => r.state === 'recorded' && r.amount != null && r.unit === 'tokens' && r.basis !== 'characters-only')) {
    let attempt = attempts.get(row.attemptId), root = attempt;
    const seen = new Set();
    while (root?.rootAttemptId && root.rootAttemptId !== root.attemptId && !seen.has(root.attemptId)) { seen.add(root.attemptId); root = attempts.get(root.rootAttemptId); }
    const ticketId = row.ticketId ?? root?.ticketId, candidateId = row.candidateId ?? attempt?.candidateId, epicId = row.epicId ?? attempt?.epicId;
    if (ticketId) allocations.push({ usageKey: row.usageKey, ticketId, kind: 'direct', amount: rational(row.amount) });
    else if (candidateId || epicId) {
      const memberships = (facts.memberships ?? []).filter(m => (candidateId ? m.candidateId === candidateId : m.epicId === epicId) && m.sealed === true && m.effectiveAt <= row.occurredAt).sort((a,b) => String(b.effectiveAt).localeCompare(String(a.effectiveAt)));
      const members = [...new Set(memberships[0]?.members ?? [])].sort();
      if (!members.length) { unattributed.push(row); continue; }
      const allocKey = sha256([row.usageKey, sha256(members)]);
      for (const member of members) allocations.push({ usageKey: row.usageKey, allocKey, ticketId: member, kind: 'shared', members, occurredAt: row.occurredAt, amount: divide(row.amount, members.length) });
    } else unattributed.push(row);
  }
  return { allocations, unattributed };
}
export function computeMetrics(facts) {
  const ledger = deriveUsageLedger(facts), { allocations, unattributed } = allocateUsage(facts, ledger);
  const completed = (facts.tickets ?? []).filter(t => t.verified && t.integrated);
  const complete = completed.filter(t => (facts.attempts ?? []).some(a => a.ticketId === t.ticketId) && (facts.attempts ?? []).filter(a => a.ticketId === t.ticketId || (facts.attempts ?? []).some(root => root.attemptId === a.rootAttemptId && root.ticketId === t.ticketId)).every(a => ledger.facts.some(r => r.attemptId === a.attemptId && r.state === 'recorded' && r.amount != null && r.unit === 'tokens' && r.basis !== 'characters-only')));
  const perTicket = complete.map(t => { const rows = allocations.filter(a => a.ticketId === t.ticketId); return { ticketId: t.ticketId, direct: sum(rows.filter(a => a.kind === 'direct').map(a => a.amount)), allocated: sum(rows.map(a => a.amount)) }; });
  const active = (facts.windows ?? []).filter(w => w.closed && w.hasReadyWork && w.hasStart);
  const slices = (facts.slices ?? []).filter(s => s.readyWork && s.capacity > 0);
  const agent = sum(slices.map(s => rational(s.active * s.duration))), capacity = sum(slices.map(s => rational(Math.max(s.active, s.capacity) * s.duration)));
  return { ledger, allocations, unattributed, perTicket, directMedian: median(perTicket.map(t => t.direct)), allocatedMedian: median(perTicket.map(t => t.allocated)), allocatedMean: mean(perTicket.map(t => t.allocated)), zeroDelivery: ratio(active.filter(w => !w.delivering).length, active.length), utilization: capacity.num ? divide(agent, capacity) : none(), coverage: { attempts: { total: (facts.attempts ?? []).length, withUsage: (facts.attempts ?? []).length - ledger.facts.filter(r => r.state === 'missing' || r.state === 'conflicting').length }, tickets: { completed: completed.length, fullUsage: complete.length, excludedForUsage: completed.length - complete.length } } };
}
export function computeReviewCosts(facts) {
  const ledger = deriveUsageLedger(facts), recorded = ledger.facts.filter(r => r.state === 'recorded');
  const incomplete = ledger.facts.some(r => r.state !== 'recorded' || r.amount == null || r.unit === 'tokens' && r.basis === 'characters-only');
  const tokens = recorded.filter(r => r.unit === 'tokens' && r.basis !== 'characters-only');
  const total = sum(tokens.map(r => r.amount));
  const findings = unique(facts.findings ?? [], f => f.findingId);
  const duplicates = findings.filter(f => f.disposition === 'duplicate' && f.confirmed && f.supported).length;
  const closures = unique(facts.closures ?? [], c => c.findingId).filter(c => c.verified && c.independent && c.genuine && !c.reopened);
  const fees = recorded.filter(r => r.phase === 'review' && r.unit?.startsWith('currency:'));
  const feeComplete = fees.length > 0 && fees.every(f => f.priceVersion && f.amount != null) && new Set(fees.map(f => f.unit)).size === 1 && !incomplete;
  const matrix = unique(facts.matrixRows ?? [], r => canonical([facts.scope.projectId, r.deliveryId, r.subjectVersion, r.buildDigest, r.approvedPlanDigest, r.rowId, r.category]));
  return { ticketsPerThousandTokens: incomplete ? { state: 'unknown', reason: 'usage_incomplete' } : total.num ? divide((facts.tickets ?? []).filter(t => t.verified && t.integrated).length * 1000, total) : none(), duplicateShare: ratio(duplicates, findings.length), teamCostPerClosedBlocker: closures.length && feeComplete ? divide(sum(fees.map(f => f.amount)), closures.length) : none(), matrix: { missingProof: matrix.filter(r => r.category === 'missing-proof').length, failed: matrix.filter(r => r.category === 'failed').length }, experimentsStarted: 0 };
}
export function claimsImprovement(baseline, pilot, minCohortSize = 20) {
  if (!Number.isSafeInteger(minCohortSize) || minCohortSize < 20 || !baseline || !pilot || ['host','risk','sizeBand','checksProfile'].some(key => typeof baseline[key] !== 'string' || !baseline[key]) || baseline.host !== pilot.host || baseline.risk !== pilot.risk || baseline.sizeBand !== pilot.sizeBand || baseline.checksProfile !== pilot.checksProfile || baseline.n < minCohortSize || pilot.n < minCohortSize || baseline.fullUsage !== true || pilot.fullUsage !== true) return 'not-established';
  for (const key of ['severeMisses', 'latencyP90', 'zeroDelivery']) if (baseline[key] == null || pilot[key] == null || compare(pilot[key], baseline[key]) > 0) return 'not-established';
  try {
    const a = baseline.allocatedMedian, b = pilot.allocatedMedian;
    if (a == null || b == null || compare(a, 0) <= 0 || compare(b, 0) < 0 || compare(b, divide({ num: BigInt(a.num ?? a) * 85n, den: BigInt(a.den ?? 1) }, 100)) > 0) return 'not-established';
  } catch { return 'not-established'; }
  return 'established';
}
