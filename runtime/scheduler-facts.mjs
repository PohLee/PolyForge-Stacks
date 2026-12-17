import { createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { canonical, deriveEligibility, sha256 } from '../shared/adlc/scheduling/index.mjs';
import { sameProjectPath } from './project-path.mjs';

export const schedulingFactsMessage = claims => canonical({ purpose: 'polyforge-scheduling-facts-v1', claims });

// Only independently signed attestor observations are converted into kernel
// facts; the delivery state and serialized eligibility are never authorities.
export function verifiedSchedulingFacts({ project, deliveryKey, checkpointDigest, plan, planRevision, pin, proposalPack, projectConfig, deliveryLimits, requests, entries, receipt, now, authorityFile }) {
  const file = authorityFile ?? process.env.POLYFORGE_AUTHORITY;
  if (!path.isAbsolute(file ?? '')) throw new Error('authority_unavailable');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  if (!sameProjectPath(project, config.project)) throw new Error('authority_project_mismatch');
  const keys = (config.keys ?? []).filter(k => k.id === receipt?.keyId);
  const claims = receipt?.claims, digest = sha256(plan);
  if (keys.length !== 1 || keys[0].kind !== 'attestor' || !Array.isArray(keys[0].roles) || !keys[0].roles.includes('evidence-attestor') || typeof receipt?.signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(receipt.signature) || !claims || claims.checkpointCommitted !== true || claims.project !== project || claims.deliveryKey !== deliveryKey || claims.checkpointDigest !== checkpointDigest || claims.planDigest !== digest || claims.planRevision !== planRevision || claims.graphDigest !== pin.graphDigest || !Number.isFinite(Date.parse(claims.expiresAt)) || Date.parse(claims.expiresAt) <= Date.parse(now)) throw new Error('scheduler_facts_unverified');
  try {
    const key = createPublicKey(keys[0].publicKey);
    if (key.asymmetricKeyType !== 'ed25519' || !verify(null, Buffer.from(schedulingFactsMessage(claims)), key, Buffer.from(receipt.signature, 'base64'))) throw new Error('signature');
  } catch { throw new Error('scheduler_facts_unverified'); }
  if (![claims.completedIds, claims.promotedIds, claims.accessibleIds, claims.impacts, claims.seats].every(Array.isArray)) throw new Error('scheduler_facts_incomplete');
  if (typeof claims.leadExecutionId !== 'string' || !claims.leadExecutionId) throw new Error('lead_identity_missing');
  if (typeof claims.leadActorId !== 'string' || !claims.leadActorId) throw new Error('lead_identity_missing');
  // Isolated legacy dispatchers need explicit occupancy accounting, which this
  // adapter does not yet provide.
  if (claims.legacyDispatchers !== 'drained') throw new Error('legacy_snapshot_insufficient');
  const approvedTicket = ticket => ({...ticket,writes:ticket.writes === undefined ? [] : ticket.writes});
  const activeTickets = entries.filter(e => !['released', 'exited'].includes(e.state)).map(e => plan.tickets.find(t => t.id === e.ticketId)).filter(Boolean).map(approvedTicket);
  const result = {}, assignments = {};
  for (const request of requests) {
    const impact = claims.impacts.find(item => item.ticketId === request.ticketId);
    const matchingSeats = claims.seats.filter(item => item.requestId === request.requestId);
    const seat = matchingSeats.length === 1 ? matchingSeats[0] : null;
    const inventory = seat?.actor !== claims.leadActorId && (config.models ?? []).some(row => row.agentId === seat?.actor && row.model === seat?.model && row.vendor === seat?.vendor && row.seats?.includes(request.role));
    if (inventory) assignments[request.requestId] = { actor: seat.actor, model: seat.model, vendor: seat.vendor };
    result[request.requestId] = deriveEligibility({ request, plan, facts: {
      binding: { requestId: request.requestId, ticketId: request.ticketId, projectId: request.projectId, planDigest: digest, planRevision, graphDigest: pin.graphDigest },
      approvedPlan: { revision: planRevision, digest, baselineDigest: digest }, pin, proposalPack, projectConfig, deliveryLimits,
      impact, completedIds: claims.completedIds, promotedIds: claims.promotedIds, accessibleIds: claims.accessibleIds,
      activeTickets: [...activeTickets, ...requests.filter(other => other.requestId !== request.requestId).map(other => plan.tickets.find(t => t.id === other.ticketId)).filter(Boolean).map(approvedTicket)],
      seat: inventory ? { requestId: request.requestId, planDigest: digest, graphDigest: pin.graphDigest, status: 'available' } : null,
      candidate: null, evidence: [], runnerResults: [],
    } });
  }
  return { eligibility: result, assignments, leadExecutionId: claims.leadExecutionId, leadActorId: claims.leadActorId, legacyDispatchers: claims.legacyDispatchers };
}
