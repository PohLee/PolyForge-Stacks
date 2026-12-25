import { isGitObjectId } from '../../adlc-creative-team/contracts/git-object-id.mjs';

const text = x => typeof x === 'string' && x.trim() !== '';
const refs = x => Array.isArray(x) && x.every(text) && new Set(x).size === x.length;
const proof = x => text(x?.path) && /^[0-9a-f]{64}$/.test(x.sha256);

export function readinessIndex(graph, inputs) {
  const snapshot = inputs?.projectReadiness;
  if (snapshot === undefined && inputs?.implementationPrerequisites === undefined) return;
  if (graph.id !== 'implementation' || !['0.1.13', '0.1.14', '0.1.15', '0.1.16', '0.1.17'].includes(graph.version) || snapshot?.version !== 1 ||
      !isGitObjectId(snapshot.baseCommit) || !proof(snapshot.catalog) || !Array.isArray(snapshot.entries) ||
      !refs(inputs.implementationPrerequisites)) throw new Error('Expected a pinned projectReadiness snapshot and explicit implementationPrerequisites on implementation@0.1.13, 0.1.14, 0.1.15, 0.1.16 or 0.1.17');
  const index = new Map();
  for (const entry of snapshot.entries) {
    if (!text(entry?.id) || index.has(entry.id) || !['ddl', 'capability'].includes(entry.kind) ||
        !['available', 'missing', 'deferred'].includes(entry.status) || !text(entry.owner) || !text(entry.trackingRef) ||
        !Array.isArray(entry.evidence) || !entry.evidence.length || !entry.evidence.every(proof))
      throw new Error('Invalid project readiness entry');
    index.set(entry.id, entry);
  }
  for (const id of inputs.implementationPrerequisites)
    if (!index.has(id)) throw new Error('Declare the shared prerequisite and its owner in the catalog: ' + id);
  return index;
}

export const readinessArtifacts = { 'assess-spike-readiness': 'spike_readiness', 'plan-tickets': 'technical_tickets',
  'build-tickets': 'completion_ledger', 'integrate-candidate': 'implementation_pr' };

export function checkReadinessArtifact(inputs, index, kind, record, plan) {
  if (kind === 'spike_readiness') {
    if (record?.baseCommit !== inputs.projectReadiness.baseCommit) throw new Error('Readiness must use the project catalog commit');
    for (const id of inputs.implementationPrerequisites) {
      const required = index.get(id);
      const actual = record.prerequisites?.find(item => item.capabilityId === id);
      const available = required.status === 'available';
      if (actual?.trackingRef !== required.trackingRef || actual.owner !== required.owner ||
          actual.status !== (available ? 'verified' : 'missing') || (!available && record.outcome !== 'blocked'))
        throw new Error('Readiness must preserve the shared prerequisite disposition and owner: ' + id);
    }
    return;
  }
  const reviewed = kind === 'technical_tickets' ? record : plan;
  if (reviewed?.baseCommit !== inputs.projectReadiness.baseCommit || reviewed?.catalogPath !== inputs.projectReadiness.catalog.path)
    throw new Error('Ticket plan must cite the same project readiness commit and catalog path');
  const tickets = reviewed.tickets;
  if (!Array.isArray(tickets)) throw new Error('Readiness checks require the reviewed ticket plan');
  const held = new Set();
  for (const ticket of tickets) {
    if (!refs(ticket.requires) || !refs(ticket.blockedPrerequisites)) throw new Error('Declare requires and blockedPrerequisites on each ticket');
    const missing = ticket.requires.filter(id => index.get(id)?.status !== 'available');
    if (missing.length !== ticket.blockedPrerequisites.length || !missing.every(id => ticket.blockedPrerequisites.includes(id)))
      throw new Error('Ticket must identify every missing, unknown or deferred prerequisite: ' + ticket.id);
    if (missing.length) held.add(ticket.id);
  }
  if (kind === 'technical_tickets') return;
  // Dependencies are an acyclic plan, but the submitted list need not be topologically sorted.
  for (const id of held) for (const ticket of tickets) if (ticket.blockedBy.includes(id)) held.add(ticket.id);
  if (kind === 'implementation_pr' && held.size) throw new Error('Resolve the held ticket prerequisites before integration');
  if (kind === 'completion_ledger') for (const id of held) {
    if (!record?.blocked?.some(row => row.ticketId === id) ||
        ['done','notDone','skipped','unverified'].some(group => record[group]?.some(row => row.ticketId === id)))
      throw new Error('A ticket with unresolved prerequisites must remain blocked: ' + id);
  }
}
