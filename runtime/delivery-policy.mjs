import { isDeepStrictEqual } from 'node:util';

const IMPLEMENTATION_POLICY = Object.freeze({
  kind: 'implementation',
  ticketDag: true,
  repairTracking: true,
  ciProbe: true,
  acceptanceGate: 'implementation-gate',
  acceptanceOutcome: 'accept',
  buildNode: 'build-tickets',
  planNode: 'plan-tickets',
  freshSessionPerNode: true,
});

const VERIFICATION_POLICY = Object.freeze({
  kind: 'verification',
  ticketDag: false,
  repairTracking: false,
  ciProbe: true,
  acceptanceGate: 'g5',
  acceptanceOutcome: 'accept',
  freshSessionPerNode: true,
});

const BUG_FAST_LANE_POLICY = Object.freeze({
  kind: 'bug-fast-lane',
  ticketDag: false,
  repairTracking: false,
  ciProbe: true,
  acceptanceGate: 'implementation-gate',
  acceptanceOutcome: 'accept',
  freshSessionPerNode: true,
});

const REQUIREMENTS_BASELINE_POLICY = Object.freeze({
  kind: 'requirements-baseline',
  ticketDag: false,
  repairTracking: false,
  ciProbe: false,
  acceptanceGate: 'requirements-gate',
  acceptanceOutcome: 'accept',
  freshSessionPerNode: true,
});

const SMALL_CHANGE_POLICY = Object.freeze({
  kind: 'small-change',
  ticketDag: false,
  repairTracking: false,
  ciProbe: false,
  acceptanceGate: 'pilot-acceptance',
  acceptanceOutcome: 'accept',
  freshSessionPerNode: true,
});

const DRIVER_POLICIES = Object.freeze({
  'implementation@0.1.16': IMPLEMENTATION_POLICY,
  'implementation@0.1.17': IMPLEMENTATION_POLICY,
  'verification@0.1.12': VERIFICATION_POLICY,
  'verification@0.1.13': VERIFICATION_POLICY,
  'bug-fast-lane@0.1.1': BUG_FAST_LANE_POLICY,
  'bug-fast-lane@0.1.2': BUG_FAST_LANE_POLICY,
  'requirements-baseline@0.1.4': REQUIREMENTS_BASELINE_POLICY,
  'requirements-baseline@0.1.5': REQUIREMENTS_BASELINE_POLICY,
  'small-change@0.2.1': SMALL_CHANGE_POLICY,
  'small-change@0.2.2': SMALL_CHANGE_POLICY,
});

export function driverPolicy(state) {
  if (!state?.graphId || !state?.graphVersion) return null;
  return DRIVER_POLICIES[`${state.graphId}@${state.graphVersion}`] ?? null;
}

export const driverEnabled = state => driverPolicy(state) !== null;
export const enabled = state => driverPolicy(state)?.kind === 'implementation';
export const commit = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
const text = value => typeof value === 'string' && value.trim().length > 0;

export function repair(state, nodeId) {
  if (!enabled(state)) return;
  const reviews = state.reviews.filter(r => r.nodeId === nodeId);
  const rejected = reviews.slice(reviews.findLastIndex(r => r.outcome === 'approve') + 1);
  const gate = state.completed?.[nodeId] ? undefined : state.deliveryRepair;
  const rounds = Math.max(rejected.length, gate?.target === nodeId ? gate.rounds : 0);
  if (!rounds) return;
  const previous = reviews.at(-1);
  const decision = gate?.target === nodeId && state.decisions?.findLast(d => d.nodeId === 'implementation-gate' && d.outcome === 'rework');
  const history = state.artifactHistory.filter(a => a.nodeId === nodeId);
  const changed = history.filter(a => a.attempt === state.pendingReview?.[nodeId]?.attempt &&
    !isDeepStrictEqual(a.value, history.find(b => b.attempt === previous?.attempt && b.name === a.name)?.value));
  return { rounds, changedArtifacts: changed.map(a => a.name),
    findings: [...(rejected.at(-1)?.evidence ?? []), ...(decision?.evidence ?? [])]
      .filter(e => e?.kind === 'review_findings').map(e => e.summary)
      .concat([decision?.rationale, decision?.supportingEvidence?.reworkScope?.ref].filter(text)),
    instruction: 'Verify previous blockers, the delta and affected regressions. Report any new blocker. Preserve independent head checks.',
    ...(rounds >= 2 && { required: 'Record repairDecision with rootCause, choice and evidenceRef on the primary artifact before another review.' }) };
}

