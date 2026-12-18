import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { projectPath, runStorage } from './project-path.mjs';
import { readRunFile } from './run-files.mjs';
import { isRunId } from './run-id.mjs';
import {
  GROOMING_WORKFLOW, MAINTENANCE_WORKFLOW, GroomingBlocked, groomingDigest, stableJson,
  emptyLedger, appendLedgerEvent, foldLedger, planArchitectureOffer, answerArchitectureOffer,
  assessRemovalCandidate, classifyLintObservation, groomingMergePath, groomingCapabilityMatrix,
  groomingRunAdapter, checkGroomingTransition, groomingLedgerEvents, isGroomingGraph, validateGroomingRequest,
  validateGroomingHandoff, settingsChangeAuthority, exemptionNoticeAt, expectedHostRoute, selectableBatches, selectedBatchIds,
  pendingApprovalBatches, remedyRoutes, revalidationBatches, verifyHandoffSource, checkDownstreamStarter, downstreamReceiptEvents,
  prBindingEvent, checkPrBinding, groomingDestinations, assessRevalidation, checkPeReviewReceipt, highestRisk, ownerPendingBatches,
} from '../shared/adlc/runtime/grooming.mjs';

// Portable host for codebase grooming: the project ledger, architecture follow-up offers and
// the domain hook. Local records are owner-only files; they are never Paperclip decisions.

// Capabilities this Portable release enables. Maintenance admission and merge delegation stay
// disabled until implementation and verification accept the maintenance contract and the
// delegated path can run the grooming checks.
export const portableGroomingCapabilities = Object.freeze({
  'grooming-audit': { enabled: true },
  'grooming-remediation': { enabled: true },
  'architecture-grooming-offer': { enabled: true },
  // Start, resume, PR binding and exact G5 verify the carried handoff against the local source
  // run and ledger. A manual grooming origin needs a human PE receipt per head, which a local
  // run file cannot authenticate, so that G5 stays blocked here.
  'downstream-grooming-enforcement': { enabled: true, limits: ['human PE review receipts are unsupported; manual-origin work blocks at G5'] },
  'maintenance-admission': { enabled: false, reason: 'Portable verification does not accept maintenance_admission_receipt' },
  'grooming-merge-delegation': { enabled: false, reason: 'the Portable sync-grant path cannot run the grooming checks; grooming work uses exact G5' },
});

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
  if (action === 'recover') return;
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
  if (action === 'start' && graph.id === MAINTENANCE_WORKFLOW) checkMaintenanceSource(state.project, validateGroomingHandoff(state.inputs.grooming_handoff));
  const key = ledgerKey(state);
  const needsLedger = (action === 'start' && graph.id === GROOMING_WORKFLOW) ||
    (action === 'submit' && ['confirm', 'prevent-recurrence', 'load-linked-report'].includes(node?.id));
  const ledger = needsLedger ? readLedger(state.project, key) : undefined;
  checkGroomingTransition(run, {
    action, nodeId: node?.id, outcome: payload.outcome, artifacts, ledger, capabilities: portableGroomingCapabilities,
    actor: action === 'submit' ? { id: payload.actor, session: payload.session } : state.startedBy,
    decision: action === 'decide' ? { id: undefined, actor: { id: payload.actor, session: payload.session, kind: payload.kind, roles: payload.roles }, grooming: payload.grooming } : undefined,
  });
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

function checkMaintenanceSource(project, handoff) {
  verifyLocalHandoff(project, handoff, MAINTENANCE_WORKFLOW);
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

const pullOf = value => value && typeof value.repository === 'string' && Number.isSafeInteger(value.pullNumber)
  ? { repository: value.repository, pullNumber: value.pullNumber } : undefined;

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
    const prs = [pullOf(prHead), ...submitted].filter(Boolean);
    if (!needsBindings || !prs.length) return;
    const bindings = localPrBindings(state.project);
    for (const pr of prs) checkPrBinding(bindings, { ...pr, handoff: undefined });
    return;
  }
  if (!groomingDestinations.includes(graph.id)) throw new Error(graph.id + ' does not accept grooming work');
  if (state.inputs?.maintenance_admission_receipt !== undefined)
    throw new GroomingBlocked('grooming_capability_missing', 'maintenance-admission is not enabled on Portable');
  const verified = verifyLocalHandoff(state.project, handoff, graph.id);
  if (action === 'start') checkDownstreamStarter(verified.handoff, payload.starter ?? { id: 'local-owner', kind: 'human', roles: ['human-owner'] });
  if (needsBindings) {
    const bindings = localPrBindings(state.project);
    for (const pr of [pullOf(prHead), ...submitted].filter(Boolean)) checkPrBinding(bindings, { ...pr, handoff: verified.handoff });
  }
  if (mergeStep) checkPortableGroomingMerge(state, verified, node, payload);
}

