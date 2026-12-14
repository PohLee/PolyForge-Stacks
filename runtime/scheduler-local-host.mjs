import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { instanceId } from '../shared/adlc/continuity/index.mjs';
import { normalizePolicy, sha256 } from '../shared/adlc/scheduling/index.mjs';
import { deliveryDirectory, initializeDelivery, readDelivery } from './continuity-store.mjs';
import { readCheckpoint } from './engine.mjs';
import { projectPath } from './project-path.mjs';
import { schedulingOperationSigningMessage, schedulingPayloadDigest } from './scheduler-authority.mjs';
import { admitScheduling, confirmSchedulingExit, confirmSchedulingNeverStarted, confirmSchedulingStart, enableScheduling, reconcileSchedulingCost } from './scheduler-controller.mjs';
import { schedulingFactsMessage } from './scheduler-facts.mjs';
import { createLocalCustody } from './scheduler-local-custody.mjs';
import { localHostDirectory } from './scheduler-local-state.mjs';
import { readDocument, schedulingRoot } from './scheduler-store.mjs';

export { localHostDirectory };

// Owner-accepted local trust level. The host generates and holds the owner and
// observer signing keys itself, outside the workspace, and signs operations
// when the lead invokes a command. The signatures keep the controller's
// protocol intact (binding, nonces, replay, state checks). They do not prove a
// human approved the action or that an independent observer saw the execution;
// that rests on prompt policy, the append-only ledger and spot checks.
export const localProfile = { mode: 'signed', trustFileCustody: 'operator-protected', attestorKeyCustody: 'operator-protected' };
const OWNER = 'owner', OBSERVER = 'observer';
const FIXED_ISSUED = '2020-01-01T00:00:00.000Z', FIXED_EXPIRES = '2100-01-01T00:00:00.000Z';
const fail = code => { throw new Error(code); };


const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// Skip identical content (the common case), and retry the rename: Windows refuses
// it while another process has the destination open.
const atomicWrite = (file, text) => {
  if (existsSync(file)) { try { if (readFileSync(file, 'utf8') === text) return; } catch { /* rewrite below */ } }
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, text, { mode: 0o600 });
  for (let attempt = 0; ; attempt++) {
    try { renameSync(temp, file); return; } catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 40) { try { unlinkSync(temp); } catch { /* best effort */ } throw error; }
      sleep(5);
    }
  }
};

// The key is written whole to a temp file and linked into place, so no opener
// can see it partially written; link fails if another opener won, and both then
// read the winner's key.
function loadKey(file) {
  if (!existsSync(file)) {
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    try { linkSync(temp, file); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    finally { unlinkSync(temp); }
  }
  const privateKey = createPrivateKey(readFileSync(file, 'utf8'));
  return { privateKey, publicKey: createPublicKey(privateKey), publicPem: createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }) };
}

// `models` is the inventory of agents the lead may assign: { agentId, model,
// vendor, seats }. It is written to the authority file on every open.
export function openLocalHost({ project: input, home, models = [], releaseRoot } = {}) {
  const project = projectPath(input), dir = localHostDirectory(project, home);
  mkdirSync(dir, { recursive: true });
  const owner = loadKey(path.join(dir, 'owner.pem')), observer = loadKey(path.join(dir, 'observer.pem')), instance = loadKey(path.join(dir, 'instance.pem'));
  const custodyId = `local:${path.basename(dir)}`, authorityFile = path.join(dir, 'authority.json');
  const modelsFile = path.join(dir, 'models.json');
  if (models.length) atomicWrite(modelsFile, JSON.stringify(models));
  const inventory = existsSync(modelsFile) ? JSON.parse(readFileSync(modelsFile, 'utf8')) : [];
  atomicWrite(authorityFile, JSON.stringify({ project, scheduling: { enabled: true, custodyId },
    keys: [{ id: OWNER, kind: 'human', roles: ['human-owner'], publicKey: owner.publicPem },
      { id: OBSERVER, kind: 'attestor', roles: ['evidence-attestor'], publicKey: observer.publicPem }],
    models: inventory }));
  process.env.POLYFORGE_AUTHORITY = authorityFile;
  const custody = createLocalCustody({ dir: path.join(dir, 'custody'), id: custodyId });
  const selfInstance = instanceId(instance.publicKey);
  return build({ project, dir, custody, inventory, releaseRoot, owner, observer, selfInstance });
}

