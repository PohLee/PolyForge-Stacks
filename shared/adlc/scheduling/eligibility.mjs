import { sha256 } from './canonical.mjs';
import { readySet, validActiveTickets } from './deps.mjs';
import { checkPreReview } from './critical.mjs';
import { compareBaseline, extractObligations } from './baseline.mjs';
import { resolveBaseline } from './baseline-sources.mjs';

// Facts must be read and normalized by the host; a serialized eligibility entry
// is never an input to this function. Hosts must not deserialize its output as authority.
export function deriveEligibility({ request, plan, facts } = {}) {
  const failed = reason => ({ trusted: false, requestId: request?.requestId ?? null, dependenciesSatisfied: false, preReview: { status: 'fail' }, baselineReport: { status: 'reject', reason }, seatResolvable: false });
  try {
    if (!request?.requestId || !request.ticketId || !facts || !facts.binding || !facts.pin || !facts.approvedPlan || !facts.proposalPack || !facts.projectConfig || !facts.deliveryLimits) return failed('facts_missing');
    const digest = sha256(plan);
    const b = facts.binding;
    if (b.requestId !== request.requestId || b.ticketId !== request.ticketId || b.planDigest !== digest || b.planRevision == null || b.planRevision !== facts.approvedPlan.revision || facts.approvedPlan.digest !== digest || facts.approvedPlan.baselineDigest !== digest || b.graphDigest !== facts.pin.graphDigest || b.projectId !== request.projectId) return failed('binding_mismatch');
    const source = resolveBaseline({ pin: facts.pin });
    const graph = facts.proposalPack.graphs?.find(g => g.id === facts.pin.graphId && g.version === facts.pin.graphVersion);
    if (source.status !== 'resolved' || facts.proposalPack.id !== facts.pin.packId || facts.proposalPack.version !== facts.pin.packVersion || !graph || sha256(graph) !== facts.pin.graphDigest) return failed(source.reason ?? 'pin_mismatch');
    if (!Array.isArray(facts.completedIds) || !Array.isArray(facts.promotedIds) || !Array.isArray(facts.accessibleIds) || !validActiveTickets(facts.activeTickets)) return failed('dependency_facts_missing');
    if (facts.impact?.ticketId !== request.ticketId || facts.impact?.planDigest !== digest || !['low', 'medium', 'high'].includes(facts.impact?.risk)) return failed('impact_unverified');
    const ticket = plan.tickets.find(t => t.id === request.ticketId);
    if (!ticket) return failed('unknown_ticket');
    if (ticket.risk !== facts.impact.risk) return failed('impact_mismatch');
    const baseline = { ...source.baseline, plan, projectConfig: facts.projectConfig ?? {}, deliveryLimits: facts.deliveryLimits ?? {} };
    const proposal = { pack: facts.proposalPack, graphId: facts.pin.graphId, graphVersion: facts.pin.graphVersion, plan, projectConfig: facts.projectConfig ?? {}, deliveryLimits: facts.deliveryLimits ?? {} };
    const mappings = extractObligations(baseline).map(({ id }) => ({ baseline: id, target: id, claim: id === 'contract:graphTopology' ? 'stronger' : 'equal' }));
    const baselineReport = compareBaseline({ baseline, proposal, mappings });
    const ready = readySet(plan, facts);
    const preReview = request.role === 'review' && facts.candidate ? checkPreReview({ ticket, candidate: facts.candidate, evidence: facts.evidence, runnerResults: facts.runnerResults }) : { status: request.role === 'review' ? 'fail' : 'not-required' };
    const seat = facts.seat;
    return { trusted: true, requestId: request.requestId, dependenciesSatisfied: ready.ready.includes(request.ticketId), preReview, baselineReport, seatResolvable: seat?.requestId === request.requestId && seat?.planDigest === digest && seat?.graphDigest === facts.pin.graphDigest && seat?.status === 'available', binding: structuredClone(b) };
  } catch { return failed('facts_unprovable'); }
}
