import { createHash, randomUUID, verify as verifySignature } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { projectPath, runStorage, sameProjectPath } from './project-path.mjs';
import { readRunFile } from './run-files.mjs';
import { isRunId } from './run-id.mjs';
import { decisionBytes, decisionSubjects } from './decision-signing.mjs';
import {
  GROOMING_WORKFLOW, MAINTENANCE_WORKFLOW, GroomingBlocked, groomingDigest, stableJson,
  emptyLedger, appendLedgerEvent, foldLedger, planArchitectureOffer, answerArchitectureOffer,
  assessRemovalCandidate, classifyLintObservation, groomingMergePath, groomingCapabilityMatrix,
  groomingRunAdapter, checkGroomingTransition, groomingLedgerEvents, isGroomingGraph, validateGroomingRequest,
  validateGroomingHandoff, settingsChangeAuthority, exemptionNoticeAt, expectedHostRoute, selectableBatches, selectedBatchIds,
  pendingApprovalBatches, remedyRoutes, revalidationBatches, verifyHandoffSource, checkDownstreamStarter, downstreamReceiptEvents,
  prBindingEvent, checkPrBinding, groomingDestinations, assessRevalidation, checkPeReviewReceipt, highestRisk, ownerPendingBatches,
  approvalSubjectDigest, resolveGroomingSettings, expired, time, prBindingKey,
  maintenanceAdmissionReceipt, checkMaintenanceAdmissionReceipt, requireGroomingCapability, nextGroupStep, requireThat,
  STANDALONE_MAINTENANCE, isStandaloneMaintenance, checkContractInventory, checkStandaloneChangeEvidence,
  standaloneMaintenanceAdmission, checkStandaloneMaintenanceAdmission, checkClosure, present, isObject,
  closureKinds, deliveryReceiptKinds, recordableFindingStatuses,
  resolveGroomingCapabilities, groomingCapabilityActive, describeGroomingCapabilities, experimentalGroomingActivation,
  GROOMING_ACTIVATION_ENV, GROOMING_HOSTS,
} from '../shared/adlc/runtime/grooming.mjs';
import { defaultContractsRoot } from './host-observation.mjs';
import { ASSURANCE, resolveGroomingAssurance } from './grooming-assurance.mjs';
import { enforceTrustedAdmission } from './grooming-external-evidence.mjs';
import { checkPreventionExemption, preparePreventionEvent } from './grooming-prevention.mjs';
import {
  MERGE_RECEIPT_KIND, CLOSURE_KIND, LEGACY_MERGE_KIND, LEGACY_CLOSURE_KIND, DELIVERY_VERIFICATION_VERSIONS, provableDestinations,
  mergeReceiptSigningMessage, closureSigningMessage, deliveryRoute, unprovenRoute, checkMergeObservation, checkMergedHead, sameSubject,
  deliveryEventId, closureEventId, receiptsOfClosure, checkGroupReceipts, checkClosureAgainstReceipts,
} from './grooming-closure.mjs';

// Portable host for codebase grooming: the project ledger, architecture follow-up offers and
// the domain hook. Local records are owner-only files; they are never Paperclip decisions.

// What this Portable release implements. This is support, never activation: a capability runs only
// when the operator's activation document (see below) turns it on at a level the release permits.
// Merge delegation stays unsupported because the Portable sync-grant path cannot run the grooming checks.
const capabilityVersion = '0.1.0';
export const portableGroomingSupport = Object.freeze({
  'grooming-audit': { enabled: true, version: capabilityVersion },
  'grooming-remediation': { enabled: true, version: capabilityVersion },
  'architecture-grooming-offer': { enabled: true, version: capabilityVersion },
  // Start, resume, PR binding and exact G5 verify the carried handoff against the local source
  // run and ledger. G5 and the merge request each need their own signed observation and a
  // signed PE receipt for the exact head.
  'downstream-grooming-enforcement': { enabled: true, version: capabilityVersion, limits: [
    'PE review receipts must be signed by a principal-engineer key in the trust file; manual-origin work needs a human key',
    'revalidation and merge observations come only from a signed evidence-attestor attestation; without one the batch holds',
    'ordered multi-PR groups proceed only on a signed group observation of every prior stage; an attested failure blocks the group revision'] },
  // verification@0.1.12 accepts the receipt only alongside its ordinary product and technical
  // contract pins and their signed start attestation. The receipt adds checks; it replaces none.
  'maintenance-admission': { enabled: true, version: capabilityVersion, limits: [
    'only verification accepts maintenance_admission_receipt; implementation is produced by implement-maintenance',
    'verification still needs current product and technical contract pins with a signed start attestation',
    'the verification scope must list every admitted acceptance ID and regression check'] },
  // Maintenance for a project with no product or technical contracts. Every fact that makes the
  // path applicable comes from a signed evidence attestor; local records can only refuse it.
  'standalone-maintenance-admission': { enabled: true, version: capabilityVersion, limits: [
    'the contract inventory and the actual diff are signed by a project evidence attestor; Portable cannot observe contracts held outside this repository itself',
    'local runs that pin product or technical contracts, and a committed ' + defaultContractsRoot + '/INDEX.json at the baseline or head, refuse the path',
    'one delivery member, private change kinds only, no consumers or compatibility obligations; code-delivery is not extended'] },
  'grooming-merge-delegation': { enabled: false, reason: 'the Portable sync-grant path cannot run the grooming checks; grooming work uses exact G5' },
});

// ---- Activation ---------------------------------------------------------------------------------
// The operator opts in with a JSON document at the absolute path in POLYFORGE_GROOMING_ACTIVATION,
// kept outside the repository like the trust file. See docs/grooming-activation.md. Every gate reads
// it again, so revoking it, letting it expire or upgrading the host or pack stops grooming at the
// next admission, resume or transition.

const packageFile = new URL('../package.json', import.meta.url);
const packDefinitionFile = new URL('../dist/portable/adlc/definition.json', import.meta.url);

/** The identity of this Portable build and the project it serves. Unknown versions fail closed. */
export function portableGroomingHost(project) {
  let version;
  try {
    const manifest = JSON.parse(readFileSync(packageFile, 'utf8'));
    if (manifest.name === GROOMING_HOSTS.portable.id) version = manifest.version;
  } catch { /* an unreadable manifest leaves the version unknown, which no capability accepts */ }
  return { id: GROOMING_HOSTS.portable.id, version, scopeId: projectPath(project) };
}

/** The ADLC pack a run was started under, or the pack this release ships when no run is given. */
export function portableGroomingPack(state) {
  if (state?.packVersion) return { id: state.packId ?? 'adlc', version: state.packVersion };
  try {
    const definition = JSON.parse(readFileSync(packDefinitionFile, 'utf8'));
    return { id: definition.id, version: definition.version };
  } catch { return { id: 'adlc', version: undefined }; }
}

/** The operator's activation document, `undefined` when none is configured, or a blocker for an unreadable one. */
function readPortableActivation() {
  const file = process.env[GROOMING_ACTIVATION_ENV];
  if (!file) return { activation: undefined };
  const blocked = (code, message) => ({ problem: new GroomingBlocked(code, message) });
  if (!path.isAbsolute(file)) return blocked('grooming_activation_invalid', GROOMING_ACTIVATION_ENV + ' must be an absolute path');
  let document;
  try { document = JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) { return blocked('grooming_activation_invalid', GROOMING_ACTIVATION_ENV + ' is unreadable or not JSON: ' + error.message); }
  // The document names its project the way the host does, so a copied file cannot move to another project.
  if (typeof document?.scope?.id === 'string' && path.isAbsolute(document.scope.id)) document = { ...document, scope: { ...document.scope, id: projectPath(document.scope.id) } };
  return { activation: document };
}

/**
 * The capabilities active for this project right now. Each entry is `{ enabled: true, level, version }`
 * or `{ enabled: false, code, reason }`. Only a map from this function passes the grooming gates.
 */
export function resolvePortableGroomingCapabilities(project, { state, now = new Date().toISOString() } = {}) {
  const { activation, problem } = readPortableActivation();
  return resolveGroomingCapabilities({ declared: portableGroomingSupport, activation, activationProblem: problem?.blocker,
    host: portableGroomingHost(project), pack: portableGroomingPack(state), now });
}

/** Block unless the capability is active for this project. Call before any write a capability covers. */
export function requirePortableGroomingCapability(project, capability, { state } = {}) {
  return requireGroomingCapability(resolvePortableGroomingCapabilities(project, { state }), capability);
}

/** Whether the capability is active for this project, for paths that skip quietly when it is not. */
export function portableGroomingCapabilityActive(project, capability, { state } = {}) {
  return groomingCapabilityActive(resolvePortableGroomingCapabilities(project, { state }), capability);
}

/**
 * The document an operator saves to opt into the experiment for this project. Nothing is written.
 * It pins this build, lists the capabilities to turn on and records who accepts the experiment.
 */
export function portableExperimentalActivation(project, { acknowledgedBy, capabilities, acknowledgedAt, expiresAt } = {}) {
  const names = capabilities ?? Object.keys(portableGroomingSupport).filter(name => portableGroomingSupport[name].enabled);
  const unknown = names.filter(name => !portableGroomingSupport[name]?.enabled);
  if (unknown.length) throw new Error('This Portable release cannot activate: ' + unknown.join(', '));
  return experimentalGroomingActivation({ scope: projectPath(project), host: portableGroomingHost(project), pack: portableGroomingPack(),
    capabilities: Object.fromEntries(names.map(name => [name, portableGroomingSupport[name].version])), acknowledgedBy, acknowledgedAt, expiresAt });
}

const sha256 = value => createHash('sha256').update(value).digest('hex');

function groomingDirectory(project, { create = false } = {}) {
  const storage = runStorage(project, { create });
  // Linked worktrees share one ledger under the common store.
  const base = storage.layout ? path.resolve(storage.primary, '..', '..') : storage.primary;
  const directory = path.join(base, 'grooming');
  if (create) mkdirSync(directory, { recursive: true });
  return directory;
}

const ledgerFile = (project, projectId, repository, create) =>
  path.join(groomingDirectory(project, { create }), 'ledger-' + sha256(projectId + '\n' + repository).slice(0, 32) + '.json');

function withFileLock(file, fn) {
  const lock = file + '.lock';
  try { writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new GroomingBlocked('grooming_ledger_locked', 'Ledger is locked: ' + lock + '. Remove a stale lock only after confirming no process uses it.');
  }
  try { return fn(); } finally { try { unlinkSync(lock); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
}

function writeAtomic(file, value) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    renameSync(tmp, file);
  } finally { if (existsSync(tmp)) unlinkSync(tmp); }
}

export function readLedger(project, { projectId, repository }) {
  const file = ledgerFile(project, projectId, repository, false);
  if (!existsSync(file)) return emptyLedger({ projectId, repository });
  const { checksum, ...ledger } = JSON.parse(readFileSync(file, 'utf8'));
  if (checksum !== sha256(JSON.stringify(ledger))) throw new Error('Grooming ledger checksum mismatch. Restore a verified backup: ' + file);
  if (ledger.projectId !== projectId || ledger.repository !== repository) throw new Error('Grooming ledger binding mismatch');
  return ledger;
}

