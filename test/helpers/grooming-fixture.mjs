// Fixtures for codebase-grooming integration tests on the real Portable engine.
// Every run uses signed approvals: each decision is signed by a key whose kind and roles
// come from the project trust file, so tests exercise the same authority checks as a user.
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as engine from '../../runtime/engine.mjs';
import { selfReviewRounds } from '../review-evidence-fixture.mjs';
import { inspectRun, readLedger, portableExperimentalActivation } from '../../runtime/grooming-host.mjs';
import { GROOMING_ACTIVATION_ENV } from '../../shared/adlc/runtime/grooming.mjs';
import { groomingDigest, protectedInputDigest } from '../../shared/adlc/runtime/grooming.mjs';

export const BASE = 'a'.repeat(40);
export const HEAD = 'b'.repeat(40);
export const art = value => ({ version: '1', value });
const pem = key => key.export({ format: 'pem', type: 'spki' });

/** Identities used by the tests. kind and roles are enforced by the engine on every signature. */
export const people = {
  le: { kind: 'agent', roles: ['lead-engineer'] },
  le2: { kind: 'agent', roles: ['lead-engineer'] },
  pe: { kind: 'agent', roles: ['principal-engineer'] },
  pe2: { kind: 'agent', roles: ['principal-engineer'] },
  hpe: { kind: 'human', roles: ['principal-engineer'] },
  owner: { kind: 'human', roles: ['human-owner'] },
  cto: { kind: 'agent', roles: ['cto-caio'] },
  rogue: { kind: 'agent', roles: ['product-owner'] },
  observer: { kind: 'attestor', roles: ['evidence-attestor'] },
  qa: { kind: 'agent', roles: ['qa-engineer'] },
  sec: { kind: 'agent', roles: ['security-engineer'] },
  cpo: { kind: 'agent', roles: ['cpo'] },
};

/**
 * A project for grooming tests. Grooming is unvalidated in this release, so the fixture opts in the
 * way an operator would: it writes an experimental activation document for this project and points
 * POLYFORGE_GROOMING_ACTIVATION at it. Nothing is enabled by the environment or by detecting a test run.
 *   activation  'experimental' (default) opts into every capability the release supports;
 *               an array names the capabilities to turn on; `false` writes no document, leaving grooming off;
 *               a function receives the project and returns the exact document to write.
 */
export function groomingProject(t, { starterRoles = ['human-owner', 'lead-engineer', 'principal-engineer'], activation = 'experimental', assurance = 'experimental' } = {}) {
  const project = realpathSync.native(mkdtempSync(join(tmpdir(), 'pf-grooming-')));
  const keys = {};
  const trust = { project, starter: { id: 'operator', roles: starterRoles, modes: ['manual', 'assisted', 'autonomous'] }, keys: [] };
  if (assurance === 'experimental') trust.groomingAssurance = 'experimental';
  for (const [id, who] of Object.entries(people)) {
    const pair = generateKeyPairSync('ed25519');
    keys[id] = pair.privateKey;
    trust.keys.push({ id, kind: who.kind, roles: who.roles, publicKey: pem(pair.publicKey) });
  }
  const previous = process.env.POLYFORGE_AUTHORITY;
  const previousActivation = process.env[GROOMING_ACTIVATION_ENV];
  process.env.POLYFORGE_AUTHORITY = join(project, 'trust.json');
  writeFileSync(process.env.POLYFORGE_AUTHORITY, JSON.stringify(trust));
  const activationFile = join(project, 'grooming-activation.json');
  if (activation === false) delete process.env[GROOMING_ACTIVATION_ENV];
  else {
    const document = typeof activation === 'function' ? activation(project)
      : portableExperimentalActivation(project, { acknowledgedBy: 'grooming-test-fixture', capabilities: Array.isArray(activation) ? activation : undefined });
    writeFileSync(activationFile, JSON.stringify(document));
    process.env[GROOMING_ACTIVATION_ENV] = activationFile;
  }
  t.after(() => {
    if (previous === undefined) delete process.env.POLYFORGE_AUTHORITY;
    else process.env.POLYFORGE_AUTHORITY = previous;
    if (previousActivation === undefined) delete process.env[GROOMING_ACTIVATION_ENV];
    else process.env[GROOMING_ACTIVATION_ENV] = previousActivation;
    rmSync(project, { recursive: true, force: true });
  });
  const runner = runId => {
    const opts = { project, runId };
    const signed = (who, data) => ({ ...data, actor: who,
      authority: { keyId: who, signature: sign(null, Buffer.from(engine.decisionSigningMessage(opts, { ...data, actor: who })), keys[who]).toString('base64') } });
    return {
      opts,
      start: (graphId, inputs, mode = 'assisted', extra = {}) => engine.start({ ...opts, stack: 'adlc', graphId, mode, inputs, ...extra }),
      submit: (nodeId, who, artifacts, session = 'session-' + who + '-' + nodeId, claims) => {
        const data = { nodeId, actor: who, session, artifacts, isolationEvidence: 'fresh execution ' + session, selfReviews: selfReviewRounds(opts, nodeId, artifacts) };
        if (claims) {
          const attestation = { keyId: 'observer', claims };
          const message = engine.attestationSigningMessage(opts, { ...data, attestation });
          data.attestation = { ...attestation, signature: sign(null, Buffer.from(message), keys.observer).toString('base64') };
        }
        return noLedgerError(engine.submit(opts, data));
      },
      decide: (nodeId, who, outcome, evidence, grooming, { session = 'session-' + who + '-' + nodeId, claims } = {}) => {
        const data = { nodeId, outcome, rationale: 'Checked the recorded evidence', evidence, session, ...(grooming && { grooming }) };
        if (claims) {
          const attestation = { keyId: 'observer', claims };
          const message = engine.attestationSigningMessage(opts, { ...data, actor: who, attestation });
          data.attestation = { ...attestation, signature: sign(null, Buffer.from(message), keys.observer).toString('base64') };
        }
        return noLedgerError(engine.decide(opts, signed(who, data)));
      },
      inspect: () => inspectRun(project, runId),
      status: () => engine.status(opts),
    };
  };
  return { project, keys, runner, activationFile };
}

