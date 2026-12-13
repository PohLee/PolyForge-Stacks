import { sha256 } from './canonical.mjs';
import { canPromote as findingsCanPromote } from './findings.mjs';

const order = (a, b) => String(a.requestedAt).localeCompare(String(b.requestedAt), 'en') || String(a.candidateId).localeCompare(String(b.candidateId), 'en');
export function promotionQueue(candidates, repositoryId, targetBranch) { return candidates.filter(c => c.repositoryId === repositoryId && c.targetBranch === targetBranch && !['retired', 'promoted'].includes(c.status)).slice().sort(order); }
export function sealCandidate({ wave, candidate, candidates = [], promotedTip, groups = [] }) {
  if (!wave || wave.status !== 'open' || !candidate.candidateId || !candidate.sha || !candidate.base || !candidate.members?.length || candidate.waveId !== wave.waveId || candidate.members.some(id => !wave.members.includes(id)) || new Set(candidate.members).size !== candidate.members.length || candidate.members.length > wave.maxTickets || candidates.some(c => c.candidateId === candidate.candidateId)) return { ok: false, cause: 'invalid-candidate' };
  for (const group of groups) { const count = group.members.filter(id => candidate.members.includes(id)).length; if (count && count !== group.members.length) return { ok: false, cause: 'coupled_incomplete' }; }
  const queue = promotionQueue([...candidates, candidate], candidate.repositoryId, candidate.targetBranch);
  if (queue[0]?.candidateId !== candidate.candidateId) return { ok: false, cause: 'awaiting_predecessor', state: 'awaiting-integration' };
  if (candidate.base !== promotedTip) return { ok: false, cause: 'stale-base' };
  return { ok: true, candidate: { ...structuredClone(candidate), status: 'sealed' } };
}
export const promotionKey = candidate => sha256([candidate.candidateId, candidate.sha, candidate.targetBranch, candidate.base]);
export const bindingDigest = binding => sha256(binding);
export function canPromote(candidate, context) {
  const binding = context.binding;
  if (!binding || binding.kind !== 'internal' || binding.deliveryKey !== candidate.deliveryKey || binding.candidateId !== candidate.candidateId || binding.base !== candidate.base || binding.sha !== candidate.sha || binding.round !== context.round || !binding.seat) return false;
  if (!candidate.repositoryId || !candidate.targetBranch || candidate.targetBranch === context.defaultBranch || candidate.targetBranch !== `delivery/${candidate.deliveryKey}/integration`) return false;
  if (candidate.base !== context.promotedTip || context.preReview !== 'pass' || context.regression?.status !== 'pass' || context.regression.sha !== candidate.sha || context.policyRevision !== context.approvedPolicyRevision) return false;
  if (!candidate.members.every(id => context.focusedChecks?.some(check => check.ticketId === id && check.status === 'pass' && check.sha === candidate.sha)) || context.crossTicketAcceptance?.status !== 'pass' || context.crossTicketAcceptance.sha !== candidate.sha) return false;
  if (promotionQueue(context.queue ?? [candidate], candidate.repositoryId, candidate.targetBranch)[0]?.candidateId !== candidate.candidateId) return false;
  return findingsCanPromote(candidate, { ...context, bindingDigest: bindingDigest(binding) });
}
