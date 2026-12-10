import { isDeepStrictEqual } from 'node:util';

const text = value => typeof value === 'string' && value.trim().length > 0;
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;
const requireFact = (condition, message) => { if (!condition) throw new Error(message); };

export function ticketAcceptanceEnabled(graph, policy) {
  if (policy === undefined) return false;
  requireFact(graph?.id === 'implementation' && ['0.1.13', '0.1.14'].includes(graph.version) &&
    policy?.version === 1 && Object.keys(policy).length === 1, 'Ticket acceptance requires implementation@0.1.13 or 0.1.14 and the version 1 opt-in');
  return true;
}

function validateCriteria(criteria) {
  requireFact(Array.isArray(criteria), 'Declare capacity criteria in the ticket plan before measurement');
  const ids = new Set();
  for (const rule of criteria) {
    requireFact(rule && [rule.id, rule.metric, rule.unit, rule.environment, rule.load, rule.start, rule.stop].every(text) &&
      !ids.has(rule.id) && positiveInteger(rule.samples) && positiveInteger(rule.percentile) && rule.percentile <= 100 &&
      Number.isFinite(rule.limit) && Number.isFinite(rule.maximum) && rule.maximum >= rule.limit,
    'Capacity criteria need unique IDs, metric, unit, environment, load, timing boundaries, sample count and upper limits');
    ids.add(rule.id);
  }
}

function assignments(plan) {
  requireFact(text(plan?.id) && text(plan.version) && Array.isArray(plan.tickets) && plan.tickets.length, 'Reviewed ticket plan required');
  validateCriteria(plan.criteria);
  const tickets = new Map();
  for (const ticket of plan.tickets) {
    requireFact(text(ticket.id) && text(ticket.acceptanceCheck) && Array.isArray(ticket.capacityCriteria),
      'Every ticket needs a functional acceptance check and capacityCriteria list');
    for (const id of ticket.capacityCriteria) {
      requireFact(!tickets.has(id), 'Assign each capacity criterion to one ticket');
      tickets.set(id, ticket.id);
    }
  }
  requireFact(tickets.size === plan.criteria.length && plan.criteria.every(rule => tickets.has(rule.id)),
    'Ticket plan must assign every preregistered capacity criterion exactly once');
  return tickets;
}

// A plan sent back by its reviewer can be corrected under a new revision.
// Once a build reports against a plan, changing that baseline needs a new run.
export function checkPlanRevision(plan, previousPlans, ledgers) {
  for (const previous of previousPlans) {
    if (isDeepStrictEqual(previous, plan)) continue;
    requireFact(previous.id !== plan.id || previous.version !== plan.version, 'Changed ticket plan requires a new revision and review');
    requireFact(!ledgers.some(row => row.ticketPlan?.id === previous.id && row.ticketPlan?.version === previous.version),
      'The build already reported against this plan. Preserve its evidence and review revised criteria in a new run');
  }
}

// The result follows from the frozen rule and the samples for this candidate.
// A harness failure or a partial capture can never count as a valid passing run.
function measuredOutcome(rule, attempt) {
  requireFact(text(attempt?.evidenceRef) && text(attempt.environment) && text(attempt.load) &&
    Array.isArray(attempt.samples) && attempt.samples.every(Number.isFinite), 'Capacity attempt needs measured samples and evidence');
  if (attempt.invalidReason !== undefined) {
    requireFact(text(attempt.invalidReason), 'Explain why measurement was invalid');
    return 'invalid';
  }
  if (attempt.environment !== rule.environment || attempt.load !== rule.load || attempt.samples.length !== rule.samples) return 'invalid';
  const ordered = [...attempt.samples].sort((a, b) => a - b);
  const quantile = ordered[Math.ceil(ordered.length * rule.percentile / 100) - 1];
  return quantile <= rule.limit && ordered.at(-1) <= rule.maximum ? 'pass' : 'fail';
}

export const acceptanceArtifacts = {
  'plan-tickets': 'technical_tickets', 'build-tickets': 'completion_ledger', 'integrate-candidate': 'implementation_pr'
};

export function checkTicketAcceptance(kind, record, plan, ledger) {
  if (kind === 'technical_tickets') { assignments(record); return; }
  if (kind !== 'completion_ledger' && kind !== 'implementation_pr') return;
  const tickets = assignments(plan);
  requireFact(record?.ticketPlan?.id === plan.id && record.ticketPlan.version === plan.version,
    'Assessment must reference the exact reviewed ticket plan');
  if (kind === 'completion_ledger') {
    const seen = new Set();
    for (const group of ['done', 'notDone', 'blocked', 'skipped', 'unverified']) {
      requireFact(Array.isArray(record[group]), 'Missing ledger group');
      for (const row of record[group]) {
        const result = row.functional;
        requireFact(!seen.has(row.ticketId) && text(result?.evidenceRef) &&
          ['pass', 'fail', 'unverified'].includes(result.outcome) && (group !== 'done' || result.outcome === 'pass'),
        'Every ticket needs distinct functional evidence and done requires a pass');
        seen.add(row.ticketId);
      }
    }
    requireFact(seen.size === plan.tickets.length && plan.tickets.every(ticket => seen.has(ticket.id)), 'Ledger must cover the reviewed tickets');
    return;
  }
  checkTicketAcceptance('completion_ledger', ledger, plan);
  requireFact(ledger.done.length === plan.tickets.length, 'Integration requires functional acceptance for every planned ticket');
  const results = record.capacityResults;
  requireFact(Array.isArray(results) && results.length === tickets.size, 'Integration requires a capacity result for every preregistered criterion');
  const byId = new Map(results.map(result => [result.criterionId, result]));
  for (const rule of plan.criteria) {
    const result = byId.get(rule.id);
    requireFact(result?.ticketId === tickets.get(rule.id) && Array.isArray(result.attempts) && result.attempts.length,
      'Capacity result must identify its planned ticket and attempts');
    for (const attempt of result.attempts) {
      requireFact(text(attempt?.headSha) && attempt.outcome === measuredOutcome(rule, attempt),
        'Reported capacity outcome disagrees with the preregistered measurement');
    }
    const last = result.attempts.at(-1);
    requireFact(last.headSha === record.headSha && last.outcome === 'pass',
      'Capacity certification requires a valid passing measurement on the integrated head');
  }
}
