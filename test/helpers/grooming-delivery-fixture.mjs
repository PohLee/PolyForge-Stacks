// Delivery fixtures for codebase grooming on the real Portable engine: a remediation run that
// hands one batch off, a maintenance-change run, and a real verification@0.1.12 run driven
// through every node to G5 and request-merge with signed decisions and attestations.
import { sign } from 'node:crypto';
import * as f from './grooming-fixture.mjs';
import { handoffSourceEventId, validateGroomingRequest, assessRevalidation } from '../../shared/adlc/runtime/grooming.mjs';
import { portableRevalidationFacts, peReceiptSigningMessage } from '../../runtime/grooming-host.mjs';
import { selfReviewRounds, supervisorEvidence } from '../review-evidence-fixture.mjs';
import { cloudflareAuditRevision } from '../../shared/adlc/runtime/engineering-principles.mjs';

const { art, groomingDigest, engine } = f;

export const issued = (minutesAgo = 1) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

/** Audit, review and select batches, then pin one revision each. */
export function reviewAndSelect(r, project, plan = {}) {
  const audit = f.auditToReviewedReport(r, plan);
  f.prevent(r, { proposals: { ledgerRevision: f.ledgerOf(project).revision, patterns: [] } });
  const reviewed = f.publishReviewed(r, audit);
  r.decide('intent-route', 'le', 'remediate', ['grooming_request']);
  const batchIds = plan.select ?? reviewed.selectableBatches;
  r.decide('select-remedies', 'owner', 'selected', ['reviewed_grooming_report'], { selection: { reportDigest: groomingDigest(reviewed), batchIds } });
  r.submit('revise-remedy', 'le', { remedy_revision: art({ batches: batchIds.map(batchId => ({ batchId, revision: 'r1' })) }) });
  return { ...audit, reviewed, batchIds };
}

export function approve(r, rows, who = 'pe') {
  const subject = r.inspect().approvalSubjects;
  const batches = rows.map(row => ({ decision: 'approve', reason: 'Proof reviewed', peRisk: 'low', membershipConfirmed: true, issuedAt: issued(),
    subjectDigest: subject[row.batchId], ...row }));
  const outcome = batches.some(b => b.decision === 'approve') ? 'route' : batches.some(b => b.decision === 'revise') ? 'revise' : 'closed';
  return r.decide('approve-remedy', who, outcome, ['grooming_request'], { batches });
}

export function route(r) {
  const inspected = r.inspect();
  return r.decide('route-remedy', 'le', inspected.expectedRoutes['route-remedy'], ['grooming_request'], { routes: inspected.remedyRoutes });
}

/** Record revalidation with exactly the host-derived facts; `observations` are signed by the project attestor. */
export function revalidate(r, project, runId, observations) {
  const state = f.readLocalRun(project, runId);
  const request = validateGroomingRequest(state.inputs.grooming_request);
  const outcomes = Object.entries(portableRevalidationFacts(state, observations))
    .map(([batchId, facts]) => ({ batchId, facts, outcome: assessRevalidation(facts, { settings: request.settings, now: new Date().toISOString() }).outcome }));
  const outcome = outcomes.some(o => o.outcome === 'retain') ? 'pass' : outcomes.some(o => o.outcome.startsWith('reopen')) ? 'reopen' : 'hold';
  return r.decide('revalidate-approval', 'le', outcome, ['grooming_request'], { revalidations: outcomes },
    observations ? { claims: { groomingObservations: observations } } : {});
}

/**
 * Run one remediation to a pending handoff for `destination`. A group batch hands off all its
 * members as ordered stages; `pulls` assigns each member its pull request number.
 */
export function deliver(t, { mode = 'assisted', destination = 'verification', group = false, pulls,
  env = f.groomingProject(t), baselineSha = f.BASE } = {}) {
  const { runner, project } = env;
  const r = runner('source');
  const pe = mode === 'manual' ? 'hpe' : 'pe';
  const members = group ? ['H-10', 'H-11'] : ['H-10'];
  const request = f.groomingRequest({ baselineSha });
  const findings = members.map(id => {
    const finding = f.finding(id);
    finding.proof.reproduction.revision = baselineSha;
    return finding;
  });
  const batches = group ? [{ id: 'G-1', kind: 'group', members }] : undefined;
  reviewAndSelect(r, project, { request, mode, findings, dispositioner: pe, reportOverrides: { baselineSha, batches } });
  const batchId = group ? 'G-1' : 'B-H-10';
  approve(r, [{ batchId }], pe);
  route(r);
  revalidate(r, project, 'source', { [batchId]: f.observation({ currentSha: baselineSha }) });
  const handoff = f.handoffDocument(project, 'source', { batchId, members, destination, mode, group, request });
  if (pulls) handoff.delivery.deliveryGroupMembers = handoff.delivery.deliveryGroupMembers.map((m, i) => ({ ...m, pullNumber: pulls[i] }));
  r.submit('handoff', 'le', { grooming_handoffs: art({ units: [{ batchId, status: 'pending', destination, starterRole: 'human-owner', workRef: 'TICKET-10',
    sourceEventId: handoffSourceEventId(validateGroomingRequest(request), batchId), owner: 'le', nextAction: 'Start ' + destination, handoff }] }) });
  return { ...env, handoff, pe, batchId };
}

