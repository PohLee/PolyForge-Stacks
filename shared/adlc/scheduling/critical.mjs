import { sha256 } from './canonical.mjs';

export function validateCriticalBehavior(ticket, acceptanceIds = [], riskFloor = 'low') {
  const errors = [], c = ticket.criticalBehavior;
  const rank = { low: 0, medium: 1, high: 2 };
  if (!(ticket.risk in rank) || !(riskFloor in rank) || rank[ticket.risk] < rank[riskFloor]) errors.push('risk-unresolved');
  if (!c) { if (ticket.risk === 'high' || !ticket.exclusion?.reason || !ticket.exclusion?.approvedBy) errors.push('critical-behavior-required'); }
  else {
    if (typeof c.outcome !== 'string' || c.outcome.length > 240 || !/^[^.!?]+[.!?]$/.test(c.outcome)) errors.push('invalid-outcome');
    if (!acceptanceIds.includes(c.acceptanceId)) errors.push('unknown-acceptance');
    if (!c.check?.id || !c.check?.expectedFailureCause || !(c.negativeControl?.ref || (c.exclusion?.reason && c.exclusion?.approvedBy))) errors.push('missing-check-or-control');
    if (!c.callerPaths?.length || c.callerPaths.some(p => !p.id || !p.symbol)) errors.push('missing-caller-path');
  }
  return { valid: errors.length === 0, errors };
}
export function validateDeliveryPriority(priority, tickets) {
  return Boolean(priority && !Array.isArray(priority) && priority.ticketId && priority.behaviorRef && tickets.some(t => t.id === priority.ticketId && t.criticalBehavior?.acceptanceId === priority.behaviorRef));
}
export const returnId = (ticketId, candidateRevisionId, gapIds) => sha256([ticketId, candidateRevisionId, [...gapIds].sort()]);
export function checkPreReview({ ticket, candidate, evidence = [], runnerResults = [] }) {
  const behavior = ticket.criticalBehavior;
  if (!behavior) return ticket.exclusion?.reason && ticket.exclusion?.approvedBy && ticket.risk !== 'high' ? { status: 'pass', paths: [] } : { status: 'fail', paths: [{ id: ticket.id, status: 'missing', reason: 'critical-behavior-required', owner: ticket.owner }] };
  const paths = (behavior.callerPaths ?? []).map(p => {
    const proof = evidence.find(e => e.pathId === p.id && e.acceptanceId === behavior.acceptanceId);
    let status = 'ok', reason = 'verified';
    const red = runnerResults.find(r => r.runId === proof?.redRunId), green = runnerResults.find(r => r.runId === proof?.greenRunId);
    if (!proof) [status, reason] = ['missing', 'coverage'];
    else if (proof.skipped) [status, reason] = ['skipped', 'check-skipped'];
    else if (proof.environmentUnavailable || red?.environmentUnavailable || green?.environmentUnavailable) [status, reason] = ['unverified', 'environment-unavailable'];
    else if (!red || !green || !red.manifest || !green.manifest || !red.runId || !green.runId || !Number.isInteger(red.exitCode) || !Number.isInteger(green.exitCode)) [status, reason] = ['missing', 'runner-result'];
    else if (!proof.test?.file || !proof.test?.name || !proof.test?.contentDigest || JSON.stringify(proof.test) !== JSON.stringify(proof.committedTest) || proof.frozenRedUnchanged !== true || red.sha !== ticket.redCommit || green.sha !== candidate.sha || red.exitCode === 0 || red.failureCause !== behavior.check?.expectedFailureCause || red.environmentError || !proof.artifactDigest || proof.artifactReadable !== true || !(proof.artifactSize > 0)) [status, reason] = ['invalid', 'proof-invalid'];
    else if (green.exitCode !== 0) [status, reason] = ['invalid', 'product-failure'];
    return { id: p.id, status, reason, owner: ticket.owner, action: reason === 'product-failure' ? 'repair' : status === 'unverified' ? 'wait' : status === 'ok' ? null : 'completion' };
  });
  if (!paths.length) paths.push({ id: ticket.id, status: 'missing', reason: 'caller-path', owner: ticket.owner, action: 'completion' });
  return { status: paths.every(p => p.status === 'ok') ? 'pass' : 'fail', paths };
}