// A failed ledger write leaves the transition applied and reports a repair command. Tests
// must never pass with a silently lost ledger event.
function noLedgerError(result) {
  if (result?.groomingLedgerError) throw new Error('Grooming ledger write failed: ' + result.groomingLedgerError.message);
  return result;
}

export function groomingRequest(overrides = {}) {
  return { kind: 'grooming-request', version: 1, projectId: 'shop', repository: 'org/shop', baselineSha: BASE,
    auditIntent: 'audit-and-remediate', requestedBy: 'le', ...overrides };
}

export const files = [
  { path: 'package.json', digest: groomingDigest('package') },
  { path: 'docs/temporary-agent-snapshot.md', digest: groomingDigest('snapshot') },
];

export function auditScope(request = groomingRequest(), overrides = {}) {
  return { projectId: request.projectId, repository: request.repository, baselineSha: request.baselineSha,
    scope: request.scope ?? { kind: 'full', paths: [], exclusions: [] },
    platforms: ['node'], buildVariants: ['default'], entryPoints: ['bin/cli.mjs', 'test/'], manifests: ['package.json'],
    lockfiles: ['package-lock.json'], consumerBoundaries: [], exclusions: [], contractVersions: { style: '1' },
    plannedChecks: [{ id: 'chk-defects', category: 'defect' }, { id: 'chk-naming', category: 'naming' }],
    missingInputs: [],
    protectedInputs: { coverage: 'complete', discoveryRules: ['package.json files'], files, digest: protectedInputDigest(files) },
    settings: request.settings ?? defaultsCopy(), ...overrides };
}
const defaultsCopy = () => ({ deadCodeGraceDays: 30, lintOccurrenceThreshold: 3, newSymbolReviewDays: 30, findingApprovalMaxAgeDays: 30,
  remediationApprovalMaxAgeDays: 14, externalEvidenceMaxAgeHours: 24, syncGrantMaxAgeHours: 24, lintExemptionNoticeDays: 7 });

export const checkManifest = (statuses = {}) => ({ checks: [
  { id: 'chk-defects', status: statuses['chk-defects'] ?? 'run', evidenceRefs: ['log:defects'], ...(statuses['chk-defects'] && statuses['chk-defects'] !== 'run' && { reason: 'tool unavailable' }) },
  { id: 'chk-naming', status: statuses['chk-naming'] ?? 'run', evidenceRefs: ['log:naming'], ...(statuses['chk-naming'] && statuses['chk-naming'] !== 'run' && { reason: 'tool unavailable' }) },
] });