/** Append events in order. Replays are no-ops; a stale expectedRevision is a conflict. */
export function appendLedger(project, { projectId, repository }, events, expectedRevision) {
  const file = ledgerFile(project, projectId, repository, true);
  return withFileLock(file, () => {
    let ledger = readLedger(project, { projectId, repository });
    let expected = expectedRevision;
    const appended = [];
    for (const event of events) {
      const result = appendLedgerEvent(ledger, event, expected);
      ledger = result.ledger;
      if (result.appended) {
        appended.push(result.event);
        expected = undefined;
      }
    }
    foldLedger(ledger);
    if (appended.length) writeAtomic(file, { ...ledger, checksum: sha256(JSON.stringify(ledger)) });
    return { revision: ledger.revision, appended: appended.map(e => e.eventId) };
  });
}

function repositoryOf(project) {
  try {
    return execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: project, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return 'local:' + projectPath(project); }
}
function headOf(project) {
  try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: project, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return undefined; }
}

function localRuns(project) {
  const storage = runStorage(project);
  return storage.entries('runs').filter(name => name.endsWith('.json')).map(name => name.slice(0, -5)).filter(isRunId).flatMap(runId => {
    try { return [readRunFile(storage.locate('runs', runId + '.json'), runId)]; } catch { return []; }
  });
}

export function readLocalRun(project, runId) {
  if (!isRunId(runId)) throw new Error('Invalid run ID');
  const storage = runStorage(project);
  return readRunFile(storage.locate('runs', runId + '.json'), runId);
}

// ---- Run adapter -----------------------------------------------------------

export function portableRun(state, { pendingArtifacts = {}, now = new Date().toISOString() } = {}) {
  return groomingRunAdapter({
    graphId: state.graphId, runId: state.runId, mode: state.mode, now, input: state.inputs,
    artifacts: kind => pendingArtifacts[kind] ?? state.artifacts?.[kind]?.value,
    authors: nodeId => state.assignments?.[nodeId] && { id: state.assignments[nodeId].actor, session: state.assignments[nodeId].session },
    decisions: (state.decisions ?? []).map(d => ({ id: d.id, nodeId: d.nodeId, outcome: d.outcome, actor: d.actor, session: d.session,
      kind: d.kind, roles: d.roles, grooming: d.grooming })),
  });
}

const ledgerKey = state => {
  if (state.graphId === GROOMING_WORKFLOW) {
    const { projectId, repository } = state.inputs.grooming_request;
    return { projectId, repository };
  }
  const origin = state.inputs.grooming_handoff?.origin;
  return { projectId: origin?.projectId, repository: origin?.repository };
};

/** Domain hook called from runtime/domain.mjs before a transition is applied. */
export function validatePortableGrooming({ state, graph, node, action, payload }) {
  if (!isGroomingGraph(graph.id)) return;
  // Admission, every later transition and recovery all pass the activation policy again.
  const capabilities = resolvePortableGroomingCapabilities(state.project, { state });
  requireGroomingCapability(capabilities, 'grooming-audit');
  if (graph.id === MAINTENANCE_WORKFLOW || state.inputs?.grooming_request?.auditIntent === 'audit-and-remediate')
    requireGroomingCapability(capabilities, 'grooming-remediation');
  if (graph.id === MAINTENANCE_WORKFLOW) {
    requireGroomingCapability(capabilities, 'maintenance-admission');
    if (isStandaloneMaintenance(state.artifacts?.maintenance_contract?.value))
      requireGroomingCapability(capabilities, STANDALONE_MAINTENANCE.capability);
  }
  if (state.inputs?.standalone_maintenance_admission !== undefined)
    throw new Error('Only verification@0.1.12 or 0.1.13 accepts standalone_maintenance_admission');
  if (action === 'recover') {
    if (graph.id === MAINTENANCE_WORKFLOW) verifyLocalHandoff(state.project, validateGroomingHandoff(state.inputs.grooming_handoff), MAINTENANCE_WORKFLOW);
    return;
  }
  const artifacts = action === 'submit' ? Object.fromEntries(Object.entries(payload.artifacts ?? {}).map(([k, a]) => [k, a?.value])) : {};
  const run = portableRun(state, { pendingArtifacts: artifacts });
  if (action === 'start' && graph.id === GROOMING_WORKFLOW) {
    const request = validateGroomingRequest(state.inputs.grooming_request);
    if (request.settingsAuthority.requiresHuman && state.approvalMode !== 'harness')
      if (!(payload.attestationVerified && payload.verifiedClaims?.groomingSettingsReviewed === true && payload.attestorRoles?.includes('human-owner')))
        throw new Error('These grooming settings need a human owner attestation');
    if (request.linkedReport) checkLinkedSource(state.project, request);
    if (request.source?.kind === 'architecture-offer') checkOfferSource(state.project, request, state.runId);
  }
  if (action === 'start' && graph.id === MAINTENANCE_WORKFLOW) {
    const verified = verifyLocalHandoff(state.project, validateGroomingHandoff(state.inputs.grooming_handoff), MAINTENANCE_WORKFLOW);
    checkDownstreamStarter(verified.handoff, localStarter(state));
    checkAdmissionEvidence(verified, { state, payload, purpose: 'maintenance-admission' });
  }
  // Resume re-verifies the handoff against the source run and ledger, as for other receivers.
  if (action !== 'start' && graph.id === MAINTENANCE_WORKFLOW) verifyLocalHandoff(state.project, validateGroomingHandoff(state.inputs.grooming_handoff), MAINTENANCE_WORKFLOW);
  if (graph.id === MAINTENANCE_WORKFLOW && action === 'decide' && node?.id === 'verify-maintenance' && payload.outcome === 'verification-requested')
    checkVerificationRef(state, payload.grooming?.verificationRunRef);
  if (graph.id === GROOMING_WORKFLOW && action === 'decide' && node?.id === 'revalidate-approval')
    checkPortableRevalidationFacts(state, run, payload);
  if (graph.id === GROOMING_WORKFLOW && action === 'submit' && node?.id === 'load-linked-report')
    checkLinkedSelection(state.project, validateGroomingRequest(state.inputs.grooming_request), artifacts.linked_selection);
  if (graph.id === GROOMING_WORKFLOW && action === 'submit' && node?.id === 'handoff')
    checkLinkedInventory(state.project, validateGroomingRequest(state.inputs.grooming_request), artifacts.grooming_handoffs);
  const evidence = graph.id === MAINTENANCE_WORKFLOW ? standaloneEvidence(state, run, node, action, payload, artifacts) : {};
  const key = ledgerKey(state);
  const needsLedger = (action === 'start' && graph.id === GROOMING_WORKFLOW) ||
    (action === 'submit' && ['confirm', 'prevent-recurrence', 'load-linked-report'].includes(node?.id));
  const ledger = needsLedger ? readLedger(state.project, key) : undefined;
  checkGroomingTransition(run, {
    action, nodeId: node?.id, outcome: payload.outcome, artifacts, ledger, capabilities,
    actor: action === 'submit' ? { id: payload.actor, session: payload.session } : state.startedBy,
    decision: action === 'decide' ? { id: undefined, actor: { id: payload.actor, session: payload.session, kind: payload.kind, roles: payload.roles }, grooming: payload.grooming } : undefined,
    evidence,
  });
}

/**
 * Trusted standalone evidence for a maintenance transition: the attestor-signed contract
 * inventory at admission and the signed change observation at implementation. Local records
 * that show contracts refuse the path first.
 */
function standaloneEvidence(state, run, node, action, payload, artifacts) {
  const preparing = action === 'submit' && node?.id === 'prepare-maintenance';
  const admitting = action === 'decide' && node?.id === 'admit-maintenance' && payload.outcome === 'admit';
  const implementing = action === 'submit' && node?.id === 'implement-maintenance';
  if (!(preparing || admitting || implementing)) return {};
  const contract = preparing ? artifacts.maintenance_contract : run.artifact('maintenance_contract');
  if (!isStandaloneMaintenance(contract)) return {};
  const handoff = validateGroomingHandoff(state.inputs.grooming_handoff);
  const candidate = implementing ? artifacts.maintenance_candidate : undefined;
  checkNoLocalContracts(state.project, handoff.origin.repository, [contract.baselineSha, candidate?.headSha]);
  const pr = pullOf(candidate);
  if (pr) checkPrBinding(localPrBindings(state.project), { ...pr, handoff });
  const claims = attestedClaims(state, payload)?.standaloneMaintenance;
  return { standalone: { maxAgeHours: evidenceMaxAge(state.project, handoff),
    applicability: claims?.contractInventory, change: claims?.change } };
}

const evidenceMaxAge = (project, handoff) => resolveGroomingSettings(
  validateGroomingRequest(readLocalRun(project, handoff.origin.sourceRunId).inputs.grooming_request).settings).externalEvidenceMaxAgeHours;

/**
 * Local facts can only refuse the standalone path, never prove it. A local run that pins a
 * product or technical contract, or reads a reviewed baseline, shows the project has contracts.
 * So does a committed contract index at the baseline or head when Git can read it.
 */
function checkNoLocalContracts(project, repository, commits) {
  const refuse = detail => { throw new GroomingBlocked('standalone_maintenance_not_applicable', 'This project has contracts: ' + detail +
    '. Use the contracted maintenance path with contract pins and the technical merge receipt.'); };
  for (const run of localRuns(project)) {
    const inputs = run.inputs ?? {};
    const pins = Array.isArray(inputs.contract_pins) ? inputs.contract_pins.filter(p => ['product', 'technical'].includes(p?.section)) : [];
    if (pins.length) refuse('run ' + run.runId + ' pins ' + pins.map(p => p.contractId + '/' + p.section).join(', '));
    if (inputs.initial_contract_baseline !== undefined || inputs.local_contract_revision !== undefined) refuse('run ' + run.runId + ' uses a reviewed contract baseline');
  }
  for (const commit of commits.filter(value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value))) {
    let listed = '';
    try {
      listed = execFileSync('git', ['--no-replace-objects', 'ls-tree', '--name-only', commit, '--', defaultContractsRoot + '/INDEX.json'],
        { cwd: project, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 10_000 }).trim();
    } catch { listed = ''; }
    if (listed) refuse(defaultContractsRoot + '/INDEX.json is committed at ' + commit + ' in ' + repository);
  }
}

function checkLinkedSource(project, request) {
  const source = readLocalRun(project, request.linkedReport.runId);
  if (source.graphId !== GROOMING_WORKFLOW || !source.ends?.length) throw new Error('Linked selection needs a completed local grooming run');
  const reviewed = source.artifacts?.reviewed_grooming_report?.value;
  if (!reviewed || groomingDigest(reviewed) !== request.linkedReport.reportDigest) throw new Error('Linked report digest does not match the completed run');
  if (source.inputs.grooming_request.projectId !== request.projectId || source.inputs.grooming_request.repository !== request.repository)
    throw new Error('Linked selection must match the audited project and repository');
  if (source.mode !== request.linkedReport.originalMode ||
      (source.inputs.grooming_request.auditIntent ?? 'audit-only') !== request.linkedReport.originalIntent)
    throw new Error('Linked selection must preserve the original mode and intent');
}

