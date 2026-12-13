import { sha256 } from './canonical.mjs';

export const findingId = (seat, round, candidateId, ordinal) => sha256([seat, round, candidateId, ordinal]);
export function appendOriginal(state, original) {
  if (!original.findingId || (state.originals ?? []).some(f => f.findingId === original.findingId)) return { accepted: false, state };
  return { accepted: true, state: { ...state, originals: [...(state.originals ?? []), structuredClone(original)] } };
}
export function submitVote(state, vote, actor) {
  if (!actor || actor !== vote.seat || (state.votes ?? []).some(v => v.seat === vote.seat && v.round === vote.round && v.candidateId === vote.candidateId && v.sha === vote.sha)) return { accepted: false, state };
  return { accepted: true, state: { ...state, votes: [...(state.votes ?? []), structuredClone(vote)] } };
}
export function projectForReviewer(seat, state) {
  const fields = ['findingId', 'seat', 'round', 'candidateId', 'sha', 'bindingDigest', 'severity', 'blocking', 'scope', 'reproduction', 'text', 'digest'];
  return { originals: (state.originals ?? []).filter(f => f.seat === seat).map(f => Object.fromEntries(fields.filter(key => Object.hasOwn(f, key)).map(key => [key, structuredClone(f[key])]))), objectiveEvidence: structuredClone((state.objectiveEvidence ?? []).filter(e => e.seat === seat).map(({ seat: owner, findingId: id, evidence }) => ({ seat: owner, findingId: id, evidence }))) };
}
export function projectForPe(state) { return { originals: structuredClone(state.originals ?? []), restricted: structuredClone(state.restricted ?? []), votes: structuredClone(state.votes ?? []), exportScope: 'restricted' }; }
export const recheckPacket = projectForReviewer;
export function applyDisposition(state, disposition, context = {}) {
  const d = disposition, independent = id => Boolean(id && Array.isArray(context.authors) && Array.isArray(context.integrators) && !context.authors.includes(id) && !context.integrators.includes(id));
  const archived = context.requiredSeats?.length && context.requiredSeats.every(s => context.firstVerdictArchivedSeats?.includes(s));
  let supported = archived && d.canonicalId && d.owner && d.reason && d.verifiableEvidence && d.authority && independent(d.authority.actor);
  if (['accepted', 'fixed'].includes(d.type)) supported &&= Boolean(d.ticketId && d.repairPlan && (d.type !== 'fixed' || (d.fixCommit && d.repeatableCheck && independent(d.confirmer))));
  else if (d.type === 'rejected') supported &&= Boolean(d.counterevidence && independent(d.confirmer) && d.issuingSeat && (state.votes ?? []).some(v => v.seat === d.issuingSeat && v.candidateId === d.candidateId && v.sha === d.sha && v.round === d.round && v.combined === 'pass'));
  else if (d.type === 'deferred') supported &&= Boolean(d.approvalRecord && d.followUpTicket && d.revisitCondition && (d.scopeChange ? ['product-owner', 'cpo'].includes(d.authority.role) : ['pe', 'cto'].includes(d.authority.role)));
  else if (['duplicate', 'unverified'].includes(d.type)) supported &&= Boolean(d.targetId && d.targetId !== d.canonicalId && (d.type !== 'unverified' || (d.missingProof && d.nextAction)));
  else supported = false;
  if (supported && ['duplicate', 'unverified'].includes(d.type)) {
    const links = [...(state.restricted ?? []).filter(x => ['duplicate', 'unverified'].includes(x.type)), d];
    const seen = new Set(); let cursor = d.canonicalId;
    while (cursor) { if (seen.has(cursor)) { supported = false; break; } seen.add(cursor); cursor = links.find(x => x.canonicalId === cursor)?.targetId; }
  }
  if (!supported) return { accepted: false, reason: 'unsupported', state };
  return { accepted: true, state: { ...state, restricted: [...(state.restricted ?? []), structuredClone(d)] } };
}
export function canPromote(candidate, context) {
  if (!Array.isArray(context.requiredSeats) || context.requiredSeats.length !== 3 || new Set(context.requiredSeats).size !== 3 || !Array.isArray(context.blockers) || !candidate.members?.length || context.mandatoryVerification !== 'pass' || context.convergenceStatus !== 'active' || context.policyRevision == null || context.policyRevision !== context.approvedPolicyRevision || (context.blockers ?? []).some(b => b.blocking && !(['fix', 'independent-pass'].includes(b.closure?.type) && b.closure.verified === true))) return false;
  return context.requiredSeats.every(seat => {
    const binding = { ...context.binding, seat };
    const digest = sha256(binding);
    return (context.votes ?? []).some(v => v.seat === seat && v.round === context.round && v.candidateId === candidate.candidateId && v.sha === candidate.sha && v.bindingDigest === digest && v.combined === 'pass' && candidate.members.every(id => v.ticketVerdicts?.some(t => t.ticketId === id && t.verdict === 'pass')));
  });
}
export function progressOf(round) { return Boolean(round.closures?.some(c => c.verified === true && c.independent === true) || round.confirmedBlockers?.some(b => b.confirmed === true && b.blocking === true && b.isNew === true)); }
export function completeRound(state, round, limit = 2) {
  if (!round.complete || !round.reconciled) return structuredClone(state);
  const next = structuredClone(state);
  if (next.baselineRound == null) { next.baselineRound = round.id; return next; }
  if (progressOf(round)) { next.noImprovement = 0; next.lastProgressAt = round.at; next.examples = [...(next.examples ?? []), ...(round.confirmedBlockers ?? []).filter(b => b.confirmed && b.blocking && b.isNew).map(b => structuredClone(b))]; }
  else if (round.hasBlockers) next.noImprovement = (next.noImprovement ?? 0) + 1;
  if (next.noImprovement >= limit) next.status = 'paused-convergence';
  return next;
}
export function resumeConvergence(state, { newEvidence, authorizedAmendment } = {}) {
  if (!(newEvidence && progressOf(newEvidence)) && !authorizedAmendment) return { accepted: false, state };
  const next = structuredClone(state); next.status = 'active';
  if (newEvidence && progressOf(newEvidence)) { next.noImprovement = 0; next.lastProgressAt = newEvidence.at; next.examples = [...(next.examples ?? []), ...(newEvidence.confirmedBlockers ?? []).filter(b => b.confirmed && b.blocking && b.isNew)]; }
  return { accepted: true, state: next };
}
export function inheritConvergence(parents, scopeKey) { return { scopeKey, noImprovement: Math.max(0, ...parents.map(p => p.noImprovement ?? 0)), status: parents.some(p => p.status === 'paused-convergence') ? 'paused-convergence' : 'active', examples: parents.flatMap(p => structuredClone(p.examples ?? [])) }; }