export function requireRepair(state, node, artifacts) {
  if (!repair(state, node.id)?.required) return;
  const decision = artifacts[node.produces[0]]?.value?.repairDecision;
  if (!['rootCause','choice','evidenceRef'].every(key => text(decision?.[key])))
    throw Error('Repeated rework requires repairDecision with rootCause, choice and evidenceRef');
}

export function captureRepair(state, target, rounds, scope) {
  const plan = state.artifacts.technical_tickets?.value;
  const ledger = state.artifacts.completion_ledger?.value;
  const done = ledger?.done;
  const ids = scope?.ticketIds;
  const result = { target, rounds };
  if (!text(scope?.ref) || !Array.isArray(ids) || !ids.length || !Array.isArray(done) ||
      !ids.every(id => plan?.tickets?.some(t => t.id === id))) return result;
  const seen = new Set();
  const planned = new Set(plan.tickets.map(t => t.id));
  for (const key of ['done','notDone','blocked','unverified','skipped']) {
    if (ledger[key] === undefined) continue;
    if (!Array.isArray(ledger[key])) return result;
    for (const row of ledger[key]) {
      if (!planned.has(row?.ticketId) || seen.has(row.ticketId)) return result;
      seen.add(row.ticketId);
    }
  }
  return { ...result, scope, plan, done };
}

export function paths(ticket) {
  const files = [];
  if (!Array.isArray(ticket.likelyFiles)) return [];
  for (const raw of ticket.likelyFiles) {
    if (!text(raw)) return [];
    const path = raw.replaceAll('\\','/').toLowerCase();
    if (!text(path) || path.startsWith('/') || /[:*?]|(^|\/)\.\.(\/|$)/.test(path)) return [];
    if (path.split('/').some(p => p !== p.trim() || (p !== '.' && p.endsWith('.')))) return [];
    const file = path.split('/').filter(p => p && p !== '.').join('/');
    if (!file) return [];
    files.push(file);
  }
  return files;
}

// Never carry an approval across a new candidate. Only immutable per-ticket facts qualify.
export function reusable(state, plan) {
  const prior = state.buildRepair ?? state.deliveryRepair;
  const result = new Map();
  if (!prior?.scope || !commit(plan.baseCommit) || !text(plan.version) || !text(plan.id) ||
      !isDeepStrictEqual(prior.plan, plan)) return result;
  const affected = new Set(prior.scope.ticketIds);
  const files = paths;
  const rows = new Map(prior.done.map(row => [row.ticketId,row]));
  if (rows.size !== prior.done.length || plan.tickets.some(t => !files(t).length)) return result;
  for (let size = -1; size !== affected.size;) {
    size = affected.size;
    const changed = plan.tickets.filter(t => affected.has(t.id)).flatMap(files);
    for (const t of plan.tickets) {
      const row = rows.get(t.id);
      if (t.blockedBy.some(id => affected.has(id)) || files(t).some(f => changed.some(c =>
          f === c || f.startsWith(c + '/') || c.startsWith(f + '/'))) ||
          !commit(row?.greenCommit) || row.functional?.outcome !== 'pass' ||
          !text(row.functional.evidenceRef) || !text(row.selfReviewRef)) affected.add(t.id);
    }
  }
  for (const { id } of plan.tickets) if (!affected.has(id)) result.set(id, rows.get(id));
  return result;
}

// Mutually exclusive wall-clock buckets. Parallel review intervals count only once.
export function metrics(state, now = Date.now()) {
  const totals = { workMs: 0, reviewMs: 0, decisionMs: 0, reworkMs: 0, idleMs: 0 };
  const pending = new Set(), repairs = new Set();
  const events = state.events;
  let decision = false, idle = false;
  for (const [i, e] of events.entries()) {
    if (e.type === 'submit') {
      repairs.delete(e.nodeId);
      if (e.needsReview) pending.add(e.nodeId);
    }
    if (e.type === 'review') pending.delete(e.nodeId);
    if (e.outcome === 'rework') repairs.add(e.nodeId === 'implementation-gate' ? 'integrate-candidate' : e.target ?? e.nodeId);
    if (e.decisionPending !== undefined) decision = e.decisionPending;
    if (e.idle !== undefined) idle = e.idle;
    if (e.type === 'council-start') idle = false;
    const end = events[i+1] ? Date.parse(events[i+1].time) : now;
    if (e.type === 'end' && !events[i+1]) break;
    const bucket = decision ? 'decisionMs' : pending.size ? 'reviewMs' : repairs.size ? 'reworkMs' :
      idle ? 'idleMs' : 'workMs';
    totals[bucket] += Math.max(0, end - Date.parse(e.time));
  }
  return totals;
}
