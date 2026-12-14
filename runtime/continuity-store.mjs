import path from 'node:path';
import { commonRoot } from './project-path.mjs';
import { withLocks, readDocument, writeDocument } from './scheduler-store.mjs';
import { sha256 } from '../shared/adlc/scheduling/index.mjs';
import { acquireOwner, advanceOwner, assertWriter, createEvent, eventDigest, foldDelivery, verifyEvents, isCanonicalEventTime } from '../shared/adlc/continuity/index.mjs';

export const continuityRoot = project => path.join(commonRoot(project), '.polyforge', 'local', 'continuity');
export function deliveryDirectory(project, deliveryKey) {
  if (typeof deliveryKey !== 'string' || !deliveryKey || deliveryKey === '.' || deliveryKey === '..' || /[\\/]/.test(deliveryKey)) throw new Error('Invalid delivery key');
  return path.join(continuityRoot(project), 'deliveries', deliveryKey);
}
const ledgerFile = dir => path.join(dir, 'ledger.json');
function readLedger(dir) {
  const ledger = readDocument(ledgerFile(dir));
  if (!ledger) throw new Error('Continuity delivery does not exist');
  verifyEvents(ledger.binding, ledger.events);
  return ledger;
}
export function initializeDelivery(dir, binding, contender) {
  return withLocks([dir], () => {
    if (readDocument(ledgerFile(dir))) throw new Error('Continuity delivery already exists');
    if (!binding?.deliveryId || !contender?.instanceId || !contender?.sessionId) throw new Error('Invalid delivery owner');
    const ledger = { revision: 1, binding, owner: { writerInstanceId: contender.instanceId, sessionId: contender.sessionId, epoch: 1, revision: 1, state: 'active' }, events: [] };
    writeDocument(ledgerFile(dir), ledger, 0);
    return ledger;
  });
}
export function readDelivery(dir, policy = {}) {
  const ledger = readLedger(dir);
  return { ...ledger, state: foldDelivery(ledger.events, ledger.binding, policy) };
}
export function appendContinuityEvent(dir, expected, instanceId, event, policy = {}) {
  return withLocks([dir], () => {
    const ledger = readLedger(dir);
    assertWriter(ledger.owner, expected, instanceId);
    if (!isCanonicalEventTime(event.at)) throw new Error('Invalid continuity event timestamp');
    const prior = ledger.events.find(row => row.eventId === event.eventId);
    if (prior) {
      if (prior.digest === event.digest && eventDigest(event) === event.digest) return { status: 'duplicate', event: prior, owner: ledger.owner };
      const key = sha256([event.eventId, event]).slice(7);
      writeDocument(path.join(dir, 'quarantine', `${key}.json`), { revision: 1, reasonCode: 'event_conflict', prior, incoming: event });
      return { status: 'event_conflict', reasonCode: 'event_conflict', owner: ledger.owner };
    }
    if (event.epoch !== ledger.owner.epoch || typeof event.type !== 'string' || event.type.startsWith('owner.') || event.type.startsWith('handoff.')) throw new Error('Invalid continuity event epoch or type');
    foldDelivery([...ledger.events, event], ledger.binding, policy);
    const owner = advanceOwner(ledger.owner, expected, instanceId);
    writeDocument(ledgerFile(dir), { ...ledger, revision: ledger.revision + 1, owner, events: [...ledger.events, event] }, ledger.revision);
    return { status: 'appended', event, owner };
  });
}
export function takeOwnership(dir, expected, contender, { eventId, at, actor, authorizeTakeover, ...policy }) {
  return withLocks([dir], () => {
    const ledger = readLedger(dir);
    const owner = acquireOwner(ledger.owner, expected, contender, authorizeTakeover);
    if (owner.revision === ledger.owner.revision) return { status: 'confirmed', owner };
    if (ledger.events.some(event => event.eventId === eventId)) throw new Error('event_conflict');
    const event = createEvent({ binding: ledger.binding, events: ledger.events, eventId, type: 'owner.acquire', epoch: owner.epoch, at, actor,
      body: { contender, expected, epoch: owner.epoch, revision: owner.revision } });
    foldDelivery([...ledger.events, event], ledger.binding, policy);
    writeDocument(ledgerFile(dir), { ...ledger, revision: ledger.revision + 1, owner, events: [...ledger.events, event] }, ledger.revision);
    return { status: 'acquired', owner, event };
  });
}

// Constructed by the host, with export and verification services outside the
// request. Projection failures never turn a committed ledger action into a
// reported failure that callers might retry as a new action.
export function createContinuityHost({ dir, exportService, policy = {}, authorizeTakeover }) {
  if (!dir) throw new Error('Continuity directory required');
  function exportAfter(result) {
    if (!['appended', 'duplicate', 'acquired', 'confirmed'].includes(result.status)) return result;
    let exportStatus;
    try {
      exportStatus = typeof exportService?.publish === 'function'
        ? exportService.publish({ epoch:result.owner.epoch, revision:result.owner.revision })
        : { status:'unavailable', reason:'private_vault_unavailable' };
      if (!exportStatus || typeof exportStatus.then === 'function' || !['in_sync','out_of_sync','unavailable'].includes(exportStatus.status)) exportStatus = { status:'out_of_sync', reason:'invalid_export_service' };
    } catch (error) { exportStatus = { status:error.code === 'private_vault_unavailable' ? 'unavailable' : 'out_of_sync', reason:error.code ?? 'export_failed' }; }
    return { ...result, exportStatus };
  }
  return Object.freeze({
    append(expected, instanceId, event) { return exportAfter(appendContinuityEvent(dir, expected, instanceId, event, policy)); },
    takeover(expected, contender, { eventId, at, actor }) {
      return exportAfter(takeOwnership(dir, expected, contender, { eventId, at, actor, authorizeTakeover, ...policy }));
    },
  });
}

// These views are derived from the verified ledger; the TSV is never an authority.
export async function continuityViews(dir, { scope, generatedAt, viewer, canView, snapshotState, matrixBundle, matrixTrust, matrixExpected, ...policy } = {}) {
  const ledger = readDelivery(dir, policy);
  const { buildExport, decisionChain, buildSnapshot, verifyMatrixBundle } = await import('../shared/adlc/continuity/index.mjs');
  const rows = ledger.state.decisionHistory;
  const decisions = scope ? buildExport(rows, { deliveryId: ledger.binding.deliveryId, scope, decisionChainDigest: decisionChain(ledger.events).decisionChainDigest, generatedAt, canView }) : null;
  const matrix = matrixBundle ? verifyMatrixBundle(matrixBundle, matrixTrust, matrixExpected) : null;
  const snapshot = snapshotState ? buildSnapshot(snapshotState, viewer, generatedAt) : null;
  return { decisions, matrix, snapshot };
}