// A linked run must load exactly the source run's reviewed report, PE disposition and
// prevention records, so nothing it relies on comes from the caller.
function checkLinkedSelection(project, request, linked) {
  const source = readLocalRun(project, request.linkedReport.runId);
  const value = kind => source.artifacts?.[kind]?.value;
  const same = (a, b) => stableJson(a ?? null) === stableJson(b ?? null);
  if (!same(linked.reviewedReport, value('reviewed_grooming_report')) || !same(linked.report, value('grooming_report')) ||
      !same(linked.review, value('pe_report_review')) || !same(linked.preventionReview, value('prevention_review')) ||
      // Proposals matter only when the PE reviewed them; a run without proposals has none to load.
      (value('prevention_review') !== undefined && !same(linked.preventionProposals, value('prevention_proposals'))))
    throw new Error('linked_selection must load the source run reviewed report, original report, PE disposition and prevention records unchanged');
}

// A linked run hands off against the protected input inventory the source run audited.
function checkLinkedInventory(project, request, handoffs) {
  if (!request.linkedReport) return;
  const inventory = readLocalRun(project, request.linkedReport.runId).artifacts?.audit_scope?.value?.protectedInputs;
  for (const unit of handoffs?.units ?? [])
    if (['handed-off', 'pending'].includes(unit.status) && unit.handoff?.risk?.protectedInputDigest !== inventory?.digest)
      throw new Error('Handoff protectedInputDigest for ' + unit.batchId + ' must equal the source run protected input inventory');
}

// ---- Trusted observations and signed receipts ------------------------------------------------
// Portable has no live observer of flags, deployments or open PRs. A project evidence attestor
// key (kind attestor, role evidence-attestor) in the protected trust file is the only source of
// those facts. Decisions and their times always come from the run's own records. An operator
// or decider can never supply observations as JSON.

