import path from 'node:path';
import { readCheckpoint } from './engine.mjs';
import { deliveryDirectory } from './continuity-store.mjs';
import { projectPath } from './project-path.mjs';
import { readDocument, readSchedulingLedger, schedulingRoot, withLocks } from './scheduler-store.mjs';
import { schedulingOperationSigningMessage, verifySchedulingOperation } from './scheduler-authority.mjs';
import { verifiedSchedulingFacts } from './scheduler-facts.mjs';
import { assertWriter, foldDelivery, verifyEvents } from '../shared/adlc/continuity/index.mjs';
import { compareBaseline, extractObligations, normalizePolicy, planDispatch, plannedCandidateObligations, resolveBaseline, sha256 } from '../shared/adlc/scheduling/index.mjs';
import { reduce as reduceLedger } from '../shared/adlc/scheduling/ledger.mjs';

const fail = code => { throw new Error(code); };
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value);

// All mutable facts are read inside the same locks used by handoff. The
// checkpoint checksum is only corruption detection: the owner signature below
// authenticates its digest, and attestor signatures authenticate execution facts.
function checkpoint({ project, runId, releaseRoot }) {
  const loaded = readCheckpoint({ project, runId, releaseRoot }), { state, definition, graph } = loaded;
  if (state.approvalMode === 'harness' || !['assisted', 'autonomous', 'manual'].includes(state.mode)) fail('signed_checkpoint_required');
  const record = state.artifacts?.technical_tickets, plan = record?.value, settings = state.schedulingProposal;
  if (!state.completed?.['plan-tickets'] || record?.nodeId !== 'plan-tickets' || !plan || !Number.isSafeInteger(plan.version) || !settings?.policy || !Array.isArray(settings.pools) || !settings.projectConfig || !settings.deliveryLimits) fail('approved_plan_checkpoint_required');
  const pin = { packId: definition.id, packVersion: definition.version, graphId: graph.id, graphVersion: graph.version, graphDigest: sha256(graph) };
  const source = resolveBaseline({ pin });
  if (source.status !== 'resolved') fail(source.reason ?? 'baseline_unprovable');
  const baseline = { ...source.baseline, plan, projectConfig: settings.projectConfig, deliveryLimits: settings.deliveryLimits };
  const proposal = { pack: definition, graphId: graph.id, graphVersion: graph.version, plan, projectConfig: settings.projectConfig, deliveryLimits: settings.deliveryLimits };
  const mappings = extractObligations(baseline).map(({ id }) => ({ baseline: id, target: id, claim: id === 'contract:graphTopology' ? 'stronger' : 'equal' }));
  const report = compareBaseline({ baseline, proposal, mappings }), obligations = plannedCandidateObligations(plan);
  if (report.status !== 'accept' || obligations.status !== 'planned') fail('baseline_rejected');
  const policy = normalizePolicy(settings.policy), planDigest = sha256(plan);
  const approvalPin = sha256({ planDigest, pin, definitionDigest: state.definitionDigest, policy, pools: settings.pools, projectConfig: settings.projectConfig, deliveryLimits: settings.deliveryLimits });
  return { state, definition, plan, settings, pin, report, obligations, checkpointDigest: sha256(state), planDigest, policy, approvalPin };
}

function context(opts, action, ledger, owner, cp, payload) {
  const { operation, caller } = opts;
  if (!caller?.actor || !caller.executionId || !caller.session) fail('trusted_caller_required');
  const binding = { action, project: projectPath(opts.project), deliveryKey: opts.deliveryKey, runId: opts.runId,
    requestId: null, entryId: null, epoch: owner.epoch, revision: ledger.revision, planDigest: cp.planDigest,
    candidateDigest: null, actor: caller.actor, executionId: caller.executionId, session: caller.session,
    model: null, vendor: null, nonce: operation?.nonce };
  const result = verifySchedulingOperation({ operation, signature: opts.signature, payload, profile: opts.profile,
    context: { binding, usedNonces: ledger.operations.map(row => row.nonce), now: new Date().toISOString() } });
  if (!result.ok) fail(result.reason);
  return result;
}