export const candidates = ids => ({ candidates: ids.map(id => ({ id, category: 'defect', status: 'lead' })) });

export function finding(id, overrides = {}) {
  return { id, category: 'defect', claim: 'Upload ' + id + ' returns before persistence', symbols: ['upload.' + id],
    proof: {
      primary: { ref: 'trace:' + id, fact: 'The writer has no completion signal', kind: 'trace' },
      corroboration: { ref: 'replay:' + id, fact: 'A slow upload returns success before persistence', kind: 'replay' },
      disproof: { method: 'fast control', result: 'passes, so timing is decisive' },
      reproduction: { revision: BASE, tool: 'node', toolVersion: '24', configuration: 'default', steps: ['run replay'], expected: 'persisted', observed: 'missing' },
      evidenceRefs: ['log:' + id],
    }, ...overrides };
}

export function remedy(overrides = {}) {
  return { rootCause: 'Fixed delay', change: 'Await the writer', compatibility: 'Response unchanged',
    alternatives: [{ kind: 'defer', cost: 'Silent data loss persists' }], acceptanceChecks: ['replay passes'], stopConditions: ['response changes'],
    rollback: { viable: true, rehearsed: true, owner: 'le', trigger: 'error rate', steps: ['revert'], recoveryTime: '5m', verification: 'replay' }, ...overrides };
}

export function report(findings, { batches, coverage, ...overrides } = {}) {
  return { reportId: 'report-1', baselineSha: BASE,
    coverage: coverage ?? { status: 'complete', gaps: [], totals: { js: { defect: findings.length } } },
    findings: findings.map(f => ({ ...f, priority: f.priority ?? 'P1', priorityRationale: 'Silent loss', leRisk: f.leRisk ?? 'low', remedy: f.remedy ?? remedy() })),
    batches: batches ?? findings.map(f => ({ id: 'B-' + f.id, kind: 'remedy', members: [f.id] })),
    watchlist: [], unresolved: [], exclusions: [], nextActions: [], incidentReferrals: [], ...overrides };
}

export const strip = f => { const { priority: _p, leRisk: _l, remedy: _r, ...rest } = f; return rest; };

/**
 * Drive a run from start to publish-reviewed-report. Returns the helpers and published artifacts.
 * `plan` controls findings, batch layout, PE risk and selections.
 */
export function auditToReviewedReport(r, { request = groomingRequest(), mode = 'assisted', findings = [finding('H-01')], reportOverrides = {},
  peRisk = {}, decisions = {}, firstAssessor = 'pe', reviewer = 'pe', dispositioner = 'pe' } = {}) {
  r.start('codebase-grooming', { grooming_request: request }, mode);
  r.decide('entry-route', 'le', 'audit', ['grooming_request']);
  r.submit('inventory', 'le', { audit_scope: art(auditScope(request)) });
  r.submit('inspect', 'le', { check_manifest: art(checkManifest()), grooming_candidates: art(candidates(findings.map(f => f.id))) });
  r.submit('confirm', 'le', { grooming_confirmation: art({ findings: findings.map(strip), protected: [], observing: [], unresolved: [], disproved: [] }) });
  const published = report(findings, reportOverrides);
  const selfReview = { reportDigest: groomingDigest(published), notes: ['Checked replay'] };
  r.submit('publish-report', 'le', { grooming_report: art(published), le_self_review: art(selfReview) });
  const first = { reportDigest: groomingDigest(published), assessments: published.findings.map(f => ({ findingId: f.id, result: 'traced' })), selfReviewRead: false, coverage: published.coverage.status };
  r.submit('first-assessment', firstAssessor, { pe_first_assessment: art(first) });
  const review = { reportDigest: groomingDigest(published), firstAssessmentDigest: groomingDigest(first), selfReviewDigest: groomingDigest(selfReview),
    findingDecisions: published.findings.map(f => ({ findingId: f.id, decision: decisions[f.id] ?? 'confirm', reason: 'Traced independently', ...(decisions[f.id] === 'return' && { returnReason: 'missing-proof' }) })),
    batches: published.batches.map(b => ({ batchId: b.id, peRisk: peRisk[b.id] ?? 'low', groupConfirmed: true })), coverage: published.coverage.status };
  r.submit('review-report', reviewer, { pe_report_review: art(review) });
  const returned = Object.values(decisions).includes('return');
  r.decide('report-disposition', dispositioner, returned ? 'return' : 'continue', ['pe_report_review']);
  return { published, selfReview, first, review };
}