function trustConfig(project) {
  const file = process.env.POLYFORGE_AUTHORITY;
  if (!file || !path.isAbsolute(file)) return null;
  let config;
  try { config = JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
  if (!config?.project || projectPath(config.project) !== projectPath(project) || !Array.isArray(config.keys)) return null;
  return config;
}

/** Claims signed by a project evidence attestor over this exact checkpoint, or undefined. */
function attestedClaims(state, payload) {
  if (state.approvalMode === 'harness' || !payload?.attestation?.keyId || payload.attestationVerified !== true ||
      !(payload.attestorRoles ?? []).includes('evidence-attestor')) return undefined;
  return payload.verifiedClaims;
}

const observedFactKeys = ['currentSha', 'currentShaObserved', 'comparisons', 'equivalenceProven', 'externalEvidence', 'claimFactsChanged',
  'scopeChanged', 'recoveryPlanChanged', 'dependencyAssumptionChanged', 'riskIncreased', 'group'];
const pick = (value, keys) => Object.fromEntries(keys.filter(k => value?.[k] !== undefined).map(k => [k, value[k]]));
const eventTime = (state, decisionId) => {
  const record = (state.decisions ?? []).find(d => d.id === decisionId);
  const index = (state.decisions ?? []).indexOf(record);
  return (state.events ?? []).filter(e => e.type === 'decision' && e.nodeId === record?.nodeId)[
    (state.decisions ?? []).slice(0, index + 1).filter(d => d.nodeId === record?.nodeId).length - 1]?.time;
};

/** Decision facts for one batch, read from this run (and a linked source run) only. */
function hostDecisionFacts(state, run, batchId) {
  const rows = [];
  const request = run.request();
  const disposition = (source, adapter) => {
    const decision = adapter.decision('report-disposition');
    const members = adapter.artifact('grooming_report')?.batches?.find(b => b.id === batchId)?.members ?? [];
    const confirmed = new Set((adapter.artifact('pe_report_review')?.findingDecisions ?? []).filter(d => d.decision === 'confirm').map(d => d.findingId));
    if (decision?.outcome !== 'continue') return;
    const issuedAt = eventTime(source, decision.id);
    for (const id of members.filter(m => confirmed.has(m))) rows.push({ id: decision.id + ':' + id, kind: 'finding', issuedAt });
  };
  if (request.linkedReport) {
    const source = readLocalRun(state.project, request.linkedReport.runId);
    disposition(source, portableRun(source));
  } else disposition(state, run);
  for (const [node, kind] of [['approve-remedy', 'remedy'], ['owner-approval', 'owner']]) {
    const gate = run.decision(node);
    const approval = gate?.grooming?.batches?.find(b => b.batchId === batchId && b.decision === 'approve');
    if (approval) rows.push({ id: gate.id + ':' + batchId, kind, issuedAt: approval.issuedAt });
  }
  return rows;
}

/**
 * The facts revalidate-approval must record on Portable for each due batch: the run's own
 * decisions and, only when a project evidence attestor signed them for this checkpoint, the
 * observed target and external evidence. Without an attestation the target is unobserved and
 * the batch holds.
 */
export function portableRevalidationFacts(state, observations) {
  const run = portableRun(state);
  const request = run.request();
  return Object.fromEntries(revalidationBatches(run).map(batchId => {
    const observed = observations?.[batchId];
    const facts = observed
      ? { ...pick(observed, observedFactKeys), baselineSha: request.baselineSha, decisions: hostDecisionFacts(state, run, batchId) }
      : { baselineSha: request.baselineSha, currentSha: request.baselineSha, currentShaObserved: false, decisions: hostDecisionFacts(state, run, batchId) };
    return [batchId, facts];
  }));
}

function checkPortableRevalidationFacts(state, run, payload) {
  const expected = portableRevalidationFacts(state, attestedClaims(state, payload)?.groomingObservations);
  for (const row of payload.grooming?.revalidations ?? [])
    if (stableJson(row.facts) !== stableJson(expected[row.batchId]))
      throw new GroomingBlocked('grooming_facts_untrusted', 'Revalidation of ' + row.batchId + ' must record the facts this host derives: its own decision records and ' +
        'observations signed by a project evidence attestor. Read them with polyforge grooming inspect --run ' + state.runId + '.', { expected: expected[row.batchId] });
}

export const peReceiptPurpose = 'polyforge-grooming-pe-review-receipt-v1';
const receiptBody = receipt => { const { signature: _signature, ...body } = receipt ?? {}; return JSON.parse(stableJson(body)); };
const signingMessage = (purpose, project, receipt) => JSON.stringify({ purpose, project: projectPath(project), receipt: receiptBody(receipt) });
/** Bytes a PE key signs for one exact pull request head. */
export function peReceiptSigningMessage(project, receipt) {
  return signingMessage(peReceiptPurpose, project, receipt);
}

function verifiesSignature(key, message, signature) {
  if (!key || !present(signature)) return false;
  try { return verifySignature(null, Buffer.from(message), key.publicKey, Buffer.from(signature, 'base64')); }
  catch { return false; }
}

/** The signer must be a trust-file key whose kind and principal-engineer role match the receipt. */
function verifyReceiptSignature(project, receipt) {
  const config = trustConfig(project);
  const key = config?.keys.find(k => k.id === receipt?.reviewer?.id && ['human', 'agent'].includes(k.kind) && Array.isArray(k.roles));
  if (!key || !key.roles.includes('principal-engineer') || receipt.reviewer.kind !== key.kind ||
      !Array.isArray(receipt.reviewer.roles) || !receipt.reviewer.roles.every(role => key.roles.includes(role)) || typeof receipt.signature !== 'string')
    return false;
  return verifiesSignature(key, peReceiptSigningMessage(project, receipt), receipt.signature);
}

function sourceHandoff(project, handoffId) {
  for (const run of localRuns(project).filter(r => r.graphId === GROOMING_WORKFLOW)) {
    const unit = (run.artifacts?.grooming_handoffs?.value?.units ?? []).find(u => u.handoff?.id === handoffId);
    if (unit) return { source: run, handoff: unit.handoff };
  }
  return undefined;
}

/**
 * Record a signed PE review of one exact head. The receipt must verify against the trust file and
 * bind the recorded handoff, its approved subject and group revision. Authors are checked again
 * at G5, where the pull request author is known.
 */
export function recordPeReviewReceipt(project, receipt, now = new Date().toISOString()) {
  requirePortableGroomingCapability(project, 'downstream-grooming-enforcement');
  if (!verifyReceiptSignature(project, receipt))
    throw new GroomingBlocked('grooming_pe_receipt_unverified', 'The receipt must be signed by its reviewer, a principal-engineer key in the trust file');
  const found = sourceHandoff(project, receipt.handoffId);
  if (!found) throw new GroomingBlocked('grooming_handoff_unverified', 'No local grooming run handed off ' + receipt.handoffId);
  const { handoff, source } = found;
  const settings = validateGroomingRequest(source.inputs.grooming_request).settings;
  checkPeReviewReceipt(receipt, { handoff, repository: receipt.repository, pullNumber: receipt.pullNumber, headSha: receipt.headSha, now, settings });
  const event = { type: 'pe-review-receipt', at: now, receipt,
    eventId: 'pe-receipt:' + prBindingKey(receipt.repository, receipt.pullNumber) + ':' + receipt.headSha + ':' + receipt.reviewer.id + ':' + receipt.executionId };
  return appendLedger(project, { projectId: handoff.origin.projectId, repository: handoff.origin.repository }, [event]);
}

/** The latest stored receipt for this exact head that still verifies and passes the receipt checks. */
function resolvePeReceipt(project, ledgerState, { handoff, pr, now, settings, authors }) {
  const errors = [];
  const rows = ledgerState.peReceipts.filter(r => r.repository === pr.repository && r.pullNumber === pr.pullNumber && r.headSha === pr.headSha && r.handoffId === handoff.id);
  for (const receipt of rows.reverse()) {
    if (!verifyReceiptSignature(project, receipt)) { errors.push('signature no longer verifies for ' + receipt.reviewer?.id); continue; }
    try { return { receipt: checkPeReviewReceipt(receipt, { handoff, repository: pr.repository, pullNumber: pr.pullNumber, headSha: pr.headSha, now, settings, authors }) }; }
    catch (error) { errors.push(error.message); }
  }
  return { errors };
}

// start() validates synchronously. Only offer-answer may start the requested
// run before its successful launch has been recorded in the ledger.
const launchingOffers = new Map();
function checkOfferSource(project, request, runId) {
  const ledger = readLedger(project, { projectId: request.projectId, repository: request.repository });
  const offer = foldLedger(ledger).offers[request.source.offerId];
  if (!offer || offer.architectureRunId !== request.source.architectureRunId ||
      request.auditIntent !== 'audit-only' || request.source.decisionId !== offer.decisionId ||
      !(launchingOffers.get(offer.offerId) === runId || (offer.status === 'started' && offer.runId === runId)))
    throw new Error('Start from an offer only through polyforge grooming offer-answer');
}

/** Verify a carried handoff against the local source run and the project ledger. */
export function verifyLocalHandoff(project, handoff, destination, now = new Date().toISOString()) {
  const checked = validateGroomingHandoff(handoff);
  let source;
  try { source = readLocalRun(project, checked.origin.sourceRunId); }
  catch { throw new GroomingBlocked('grooming_handoff_unverified', 'The source grooming run ' + checked.origin.sourceRunId + ' is not in this project'); }
  const ledger = readLedger(project, { projectId: checked.origin.projectId, repository: checked.origin.repository });
  return { ...verifyHandoffSource({ handoff: checked, destination, ledger, now,
    source: { graphId: source.graphId, runId: source.runId, units: source.artifacts?.grooming_handoffs?.value?.units } }), source, handoff: checked };
}

// Every PR binding in this project's grooming ledgers.
function localPrBindings(project) {
  const directory = groomingDirectory(project);
  if (!existsSync(directory)) return [];
  return readdirSync(directory).filter(name => /^ledger-[0-9a-f]{32}\.json$/.test(name)).flatMap(name => {
    const { checksum, ...ledger } = JSON.parse(readFileSync(path.join(directory, name), 'utf8'));
    if (checksum !== sha256(JSON.stringify(ledger))) throw new Error('Grooming ledger checksum mismatch. Restore a verified backup: ' + name);
    return Object.values(foldLedger(ledger).prBindings);
  });
}

// The configured local operator who started the run. The trust file grants the operator's roles;
// a personal harness run is started by the local owner.
const localStarter = state => state.startedBy ? { kind: 'human', ...state.startedBy } : { id: 'local-owner', kind: 'human', roles: ['human-owner'] };

const pullOf = value => value && typeof value.repository === 'string' && Number.isSafeInteger(value.pullNumber)
  ? { repository: value.repository, pullNumber: value.pullNumber } : undefined;

// ---- Maintenance admission ---------------------------------------------------------------

/**
 * The admission receipt rebuilt from a local maintenance-change run: its trusted handoff, the
 * admitted contract, the PE admission decision and the exact candidate. A caller cannot widen it.
 * While verify-maintenance is open any verification may cite it; once routed, only the run named
 * by verificationRunRef may. A held or returned maintenance run admits nothing.
 */
function localMaintenanceReceipt(maintenance, verificationRunId, { routed = false } = {}) {
  if (maintenance?.graphId !== MAINTENANCE_WORKFLOW)
    throw new GroomingBlocked('grooming_maintenance_unverified', 'maintenance_admission_receipt must cite a maintenance-change run in this project');
  const adapter = portableRun(maintenance);
  const route = adapter.decision('verify-maintenance');
  const ended = (maintenance.ends ?? []).map(e => e.nodeId);
  if (ended.includes('maintenance-held') || ended.includes('maintenance-returned'))
    throw new GroomingBlocked('grooming_maintenance_inactive', 'Maintenance run ' + maintenance.runId + ' ended in ' + ended.join(', ') + ' and admits no verification');
  if (route && (route.outcome !== 'verification-requested' || route.grooming?.verificationRunRef !== verificationRunId))
    throw new GroomingBlocked('grooming_maintenance_inactive', 'Maintenance run ' + maintenance.runId + ' routed verification to ' + (route.grooming?.verificationRunRef ?? route.outcome));
  if (routed && !route)
    throw new GroomingBlocked('grooming_maintenance_unrouted', 'Record verify-maintenance with verificationRunRef ' + verificationRunId + ' on ' + maintenance.runId + ' before G5 or the merge request');
  const contract = adapter.artifact('maintenance_contract');
  const candidate = adapter.artifact('maintenance_candidate');
  const admission = adapter.decision('admit-maintenance');
  const handoff = maintenance.inputs.grooming_handoff;
  const receipt = maintenanceAdmissionReceipt({ maintenanceRun: { graphId: maintenance.graphId, runId: maintenance.runId }, handoff, contract, admission, candidate });
  if (!isStandaloneMaintenance(contract)) return { receipt };
  const applicability = maintenance.decisions.find(d => d.id === admission.id)?.attestation?.claims?.standaloneMaintenance?.contractInventory;
  const attempt = maintenance.artifacts.maintenance_candidate.attempt;
  const implementation = maintenance.submissionAttestations?.findLast(r => r.nodeId === 'implement-maintenance' && r.attempt === attempt);
  const change = implementation?.attestation?.claims?.standaloneMaintenance?.change;
  const standalone = standaloneMaintenanceAdmission({ receipt, contract, admission, applicability, change });
  return { receipt, standalone, contract, candidate };
}

function readMaintenanceRun(project, runId) {
  try { return readLocalRun(project, runId); }
  catch { throw new GroomingBlocked('grooming_maintenance_unverified', 'maintenance_admission_receipt must cite a maintenance-change run in this project'); }
}

// verify-maintenance may request verification only for a local verification run that carries
// exactly the receipt rebuilt from this maintenance run and is still open.
function checkVerificationRef(state, ref) {
  const { receipt, standalone } = localMaintenanceReceipt(state);
  let verification;
  try { verification = typeof ref === 'string' && readLocalRun(state.project, ref); } catch { verification = undefined; }
  if (!verification || verification.graphId !== 'verification' || verification.ends?.length ||
      stableJson(verification.inputs?.maintenance_admission_receipt ?? null) !== stableJson(receipt) ||
      stableJson(verification.inputs?.standalone_maintenance_admission ?? null) !== stableJson(standalone ?? null) ||
      groomingDigest(verification.inputs?.grooming_handoff ?? null) !== receipt.handoffDigest)
    throw new GroomingBlocked('grooming_maintenance_unverified', 'verificationRunRef must name an open verification run started with this maintenance admission receipt');
}

/**
 * Verify the handoff a downstream run carries. A maintenance handoff names maintenance-change as
 * its receiver; its verification successor must also carry the admission receipt this host
 * rebuilds from that run, for the exact candidate and with every admitted check in scope.
 */
function verifyDownstreamHandoff(state, graphId, { mergeStep = false, deliveredAt } = {}) {
  const handoff = state.inputs.grooming_handoff;
  const receipt = state.inputs.maintenance_admission_receipt;
  const carried = state.inputs.standalone_maintenance_admission;
  if (carried !== undefined && (graphId !== 'verification' || !['0.1.12', '0.1.13'].includes(state.graphVersion) || receipt === undefined))
    throw new Error('standalone_maintenance_admission requires verification@0.1.12 or 0.1.13 and its maintenance_admission_receipt');
  if (receipt === undefined) return verifyLocalHandoff(state.project, handoff, graphId);
  if (graphId !== 'verification') throw new Error('Only verification accepts a maintenance_admission_receipt');
  const capabilities = resolvePortableGroomingCapabilities(state.project, { state });
  requireGroomingCapability(capabilities, 'maintenance-admission');
  const verified = verifyLocalHandoff(state.project, handoff, MAINTENANCE_WORKFLOW, deliveredAt);
  const maintenance = readMaintenanceRun(state.project, receipt?.maintenanceRunId);
  const { receipt: expected, standalone, contract, candidate } = localMaintenanceReceipt(maintenance, state.runId, { routed: mergeStep });
  requireThat(expected.handoffDigest === groomingDigest(verified.handoff), 'The maintenance run was admitted under another grooming handoff');
  checkMaintenanceAdmissionReceipt(receipt, expected, state.inputs.pr_head);
  if (standalone) {
    requireGroomingCapability(capabilities, STANDALONE_MAINTENANCE.capability);
    requireThat(graphId === 'verification' && ['0.1.12', '0.1.13'].includes(state.graphVersion), 'Standalone maintenance requires verification@0.1.12 or 0.1.13');
    checkStandaloneMaintenanceAdmission(carried, standalone);
    const pins = state.inputs.contract_pins;
    requireThat(Array.isArray(pins) && pins.length === 0 && state.inputs.contract_merge_receipt === undefined &&
      state.inputs.initial_contract_baseline === undefined && state.inputs.local_contract_revision === undefined,
    'Standalone verification requires empty contract_pins and no product or technical publication inputs');
    if (deliveredAt === undefined) checkNoLocalContracts(state.project, verified.handoff.origin.repository, [contract.baselineSha, candidate.headSha]);
  } else requireThat(carried === undefined, 'Only a standalone maintenance contract can supply standalone_maintenance_admission');
  const scenarios = state.inputs.verification_scope?.expectedScenarios ?? [];
  const missing = [...expected.acceptanceIds, ...expected.regressionChecks].filter(id => !scenarios.includes(id));
  requireThat(!missing.length, 'The verification scope must verify every admitted acceptance ID and regression check: ' + missing.join(', '));
  const prior = verified.state.admissions[expected.receiptId];
  if (prior && prior.verificationRunId !== state.runId)
    throw new GroomingBlocked('grooming_maintenance_admitted', 'Admission ' + expected.receiptId + ' already went to verification run ' + prior.verificationRunId);
  return { ...verified, maintenance: expected, standalone, contract, candidate };
}

/**
 * Domain hook for ordinary ADLC graphs. A run carrying grooming_handoff re-verifies it on start
 * and on every resumed transition; a PR bound to grooming work cannot proceed without it; G5
 * and the merge request repeat the grooming merge checks on the exact head.
 */
export function validatePortableDownstream({ state, graph, node, action, payload }) {
  if (isGroomingGraph(graph.id)) return;
  const handoff = state.inputs?.grooming_handoff;
  const prHead = state.inputs?.pr_head;
  const submitted = action === 'submit' ? Object.values(payload.artifacts ?? {}).map(a => pullOf(a?.value)).filter(Boolean) : [];
  const mergeStep = (action === 'decide' && node?.id === 'g5' && payload.outcome === 'accept') || (action === 'submit' && node?.id === 'request-merge');
  const needsBindings = action === 'start' || mergeStep || submitted.length > 0;
  if (handoff === undefined) {
    if (state.inputs?.maintenance_admission_receipt !== undefined) throw new Error('maintenance_admission_receipt needs its grooming_handoff');
    if (state.inputs?.standalone_maintenance_admission !== undefined) throw new Error('standalone_maintenance_admission needs its grooming_handoff');
    const prs = [pullOf(prHead), ...submitted].filter(Boolean);
    if (!needsBindings || !prs.length) return;
    const bindings = localPrBindings(state.project);
    for (const pr of prs) checkPrBinding(bindings, { ...pr, handoff: undefined });
    return;
  }
  if (!groomingDestinations.includes(graph.id)) throw new Error(graph.id + ' does not accept grooming work');
  // Grooming work keeps its authority downstream only while the capabilities that enforce it are active.
  // Start, resume, recovery, G5 and the merge request all arrive here, so a lapsed activation stops them.
  const capabilities = resolvePortableGroomingCapabilities(state.project, { state });
  requireGroomingCapability(capabilities, 'grooming-remediation');
  requireGroomingCapability(capabilities, 'downstream-grooming-enforcement');
  const verified = verifyDownstreamHandoff(state, graph.id, { mergeStep });
  if (action === 'start') {
    checkDownstreamStarter(verified.handoff, payload.starter ?? localStarter(state), graph.id);
    checkAdmissionEvidence(verified, { state, payload, purpose: 'downstream-admission' });
  }
  if (verified.standalone && (action === 'start' || mergeStep)) checkCurrentStandaloneEvidence(state, verified, payload);
  if (needsBindings) {
    const bindings = localPrBindings(state.project);
    for (const pr of [pullOf(prHead), ...submitted].filter(Boolean)) checkPrBinding(bindings, { ...pr, handoff: verified.handoff });
  }
  if (mergeStep) checkPortableGroomingMerge(state, verified, node, payload);
  if (verified.standalone) return { standalone: true };
}

function checkCurrentStandaloneEvidence(state, { handoff, contract, candidate }, payload) {
  const claims = attestedClaims(state, payload)?.standaloneMaintenance;
  const scope = { projectId: handoff.origin.projectId, repository: handoff.origin.repository,
    now: new Date().toISOString(), maxAgeHours: evidenceMaxAge(state.project, handoff) };
  checkContractInventory(claims?.contractInventory, { ...scope, commitSha: contract.baselineSha, purpose: 'the current target' });
  checkStandaloneChangeEvidence(claims?.change, { ...scope, contract, candidate });
}

/**
 * Exact G5 for grooming work on Portable. Delegation is unavailable. The approvals come from the
 * ledger, the target and external evidence from a signed evidence-attestor attestation for this
 * exact checkpoint, and the PE review from a signed receipt for the exact head. G5 and the merge
 * request each need their own attestation: the merge request never reuses the G5 observation.
 * A human PE receipt is required when the grooming origin was manual. An ordered group needs a
 * signed observation of the whole group; this head must be its next authorized stage.
 */
function checkPortableGroomingMerge(state, verified, node, payload) {
  const { handoff, source } = verified;
  const pr = state.inputs.pr_head;
  const blocked = message => { throw new GroomingBlocked('grooming_merge_blocked', message); };
  if (!pr?.headSha || !pr.repository || !Number.isSafeInteger(pr.pullNumber)) blocked('Grooming merge checks need the exact pull request head');
  const g5 = node.id === 'g5' ? payload : (state.decisions ?? []).findLast(d => d.nodeId === 'g5');
  if (!(g5?.kind === 'human' && g5.roles?.includes('human-owner')))
    throw new Error('Grooming work merges only on an exact G5 decision by the human owner; delegation is disabled on Portable');
  const now = new Date().toISOString();
  const settings = validateGroomingRequest(source.inputs.grooming_request).settings;
  const observed = attestedClaims(state, payload)?.groomingRevalidation;
  if (!observed) blocked((node.id === 'g5' ? '' : 'The merge request needs its own observation; the G5 attestation is not reused. ') +
    'A project evidence attestor must sign the current target and external evidence for this head. Owner or operator input is not an observation.');
  const group = handoff.delivery.deliveryGroupMembers.length > 1;
  if (group && observed.group === undefined)
    throw new GroomingBlocked('grooming_group_observation_missing', 'Ordered delivery needs a signed observation of the whole group: its revision, plan, risk, stages and every prior merge receipt with intermediate verification.');
  const ledger = readLedger(state.project, ledgerKey(state));
  const ledgerState = foldLedger(ledger);
  if (group) checkGroupHistory(state, handoff, ledger, observed.group, now);
  const decisions = handoff.authority.decisions.map(d => {
    const stored = Object.values(ledgerState.decisions).find(x => x.id === d.id);
    return { id: d.id, kind: stored?.kind === 'owner' ? 'owner' : 'remedy', issuedAt: stored?.issuedAt };
  });
  const facts = { ...pick(observed, observedFactKeys), baselineSha: source.inputs.grooming_request.baselineSha, decisions };
  const assessment = assessRevalidation(facts, { settings, now });
  if (assessment.outcome !== 'retain') blocked('Revalidation before the merge recorded ' + assessment.outcome + ': ' + assessment.reasons.join('; '));
  const context = state.artifacts?.merge_context?.value;
  const authors = [context?.authorAgentId ?? context?.risk?.authorAgentId].filter(Boolean).map(id => ({ id }));
  const resolved = resolvePeReceipt(state.project, ledgerState, { handoff, pr, now, settings, authors });
  if (!resolved.receipt)
    throw new GroomingBlocked(handoff.origin.humanPeReviewRequired ? 'grooming_human_pe_receipt_missing' : 'grooming_pe_receipt_missing',
      'Record a signed ' + (handoff.origin.humanPeReviewRequired ? 'human ' : '') + 'PE review of ' + pr.repository + '#' + pr.pullNumber + ' at ' + pr.headSha +
      ' with polyforge grooming pe-receipt' + (resolved.errors.length ? ': ' + resolved.errors.join('; ') : ''));
  const level = observed.verificationRisk?.headSha === pr.headSha ? observed.verificationRisk.riskLevel : undefined;
  if (!level) blocked('Verified risk evidence for this head is missing from the attested observation');
  const evidence = observed.externalEvidence ?? {};
  const path = groomingMergePath({ handoff, peReceipt: resolved.receipt, now, settings, authors, ...pr, group: observed.group,
    host: { delegation: false }, verification: { status: 'rated', level, headSha: pr.headSha },
    liveChecks: { ran: true, revalidation: 'retain', externalEvidenceAt: evidence.observedAt, freshBeforeWrite: true,
      newCaller: (evidence.newCallers ?? []).length > 0, protectionActive: evidence.protectionRestored === true, flagChanged: evidence.flagChanged === true } });
  if (path.path !== 'exact') blocked(path.reasons.join('; ') + (group ? groupNext(observed.group) : ''));
  return { assessment, receipt: resolved.receipt, effective: handoff.risk.effective };
}

const groupNext = group => {
  try {
    const next = nextGroupStep({ ...group, stages: [...(group?.stages ?? [])].sort((a, b) => a.stage - b.stage) }, group?.receipts ?? [], group ?? {});
    return '. Next group step: ' + next.action + (next.memberId ? ' for ' + next.memberId : '') + (next.recoveryOrder ? ' in order ' + next.recoveryOrder.join(', ') : '');
  } catch (error) { return '. ' + error.message; }
};

/**
 * An attested failure in an ordered group stops that group revision for good: the host records
 * it once and later observations cannot clear it. Resume only with a fresh group review, which
 * produces a new handoff revision through a linked grooming run.
 */
function checkGroupHistory(state, handoff, ledger, group, now) {
  const revision = handoff.delivery.groupRevision ?? handoff.revision;
  const groupId = handoff.delivery.deliveryGroupId;
  const failed = ledger.events.find(e => e.type === 'delivery' && e.record?.kind === 'group-failure' &&
    e.record.groupId === groupId && e.record.groupRevision === revision);
  if (failed)
    throw new GroomingBlocked('grooming_group_failed', 'Group ' + groupId + ' revision ' + revision + ' failed at ' + failed.record.observedAt +
      '. Complete the approved recovery in order ' + failed.record.recoveryOrder.join(', ') + ', record the restored state and obtain fresh group review before resuming.');
  if (Array.isArray(group?.failures) && group.failures.length && group.groupId === groupId && group.groupRevision === revision) {
    const recoveryOrder = [...handoff.delivery.deliveryGroupMembers].sort((a, b) => b.stage - a.stage).map(m => m.memberId);
    appendLedger(state.project, ledgerKey(state), handoff.delivery.deliveryGroupMembers.map(m => ({ type: 'delivery',
      eventId: 'group-failure:' + groupId + ':' + revision + ':' + m.memberId, at: now, findingId: m.memberId,
      record: { kind: 'group-failure', groupId, groupRevision: revision, memberId: m.memberId, failures: group.failures, recoveryOrder,
        observedAt: now, observedBy: 'evidence-attestor', runId: state.runId } })));
    throw new GroomingBlocked('grooming_group_failed', 'An attested failure stops group ' + groupId + ' revision ' + revision +
      '. Run the approved recovery in order ' + recoveryOrder.join(', ') + ' and obtain fresh group review before resuming.');
  }
}

/**
 * Admission of a handoff-carrying run (downstream or maintenance start).
 *
 * Production, the default, re-observes at admission: the receiving run's start must be attested
 * by a project evidence attestor over a fresh observation that is bound to this handoff version,
 * this run and this purpose, and it must retain the batch (see grooming-external-evidence.mjs).
 * Only an explicit `experimental` level, chosen by the host gate or the protected trust file and
 * never by run input, keeps the older check below: the revalidation the grooming run recorded
 * must still be within externalEvidenceMaxAgeHours, otherwise the receiver holds until a linked
 * grooming run refreshes it. That check looks only at the past and is not production evidence.
 */
function checkAdmissionEvidence(verified, context = {}, now = new Date().toISOString()) {
  if (!context.state || resolveGroomingAssurance(context.state.project).mode !== ASSURANCE.experimental ||
      requirePortableGroomingCapability(context.state.project, 'downstream-grooming-enforcement', { state: context.state }).level !== 'experimental')
    return enforceTrustedAdmission({ project: context.state?.project, receiving: context.state, payload: context.payload, verified,
      purpose: context.purpose, readRun: runId => readLocalRun(context.state.project, runId), now,
      requireCapability: (project, capability) => requirePortableGroomingCapability(project, capability, { state: context.state }) });
  const { handoff, source, state } = verified;
  const record = state.revalidations.find(r => r.batchId === handoff.delivery.batchId && r.decisionId === handoff.authority.latestRevalidation);
  const observedAt = record?.facts?.externalEvidence?.observedAt;
  const settings = validateGroomingRequest(source.inputs.grooming_request).settings;
  if (!observedAt || expired(new Date(time(observedAt, 'observedAt') + resolveGroomingSettings(settings).externalEvidenceMaxAgeHours * 3_600_000).toISOString(), now))
    throw new GroomingBlocked('grooming_evidence_stale', 'The external evidence behind ' + handoff.delivery.batchId + ' is older than ' +
      settings.externalEvidenceMaxAgeHours + ' hours. Refresh it through a linked grooming run before admission.');
}

/** Ledger events after a saved downstream transition: the receipt on start and PR bindings. */
export function recordDownstreamGrooming(state, { action, nodeId, at = new Date().toISOString() }) {
  const handoff = state?.inputs?.grooming_handoff;
  if (!handoff || state.graphId === GROOMING_WORKFLOW) return null;
  const verified = state.graphId === MAINTENANCE_WORKFLOW ? verifyLocalHandoff(state.project, handoff, MAINTENANCE_WORKFLOW) : verifyDownstreamHandoff(state, state.graphId);
  const events = [];
  if (action === 'start') events.push(...downstreamReceiptEvents({ handoff: verified.handoff, workRef: verified.workRef, runId: state.runId,
    graphId: state.graphId, actor: localStarter(state), at, pr: pullOf(state.inputs.pr_head) }));
  if (action === 'start' && verified.maintenance) {
    const prior = verified.state.admissions[verified.maintenance.receiptId];
    events.push({ type: 'maintenance-admission', eventId: 'maintenance-admission:' + verified.maintenance.receiptId + ':' + state.runId,
      at, record: prior ?? { ...verified.maintenance, verificationRunId: state.runId,
        ...(verified.standalone && { standaloneFindingIds: verified.handoff.origin.subjectIds }) } });
  }
  if (action === 'submit' && nodeId) {
    for (const record of Object.values(state.artifacts ?? {}).filter(a => a.nodeId === nodeId)) {
      const pr = pullOf(record.value);
      if (pr) events.push(prBindingEvent({ handoff: verified.handoff, workRef: verified.workRef, runId: state.runId, at, pr }));
    }
  }
  return events.length ? appendLedger(state.project, ledgerKey(state), events) : null;
}

/** Called after the engine saved a transition. Appends the implied ledger events idempotently. */
export function syncGroomingLedger(state, transition) {
  if (state.graphId !== GROOMING_WORKFLOW) return null;
  const run = portableRun(state);
  const events = groomingLedgerEvents(run, { ...transition, at: transition.at ?? new Date().toISOString() });
  if (!events.length) return null;
  return appendLedger(state.project, ledgerKey(state), events);
}

/** Rebuild the ledger events of a run from its checkpoint after an interrupted write. */
export function resyncRun(project, runId) {
  const state = readLocalRun(project, runId);
  if (state.graphId !== GROOMING_WORKFLOW && state.inputs?.grooming_handoff) {
    const results = [recordDownstreamGrooming(state, { action: 'start', at: state.events[0]?.time })];
    for (const nodeId of Object.keys(state.completed ?? {})) results.push(recordDownstreamGrooming(state, { action: 'submit', nodeId,
      at: state.events.findLast(e => e.type === 'submit' && e.nodeId === nodeId)?.time }));
    return results.filter(Boolean);
  }
  if (state.graphId !== GROOMING_WORKFLOW) throw new Error('Not a codebase-grooming run or a run carrying grooming work');
  const results = [syncGroomingLedger(state, { action: 'start', at: state.events[0]?.time })];
  for (const d of state.decisions) results.push(syncGroomingLedger(portableAt(state, d.id), { action: 'decide', nodeId: d.nodeId, outcome: d.outcome, decisionId: d.id,
    at: state.events.find(e => e.type === 'decision' && e.nodeId === d.nodeId)?.time }));
  if (state.completed?.handoff) results.push(syncGroomingLedger(state, { action: 'submit', nodeId: 'handoff', attempt: state.attempts.handoff,
    at: state.events.findLast(e => e.type === 'submit' && e.nodeId === 'handoff')?.time }));
  return results.filter(Boolean);
}
// Replay decisions in order so each sees only the decisions recorded before it.
function portableAt(state, decisionId) {
  const index = state.decisions.findIndex(d => d.id === decisionId);
  return { ...state, decisions: state.decisions.slice(0, index + 1) };
}

// ---- Architecture follow-up offers ------------------------------------------

function offerContext(project, state) {
  return { projectId: state.inputs?.projectId ?? projectPath(project), repository: state.inputs?.repository ?? repositoryOf(project) };
}

/** Persist one offer per project and completed architecture-improvement run. */
export function recordArchitectureOffer(project, state, now = new Date().toISOString()) {
  if (state?.graphId !== 'architecture-improvement' || state.active?.length) return null;
  // An inactive offer capability leaves the architecture run exactly as it was: no offer, no ledger write.
  if (!portableGroomingCapabilityActive(project, 'architecture-grooming-offer', { state })) return null;
  const context = offerContext(project, state);
  const decision = (state.decisions ?? []).findLast(d => d.nodeId === 'authorize-tech-debt');
  const offer = planArchitectureOffer({ ...context, now, run: { id: state.runId, graphId: state.graphId, ends: state.ends,
    decisionId: decision?.id, decisionLink: decision && 'polyforge status --run ' + state.runId } });
  if (!offer) return null;
  const existing = foldLedger(readLedger(project, context)).offers[offer.offerId];
  if (existing) return existing;
  appendLedger(project, context, [{ type: 'architecture-offer', eventId: offer.offerId, at: now, offer }]);
  return offer;
}

function activeReviews(runs, { projectId, repository }) {
  return runs.filter(s => s.graphId === GROOMING_WORKFLOW && s.active?.length &&
    s.inputs?.grooming_request?.projectId === projectId && s.inputs.grooming_request.repository === repository)
    .map(s => ({ runId: s.runId, projectId, scope: s.inputs.grooming_request.scope, nextAction: s.active.join(', ') }));
}

function projectOffers(project, runs) {
  const contexts = new Map();
  for (const run of runs) {
    if (run.graphId !== 'architecture-improvement' || run.active?.length) continue;
    const offer = recordArchitectureOffer(project, run);
    if (!offer) continue;
    const { projectId, repository } = offer;
    contexts.set(JSON.stringify([projectId, repository]), { projectId, repository });
  }
  return [...contexts.values()].flatMap(key => Object.values(foldLedger(readLedger(project, key)).offers));
}

export function listOffers(project) {
  if (!portableGroomingCapabilityActive(project, 'architecture-grooming-offer')) return [];
  const runs = localRuns(project);
  return projectOffers(project, runs).filter(o => ['pending', 'later'].includes(o.status)).map(o => ({ ...o,
    activeReviews: activeReviews(runs, o) }));
}

/**
 * Record the operator's answer. Starting choices create the grooming run with the stable
 * runId carried in the answer, so a retried answer reuses the same run.
 */
export function answerOffer({ project, offerId, answer, start }) {
  requirePortableGroomingCapability(project, 'architecture-grooming-offer');
  const lock = path.join(groomingDirectory(project, { create: true }), 'offer-' + sha256(offerId));
  return withFileLock(lock, () => applyOfferAnswer(project, offerId, answer, start));
}

function applyOfferAnswer(project, offerId, answer, start) {
  const runs = localRuns(project);
  const offer = projectOffers(project, runs).find(o => o.offerId === offerId);
  if (!offer) throw new Error('Unknown grooming offer ' + offerId);
  const { projectId, repository } = offer;
  const context = { projectId, repository };
  const existing = runs.find(s => {
    const r = s.inputs?.grooming_request;
    return s.graphId === GROOMING_WORKFLOW && r?.projectId === projectId && r.repository === repository &&
      r.source?.offerId === offerId && r.source.architectureRunId === offer.architectureRunId;
  });
  // Repair a crash after saving the run but before acknowledging the answer.
  if (existing && ['pending', 'later'].includes(offer.status)) {
    const request = existing.inputs.grooming_request;
    answer = { choice: request.scope.kind === 'full' ? 'start-full' : 'start-affected', scope: request.scope,
      answerId: request.source.answerId ?? answer.answerId, runId: existing.runId, startNew: true };
  }
  const runId = answer.runId ?? (answer.choice === 'continue' ? undefined : 'grooming-' + offerId.slice(-24));
  const outcome = answerArchitectureOffer(offer, { ...answer, runId, operator: { kind: 'human', id: 'local-owner' } },
    { activeReviews: activeReviews(runs, offer), derivedScope: answer.scope });
  if (outcome.unchanged) return outcome.result;
  let run;
  if (outcome.result.status === 'started') {
    run = existing;
    if (!run) {
      const baselineSha = answer.baselineSha ?? headOf(project);
      if (!baselineSha) throw new Error('Pass baselineSha: the project has no Git HEAD');
      const settings = foldLedger(readLedger(project, context)).settings.at(-1)?.to;
      const request = { kind: 'grooming-request', version: 1, projectId, repository, baselineSha,
        ...(settings && { settings, previousSettings: settings }),
        auditIntent: 'audit-only', scope: outcome.result.scope, requestedBy: 'human-owner',
        source: { kind: 'architecture-offer', offerId, answerId: answer.answerId, architectureRunId: offer.architectureRunId, decisionId: offer.decisionId } };
      launchingOffers.set(offerId, outcome.result.runId);
      try {
        run = start({ project, stack: 'adlc', graphId: GROOMING_WORKFLOW, mode: answer.mode ?? 'manual', runId: outcome.result.runId,
          inputs: { grooming_request: request } });
      } finally { launchingOffers.delete(offerId); }
      if (run?.graphId !== GROOMING_WORKFLOW || run.runId !== outcome.result.runId) return run;
    }
  }
  if (!outcome.replay) appendLedger(project, context, [{ type: 'offer-answer', eventId: offerId + ':' + answer.answerId,
    at: new Date().toISOString(), offerId, result: { status: outcome.offer.status, ...(outcome.offer.runId && { runId: outcome.offer.runId }),
      answers: outcome.offer.answers } }], readLedger(project, context).revision);
  return run ? { ...outcome.result, run: { runId: run.runId, active: run.active } } : outcome.result;
}

// External observations an operator or scheduled scan may record. Decisions, handoffs and
// offers are written only by their transitions.
const recordableTypes = ['observation', 'exemption', 'handoff-receipt', 'delivery', 'finding-status', 'prevention-status'];

export const standaloneMergeSigningMessage = (project, receipt) => mergeReceiptSigningMessage(project, { ...receipt, kind: LEGACY_MERGE_KIND });
export const standaloneClosureSigningMessage = (project, closure) => closureSigningMessage(project, { ...closure, kind: LEGACY_CLOSURE_KIND });
/** Bytes the evidence attestor signs for a merge receipt, and the PE signs for a closure, of the current kinds. */
export const deliveryMergeSigningMessage = mergeReceiptSigningMessage;
export const findingClosureSigningMessage = closureSigningMessage;

function verifyApproval(project, state, decision, nodeId, subjectName, role, humanRequired) {
  const key = trustConfig(project)?.keys.find(k => k.id === decision?.actor && k.id === decision.authority?.keyId &&
    (k.kind === 'human' || (!humanRequired && k.kind === 'agent')) && k.roles?.includes(role));
  const subject = decisionSubjects(state)[subjectName];
  requireThat(key && decision.authorityVerified === true && decision.subjectsSigned === true && /^[a-f0-9]{64}$/.test(decision.signedCheckpoint) &&
    subject && stableJson(subject) === stableJson(decision.subjects?.[subjectName]) && verifiesSignature(key,
      decisionBytes(state, { id: nodeId, type: 'decision' }, decision, decision.signedCheckpoint), decision.authority.signature),
  'Delivery needs the signed ' + nodeId + ' approval of the exact ' + subjectName);
}

// The PE and owner approvals the handoff names must be the signed decisions of the source run.
function verifySourceApprovals(project, source, handoff) {
  for (const approval of handoff.authority.decisions) {
    const decisionId = approval.id.slice(0, -(handoff.delivery.batchId.length + 1));
    const stored = source.decisions?.find(d => d.id === decisionId);
    requireThat(stored && ['approve-remedy', 'owner-approval'].includes(stored.nodeId), 'The source run has no signed approval ' + decisionId);
    const owner = stored.nodeId === 'owner-approval';
    verifyApproval(project, source, stored, stored.nodeId, 'reviewed_grooming_report', owner ? 'human-owner' : 'principal-engineer', owner || handoff.origin.humanPeReviewRequired);
  }
}

const sortedUnique = values => [...new Set(values.filter(Boolean))].sort();

/**
 * Everything the host can prove about a completed verification run that carries grooming work, on
 * every provable route: contracted maintenance, standalone maintenance and ordinary verification.
 * The receipt is issued only after the PR provider confirms the actual merge of this completed request.
 */
function deliverySubject(project, state, deliveredAt) {
  const end = state.events?.findLast(e => e.type === 'end' && e.nodeId === 'implementation-merge-requested');
  requireThat(sameProjectPath(projectPath(project), state.project) && state.graphId === 'verification' &&
    DELIVERY_VERIFICATION_VERSIONS.includes(state.graphVersion) && isObject(state.inputs?.grooming_handoff) && !state.active?.length &&
    !state.supersededBy && end && state.ends?.some(e => e.nodeId === end.nodeId),
  'Delivery needs a completed local verification merge request that carries its grooming handoff');
  const finishedAt = time(end.time, 'merge request completion');
  requireThat(!deliveredAt || time(deliveredAt, 'mergedAt') >= finishedAt, 'The recorded merge predates the completed Verification request');
  const hasReceipt = state.inputs.maintenance_admission_receipt !== undefined;
  const destination = state.inputs.grooming_handoff.delivery?.destination;
  // A handoff to any other graph has no delivery chain this host can check. Hold; never infer it.
  if (!hasReceipt && destination !== 'verification') throw unprovenRoute(destination);
  const verified = verifyDownstreamHandoff(state, 'verification', { mergeStep: true, deliveredAt: deliveredAt ?? end.time });
  const { handoff, workRef, source, standalone } = verified;
  const route = deliveryRoute({ destination: handoff.delivery.destination, hasMaintenanceReceipt: hasReceipt, standalone: Boolean(standalone) });
  const ledgerState = verified.state;
  const pr = state.inputs.pr_head;
  const admission = verified.maintenance;
  if (admission) {
    const recorded = ledgerState.admissions[admission.receiptId];
    requireThat(recorded?.verificationRunId === state.runId, 'Delivery needs the accepted maintenance admission and its bound PR');
  }
  const binding = ledgerState.prBindings[prBindingKey(pr.repository, pr.pullNumber)];
  requireThat(binding?.workRef === workRef && binding.handoffId === handoff.id, 'Delivery needs the accepted handoff and its bound PR');
  const member = handoff.delivery.deliveryGroupMembers.find(m => m.memberId === binding.memberId);
  requireThat(member && member.repository === pr.repository, 'The bound PR must belong to an approved delivery member');
  const findingIds = sortedUnique(handoff.origin.subjectIds);
  requireThat(findingIds.length === handoff.origin.subjectIds.length && findingIds.every(id => {
    const finding = ledgerState.findings[id];
    return isObject(finding) && ['confirmed', 'reopened'].includes(finding.status) && present(finding.runId) && present(finding.decision?.by);
  }), 'Delivery needs the PE-confirmed findings approved in the accepted handoff');
  if (verified.contract) requireThat(stableJson(sortedUnique(verified.contract.subjectIds)) === stableJson(findingIds), 'Delivery needs the finding approved in the accepted handoff');
  verifySourceApprovals(project, source, handoff);

  const g5 = state.decisions?.findLast(d => d.nodeId === 'g5');
  const request = state.artifacts?.implementation_merge_request;
  const manifest = state.artifacts?.verification_manifest;
  requireThat(g5?.outcome === 'accept' && state.completed?.g5?.outcome === 'accept' && request?.nodeId === 'request-merge' &&
    request.attempt === state.completed?.['request-merge']?.attempt && manifest?.nodeId === 'verify-head' &&
    manifest.value?.checkoutSha === pr.headSha, 'Delivery needs the exact completed Verification outputs and G5');
  verifyApproval(project, state, g5, 'g5', 'verification_manifest', 'human-owner', true);
  let maintenance;
  if (admission) {
    maintenance = readMaintenanceRun(project, admission.maintenanceRunId);
    const approval = maintenance.decisions?.find(d => d.id === admission.admissionDecisionId);
    verifyApproval(project, maintenance, approval, 'admit-maintenance', 'maintenance_contract', 'principal-engineer', handoff.origin.humanPeReviewRequired);
  }
  const output = request.value;
  requireThat(output?.decisionId === g5.id && output.runId === state.runId && output.repository === pr.repository &&
    output.pullNumber === pr.pullNumber && output.headSha === pr.headSha && (!verified.candidate || output.headSha === verified.candidate.headSha) &&
    output.manifest?.id === g5.subjects.verification_manifest.id && output.manifest?.revisionId === g5.subjects.verification_manifest.version,
  'The completed merge request must bind the signed G5, Verification manifest and admitted candidate');
  const pins = state.inputs.contract_pins;
  if (route !== 'maintenance-standalone')
    requireThat(Array.isArray(pins) && pins.length > 0, 'Delivery of contracted work needs the product and technical contract pins verified at G5');
  const settings = validateGroomingRequest(source.inputs.grooming_request).settings;
  const context = state.artifacts?.merge_context?.value;
  const mergeAuthors = [context?.authorAgentId ?? context?.risk?.authorAgentId].filter(Boolean).map(id => ({ id }));
  const peReview = resolvePeReceipt(project, ledgerState, { handoff, pr, now: end.time, settings, authors: mergeAuthors });
  requireThat(peReview.receipt, 'Delivery needs the signed PE review of ' + pr.repository + '#' + pr.pullNumber + ' at ' + pr.headSha +
    (peReview.errors?.length ? ': ' + peReview.errors.join('; ') : ''));

  let subject;
  if (route === 'maintenance-standalone') {
    // The original standalone subject, unchanged, so receipts already in a ledger keep verifying.
    subject = { kind: LEGACY_MERGE_KIND, version: 1, projectId: handoff.origin.projectId, repository: output.repository,
      pullNumber: output.pullNumber, headSha: output.headSha, decisionId: g5.id, manifestId: output.manifest.id, revisionId: output.manifest.revisionId,
      manifestDigest: groomingDigest(manifest.value), requestDigest: groomingDigest(output), handoffId: handoff.id, findingId: findingIds[0],
      verificationRunId: state.runId, admissionReceiptId: admission.receiptId };
    requireThat(findingIds.length === 1 && handoff.delivery.deliveryGroupMembers.length === 1, 'Standalone delivery covers one finding and one member');
  } else {
    subject = { kind: MERGE_RECEIPT_KIND, version: 1, route, projectId: handoff.origin.projectId, repository: output.repository,
      pullNumber: output.pullNumber, headSha: output.headSha, decisionId: g5.id, manifestId: output.manifest.id, revisionId: output.manifest.revisionId,
      manifestDigest: groomingDigest(manifest.value), requestDigest: groomingDigest(output), handoffId: handoff.id, handoffRevision: handoff.revision,
      handoffDigest: groomingDigest(handoff), sourceRunId: handoff.origin.sourceRunId, approvalSubjectDigest: handoff.authority.decisions[0].subjectDigest,
      findingIds, memberId: member.memberId, stage: member.stage, groupRevision: handoff.delivery.groupRevision ?? handoff.revision,
      verificationRunId: state.runId, admissionReceiptId: admission?.receiptId ?? null, contractPinsDigest: groomingDigest(pins ?? []),
      contractMergeReceiptDigest: state.inputs.contract_merge_receipt === undefined ? null : groomingDigest(state.inputs.contract_merge_receipt),
      peReceiptDigest: groomingDigest({ reviewer: peReview.receipt.reviewer.id, executionId: peReview.receipt.executionId, signature: peReview.receipt.signature }) };
  }
  const assignments = [state, maintenance].flatMap(run => Object.values(run?.assignments ?? {}));
  return { subject, route, findingIds, handoff, humanPeRequired: handoff.origin.humanPeReviewRequired,
    authors: sortedUnique([output.authorAgentId, ...mergeAuthors.map(a => a.id), ...assignments.map(a => a?.actor)]),
    executions: sortedUnique([g5.session, ...assignments.map(a => a?.session)]) };
}

function verifyDelivery(project, ledger, record, now) {
  requireThat(isObject(record) && deliveryReceiptKinds.includes(record.kind), 'Delivery needs the signed merge receipt of the actual merge');
  const key = trustConfig(project)?.keys.find(k => k.id === record.keyId && k.kind === 'attestor' && k.roles?.includes('evidence-attestor'));
  requireThat(verifiesSignature(key, mergeReceiptSigningMessage(project, record), record.signature),
    'Delivery needs a signature from a trusted project evidence attestor');
  checkMergeObservation(record, { now });
  const state = readLocalRun(project, record.verificationRunId);
  const verified = deliverySubject(project, state, record.mergedAt);
  checkMergedHead(record, verified.subject.headSha);
  requireThat(ledger.projectId === record.projectId && ledger.repository === record.repository &&
    sameSubject(record, verified.subject),
  'The merge receipt must match the approved finding, admission, Verification output and exact PR');
  return verified;
}

// A finding is covered by a delivery only while the ledger still holds it as confirmed or reopened.
function prepareDelivery(project, ledger, event, now) {
  const { record } = event;
  // A replay of a recorded receipt is a no-op, even after its finding closed. Changed content conflicts.
  if (isObject(record) && present(record.verificationRunId) && deliveryReceiptKinds.includes(record.kind)) {
    const stored = ledger.events.find(e => e.eventId === deliveryEventId(record, event.findingId));
    if (stored) return { type: 'delivery', eventId: stored.eventId, at: now, findingId: event.findingId, record };
  }
  const { subject, findingIds } = verifyDelivery(project, ledger, record, now);
  requireThat(findingIds.includes(event.findingId), 'The merge receipt applies only to its approved finding');
  const eventId = deliveryEventId(record, event.findingId);
  requireThat(!ledger.events.some(e => e.type === 'delivery' && deliveryReceiptKinds.includes(e.record?.kind) &&
    e.record.repository === subject.repository && e.record.pullNumber === subject.pullNumber && e.record.verificationRunId !== subject.verificationRunId),
  'This merged pull request already has a delivery receipt');
  return { type: 'delivery', eventId, at: now, findingId: event.findingId, record };
}

// Handoffs of this finding whose destination Portable cannot follow to a merge.
function unprovenDestinations(project, ledger, findingId) {
  return [...new Set(localRuns(project).filter(r => r.graphId === GROOMING_WORKFLOW).flatMap(run =>
    (run.artifacts?.grooming_handoffs?.value?.units ?? []).filter(u => ['handed-off', 'pending'].includes(u.status) &&
      u.handoff?.origin?.projectId === ledger.projectId && u.handoff.origin.repository === ledger.repository &&
      u.handoff.origin.subjectIds?.includes(findingId) && !provableDestinations.includes(u.destination)).map(u => u.destination)))];
}

function prepareClosure(project, ledger, event, finding, now) {
  const { closure, findingId } = event;
  requireThat(closureKinds.includes(closure?.kind) && closure.version === 1 && closure.findingId === findingId &&
    closure.projectId === ledger.projectId && closure.repository === ledger.repository,
  'Closure needs signed closure evidence for this project and finding');
  const eventId = closureEventId(closure);
  // A replay of a recorded closure is a no-op, even after the finding moved on.
  if (ledger.events.some(e => e.eventId === eventId)) return { type: 'finding-status', eventId, at: now, findingId, status: 'closed', closure };
  let receipts;
  try { receipts = receiptsOfClosure(ledger, closure, findingId); }
  catch (error) {
    const held = unprovenDestinations(project, ledger, findingId);
    if (!held.length) throw error;
    throw new GroomingBlocked('grooming_delivery_route_unproven', error.message + '. ' + unprovenRoute(held.join(', ')).blocker.message, { destinations: held, remedy: 'hold' });
  }
  const verified = receipts.map(record => verifyDelivery(project, ledger, record, now));
  const { handoff } = verified[0];
  requireThat(verified.every(v => v.subject.handoffId === handoff.id && v.findingIds.includes(findingId)),
    'Closure needs the recorded merge receipt for this finding');
  const reviewer = closure.verifiedBy;
  const authors = sortedUnique(verified.flatMap(v => v.authors));
  const executions = sortedUnique(verified.flatMap(v => v.executions));
  const key = trustConfig(project)?.keys.find(k => k.id === reviewer?.id && k.kind === reviewer.kind &&
    (k.kind === 'human' || (!verified[0].humanPeRequired && k.kind === 'agent')) && k.roles?.includes('principal-engineer'));
  requireThat(key && reviewer.roles?.length === 1 && reviewer.roles[0] === 'principal-engineer' && present(closure.executionId) &&
    !authors.includes(key.id) && !executions.includes(closure.executionId) &&
    verifiesSignature(key, closureSigningMessage(project, closure), closure.signature),
  'Closure must be signed by an independent authorized principal-engineer');
  if (closure.kind === CLOSURE_KIND) checkGroupReceipts(receipts, handoff, closure);
  checkClosureAgainstReceipts(closure, receipts, { finding, now });
  checkClosure(closure, finding, { ledger, findingId, now });
  return { type: 'finding-status', eventId, at: now, findingId, status: 'closed', closure };
}

function prepareFindingStatus(project, ledger, event, now) {
  requireThat(recordableFindingStatuses.includes(event.status),
    'Use a recorded closure or a recognized hold or reopening status (' + recordableFindingStatuses.join(', ') + ')');
  const finding = foldLedger(ledger).findings[event.findingId];
  if (event.status === 'closed') return prepareClosure(project, ledger, event, finding, now);
  requireThat(event.status !== 'reopened' || finding?.status === 'closed', 'Only a closed finding can be reopened');
  requireThat(present(event.reason), 'Record why the finding is ' + event.status + ' (reason)');
  // A caller can supply a stable eventId to make a retry a no-op; otherwise the write is bound to the revision it was based on.
  return { type: 'finding-status', eventId: event.eventId ?? 'finding-status:' + event.findingId + ':' + event.status + ':' + ledger.revision, at: now,
    findingId: event.findingId, status: event.status, reason: event.reason };
}

export function recordLedgerEvents(project, data) {
  requirePortableGroomingCapability(project, 'grooming-audit');
  const { projectId, repository, expectedRevision, events } = data ?? {};
  if (!Array.isArray(events) || !events.length) throw new Error('Pass events to record');
  const ledger = readLedger(project, { projectId, repository });
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== ledger.revision)
    throw new Error('Supply the current expectedRevision from grooming ledger');
  const state = foldLedger(ledger);
  const settings = state.settings.at(-1)?.to;
  const now = new Date().toISOString();
  let staged = ledger;
  const prepared = events.map(event => {
    if (!recordableTypes.includes(event.type)) throw new Error(event.type + ' events are written only by their workflow transition');
    if (['delivery', 'finding-status', 'handoff-receipt', 'prevention-status', 'exemption'].includes(event.type))
      requirePortableGroomingCapability(project, 'grooming-remediation');
    if (['delivery', 'finding-status'].includes(event.type)) requireThat(present(event.findingId), 'Ledger event needs a findingId');
    if (event.type === 'prevention-status') event = preparePreventionEvent(project, staged, event, now);
    // Delivery and closure never rest on a status or a claim. Each needs signed evidence of the
    // actual merge and an independent PE closure, whatever route delivered the work.
    else if (event.type === 'delivery') event = prepareDelivery(project, staged, event, now);
    else if (event.type === 'finding-status') event = prepareFindingStatus(project, staged, event, now);
    if (event.type === 'exemption') {
      const x = event.record ?? {};
      if (!event.exemptionId) throw new Error('Exemption needs exemptionId');
      for (const key of ['ruleId', 'fingerprint', 'owner', 'grantedAt', 'expiresAt']) if (!x[key]) throw new Error('Exemption needs ' + key);
      const prior = foldLedger(staged).exemptions[event.exemptionId];
      if (prior) requireThat(prior.ruleId === x.ruleId && prior.fingerprint === x.fingerprint,
        'An exemption cannot be transferred to another rule or occurrence');
      if (x.status !== 'removed') checkPreventionExemption(staged, x);
      else requireThat(prior, 'Only a recorded exemption can be removed');
      event = { ...event, record: { ...x, noticeAt: exemptionNoticeAt(x, settings), noticeSent: false } };
    }
    staged = appendLedgerEvent(staged, event).ledger;
    return event;
  });
  return appendLedger(project, { projectId, repository }, prepared, expectedRevision);
}