function transaction(opts, action) {
  if (!validId(opts.deliveryKey) || !validId(opts.runId) || !opts.project || !opts.custody || !opts.instanceId || !opts.expected) fail('scheduler_context_required');
  const project = projectPath(opts.project), root = schedulingRoot(project), capacity = path.join(root, 'capacity'), delivery = path.join(root, 'deliveries', opts.deliveryKey), continuity = deliveryDirectory(project, opts.deliveryKey);
  return withLocks([root, capacity, delivery, continuity], () => {
    const ownerLedger = readDocument(path.join(continuity, 'ledger.json'));
    if (!ownerLedger || ownerLedger.binding?.deliveryKey !== opts.deliveryKey) fail('continuity_delivery_missing');
    verifyEvents(ownerLedger.binding, ownerLedger.events);
    const owner = assertWriter(ownerLedger.owner, opts.expected, opts.instanceId);
    const writer = foldDelivery(ownerLedger.events, ownerLedger.binding, opts.continuityPolicy).delivery.writer;
    if (writer && (writer.instanceId !== owner.writerInstanceId || writer.epoch !== owner.epoch || writer.mode !== owner.state)) fail('owner_projection_mismatch');
    const snapshot = readSchedulingLedger({ project, custody: opts.custody, required: true }), ledger = snapshot.document;
    const cp = checkpoint({ project, runId: opts.runId, releaseRoot: opts.releaseRoot });
    const opDigest = sha256(schedulingOperationSigningMessage(opts.operation));
    const previous = ledger.operations.find(row => row.nonce === opts.operation.nonce);
    if (previous) {
      if (previous.operationDigest !== opDigest || previous.signatureDigest !== sha256(opts.signature)) fail('nonce_replayed');
      return { ...structuredClone(previous.result), duplicate: true };
    }
    const requestIds = action === 'plan' ? opts.requestIds : [];
    const deliveryState = readDocument(path.join(delivery, 'state.json'), {});
    if (!Array.isArray(requestIds) || new Set(requestIds).size !== requestIds.length || requestIds.some(id => !validId(id))) fail('invalid_request_ids');
    const requests = requestIds.map(id => (deliveryState.requests ?? []).find(r => r.requestId === id));
    if (requests.some(r => !r || r.deliveryKey !== opts.deliveryKey || r.projectId !== ownerLedger.binding.projectId || !validId(r.ticketId) || r.role !== 'development' || !cp.plan.tickets.some(t => t.id === r.ticketId))) fail('invalid_request');
    if (requests.some(r => r.groupId && (deliveryState.requests ?? []).some(other => other.groupId === r.groupId && !requestIds.includes(other.requestId)))) fail('coupled_group_incomplete');
    if (requests.some(r => r.groupSize != null && (!r.groupId || !Number.isSafeInteger(r.groupSize) || r.groupSize < 1 || requests.filter(other => other.groupId === r.groupId).length !== r.groupSize))) fail('coupled_group_incomplete');
    for (const group of cp.plan.groups ?? []) {
      if (!Array.isArray(group.members) || !group.members.length || group.members.some(id => !cp.plan.tickets.some(ticket => ticket.id === id)) || new Set(group.members).size !== group.members.length) fail('coupled_group_incomplete');
      const selected = requests.filter(r => group.members.includes(r.ticketId));
      if (selected.length && (selected.length !== group.members.length || !selected[0].groupId || selected.some(r => r.groupId !== selected[0].groupId))) fail('coupled_group_incomplete');
    }
    if (new Set(requests.map(r => r.ticketId)).size !== requests.length || requests.some(r => snapshot.entries.some(e => e.requestId === r.requestId || e.deliveryKey === opts.deliveryKey && e.ticketId === r.ticketId && e.state !== 'released'))) fail('request_already_reserved');
    // Combine approved and explicitly requested groups transitively. This is
    // derived after validating the signed payload, not a caller assertion.
    const components = requests.map((_, i) => i);
    const root = i => { while (components[i] !== i) i = components[i]; return i; };
    const join = (a, b) => { components[root(b)] = root(a); };
    for (let i = 0; i < requests.length; i++) for (let j = 0; j < i; j++) if (requests[i].groupId && requests[i].groupId === requests[j].groupId) join(i, j);
    for (const members of cp.obligations.coupledGroups) {
      const selected = requests.map((r, i) => members.includes(r.ticketId) ? i : -1).filter(i => i !== -1);
      if (selected.length && selected.length !== members.length) fail('coupled_group_incomplete');
      for (const i of selected.slice(1)) join(selected[0], i);
    }
    const dispatchRequests = requests.map((r, i) => {
      const component = root(i), size = requests.filter((_, j) => root(j) === component).length;
      return { ...r, groupId:`approved-component:${component}`, groupSize:size };
    });
    const payload = { checkpointDigest: cp.checkpointDigest, planDigest: cp.planDigest, policyDigest: sha256(cp.policy), requests };
    const verified = context(opts, action, ledger, owner, cp, payload);
    let decision = null, verifiedFacts;
    if (action === 'enable') {
      if (ledger.enabled?.[opts.deliveryKey]) fail('already_enabled');
      verifiedFacts = verifiedSchedulingFacts({ project, deliveryKey: opts.deliveryKey, checkpointDigest: cp.checkpointDigest, plan: cp.plan, planRevision: cp.plan.version, pin: cp.pin, proposalPack: cp.definition, projectConfig: cp.settings.projectConfig, deliveryLimits: cp.settings.deliveryLimits, requests: [], entries: snapshot.entries, receipt: opts.factsReceipt, now: new Date().toISOString() });
    } else {
      const enabled = ledger.enabled?.[opts.deliveryKey];
      if (!enabled || enabled.approvalPin !== cp.approvalPin || enabled.epoch !== owner.epoch) fail('scheduler_enable_stale');
      if (!requests.length) fail('requests_required');
      const now = new Date().toISOString();
      const knownStates = ['reserved', 'sent', 'starting', 'running', 'cancel-pending', 'unknown', 'settled-abandoned', 'never-started-proved', 'exited', 'released'];
      if (snapshot.entries.some(entry => !knownStates.includes(entry.state))) fail('occupancy_unverifiable');
      // Exit is evidence for a later release, not itself a capacity release.
      const occupancy = snapshot.entries.map(entry => entry.state === 'exited' ? { ...entry, state: 'unknown' } : entry);
      const facts = verifiedSchedulingFacts({ project, deliveryKey: opts.deliveryKey, checkpointDigest: cp.checkpointDigest, plan: cp.plan, planRevision: cp.plan.version, pin: cp.pin, proposalPack: cp.definition, projectConfig: cp.settings.projectConfig, deliveryLimits: cp.settings.deliveryLimits, requests, entries: occupancy, receipt: opts.factsReceipt, now });
      if (facts.leadExecutionId !== enabled.leadExecutionId || facts.leadActorId !== enabled.leadActorId) fail('lead_identity_changed');
      verifiedFacts = facts;
      const pools = cp.settings.pools.map(pool => {
        const bySource = new Map();
        for (const observation of [...(pool.observations ?? []), ...(ledger.poolObservations ?? []).filter(o => o.pool === pool.poolId)]) {
          const prior = bySource.get(observation.source);
          if (prior && Date.parse(prior.observedAt) === Date.parse(observation.observedAt) && sha256(prior) !== sha256(observation)) fail('conflicting_cost_observation');
          if (!prior || Date.parse(observation.observedAt) > Date.parse(prior.observedAt)) bySource.set(observation.source, observation);
        }
        return { ...pool, observations:[...bySource.values()], startLog:[...(pool.startLog ?? []), ...(ledger.poolStarts ?? []).filter(start => start.pool === pool.poolId)] };
      });
      decision = planDispatch({ policy: cp.policy, writerLease: true, legacyDispatchers: facts.legacyDispatchers, ledger: occupancy, requests: dispatchRequests, eligibility: facts.eligibility, pools, now });
      // Commit an entire coupled group or none; the kernel has already enforced
      // group atomicity and all reservations are written in one custody CAS.
    }
    const next = structuredClone(ledger); next.revision++;
    next.enabled ??= {};
    if (action === 'enable') next.enabled[opts.deliveryKey] = { checkpointDigest: cp.checkpointDigest, approvalPin: cp.approvalPin, planDigest: cp.planDigest, policyDigest: sha256(cp.policy), pin: cp.pin, epoch: owner.epoch, leadExecutionId: verifiedFacts.leadExecutionId, leadActorId: verifiedFacts.leadActorId, approval: { operation: opts.operation, signature: opts.signature }, obligations: cp.obligations };
    else next.entries.push(...decision.reservations.map(entry => ({ ...entry, ...verifiedFacts.assignments[entry.requestId], runId: opts.runId, planDigest: cp.planDigest, candidateDigest: null, reservedAt: new Date().toISOString(), everStarted: false, releaseCount: 0 })));
    const result = { status: action === 'enable' ? 'enabled' : 'planned', revision: next.revision, ...(decision ? { decision } : {}) };
    next.intents.push({ action, deliveryKey: opts.deliveryKey, revision: next.revision, operationDigest: verified.operationDigest, reservations: decision?.reservations.map(e => e.entryId) ?? [] });
    next.operations.push({ nonce: verified.nonce, operationDigest: verified.operationDigest, signatureDigest: sha256(opts.signature), result });
    // The kernel may leave optional fields undefined; the authoritative JSON
    // document must have the same representation before and after a reload.
    if (opts.custody.compareAndCommit(ledger.revision, JSON.parse(JSON.stringify(next))) !== true) fail('scheduler_commit_conflict');
    return result;
  });
}