/**
 * Exact G5 for grooming work on Portable. Delegation is unavailable. The human owner records
 * the revalidation facts in the signed decision; a manual origin's per-head human PE receipt
 * cannot be authenticated locally and blocks.
 */
function checkPortableGroomingMerge(state, verified, node, payload) {
  const { handoff, source } = verified;
  const pr = state.inputs.pr_head;
  if (handoff.delivery.deliveryGroupMembers.length > 1)
    throw new GroomingBlocked('grooming_group_observation_missing', 'Portable cannot authenticate ordered group receipts. Use a host with group revalidation or consolidate the change and obtain fresh review.');
  if (handoff.origin.humanPeReviewRequired)
    throw new GroomingBlocked('grooming_human_pe_receipt_unsupported', 'Manual grooming needs a fresh human PE review receipt for head ' + pr?.headSha +
      '. Portable cannot authenticate one; merge this work on a host that provides services.resolveGroomingPeReviewReceipt.');
  const g5 = node.id === 'g5' ? payload : (state.decisions ?? []).findLast(d => d.nodeId === 'g5');
  if (!(g5?.kind === 'human' && g5.roles?.includes('human-owner')))
    throw new Error('Grooming work merges only on an exact G5 decision by the human owner; delegation is disabled on Portable');
  const now = new Date().toISOString();
  const facts = g5.grooming?.revalidation;
  const settings = validateGroomingRequest(source.inputs.grooming_request).settings;
  const assessment = assessRevalidation(facts, { settings, now });
  if (assessment.outcome !== 'retain') throw new GroomingBlocked('grooming_merge_blocked', 'Revalidation before the merge recorded ' + assessment.outcome + ': ' + assessment.reasons.join('; '));
  const reviews = state.artifacts?.pr_reviews;
  const reviewer = state.assignments?.['review-head'];
  const context = state.artifacts?.merge_context?.value;
  if (!reviews || reviews.nodeId !== 'review-head' || reviews.value?.headSha !== pr.headSha || !reviewer)
    throw new GroomingBlocked('grooming_merge_blocked', 'The PE review of head ' + pr.headSha + ' is missing');
  checkPeReviewReceipt({ kind: 'grooming_pe_review_receipt', handoffId: handoff.id, handoffRevision: handoff.revision,
    repository: pr.repository, pullNumber: pr.pullNumber, headSha: pr.headSha, groomingRunId: handoff.origin.sourceRunId,
    subjectDigest: handoff.authority.decisions[0].subjectDigest, groupRevision: handoff.delivery.groupRevision ?? handoff.revision,
    outcome: 'approve', reviewer: { id: reviewer.actor, kind: 'agent', roles: ['principal-engineer'] }, executionId: reviewer.session,
    evidenceRef: 'run:' + state.runId + ':review-head',
    reviewedAt: (state.events ?? []).findLast(e => e.type === 'submit' && e.nodeId === 'review-head')?.time },
  { handoff, repository: pr.repository, pullNumber: pr.pullNumber, headSha: pr.headSha, now, settings,
    authors: [context?.authorAgentId ?? context?.risk?.authorAgentId].filter(Boolean).map(id => ({ id })) });
  const level = context?.riskLevel ?? context?.risk?.riskLevel;
  if (!level) throw new GroomingBlocked('grooming_merge_blocked', 'Verified risk evidence is missing');
  if (highestRisk(level, handoff.risk.effective) !== handoff.risk.effective)
    throw new GroomingBlocked('grooming_merge_blocked', 'Risk rose to ' + level + '. Return to remediation approval and repeat routing.');
  return true;
}