// ---- Read-only evaluations ---------------------------------------------------

export const evaluations = {
  removal: data => assessRemovalCandidate(data.candidate, { settings: data.settings, now: data.now ?? new Date().toISOString(), previous: data.previous }),
  lint: data => (data.observations ?? []).map(o => ({ fingerprint: o.fingerprint, ...classifyLintObservation({ ...o, now: o.now ?? data.now ?? new Date().toISOString() }) })),
  merge: data => groomingMergePath({ ...data, now: data.now ?? new Date().toISOString(), host: { ...data.host, delegation: portableGroomingSupport['grooming-merge-delegation'].enabled } }),
  // The next step of an ordered delivery group from an observed plan, receipts and failures.
  group: data => nextGroupStep(data.plan, data.receipts ?? [], data),
  settings: data => settingsChangeAuthority(data.from, data.to),
};

/** Values a recording actor needs for the active grooming gates. Read-only. */
export function inspectRun(project, runId) {
  const state = readLocalRun(project, runId);
  if (state.graphId === 'verification' && state.inputs?.grooming_handoff) {
    // The subject the evidence attestor signs once the provider has merged the exact PR head. Only a
    // run that really reached its merge request has one; a run on an unprovable route has none.
    const status = { runId, active: state.active, ends: state.ends };
    if (!state.ends?.some(e => e.nodeId === 'implementation-merge-requested')) return status;
    try {
      const delivery = deliverySubject(project, state);
      return { ...status, delivery_route: delivery.route, delivery_receipt_subject: delivery.subject,
        ...(delivery.route === 'maintenance-standalone' && { standalone_merge_receipt_subject: delivery.subject }) };
    } catch (error) { return { ...status, delivery_unavailable: error.message }; }
  }
  if (state.graphId === MAINTENANCE_WORKFLOW) {
    const status = { runId, active: state.active, ends: state.ends };
    if (!state.active.includes('verify-maintenance')) return status;
    verifyLocalHandoff(project, state.inputs.grooming_handoff, MAINTENANCE_WORKFLOW);
    const { receipt, standalone } = localMaintenanceReceipt(state);
    return { ...status, maintenance_admission_receipt: receipt, ...(standalone && { standalone_maintenance_admission: standalone }) };
  }
  if (state.graphId !== GROOMING_WORKFLOW) throw new Error('Not a codebase-grooming run');
  const run = portableRun(state);
  const safe = fn => { try { return fn(); } catch (error) { return { unavailable: error.message }; } };
  return { runId, active: state.active, ends: state.ends,
    expectedRoutes: Object.fromEntries(state.active.map(id => [id, safe(() => expectedHostRoute(run, id))]).filter(([, v]) => v !== undefined)),
    selectableBatches: safe(() => selectableBatches(run)), selectedBatches: safe(() => selectedBatchIds(run)),
    pendingApproval: safe(() => pendingApprovalBatches(run)), remedyRoutes: safe(() => remedyRoutes(run)),
    revalidationBatches: safe(() => revalidationBatches(run)), awaitingOwner: safe(() => ownerPendingBatches(run)),
    approvalSubjects: safe(() => Object.fromEntries(pendingApprovalBatches(run).map(id => [id, approvalSubjectDigest(run, id)]))),
    // Unobserved facts. Add only observations a project evidence attestor signs for the decision.
    revalidationFacts: safe(() => portableRevalidationFacts(state)),
    // How each handed-off unit can reach a closed finding. A destination without a provable chain holds.
    deliveryRoutes: safe(() => (state.artifacts?.grooming_handoffs?.value?.units ?? []).filter(u => ['handed-off', 'pending'].includes(u.status)).map(u => ({
      batchId: u.batchId, destination: u.destination, findingIds: u.handoff?.origin?.subjectIds,
      ...(provableDestinations.includes(u.destination) ? { provable: true } : { provable: false, hold: unprovenRoute(u.destination).blocker.message }) }))),
    reportDigest: state.artifacts?.reviewed_grooming_report ? groomingDigest(state.artifacts.reviewed_grooming_report.value) : undefined };
}

