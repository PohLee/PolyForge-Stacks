import path from 'node:path';
import { compareBaseline, normalizePolicy, planDispatch, previewPolicy, sha256 } from '../shared/adlc/scheduling/index.mjs';
import { readDocument, readEvents, readSchedulingLedger, schedulingRoot, withLocks, writeDocument } from './scheduler-store.mjs';

const safeId = (value, label) => {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value))
    throw new Error(`Invalid ${label}`);
  return value;
};

// Snapshot construction is read-only: in particular it does not expire leases or
// change occupancy. Missing or damaged policy cannot authorize dispatch.
export function schedulingSnapshot({ project, deliveryKey, custody, now = new Date().toISOString() } = {}) {
  const root = schedulingRoot(project);
  const delivery = deliveryKey ? path.join(root, 'deliveries', safeId(deliveryKey, 'delivery key')) : null;
  const read = () => {
  const policyHead = readDocument(path.join(root, 'policy', 'head.json'));
  const policy = normalizePolicy(policyHead?.policy ?? {});
  const state = delivery ? readDocument(path.join(delivery, 'state.json'), {}) : {};
  const ledger = readSchedulingLedger({ project, custody }).entries;
  return { policy, policyUnverifiable: !policyHead?.policy, writerLease: state.writerLease, legacyDispatchers: state.legacyDispatchers, // Delivery state is agent-writable and cannot attest its own eligibility.
    eligibility: undefined, ledger, requests: state.requests ?? [], pools: state.pools ?? [],
    capabilities: state.capabilities, shares: state.shares, hostId: state.hostId,
    now, delivery: state, events: delivery ? readEvents(path.join(delivery, 'events.jsonl')) : [] };
  };
  // A custody-backed snapshot participates in the same lock order as admission
  // and handoff. Legacy read-only preview retains its existing behavior.
  return custody ? withLocks([root, path.join(root, 'capacity'), ...(delivery ? [delivery] : [])], read) : read();
}

export function schedulerStatus(opts = {}) {
  const snapshot = schedulingSnapshot(opts);
  const decision = planDispatch(snapshot);
  return { ...decision, policy: snapshot.policy, candidates: snapshot.delivery.candidates ?? [],
    hostRequests: snapshot.delivery.hostRequests ?? [],
    // A reservation is already a capacity hold, even before it is sent. An
    // exit does not release that hold and release does not settle its cost.
    // Unknown states also fail closed when deciding whether to freeze. This
    // host cannot yet authenticate cost settlement, so a serialized claim of
    // reconciliation must not clear a commitment.
    unsettled: snapshot.ledger.filter(entry => entry.deliveryKey === opts.deliveryKey &&
      (entry.state !== 'released' || entry.commitment != null)),
    stateDigest: sha256({ policy: snapshot.policy, delivery: snapshot.delivery,
      ledger: snapshot.ledger, events: snapshot.events }) };
}

export function previewSchedule({ project, deliveryKey, policy, baseline, proposal, mappings, now, custody } = {}) {
  const snapshot = schedulingSnapshot({ project, deliveryKey, now, custody });
  const effects = previewPolicy(snapshot.policy, policy ?? snapshot.policy, snapshot);
  const decision = planDispatch({ ...snapshot, policy: effects.policy });
  return { ...effects, decision, ...(baseline || proposal ? { baseline: compareBaseline({ baseline, proposal, mappings }) } : {}) };
}

// Delivery state mutations are serialized with admission, using the same lock
// order as other scheduler scopes. Checkpoints never release capacity.
function mutateDelivery({ project, deliveryKey }, change) {
  const root = schedulingRoot(project);
  const delivery = path.join(root, 'deliveries', safeId(deliveryKey, 'delivery key'));
  return withLocks([root, path.join(root, 'capacity'), delivery], () => {
    const file = path.join(delivery, 'state.json');
    const current = readDocument(file, { revision: 0 });
    const next = structuredClone(current);
    const result = change(next);
    next.revision = current.revision + 1;
    writeDocument(file, next, current.revision);
    return result;
  });
}

export function requestSchedule(opts, request) {
  return mutateDelivery(opts, state => {
    safeId(request?.requestId, 'request id');
    if (!request.projectId || !request.ticketId || !request.role || request.deliveryKey !== opts.deliveryKey)
      throw new Error('Request requires project, ticket, role and matching delivery');
    state.requests ??= [];
    if (state.requests.some(item => item.requestId === request.requestId)) throw new Error('Duplicate request');
    state.requests.push(structuredClone(request));
    return { request: structuredClone(request) };
  });
}

export function checkpointSchedule(opts, checkpoint) {
  return mutateDelivery(opts, state => {
    safeId(checkpoint?.entryId, 'entry id');
    const entry = readSchedulingLedger({ project: opts.project, custody: opts.custody }).entries.find(item => item.entryId === checkpoint.entryId);
    if (!entry || entry.deliveryKey !== opts.deliveryKey || entry.state !== 'running')
      throw new Error('Running parent entry required');
    if (typeof checkpoint.token !== 'string' || !checkpoint.token || checkpoint.ledgerDigest !== sha256(state.completionLedger ?? {}))
      throw new Error('checkpoint_stale');
    state.checkpoints ??= {};
    if (state.checkpoints[checkpoint.entryId]) throw new Error('Checkpoint already exists');
    state.checkpoints[checkpoint.entryId] = structuredClone(checkpoint);
    return { checkpoint: structuredClone(checkpoint) };
  });
}

export function resumeSchedule(opts, data) {
  return mutateDelivery(opts, state => {
    safeId(data?.entryId, 'entry id');
    const entry = readSchedulingLedger({ project: opts.project, custody: opts.custody }).entries.find(item => item.entryId === data.entryId);
    if (!entry || entry.deliveryKey !== opts.deliveryKey || entry.state !== 'released' || entry.releaseCause !== 'exit_confirmed')
      throw new Error('Confirmed parent exit required');
    const checkpoint = state.checkpoints?.[data.entryId];
    if (!checkpoint || checkpoint.token !== data.token || checkpoint.ledgerDigest !== sha256(state.completionLedger ?? {}))
      throw new Error('checkpoint_stale');
    const request = data.request;
    safeId(request?.requestId, 'request id');
    if (request.deliveryKey !== opts.deliveryKey || !request.projectId || !request.ticketId || request.role !== 'lead-resume')
      throw new Error('Resume requires a matching lead-resume request');
    state.requests ??= [];
    if (state.requests.some(item => item.requestId === request.requestId)) throw new Error('Duplicate request');
    state.requests.push({ ...structuredClone(request), class: request.class === 'signoff' ? 'signoff' : 'unlocks-dependencies' });
    delete state.checkpoints[data.entryId];
    return { request: state.requests.at(-1) };
  });
}