export function prevent(r, { proposals = { ledgerRevision: undefined, patterns: [] } } = {}) {
  r.submit('prevent-recurrence', 'le', { prevention_proposals: art(proposals) });
  const route = proposals.patterns.some(p => p.proposal) ? 'review' : 'none';
  r.decide('prevention-route', 'le', route, ['grooming_request']);
  return route;
}

export function publishReviewed(r, { published, review }, { selectable, prevention, status = 'complete' } = {}) {
  const reviewed = { reportDigest: groomingDigest(published), reviewDigest: groomingDigest(review), status,
    selectableBatches: selectable ?? published.batches.map(b => b.id).sort(), pendingHumanDecisions: [], ...(prevention && { preventionDigest: groomingDigest(prevention) }) };
  r.submit('publish-reviewed-report', 'le', { reviewed_grooming_report: art(reviewed) });
  return reviewed;
}

export const ledgerOf = (project, key = { projectId: 'shop', repository: 'org/shop' }) => readLedger(project, key);
export { groomingDigest, engine };

import { readLocalRun } from '../../runtime/grooming-host.mjs';
import { decisionExpiry } from '../../shared/adlc/runtime/grooming.mjs';
export { readLocalRun };

export const lastDecision = (project, runId, nodeId) => readLocalRun(project, runId).decisions.findLast(d => d.nodeId === nodeId);

/** Observations signed by the project evidence attestor for revalidation of each batch. */
export const observation = (overrides = {}) => ({ currentSha: BASE, externalEvidence: { observedAt: new Date(Date.now() - 60_000).toISOString(), complete: true }, ...overrides });

/** The exact grooming_handoff a unit hands over, built from the run's own records. */
export function handoffDocument(project, runId, { batchId, members, destination = 'request-triage', risk = 'low', leRating = 'low', peRating = risk, policyFloor = 'low',
  group, request = groomingRequest(), mode = 'assisted', revision = 'r1', reportDigest, settings } = {}) {
  const state = readLocalRun(project, runId);
  const approve = state.decisions.findLast(d => d.nodeId === 'approve-remedy');
  const owner = state.decisions.findLast(d => d.nodeId === 'owner-approval');
  const revalidation = state.decisions.findLast(d => d.nodeId === 'revalidate-approval');
  const decisions = [];
  for (const gate of [approve, owner]) {
    const row = gate?.grooming?.batches?.find(b => b.batchId === batchId && b.decision === 'approve');
    if (row) decisions.push({ id: gate.id + ':' + batchId, subjectDigest: row.subjectDigest, expiresAt: decisionExpiry({ kind: 'remedy', issuedAt: row.issuedAt }, settings) });
  }
  const scope = state.artifacts.audit_scope?.value;
  return { kind: 'grooming-handoff', version: 1, id: 'handoff-' + runId + '-' + batchId, revision: '1',
    origin: { projectId: request.projectId, repository: request.repository, sourceRunId: runId, auditIntent: 'audit-and-remediate', originalMode: mode,
      humanPeReviewRequired: mode === 'manual' || request.linkedReport?.originalMode === 'manual', subjectIds: members,
      reportDigest: reportDigest ?? groomingDigest(state.artifacts.reviewed_grooming_report.value), proposalRevision: revision },
    delivery: { scope: 'approved batch ' + batchId, contractRefs: [], batchId, destination, recoveryEvidence: 'rehearsal:' + batchId,
      deliveryGroupMembers: members.map((memberId, index) => ({ memberId, repository: request.repository, stage: index + 1 })),
      ...(group && { deliveryGroupId: batchId, groupPlanRef: 'plan:' + batchId }) },
    risk: { policyFloor, leRating, peRating, effective: risk, memberRisks: [], protectedInputDigest: scope?.protectedInputs.digest ?? files.digest, protectedInventoryRef: 'audit_scope' },
    authority: { decisions, latestRevalidation: revalidation.id } };
}