/** A signed grooming PE review receipt for one exact head. */
export function peReceipt(env, who, pull, overrides = {}) {
  const { handoff } = env;
  const body = { kind: 'grooming_pe_review_receipt', handoffId: handoff.id, handoffRevision: handoff.revision, ...pull,
    groomingRunId: 'source', subjectDigest: handoff.authority.decisions[0].subjectDigest, groupRevision: handoff.revision, outcome: 'approve',
    reviewer: { id: who, kind: f.people[who].kind, roles: f.people[who].roles }, executionId: 'review-' + who + '-' + pull.headSha.slice(0, 6), evidenceRef: 'review:' + who,
    reviewedAt: issued(), ...overrides };
  return { ...body, signature: sign(null, Buffer.from(peReceiptSigningMessage(env.project, body)), env.keys[who]).toString('base64') };
}

// ---- Maintenance change -------------------------------------------------------------------

export function maintenanceContract(handoff, overrides = {}) {
  return { kind: 'maintenance-contract', version: 1, id: 'mc-1', revision: '1', handoffDigest: groomingDigest(handoff), changeKind: 'proven-private-deletion',
    baselineSha: f.BASE, subjectIds: handoff.origin.subjectIds, allowedPaths: ['src/upload'], excludedPaths: ['src/upload/public'], preservedBehavior: ['upload response'],
    consumers: [], compatibilityObligations: [], acceptanceIds: ['AC-1'], regressionChecks: ['replay'], risk: handoff.risk.effective, rollbackProof: 'rehearsal:1', ...overrides };
}

/** Prepare, admit and implement maintenance up to verify-maintenance. Returns the candidate. */
export function maintenanceToCandidate(env, { runId = 'maint', pull, contract = maintenanceContract(env.handoff) } = {}) {
  const m = env.runner(runId);
  m.start('maintenance-change', { grooming_handoff: env.handoff });
  m.submit('prepare-maintenance', 'le', { maintenance_contract: art(contract) });
  m.decide('admit-maintenance', 'pe', 'admit', ['maintenance_contract'], { contractDigest: groomingDigest(contract) });
  const admission = f.lastDecision(env.project, runId, 'admit-maintenance');
  const candidate = { headSha: pull.headSha, repository: pull.repository, pullNumber: pull.pullNumber, admissionReceipt: admission.id,
    contractDigest: groomingDigest(contract), changedPaths: ['src/upload/format.mjs'], checks: contract.regressionChecks.map(id => ({ id, result: 'pass' })) };
  m.submit('implement-maintenance', 'le', { maintenance_candidate: art(candidate) });
  return { m, contract, admission, candidate };
}

// ---- verification --------------------------------------------------------------------------

export const contractPins = [{ contractId: 'shop', section: 'product', commit: 'c'.repeat(40) }, { contractId: 'shop', section: 'technical', commit: 'd'.repeat(40) }];

/**
 * Drive a real verification run, on the current default version unless an older pinned one is asked for. Each step is signed by its trust-file key; every
 * observation is signed by the project evidence attestor for that exact checkpoint.
 */