export const enableScheduling = opts => transaction(opts, 'enable');
export const admitScheduling = opts => transaction(opts, 'plan');

// Host caller and custody are constructed out of band. The signed envelope is
// a receipt, never a source of caller identity or a verifier implementation.
function lifecycle(opts, action) {
  if (!validId(opts.deliveryKey) || !validId(opts.runId) || !validId(opts.entryId) || !opts.project || !opts.custody || !opts.instanceId || !opts.expected || !opts.caller) fail('scheduler_context_required');
  const project = projectPath(opts.project), root = schedulingRoot(project), capacity = path.join(root, 'capacity'), delivery = path.join(root, 'deliveries', opts.deliveryKey), continuity = deliveryDirectory(project, opts.deliveryKey);
  return withLocks([root, capacity, delivery, continuity], () => {
    const ownerLedger = readDocument(path.join(continuity, 'ledger.json'));
    if (!ownerLedger || ownerLedger.binding?.deliveryKey !== opts.deliveryKey) fail('continuity_delivery_missing');
    verifyEvents(ownerLedger.binding, ownerLedger.events);
    const owner = assertWriter(ownerLedger.owner, opts.expected, opts.instanceId);
    const writer = foldDelivery(ownerLedger.events, ownerLedger.binding, opts.continuityPolicy).delivery.writer;
    if (writer && (writer.instanceId !== owner.writerInstanceId || writer.epoch !== owner.epoch || writer.mode !== owner.state)) fail('owner_projection_mismatch');
    const snapshot = readSchedulingLedger({ project, custody: opts.custody, required: true }), ledger = snapshot.document;
    const entry = ledger.entries.find(e => e.entryId === opts.entryId && e.deliveryKey === opts.deliveryKey && e.runId === opts.runId);
    const enabled = ledger.enabled?.[opts.deliveryKey];
    if (!entry || !enabled || enabled.epoch !== owner.epoch || entry.planDigest !== enabled.planDigest) fail('entry_unavailable');
    const opDigest = sha256(schedulingOperationSigningMessage(opts.operation));
    const prior = ledger.operations.find(row => row.nonce === opts.operation.nonce);
    if (prior) {
      if (prior.operationDigest !== opDigest || prior.signatureDigest !== sha256(opts.signature)) fail('nonce_replayed');
      return { ...structuredClone(prior.result), duplicate: true };
    }
    const caller = opts.caller, now = new Date().toISOString();
    if (!caller.actor || !caller.executionId || !caller.session || !caller.model || !caller.vendor || caller.actor !== entry.actor || caller.model !== entry.model || caller.vendor !== entry.vendor) fail('trusted_caller_mismatch');
    const binding = { action, project, deliveryKey:opts.deliveryKey, runId:opts.runId, requestId:entry.requestId, entryId:entry.entryId,
      epoch:owner.epoch, revision:ledger.revision, planDigest:entry.planDigest, candidateDigest:entry.candidateDigest ?? null,
      actor:caller.actor, executionId:caller.executionId, session:caller.session, model:caller.model, vendor:caller.vendor, nonce:opts.operation.nonce };
    const hostContext = { binding, usedNonces:ledger.operations.map(row => row.nonce), now, entry, leadExecutionId:enabled.leadExecutionId, leadActorId:enabled.leadActorId };
    const verifyReceipt = () => verifySchedulingOperation({ operation:opts.operation, signature:opts.signature, payload:opts.payload, profile:opts.profile, context:hostContext });
    const verified = verifyReceipt();
    if (!verified.ok) fail(verified.reason);
    if (action === 'start' && ledger.entries.some(other => other.entryId !== entry.entryId && (other.everStarted === true || other.startedAt) && (other.executionId === caller.executionId || other.session === caller.session))) fail('execution_already_started');
    if (!opts.payload || typeof opts.payload !== 'object' || Array.isArray(opts.payload)) fail('invalid_receipt_payload');
    if (action !== 'reconcile' && Object.keys(opts.payload).length !== 0) fail('invalid_receipt_payload');
    let proof;
    if (action === 'reconcile') {
      const noCharge = opts.payload.noCharge === true && Object.keys(opts.payload).length === 1;
      const observation = opts.payload.observation;
      const accounted = opts.payload.accountsForEntry === true && Object.keys(opts.payload).length === 2 && observation && typeof observation === 'object' && !Array.isArray(observation);
      if (!noCharge && !accounted) fail('invalid_cost_receipt');
      if (accounted) {
        const observed = Date.parse(observation.observedAt), released = Date.parse(entry.releasedAt), current = Date.parse(now);
        if (entry.commitment?.basis !== 'provider' || observation.pool !== entry.pool || observation.unit !== entry.commitment.unit || typeof observation.source !== 'string' || !observation.source || !Number.isFinite(observed) || !Number.isFinite(released) || observed <= released || observed > current || !Number.isSafeInteger(observation.ttlMs) || observation.ttlMs <= 0 || observed + observation.ttlMs <= current || !Number.isFinite(observation.value) || !Number.isFinite(observation.total) || observation.value < 0 || observation.total <= 0 || observation.value > observation.total) fail('invalid_cost_observation');
      }
      proof = { kind:'cost-reconciled', entryId:entry.entryId, ...(noCharge ? {noCharge:true} : {observation}) };
    } else proof = { kind:action === 'never-started' ? 'never-started' : action, entryId:entry.entryId };
    const next = structuredClone(ledger), target = next.entries.find(e => e.entryId === entry.entryId);
    if (action === 'start' || action === 'never-started') Object.assign(target, { actor:caller.actor, executionId:caller.executionId, session:caller.session });
    let reduced = { ledger:next.entries, events:next.reducerEvents ?? {} };
    // The reducer's evidence adapter re-verifies this exact signed operation;
    // no serialized flag or caller-provided verifier can authorize a proof.
    const verifyEvidence = ({ entry: checked, proof: checkedProof, kind }) => checked.entryId === entry.entryId && kind === proof.kind && JSON.stringify(checkedProof) === JSON.stringify(proof) && verifyReceipt().ok === true;
    const apply = event => { reduced = reduceLedger(reduced, event, { verifyEvidence }).state; };
    if (action === 'start') {
      if (target.state === 'reserved') apply({ eventId:`${verified.nonce}:sent`, type:'entry.sent', entryId:entry.entryId, at:now });
      apply({ eventId:`${verified.nonce}:started`, type:'entry.started', entryId:entry.entryId, at:now });
      reduced.ledger.find(e => e.entryId === entry.entryId).startedAt = now;
    } else if (action === 'exit' || action === 'never-started') {
      const cause = action === 'exit' ? 'exit_confirmed' : 'never_started_proved';
      apply({ eventId:`${verified.nonce}:proof`, type:`entry.${cause}`, entryId:entry.entryId, at:now, proof });
      apply({ eventId:`${verified.nonce}:release`, type:'entry.released', entryId:entry.entryId, at:now, cause });
    } else apply({ eventId:`${verified.nonce}:reconcile`, type:'entry.cost_reconciled', entryId:entry.entryId, at:now, proof });
    next.entries = reduced.ledger; next.reducerEvents = reduced.events; next.revision++;
    if (action === 'start') { next.poolStarts ??= []; next.poolStarts.push({ pool:entry.pool, at:now, startId:verified.nonce }); }
    if (action === 'reconcile' && proof.observation) {
      next.poolObservations ??= [];
      const previous = next.poolObservations.find(o => o.pool === proof.observation.pool && o.source === proof.observation.source);
      if (previous && Date.parse(previous.observedAt) >= Date.parse(proof.observation.observedAt)) fail('stale_cost_observation');
      next.poolObservations = next.poolObservations.filter(o => o.pool !== proof.observation.pool || o.source !== proof.observation.source);
      next.poolObservations.push(structuredClone(proof.observation));
    }
    const result = { status:action, revision:next.revision, entry:next.entries.find(e => e.entryId === entry.entryId) };
    next.intents.push({ action, deliveryKey:opts.deliveryKey, entryId:entry.entryId, revision:next.revision, operation:opts.operation, signature:opts.signature, payload:opts.payload, operationDigest:verified.operationDigest });
    next.operations.push({ nonce:verified.nonce, operationDigest:verified.operationDigest, signatureDigest:sha256(opts.signature), result });
    if (opts.custody.compareAndCommit(ledger.revision, JSON.parse(JSON.stringify(next))) !== true) fail('scheduler_commit_conflict');
    return result;
  });
}

export const confirmSchedulingStart = opts => lifecycle(opts, 'start');
export const confirmSchedulingExit = opts => lifecycle(opts, 'exit');
export const confirmSchedulingNeverStarted = opts => lifecycle(opts, 'never-started');
export const reconcileSchedulingCost = opts => lifecycle(opts, 'reconcile');