function build({ project, dir, custody, inventory, releaseRoot, owner, observer, selfInstance }) {
  const sig = (key, id, operation) => ({ keyId: id, signature: sign(null, Buffer.from(schedulingOperationSigningMessage(operation)), key.privateKey).toString('base64') });
  const nonceFor = parts => 'n' + sha256(parts).slice(7, 39);

  function delivery(runId, data) {
    const dir = deliveryDirectory(project, runId);
    if (!readDocumentSafe(path.join(dir, 'ledger.json')))
      initializeDelivery(dir, { projectId: data.projectId ?? 'local', deliveryId: runId, deliveryKey: runId },
        { instanceId: selfInstance, sessionId: data.session ?? `${runId}-lead-session` });
    const current = readDelivery(dir).owner;
    return { expected: { epoch: current.epoch, revision: current.revision }, owner: current };
  }
  const base = (runId, data) => {
    const { expected } = delivery(runId, data);
    return { project, deliveryKey: runId, runId, releaseRoot, custody, profile: localProfile, instanceId: selfInstance, expected };
  };
  const ledgerRevision = () => custody.read().document.revision;

  function ownerOp(action, runId, data) {
    const options = base(runId, data), loaded = readCheckpoint({ project, runId, releaseRoot }), { state, definition, graph } = loaded;
    const plan = state.artifacts?.technical_tickets?.value, settings = state.schedulingProposal;
    if (!plan || !settings?.policy) fail('approved_plan_checkpoint_required');
    const planDigest = sha256(plan), checkpointDigest = sha256(state), policyDigest = sha256(normalizePolicy(settings.policy));
    const caller = { actor: OWNER, executionId: data.leadExecutionId ?? `${runId}-lead`, session: data.session ?? `${runId}-lead-session` };
    const deliveryState = readDocument(path.join(schedulingRoot(project), 'deliveries', runId, 'state.json'), {});
    const requestIds = action === 'plan' ? (data.requestIds ?? fail('invalid_request_ids')) : [];
    const selected = requestIds.map(id => (deliveryState.requests ?? []).find(r => r.requestId === id));
    const payload = { checkpointDigest, planDigest, policyDigest, requests: selected };
    const operation = { action, project, deliveryKey: runId, runId, requestId: null, entryId: null, epoch: options.expected.epoch,
      revision: ledgerRevision(), planDigest, candidateDigest: null, ...caller, model: null, vendor: null,
      nonce: nonceFor([action, runId, requestIds, ledgerRevision()]), issuedAt: FIXED_ISSUED, expiresAt: FIXED_EXPIRES,
      payloadDigest: schedulingPayloadDigest(payload) };
    const lead = data.leadActorId ?? OWNER;
    const claims = { project, deliveryKey: runId, checkpointCommitted: true, checkpointDigest, planDigest, planRevision: plan.version,
      graphDigest: sha256(graph), leadExecutionId: caller.executionId, leadActorId: lead, expiresAt: FIXED_EXPIRES,
      legacyDispatchers: data.legacyDispatchers ?? 'drained', completedIds: data.completedIds ?? [], promotedIds: data.promotedIds ?? [],
      accessibleIds: data.accessibleIds ?? [], impacts: plan.tickets.map(t => ({ ticketId: t.id, planDigest, risk: t.risk })),
      seats: (deliveryState.requests ?? []).map(r => {
        const row = data.seats?.[r.requestId] ?? inventory.find(m => m.agentId !== lead && m.seats?.includes(r.role));
        return row ? { requestId: r.requestId, actor: row.agentId ?? row.actor, model: row.model, vendor: row.vendor } : { requestId: r.requestId };
      }).filter(s => s.actor) };
    const factsReceipt = { keyId: OBSERVER, claims, signature: sign(null, Buffer.from(schedulingFactsMessage(claims)), observer.privateKey).toString('base64') };
    return { ...options, caller, operation, signature: sig(owner, OWNER, operation), requestIds, factsReceipt };
  }

  function entryOp(action, runId, data) {
    if (!data.entryId || !data.executionId || !data.session) fail('entry_execution_required');
    const options = base(runId, data), entry = custody.read().document.entries.find(e => e.entryId === data.entryId);
    if (!entry) fail('entry_unavailable');
    const caller = { actor: entry.actor, executionId: data.executionId, session: data.session, model: entry.model, vendor: entry.vendor };
    const payload = data.payload ?? {};
    const nonce = nonceFor([action, runId, entry.entryId, payload, data.executionId, data.session]);
    // A retry must present the byte-identical envelope so the controller can
    // return the recorded result instead of rejecting a changed revision.
    const prior = custody.read().document.intents.find(i => i.operation?.nonce === nonce);
    if (prior) return { ...options, entryId: entry.entryId, caller, payload, operation: prior.operation, signature: prior.signature };
    const operation = { action, project, deliveryKey: runId, runId, requestId: entry.requestId, entryId: entry.entryId,
      epoch: options.expected.epoch, revision: ledgerRevision(), planDigest: entry.planDigest, candidateDigest: entry.candidateDigest ?? null,
      ...caller, nonce, issuedAt: FIXED_ISSUED, expiresAt: FIXED_EXPIRES,
      payloadDigest: schedulingPayloadDigest(payload) };
    return { ...options, entryId: entry.entryId, caller, payload, operation, signature: sig(observer, OBSERVER, operation) };
  }

  return {
    project, dir, custody, inventory,
    // Retrying after a lost response must not fail: the operation revision and
    // nonce change once the ledger advances, so recognize the committed result.
    enable: (runId, data = {}) => {
      const op = ownerOp('enable', runId, data), recorded = custody.read().document.enabled;
      if (recorded && Object.hasOwn(recorded, runId) && recorded[runId].planDigest === op.operation.planDigest &&
          recorded[runId].leadExecutionId === op.caller.executionId && recorded[runId].leadActorId === op.factsReceipt.claims.leadActorId)
        return { status: 'enabled', revision: ledgerRevision(), duplicate: true };
      return enableScheduling(op);
    },
    plan: (runId, data = {}) => {
      const ids = data.requestIds ?? [], doc = custody.read().document;
      const held = doc.entries.filter(e => e.runId === runId && ids.includes(e.requestId));
      // Replay only the recorded result of an admission of exactly this request
      // set whose reservations are all still held. Anything else, including a
      // partial overlap or a released reservation, goes to the controller.
      if (ids.length && held.length === ids.length && held.every(e => e.state !== 'released')) {
        const prior = doc.operations.find(o => o.result?.status === 'planned' && o.result.decision?.reservations?.length === ids.length &&
          o.result.decision.reservations.every(r => ids.includes(r.requestId) && held.some(e => e.entryId === r.entryId)));
        if (prior) return { ...structuredClone(prior.result), duplicate: true };
      }
      return admitScheduling(ownerOp('plan', runId, data));
    },
    start: (runId, data) => confirmSchedulingStart(entryOp('start', runId, data)),
    exit: (runId, data) => confirmSchedulingExit(entryOp('exit', runId, data)),
    neverStarted: (runId, data) => confirmSchedulingNeverStarted(entryOp('never-started', runId, data)),
    reconcile: (runId, data) => reconcileSchedulingCost(entryOp('reconcile', runId, data)),
  };
}

function readDocumentSafe(file) { return readDocument(file); }