export function verificationRun(env, runId, { pull, handoff = env.handoff, receipt, scenarios = ['AC-1'], extraInputs = {},
  graphVersion = '0.1.13', startClaims = { currentContracts: true, publicationVerified: true } }) {
  const opts = { project: env.project, runId };
  const scope = { id: 'scope-' + runId, version: '1', expectedScenarios: scenarios, dimensions: [] };
  const inputs = { contract_pins: contractPins, pr_head: pull, verification_scope: scope,
    ...(handoff && { grooming_handoff: handoff }), ...(receipt && { maintenance_admission_receipt: receipt }), ...extraInputs };
  const keys = env.keys;
  const signedStart = () => {
    const attestation = { keyId: 'observer', claims: startClaims };
    const message = engine.startSigningMessage({ project: env.project, mode: 'assisted', stack: 'adlc', runId, graphId: 'verification', graphVersion, inputs, attestation });
    return { ...attestation, signature: sign(null, Buffer.from(message), keys.observer).toString('base64') };
  };
  const attest = (data, claims) => {
    const attestation = { keyId: 'observer', claims };
    const message = engine.attestationSigningMessage(opts, { ...data, attestation });
    return { ...attestation, signature: sign(null, Buffer.from(message), keys.observer).toString('base64') };
  };
  const guard = (value, role) => [{ kind: 'engineering-guardrails', subjectRefs: [{ artifactId: value.id, version: value.version }],
    principles: [], noneReason: 'Behavior-preserving change', cleanArchitecture: { status: 'unaffected', finding: 'No boundary change', evidenceRef: 'review' },
    ddd: { status: 'unaffected', finding: 'No domain change', evidenceRef: 'review' },
    ...(role === 'security-engineer' && { securityAudit: { mode: 'reference', referenceRevision: cloudflareAuditRevision, evidenceRef: 'audit' } }) }];
  return {
    opts, inputs, scope,
    start: () => engine.start({ ...opts, stack: 'adlc', graphId: 'verification', graphVersion, mode: 'assisted', inputs, attestation: signedStart() }),
    submit(nodeId, who, artifacts, { claims, evidence } = {}) {
      const data = { nodeId, actor: who, session: 'session-' + who + '-' + nodeId + '-' + runId, artifacts,
        isolationEvidence: 'fresh execution for ' + nodeId, selfReviews: selfReviewRounds(opts, nodeId, artifacts), ...(evidence && { evidence }) };
      if (claims) data.attestation = attest(data, claims);
      return engine.submit(opts, data);
    },
    review(nodeId, who) {
      const data = { nodeId, actor: who, session: 'review-' + who + '-' + nodeId + '-' + runId, isolationEvidence: 'separate context', outcome: 'approve',
        rationale: 'Checked', evidence: supervisorEvidence(opts, nodeId) };
      return engine.review(opts, { ...data, authority: { keyId: who, signature: sign(null, Buffer.from(engine.decisionSigningMessage(opts, data)), keys[who]).toString('base64') } });
    },
    decide(nodeId, who, outcome, evidence, { claims, supportingEvidence } = {}) {
      const data = { nodeId, actor: who, outcome, rationale: 'Checked the recorded evidence', evidence, session: 'session-' + who + '-' + nodeId + '-' + runId,
        ...(supportingEvidence && { supportingEvidence }) };
      if (claims) data.attestation = attest(data, claims);
      return engine.decide(opts, { ...data, authority: { keyId: who, signature: sign(null, Buffer.from(engine.decisionSigningMessage(opts, data)), keys[who]).toString('base64') } });
    },
    guard,
    state: () => f.readLocalRun(env.project, runId),
  };
}