/**
 * What is active for this project and why the rest is not. `portable` holds the resolved entries the
 * gates use; `summary` is the same in short form. Read-only: it activates nothing.
 */
export function capabilities(project = process.cwd()) {
  const resolved = resolvePortableGroomingCapabilities(project);
  return { portable: resolved, summary: describeGroomingCapabilities(resolved), support: portableGroomingSupport,
    host: portableGroomingHost(project), pack: portableGroomingPack(),
    activation: { env: GROOMING_ACTIVATION_ENV, configured: Boolean(process.env[GROOMING_ACTIVATION_ENV]), guide: 'docs/grooming-activation.md',
      experiment: 'Save portableExperimentalActivation(project, { acknowledgedBy }) as JSON at an absolute path outside the repository and set ' + GROOMING_ACTIVATION_ENV + ' to it.' },
    matrix: groomingCapabilityMatrix };
}

/** Owner confirmation claims for a grooming start whose settings need human authority. */
export function groomingStartClaims(inputs) {
  const request = inputs?.grooming_request;
  if (!request) return undefined;
  let authority;
  try { authority = settingsChangeAuthority(request.previousSettings ?? {}, request.settings ?? {}); } catch { return undefined; }
  if (!authority.changed.length) return undefined;
  return { groomingSettingsReviewed: true, settings: authority.to, changed: authority.changed,
    requiresHuman: authority.humanReasons, settingsChangeDigest: groomingDigest(request.settingsChange ?? null) };
}

// Keep le_self_review away from the PE until the first assessment is recorded.
export function withholdSelfReview(state) {
  if (state?.graphId !== GROOMING_WORKFLOW || state.completed?.['first-assessment'] || !state.artifacts?.le_self_review) return state;
  const mask = record => ({ ...record, value: { withheld: true, digest: groomingDigest(record.value),
    reason: 'Withheld until the PE records pe_first_assessment' } });
  return { ...state, artifacts: { ...state.artifacts, le_self_review: mask(state.artifacts.le_self_review) },
    artifactHistory: (state.artifactHistory ?? []).map(r => r.name === 'le_self_review' ? mask(r) : r) };
}

export { stableJson };
