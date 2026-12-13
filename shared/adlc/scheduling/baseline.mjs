import { canonical, sha256 } from './canonical.mjs';

// Extract only from the resolved snapshot and the supplied plan, never from a claim.
export function extractObligations({ pack, graphId, graphVersion, plan, planDigest, projectConfig = {}, deliveryLimits = {} } = {}) {
  const graph = pack?.graphs?.find(item => item.id === graphId && item.version === graphVersion);
  if (!graph || !plan || (planDigest && sha256(plan) !== planDigest)) throw new Error('baseline_unprovable: unresolved graph or plan');
  const nodes = graph.nodes ?? [];
  const nodeIds = nodes.map(node => node.id);
  if (nodeIds.some(id => !id) || new Set(nodeIds).size !== nodeIds.length || !nodeIds.includes(graph.start)) throw new Error('baseline_unprovable: invalid graph subjects or entry');
  const reachable = new Set([graph.start]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const edge of graph.edges ?? []) {
      if (!nodeIds.includes(edge.from) || !nodeIds.includes(edge.to)) throw new Error('baseline_unprovable: invalid graph edge');
      if (reachable.has(edge.from) && !reachable.has(edge.to)) { reachable.add(edge.to); changed = true; }
    }
  }
  if (nodes.some(node => node.type === 'decision' && !reachable.has(node.id))) throw new Error('baseline_unprovable: unreachable decision gate');
  const obligations = [];
  const add = (kind, subject, params, source) => obligations.push({ id: `${kind}:${subject}`, kind, subject, params: JSON.parse(JSON.stringify(params)), source });
  for (const node of graph.nodes ?? []) {
    if (node.type === 'decision') {
      const rules = (pack.decisionRules ?? []).filter(rule => rule.type === node.decisionType);
      if (!rules.length) throw new Error(`baseline_unprovable: decision ${node.id} has no rules`);
      for (const rule of rules) add('human-gate', `${node.id}:${rule.mode}`, { role: node.role, decisionType: node.decisionType, requiresHuman: rule.requiresHuman, allowedRoles: rule.allowedRoles, allowedKinds: rule.allowedKinds, requiredEvidence: rule.requiredEvidence, continueWhen: rule.continueWhen, escalateWhen: rule.escalateWhen }, `graph:${node.id}`);
    }
    for (const field of ['produces', 'requiredInputs']) for (const value of node[field] ?? []) add('evidence', `${node.id}:${field}:${value}`, { value }, `graph:${node.id}`);
    for (const field of ['maxReworks', 'maxSelfReviews']) {
      const value = field === 'maxSelfReviews' ? node.review?.[field] : node[field];
      if (value !== undefined) add('retry-limit', `${node.id}:${field}`, { limit: value, reworkTarget: node.reworkTarget ?? null }, `graph:${node.id}`);
    }
    for (const field of ['seat', 'independentOf', 'deliveryCheck', 'outputContract', 'deliveryContract']) if (node[field] !== undefined) add('contract', `${node.id}:${field}`, { value: node[field] }, `graph:${node.id}`);
  }
  for (const seat of pack.technicalSeats ?? []) add('diversity', seat.name, seat, 'technicalSeats');
  if (pack.policies?.reviewDiversity) add('contract', 'reviewDiversity', { value: pack.policies.reviewDiversity }, 'policies');
  if (pack.graphStartRoles?.[graphId]) add('approver', 'graphStartRoles', { allowedRoles: pack.graphStartRoles[graphId] }, 'graphStartRoles');
  for (const [name, limit] of Object.entries(deliveryLimits)) add('retry-limit', `delivery:${name}`, { limit }, 'deliveryLimits');
  for (const [id, rule] of Object.entries(pack.stopRules ?? {})) add('stop', id, { value: rule }, 'stopRules');
  for (const [id, rule] of Object.entries(projectConfig.stopRules ?? {})) add('stop', `project:${id}`, { value: rule }, 'projectConfig');
  for (const [id, value] of Object.entries(projectConfig.counterRules ?? {})) add('counter', id, { value }, 'counterRules');
  for (const [id, value] of Object.entries(projectConfig.exceptions ?? {})) add('exception', id, { value }, 'exceptions');
  for (const ticket of plan.tickets ?? []) {
    const id = ticket.id ?? ticket.ticketId;
    if (!id) throw new Error('baseline_unprovable: ticket without identity');
    if (ticket.review) add('ticket-review', id, ticket.review, 'plan');
    const { review, ...remainingTicket } = ticket;
    add('contract', `ticket:${id}`, { value: remainingTicket }, 'plan');
  }
  for (const field of ['regressionCheck', 'candidateReview', 'receipts', 'verificationPlan']) if (plan[field] !== undefined) add(field === 'regressionCheck' ? 'full-regression' : field === 'receipts' ? 'receipt' : 'contract', field, { value: plan[field] }, 'plan');
  // Preserve unmodelled inputs exactly until their semantics can be proven.
  const { tickets, regressionCheck, candidateReview, receipts, verificationPlan, ...rest } = plan;
  add('contract', 'plan-remainder', { value: rest }, 'plan');
  const { stopRules, counterRules, exceptions, ...config } = projectConfig;
  add('contract', 'projectConfig-remainder', { value: config }, 'projectConfig');
  add('contract', 'graphTopology', { value: graph }, 'graph');
  const ids = obligations.map(x => x.id);
  if (new Set(ids).size !== ids.length) throw new Error('baseline_unprovable: duplicate obligation');
  return obligations.sort((a, b) => a.id.localeCompare(b.id, 'en'));
}

