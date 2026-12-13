import { sha256 } from './canonical.mjs';

// This report describes future work; no execution receipt or future SHA is inferred.
export function plannedCandidateObligations(plan) {
  if (!Array.isArray(plan?.tickets) || !plan.tickets.length) return { status: 'unprovable', reason: 'tickets_missing' };
  const obligations = [];
  for (const ticket of plan.tickets) {
    if (!ticket.id || !ticket.review || !['ticket', 'candidate'].includes(ticket.review.scope)) return { status: 'unprovable', reason: 'ticket_review_unprovable' };
    if (ticket.review.seats !== 3) return { status: 'unprovable', reason: 'ticket_review_strength_unprovable' };
    if (ticket.review.scope === 'ticket') obligations.push({ id: `ticket-review:${ticket.id}`, kind: 'ticket-review', ticketId: ticket.id, shaBinding: 'candidate' });
  }
  if (new Set(plan.tickets.map(t => t.id)).size !== plan.tickets.length) return { status: 'unprovable', reason: 'duplicate_ticket' };
  if (!plan.candidateReview || plan.candidateReview.independent !== true || plan.candidateReview.blind !== true || plan.candidateReview.seats !== 3 || plan.candidateReview.exactSha !== true) return { status: 'unprovable', reason: 'candidate_review_required' };
  obligations.push({ id: 'candidate-review', kind: 'candidate-review', shaBinding: 'candidate' });
  if (!Array.isArray(plan.regressionCheck) || !plan.regressionCheck.length || plan.regressionCheck.some(x => typeof x !== 'string' || !x) || new Set(plan.regressionCheck).size !== plan.regressionCheck.length) return { status: 'unprovable', reason: 'regression_checks_missing' };
  for (const check of plan.regressionCheck) obligations.push({ id: `full-regression:${check}`, kind: 'full-regression', check, shaBinding: 'candidate' });
  if (!Array.isArray(plan.receipts) || plan.receipts.some(x => typeof x !== 'string' || !x) || new Set(plan.receipts).size !== plan.receipts.length) return { status: 'unprovable', reason: 'receipt_requirements_missing' };
  for (const receipt of plan.receipts) obligations.push({ id: `receipt:${receipt}`, kind: 'receipt', receipt, shaBinding: 'candidate' });
  const report = { status: 'planned', planDigest: sha256(plan), tickets: plan.tickets.map(t => t.id).sort(), obligations };
  return { ...report, reportDigest: sha256(report) };
}

// Independence is a host-derived proof bound to this candidate, its SHA and
// the actual three review execution identities; receipt claims alone do not prove it.
export function verifyCandidateObligations({ report, candidate, receipts, independence } = {}) {
  const fail = reason => ({ status: 'reject', reason });
  if (report?.status !== 'planned' || !Array.isArray(report.obligations) || !Array.isArray(report.tickets)) return fail('obligation_report_unprovable');
  const { reportDigest, ...body } = report;
  if (sha256(body) !== reportDigest) return fail('obligation_report_unprovable');
  if (!candidate?.candidateId || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(candidate.sha ?? '') || candidate.planDigest !== report.planDigest || !Array.isArray(candidate.members) || !candidate.members.length || new Set(candidate.members).size !== candidate.members.length || candidate.members.some(id => !report.tickets.includes(id)) || !Array.isArray(receipts)) return fail('candidate_binding_unprovable');
  if (independence?.status !== 'proven' || independence.candidateId !== candidate.candidateId || independence.sha !== candidate.sha || !Array.isArray(independence.seats) || independence.seats.length !== 3 || independence.seats.some(s => !s.seat || !s.executionId) || new Set(independence.seats.map(s => s.seat)).size !== 3 || new Set(independence.seats.map(s => s.executionId)).size !== 3) return fail('review_independence_unproven');
  for (const o of report.obligations) {
    if (!['ticket-review', 'candidate-review', 'full-regression', 'receipt'].includes(o.kind) || o.shaBinding !== 'candidate') return fail('unknown_obligation_kind');
    if (o.kind === 'ticket-review' && !candidate.members.includes(o.ticketId)) continue;
    const matching = receipts.filter(r => r.obligationId === o.id && r.kind === o.kind && r.sha === candidate.sha && r.candidateId === candidate.candidateId && r.planDigest === report.planDigest && r.status === 'pass');
    if (o.kind === 'ticket-review' || o.kind === 'candidate-review') {
      if (!independence.seats.every(s => matching.some(r => r.seat === s.seat && r.executionId === s.executionId && r.blind === true && (o.kind !== 'ticket-review' || r.ticketId === o.ticketId) && (o.kind !== 'candidate-review' || Array.isArray(r.members) && r.members.length === candidate.members.length && candidate.members.every(id => r.members.includes(id)))))) return fail('candidate_obligation_missing');
    } else if (!matching.some(r => o.kind === 'full-regression' ? r.check === o.check : r.receipt === o.receipt)) return fail('candidate_obligation_missing');
  }
  return { status: 'accept', candidateId: candidate.candidateId, sha: candidate.sha, reportDigest };
}