/** Drive a verification run from modernize through prepare-g5 with independent signed actors. */
export function verifyToG5(v, pull, { risk = 'low' } = {}) {
  const plan = { id: 'plan-' + v.opts.runId, version: '1', outcome: 'MODERNIZE', headSha: pull.headSha, baseBranch: 'main', baseSha: f.BASE, mergeBaseSha: f.BASE,
    intent: 'Preserve callers', rationale: 'Behavior-preserving change', evidenceRefs: ['git-history'], riskProbe: { applicable: false, reason: 'Private code only' } };
  v.submit('modernize', 'pe', { modernize_report: art(plan) }, { evidence: v.guard(plan, 'principal-engineer') });
  v.review('modernize', 'cto');
  v.decide('modernize-route', 'pe2', 'MODERNIZE', ['routing_evidence'], { supportingEvidence: { routing_evidence: { ref: 'modernize/modernize_report' } } });
  const review = { status: 'completed', findings: [], dimensions: ['security', 'performance', 'logic', 'data-migration', 'tests', 'api-maintainability'] };
  const security = { id: 'security-' + v.opts.runId, version: '1', headSha: pull.headSha, review };
  v.submit('security-review', 'sec', { head_security_review: art(security) }, { evidence: v.guard(security, 'security-engineer') });
  v.review('security-review', 'cto');
  const axis = { conclusion: 'Reviewed', evidenceRefs: ['review'] };
  const reviews = { id: 'pe-review-' + v.opts.runId, version: '1', headSha: pull.headSha,
    reviews: { ...Object.fromEntries(['deep-review', 'edge-cases', 'interrogate'].map(k => [k, review])), 'security-review': review, council: { status: 'not-run', findings: [] } },
    assessments: { standards: axis, spec: axis } };
  v.submit('review-head', 'pe', { pr_reviews: art(reviews) }, { evidence: v.guard(reviews, 'principal-engineer') });
  v.review('review-head', 'cto');
  v.decide('review-route', 'pe2', 'pass', ['routing_evidence'], { supportingEvidence: { routing_evidence: { ref: 'review-head/pr_reviews' } } });
  const manifest = { id: 'qa-' + v.opts.runId, version: '1', checkoutSha: pull.headSha, expectedScenarios: v.scope.expectedScenarios, dimensions: [], regressionCheck: 'full regression',
    results: v.scope.expectedScenarios.map(scenarioId => ({ scenarioId, dimensions: {}, result: 'pass', evidenceRefs: ['receipt:' + scenarioId], environment: 'CI' })) };
  v.submit('verify-head', 'qa', { verification_manifest: art(manifest) });
  v.review('verify-head', 'cto');
  v.decide('acceptance-gate', 'cpo', 'accept', ['verification_manifest'], { claims: live(v, pull) });
  const context = { riskLevel: risk, neverAutoMerge: [], authorAgentId: 'author', evidenceComplete: true, risk: { riskLevel: risk, authorAgentId: 'author' } };
  v.submit('prepare-g5', 'pe', { merge_context: art(context), merge_pr_head: art(pull) }, { evidence: v.guard({ id: 'ctx', version: '1' }, 'principal-engineer') });
  v.review('prepare-g5', 'cto');
  return { manifest, context };
}

/** The ordinary live claims an evidence attestor signs for this exact head. */
export const live = (v, pull, headSha = pull.headSha) => ({ ...(v.inputs.contract_pins.length && { currentContracts: true }), reviewIndependence: true, currentPull: true, headSha,
  pullSnapshot: { headSha, upToDate: true, checksPassed: true, currentPins: v.inputs.contract_pins, prPins: v.inputs.contract_pins } });

/** The grooming merge observation for one head: fresh evidence, risk rated for that head. */
export const groomingObservation = (headSha, { risk = 'low', evidence = {}, group } = {}) => ({ groomingRevalidation: {
  ...f.observation({ currentSha: headSha }), externalEvidence: { observedAt: issued(), complete: true, ...evidence },
  verificationRisk: { headSha, riskLevel: risk }, comparisons: [{ check: 'original reproduction on candidate', result: 'pass' }], equivalenceProven: true,
  ...(group && { group }) } });

export const g5 = (v, pull, claims) => v.decide('g5', 'owner', 'accept', ['merge_evidence', 'verification_manifest'],
  { claims, supportingEvidence: { merge_evidence: { ref: 'verify-head/verification_manifest' } } });

export function mergeRequest(v, pull, claims) {
  const state = v.state();
  const g5Decision = state.decisions.findLast(d => d.nodeId === 'g5');
  const manifest = state.artifacts.verification_manifest.value;
  const context = state.artifacts.merge_context.value;
  const request = { runId: v.opts.runId, decisionId: g5Decision.id, ...pull, manifest: { id: manifest.id, revisionId: manifest.version },
    contract_pins: v.inputs.contract_pins, riskLevel: context.riskLevel, neverAutoMerge: context.neverAutoMerge,
    authorAgentId: context.authorAgentId, evidenceComplete: context.evidenceComplete };
  const verdict = state.graphVersion !== '0.1.12' && { verification_decision: art({ id: 'vd-' + g5Decision.id, version: manifest.version,
    decisionId: g5Decision.id, outcome: 'accept', decidedAt: state.events.findLast(e => e.type === 'decision' && e.nodeId === 'g5').time, decidedBy: g5Decision.actor, riskLevel: context.riskLevel,
    neverAutoMerge: context.neverAutoMerge, prHead: { repository: pull.repository, pullNumber: pull.pullNumber, headSha: pull.headSha },
    candidateRefs: [{ artifactId: 'pr:' + pull.repository + '#' + pull.pullNumber, version: pull.headSha }],
    manifestRef: { artifactId: manifest.id, version: manifest.version } }) };
  v.submit('request-merge', 'pe', { implementation_merge_request: art(request), ...verdict }, { claims, evidence: v.guard({ id: 'merge', version: '1' }, 'principal-engineer') });
  return v.review('request-merge', 'cto');
}