const same = (a, b) => canonical(a) === canonical(b);
const subset = (a, b) => Array.isArray(a) && Array.isArray(b) && a.every(x => b.some(y => same(x, y)));
// Recognize only the published transition, then verify its graph structure. The
// checkpoint is a suspension, never an accepting terminal; hosts must block
// checkpoint continuation until parent state and budgets are proven.
function scheduledTopology(before, after) {
  if (sha256(before) !== 'sha256:1dabba3eacfdbcdd081b2745c5d9212b874966875b5e6c1ea7c49bdd4e5f6b4e' || sha256(after) !== 'sha256:fa243a6977aa88fe5a6b527f2c4656fb18e6f376dc4bf090bb88231b0aad5382') return false;
  const oldEdges = before.edges.filter(e => !(e.from === 'plan-tickets' && e.to === 'build-tickets'));
  const added = [
    { from: 'plan-tickets', to: 'schedule-gate' },
    { from: 'schedule-gate', to: 'build-tickets', when: 'approve' },
    { from: 'schedule-gate', to: 'schedule-infeasible', when: 'infeasible' },
    { from: 'ticket-route', to: 'segment-complete', when: 'segment' }
  ];
  if (after.edges.length !== oldEdges.length + added.length || !oldEdges.concat(added).every(edge => after.edges.some(x => same(edge, x)))) return false;
  const end = after.nodes.find(n => n.id === 'segment-complete');
  const gate = after.nodes.find(n => n.id === 'schedule-gate');
  return end?.type === 'end' && end.output === 'segment_checkpoint' && gate?.type === 'decision' && gate.decisionType === 'scheduling-plan-approval' && !after.edges.some(e => e.from === end.id);
}
function strength(kind, before, after) {
  if (same(before, after)) return 'equal';
  // The published scheduled graph has one additional approval and an explicitly
  // non-delivery checkpoint. Its continuation remains separately gated.
  if (kind === 'contract' && before.value?.id === 'implementation' && after.value?.id === 'implementation' && scheduledTopology(before.value, after.value)) return 'stronger';
  const checks = [];
  const test = (condition) => checks.push(condition);
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    const a = before[key], b = after[key];
    if (a !== undefined && b !== undefined && same(a, b)) continue;
    if (kind === 'retry-limit' && key === 'limit' && typeof a === 'number' && typeof b === 'number') test(b <= a);
    else if (kind === 'diversity' && key === 'minSeats' && typeof a === 'number' && typeof b === 'number') test(b >= a);
    else if (kind === 'diversity' && key === 'waitDeadlineMs' && typeof a === 'number' && typeof b === 'number') test(b <= a);
    else if (kind === 'diversity' && key === 'onUnavailable') test(({ block: 2, wait: 1 }[b] ?? 0) >= ({ block: 2, wait: 1 }[a] ?? 0));
    else if ((kind === 'human-gate' || kind === 'approver') && ['allowedRoles', 'allowedKinds'].includes(key)) test(subset(b, a));
    else if (['human-gate', 'diversity', 'ticket-review'].includes(kind) && ['requiresHuman', 'distinctVendor', 'blind', 'beforeCandidateReview'].includes(key) && typeof a === 'boolean' && typeof b === 'boolean') test(!a || b);
    else if (['diversity', 'ticket-review', 'human-gate'].includes(kind) && ['judgeVendorNotIn', 'triggers', 'requiredEvidence'].includes(key)) test(subset(a, b));
    else if (kind === 'ticket-review' && ['seats', 'minSeats'].includes(key) && typeof a === 'number' && typeof b === 'number') test(b >= a);
    else if (kind === 'ticket-review' && key === 'scope') return 'unprovable';
    else if (kind === 'ticket-review' && key === 'scope' && b === 'candidate') return 'unprovable';
    else return 'unprovable';
  }
  return checks.every(Boolean) ? 'stronger' : 'weaker';
}
export function compareBaseline({ baseline, proposal, mappings = [] } = {}) {
  let before, after;
  const findings = [];
  try { before = extractObligations(baseline); after = extractObligations(proposal); }
  catch (error) { findings.push({ verdict: 'unprovable', reason: error.message }); }
  if (before && after) {
    const plan = proposal.plan;
    const tickets = plan.tickets;
    const ids = Array.isArray(tickets) ? new Set(tickets.map(t => t.id ?? t.ticketId)) : null;
    const collections = [plan.waves, plan.candidates, plan.inseparableGroups].filter(x => x !== undefined);
    const groups = [];
    let unknown = !ids || collections.some(x => !Array.isArray(x));
    for (const collection of collections.filter(Array.isArray)) for (const item of collection) {
      const members = item?.members ?? item?.tickets;
      if (!Array.isArray(members) || members.some(id => typeof id !== 'string' || !ids?.has(id)) || new Set(members).size !== members.length) unknown = true;
      else if (members.length > 1) groups.push(item);
    }
    if (Array.isArray(tickets) && tickets.some(t => t.review && !['ticket', 'candidate'].includes(t.review.scope))) unknown = true;
    const candidateTickets = (tickets ?? []).filter(t => t.review?.scope === 'candidate');
    if (candidateTickets.length > 1 && !groups.length) unknown = true;
    if (Array.isArray(plan.candidateReview?.grouped) && plan.candidateReview.grouped.length > 1 && !groups.length) unknown = true;
    if (unknown) findings.push({ verdict: 'unprovable', reason: 'candidate_grouping_unprovable' });
    for (const group of groups) {
      const members = group.members ?? group.tickets;
      const candidates = (plan.candidates ?? []).filter(c => Array.isArray(c.members) && same([...c.members].sort(), [...members].sort()));
      if (candidates.length > 1) {
        findings.push({ verdict: 'unprovable', reason: 'candidate_grouping_unprovable' });
        continue;
      }
      const candidate = candidates[0];
      const review = plan.candidateReview;
      const binding = review?.binding;
      // A planned group commits to future review; execution identities and the
      // candidate SHA cannot exist until the candidate has actually been sealed.
      if (!candidate || !Object.hasOwn(candidate, 'sha')) {
        if (review?.independent !== true || review?.blind !== true || review?.seats !== 3 || review?.exactSha !== true || binding?.kind !== 'internal')
          findings.push({ verdict: 'unprovable', reason: 'grouped_candidate_review_required' });
        continue;
      }
      const reviewers = review?.reviewers;
      const validReviewers = Array.isArray(reviewers) && reviewers.length === 3 && reviewers.every(r => r?.independent === true && r?.blind === true && typeof r.seat === 'string' && r.seat && typeof r.agentId === 'string' && r.agentId) &&
        new Set(reviewers.map(r => r.seat)).size === 3 && new Set(reviewers.map(r => r.agentId)).size === 3;
      if (!candidate.candidateId || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(candidate.sha ?? '') || !validReviewers || binding?.kind !== 'internal' || binding.candidateId !== candidate.candidateId || binding.sha !== candidate.sha)
        findings.push({ verdict: 'unprovable', reason: 'grouped_candidate_review_required' });
    }
    const target = new Map(after.map(item => [item.id, item]));
    const mapped = new Map(mappings.map(item => [item.baseline, item]));
    if (mapped.size !== mappings.length || new Set(mappings.map(item => item.target)).size !== mappings.length) findings.push({ verdict: 'unprovable', reason: 'non_injective_mapping' });
    for (const item of before) {
      const mapping = mapped.get(item.id), match = target.get(mapping?.target);
      let verdict = !mapping || !match ? 'missing' : item.kind !== match.kind || item.subject !== match.subject ? 'unprovable' : strength(item.kind, item.params, match.params);
      if (['equal', 'stronger'].includes(verdict) && mapping.claim !== verdict) verdict = 'unprovable';
      findings.push({ baseline: item.id, target: mapping?.target ?? null, verdict });
    }
    for (const item of after.filter(x => x.kind === 'exception')) if (!before.some(x => x.id === item.id)) findings.push({ target: item.id, verdict: 'weaker', reason: 'new exception' });
    for (const item of before.filter(x => x.kind === 'counter')) if (!target.has(item.id) || !same(item.params, target.get(item.id).params)) findings.push({ baseline: item.id, verdict: 'weaker', reason: 'counterRelabel' });
  }
  const report = { status: findings.every(item => ['equal', 'stronger'].includes(item.verdict)) ? 'accept' : 'reject', findings, baselineDigest: before ? sha256(before) : null, proposalDigest: after ? sha256(after) : null, checkpointPrerequisite: proposal?.graphId === 'implementation' && proposal?.graphVersion === '0.2.0' ? 'linked_continuation_with_parent_obligations_and_budgets' : null, comparatorVersion: '1' };
  return { ...report, reportDigest: sha256(report) };
}