/** Ledger events after a saved downstream transition: the receipt on start and PR bindings. */
export function recordDownstreamGrooming(state, { action, nodeId, at = new Date().toISOString() }) {
  const handoff = state?.inputs?.grooming_handoff;
  if (!handoff || isGroomingGraph(state.graphId)) return null;
  const verified = verifyLocalHandoff(state.project, handoff, state.graphId);
  const events = [];
  if (action === 'start') events.push(...downstreamReceiptEvents({ handoff: verified.handoff, workRef: verified.workRef, runId: state.runId,
    graphId: state.graphId, actor: { id: 'local-owner', kind: 'human', roles: ['human-owner'] }, at, pr: pullOf(state.inputs.pr_head) }));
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
  if (state.graphId !== GROOMING_WORKFLOW && state.inputs?.grooming_handoff && state.graphId !== MAINTENANCE_WORKFLOW) {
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
  const runs = localRuns(project);
  return projectOffers(project, runs).filter(o => ['pending', 'later'].includes(o.status)).map(o => ({ ...o,
    activeReviews: activeReviews(runs, o) }));
}

/**
 * Record the operator's answer. Starting choices create the grooming run with the stable
 * runId carried in the answer, so a retried answer reuses the same run.
 */
export function answerOffer({ project, offerId, answer, start }) {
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

export function recordLedgerEvents(project, data) {
  const { projectId, repository, expectedRevision, events } = data ?? {};
  if (!Array.isArray(events) || !events.length) throw new Error('Pass events to record');
  const ledger = readLedger(project, { projectId, repository });
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== ledger.revision)
    throw new Error('Supply the current expectedRevision from grooming ledger');
  const settings = foldLedger(ledger).settings.at(-1)?.to;
  const prepared = events.map(event => {
    if (!recordableTypes.includes(event.type)) throw new Error(event.type + ' events are written only by their workflow transition');
    if (event.type === 'exemption') {
      const x = event.record ?? {};
      if (!event.exemptionId) throw new Error('Exemption needs exemptionId');
      for (const key of ['ruleId', 'fingerprint', 'owner', 'grantedAt', 'expiresAt']) if (!x[key]) throw new Error('Exemption needs ' + key);
      return { ...event, record: { ...x, noticeAt: exemptionNoticeAt(x, settings), noticeSent: false } };
    }
    return event;
  });
  return appendLedger(project, { projectId, repository }, prepared, expectedRevision);
}

// ---- Read-only evaluations ---------------------------------------------------

export const evaluations = {
  removal: data => assessRemovalCandidate(data.candidate, { settings: data.settings, now: data.now ?? new Date().toISOString(), previous: data.previous }),
  lint: data => (data.observations ?? []).map(o => ({ fingerprint: o.fingerprint, ...classifyLintObservation({ ...o, now: o.now ?? data.now ?? new Date().toISOString() }) })),
  merge: data => groomingMergePath({ ...data, now: data.now ?? new Date().toISOString(), host: { ...data.host, delegation: portableGroomingCapabilities['grooming-merge-delegation'].enabled } }),
  settings: data => settingsChangeAuthority(data.from, data.to),
};

/** Values a recording actor needs for the active grooming gates. Read-only. */
export function inspectRun(project, runId) {
  const state = readLocalRun(project, runId);
  if (state.graphId !== GROOMING_WORKFLOW) throw new Error('Not a codebase-grooming run');
  const run = portableRun(state);
  const safe = fn => { try { return fn(); } catch (error) { return { unavailable: error.message }; } };
  return { runId, active: state.active, ends: state.ends,
    expectedRoutes: Object.fromEntries(state.active.map(id => [id, safe(() => expectedHostRoute(run, id))]).filter(([, v]) => v !== undefined)),
    selectableBatches: safe(() => selectableBatches(run)), selectedBatches: safe(() => selectedBatchIds(run)),
    pendingApproval: safe(() => pendingApprovalBatches(run)), remedyRoutes: safe(() => remedyRoutes(run)),
    revalidationBatches: safe(() => revalidationBatches(run)), awaitingOwner: safe(() => ownerPendingBatches(run)),
    reportDigest: state.artifacts?.reviewed_grooming_report ? groomingDigest(state.artifacts.reviewed_grooming_report.value) : undefined };
}

export function capabilities() {
  return { portable: portableGroomingCapabilities, matrix: groomingCapabilityMatrix };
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
