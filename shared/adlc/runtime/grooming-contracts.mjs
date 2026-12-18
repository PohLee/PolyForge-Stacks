import {
  GROOMING_WORKFLOW, MAINTENANCE_WORKFLOW, auditIntents, riskLevels, priorities, findingCategories,
  fail, requireThat, present, isObject, unique, stableJson, groomingDigest, time,
  resolveGroomingSettings, settingsChangeAuthority, checkSettingsChange, groomingBatchRisk, highestRisk,
  checkIndependent, countedReturnReasons, uncountedReturnReasons, expired, decisionExpiry,
} from './grooming-policy.mjs';
import { countPatternOccurrences, assessRemovalCandidate } from './grooming-ledger.mjs';

// Artifact contracts and host-computed routes for codebase-grooming@0.1.0.
// Every check here is pure: hosts pass an adapter that reads the run.

const sha = value => typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);
const digestRef = value => typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value);
const list = (value, name) => { requireThat(Array.isArray(value), name + ' must be an array'); return value; };
const strings = (value, name) => { list(value, name); requireThat(value.every(present) && unique(value), name + ' must list unique non-empty strings'); return value; };
const ids = (rows, key, name) => { const values = rows.map(row => row?.[key]); requireThat(values.every(present) && unique(values), name + ' needs unique ' + key + ' values'); return values; };

export const checkStatuses = Object.freeze(['run', 'failed-to-execute', 'skipped', 'inapplicable']);
export const findingDecisions = Object.freeze(['confirm', 'reject', 'return', 'unresolved']);
export const remedyDecisions = Object.freeze(['approve', 'revise', 'defer', 'decline']);
export const ownerDecisions = Object.freeze(['approve', 'redesign', 'defer', 'decline', 'hold']);
export const revalidationOutcomes = Object.freeze(['retain', 'reopen-finding', 'reopen-remedy', 'hold']);
export const downstreamStarters = Object.freeze({
  'request-triage': ['product-owner', 'cpo', 'human-owner'],
  'bug-fast-lane': ['principal-engineer', 'product-owner', 'human-owner'],
  'architecture-improvement': ['principal-engineer', 'human-owner'],
  'technical-design': ['principal-engineer', 'cto-caio', 'human-owner'],
  implementation: ['principal-engineer', 'product-owner', 'cto-caio', 'human-owner'],
  verification: ['cto-caio', 'product-owner', 'cpo', 'human-owner'],
  [MAINTENANCE_WORKFLOW]: ['principal-engineer', 'human-owner'],
});

/** Normalize the start request. auditIntent defaults to audit-only and is independent of mode. */
export function validateGroomingRequest(request) {
  requireThat(isObject(request) && request.kind === 'grooming-request' && request.version === 1, 'grooming_request must be a version 1 grooming-request');
  requireThat(present(request.projectId) && present(request.repository), 'grooming_request needs projectId and repository');
  requireThat(sha(request.baselineSha), 'grooming_request needs the full baseline commit SHA');
  const auditIntent = request.auditIntent ?? 'audit-only';
  requireThat(auditIntents.includes(auditIntent), 'Unknown auditIntent ' + auditIntent);
  const scope = request.scope ?? { kind: 'full', paths: [], exclusions: [] };
  requireThat(['full', 'scoped'].includes(scope.kind), 'Scope kind must be full or scoped');
  strings(scope.paths ?? [], 'scope.paths'); strings(scope.exclusions ?? [], 'scope.exclusions');
  requireThat(scope.kind === 'full' ? !(scope.paths ?? []).length : (scope.paths ?? []).length > 0, 'A scoped review lists its paths; a full review lists none');
  const settings = resolveGroomingSettings(request.settings ?? {});
  const authority = settingsChangeAuthority(request.previousSettings ?? {}, request.settings ?? {});
  if (authority.changed.length) {
    const approved = checkSettingsChange(request.settingsChange, { previous: authority.from, requester: request.requestedBy });
    requireThat(stableJson(approved.to) === stableJson(settings), 'Approved settings do not match the requested values');
  }
  if (request.source !== undefined) {
    requireThat(['on-demand', 'scheduled', 'pre-migration', 'architecture-offer', 'linked-selection', 'held-resume', 'observation-review'].includes(request.source.kind), 'Unknown grooming source');
    if (request.source.kind === 'architecture-offer') requireThat(present(request.source.offerId) && present(request.source.architectureRunId), 'An offer start links its offer and architecture run');
  }
  if (request.linkedReport !== undefined) {
    const linked = request.linkedReport;
    requireThat(auditIntent === 'audit-and-remediate', 'Only audit-and-remediate runs select work from a completed report');
    requireThat(present(linked.runId) && digestRef(linked.reportDigest), 'Linked selection needs the source run and report digest');
    strings(linked.selectedIds, 'linkedReport.selectedIds');
    requireThat(linked.selectedIds.length > 0, 'Select at least one batch');
    requireThat(['manual', 'assisted', 'autonomous'].includes(linked.originalMode), 'Linked selection preserves the original mode');
    requireThat(auditIntents.includes(linked.originalIntent), 'Linked selection preserves the original intent');
  }
  return { ...request, auditIntent, scope: { kind: scope.kind, paths: scope.paths ?? [], exclusions: scope.exclusions ?? [] }, settings, settingsAuthority: authority };
}

/** The human PE requirement derives from the original authenticated mode. Successors cannot weaken it. */
export const humanPeReviewRequired = (request, mode) =>
  (request.linkedReport?.originalMode ?? mode) === 'manual' || request.linkedReport?.humanPeReviewRequired === true;

export function protectedInputDigest(files) {
  list(files, 'protectedInputs.files');
  const rows = files.map(f => { requireThat(present(f?.path) && digestRef(f.digest), 'Protected input needs path and sha256 digest'); return { path: f.path, digest: f.digest }; })
    .sort((a, b) => a.path.localeCompare(b.path));
  requireThat(unique(rows.map(r => r.path)), 'Duplicate protected input path');
  return groomingDigest(rows);
}

function validateAuditScope(value) {
  requireThat(isObject(value), 'audit_scope must be an object');
  for (const key of ['projectId', 'repository']) requireThat(present(value[key]), 'audit_scope needs ' + key);
  requireThat(sha(value.baselineSha), 'audit_scope needs the full baseline SHA');
  for (const key of ['platforms', 'buildVariants', 'entryPoints', 'manifests', 'lockfiles', 'consumerBoundaries', 'exclusions'])
    list(value[key], 'audit_scope.' + key);
  requireThat(value.entryPoints.length > 0, 'audit_scope must inventory entry points, including tests, scripts, generators, plugins and deployment');
  requireThat(isObject(value.contractVersions), 'audit_scope records contract, style, glossary, dependency policy and check configuration versions');
  list(value.plannedChecks, 'audit_scope.plannedChecks');
  ids(value.plannedChecks, 'id', 'plannedChecks');
  requireThat(value.plannedChecks.every(c => findingCategories.includes(c.category)), 'Each planned check needs a known category');
  list(value.missingInputs ?? [], 'audit_scope.missingInputs');
  const inventory = value.protectedInputs;
  requireThat(isObject(inventory) && ['complete', 'incomplete'].includes(inventory.coverage), 'audit_scope needs a whole-repository protected input inventory with coverage');
  strings(inventory.discoveryRules, 'protectedInputs.discoveryRules');
  requireThat(inventory.digest === protectedInputDigest(inventory.files), 'Protected input digest does not match its files');
  requireThat(isObject(value.settings), 'audit_scope pins the effective settings');
  resolveGroomingSettings(value.settings);
  return value;
}

function validateCheckManifest(value) {
  list(value?.checks, 'check_manifest.checks');
  ids(value.checks, 'id', 'check_manifest');
  for (const c of value.checks) {
    requireThat(checkStatuses.includes(c.status), 'Unknown check status ' + c.status);
    if (c.status !== 'run') requireThat(present(c.reason), 'Check ' + c.id + ' needs a reason when it did not run');
    const refs = strings(c.evidenceRefs ?? [], 'check evidenceRefs');
    if (c.status === 'run') requireThat(refs.length > 0, 'A completed check needs evidence, even for zero findings');
  }
  return value;
}

function validateCandidates(value) {
  list(value?.candidates, 'grooming_candidates.candidates');
  ids(value.candidates, 'id', 'candidates');
  for (const c of value.candidates) {
    requireThat(findingCategories.includes(c.category), 'Unknown candidate category');
    requireThat(c.status === 'lead', 'Every candidate, including tool findings, starts as a lead');
  }
  return value;
}

/** A confirmed finding needs a pinned primary observation, an independent corroboration of a different fact and a disproof attempt. */
export function checkFindingProof(finding) {
  requireThat(present(finding?.id) && findingCategories.includes(finding.category) && present(finding.claim), 'Finding needs id, category and claim');
  const p = finding.proof;
  requireThat(isObject(p) && isObject(p.primary) && isObject(p.corroboration) && isObject(p.disproof), 'Finding ' + finding.id + ' needs primary, corroborating and disproof evidence');
  requireThat(present(p.primary.ref) && present(p.primary.fact) && present(p.corroboration.ref) && present(p.corroboration.fact), 'Each source records a reference and the fact it establishes');
  requireThat(p.primary.fact.trim() !== p.corroboration.fact.trim() && p.primary.ref.trim() !== p.corroboration.ref.trim() &&
    (p.primary.analyzerRunId === undefined || String(p.primary.analyzerRunId).trim() !== String(p.corroboration.analyzerRunId).trim()),
    'Two summaries of the same analyzer output count once');
  requireThat(present(p.disproof.method) && present(p.disproof.result), 'Record the attempt to disprove the finding');
  const r = p.reproduction;
  const recorded = value => typeof value === 'string' ? present(value) :
    Array.isArray(value) ? value.length > 0 && value.every(recorded) :
    isObject(value) ? Object.keys(value).length > 0 : value != null;
  requireThat(isObject(r) && sha(r.revision) && present(r.tool) && present(r.toolVersion) &&
    (present(r.steps) || (Array.isArray(r.steps) && r.steps.length > 0 && r.steps.every(present))) &&
    ['configuration', 'expected', 'observed'].every(k => recorded(r[k])),
    'A reviewer must be able to repeat the check from the recorded reproduction');
  requireThat(strings(p.evidenceRefs ?? [], 'proof.evidenceRefs').length > 0, 'Provide the immutable evidence references for the finding');
  requireThat(!['text-search', 'unused-warning', 'zero-traffic-sample', 'fixme-comment'].includes(p.primary.kind) || p.corroboration.kind !== p.primary.kind,
    'A clean text search, unused warning, zero traffic sample or FIXME cannot confirm a finding alone');
  if (finding.category === 'dead-code' || finding.removal) {
    requireThat(isObject(finding.removal), 'A removal justified by disuse needs observation evidence');
    requireThat(finding.removal.status === 'eligible', 'Only an eligible removal candidate can be confirmed');
  }
  return finding;
}

function validateConfirmation(value) {
  for (const key of ['findings', 'protected', 'observing', 'unresolved', 'disproved']) list(value?.[key], 'grooming_confirmation.' + key);
  value.findings.forEach(checkFindingProof);
  for (const u of value.unresolved) requireThat(present(u.id) && present(u.owner) && present(u.nextEvidenceRequest), 'Unresolved leads need an owner and a next evidence request');
  for (const p of value.protected) requireThat(present(p.id) && present(p.owner) && present(p.reviewAt) && present(p.releaseCondition), 'Protected paths record owner, review date and release condition');
  for (const o of value.observing) requireThat(present(o.id) && present(o.eligibleAt) && present(o.nextReviewAt), 'Candidates under observation record eligibility and next review');
  for (const d of value.disproved) requireThat(present(d.id) && present(d.reason), 'Disproved candidates record a reason');
  const all = ['findings', 'protected', 'observing', 'unresolved', 'disproved'].flatMap(key => value[key].map(row => row.id));
  requireThat(unique(all), 'Classify each candidate exactly once');
  return value;
}

function validateRemedy(remedy, where) {
  requireThat(isObject(remedy), where + ' needs a remedy');
  for (const key of ['rootCause', 'change', 'compatibility']) requireThat(present(remedy[key]), where + ' remedy needs ' + key);
  list(remedy.alternatives, where + ' alternatives'); list(remedy.acceptanceChecks, where + ' acceptanceChecks'); list(remedy.stopConditions, where + ' stopConditions');
  requireThat(remedy.alternatives.some(a => a?.kind === 'defer'), where + ' alternatives include deferral');
  const r = remedy.rollback;
  requireThat(isObject(r) && typeof r.viable === 'boolean', where + ' records whether a viable rollback exists');
  if (r.viable) for (const key of ['owner', 'trigger', 'steps', 'recoveryTime', 'verification']) requireThat(r[key] !== undefined, where + ' rollback needs ' + key);
}

function validateReport(value) {
  requireThat(isObject(value) && present(value.reportId) && sha(value.baselineSha), 'grooming_report needs reportId and baseline');
  requireThat(isObject(value.coverage) && ['complete', 'incomplete'].includes(value.coverage.status), 'grooming_report states complete or incomplete coverage');
  list(value.coverage.gaps, 'coverage.gaps'); requireThat(isObject(value.coverage.totals), 'Report inventory totals by language and category');
  if (value.coverage.status === 'complete') requireThat(!value.coverage.gaps.length, 'A report with coverage gaps cannot claim complete coverage');
  for (const key of ['findings', 'batches', 'watchlist', 'unresolved', 'exclusions', 'nextActions', 'incidentReferrals']) list(value[key], 'grooming_report.' + key);
  ids(value.findings, 'id', 'report findings'); ids(value.batches, 'id', 'batches');
  for (const f of value.findings) {
    requireThat(priorities.includes(f.priority) && present(f.priorityRationale), 'Finding ' + f.id + ' needs priority and rationale');
    requireThat(riskLevels.includes(f.leRisk), 'Finding ' + f.id + ' needs the LE change-risk rating');
    validateRemedy(f.remedy, 'Finding ' + f.id);
    if (f.priority === 'P0') requireThat(value.incidentReferrals.some(r => r.findingId === f.id && present(r.incidentOwner)), 'P0 ' + f.id + ' must be referred to the incident owner');
  }
  const members = new Set();
  for (const b of value.batches) {
    requireThat(['remedy', 'prevention', 'group'].includes(b.kind), 'Unknown batch kind');
    strings(b.members, 'batch members'); requireThat(b.members.length > 0, 'Batch ' + b.id + ' has no members');
    if (b.kind !== 'group') requireThat(b.members.length === 1, 'Only a delivery group has several members');
    for (const m of b.members) { requireThat(!members.has(m), 'Member ' + m + ' appears in two batches'); members.add(m); }
    requireThat(riskLevels.includes(b.policyFloor ?? 'low'), 'Unknown policy floor');
  }
  return value;
}

function validateSelfReview(value) {
  requireThat(isObject(value) && digestRef(value.reportDigest) && Array.isArray(value.notes), 'le_self_review binds the report digest and lists notes');
  return value;
}

function validateFirstAssessment(value) {
  requireThat(isObject(value) && digestRef(value.reportDigest), 'pe_first_assessment binds the report digest');
  list(value.assessments, 'assessments');
  requireThat(value.selfReviewRead === false, 'Record the first assessment before reading the LE self-review');
  requireThat(['complete', 'incomplete'].includes(value.coverage), 'First assessment states coverage');
  return value;
}

function validateReportReview(value) {
  requireThat(isObject(value) && digestRef(value.reportDigest) && digestRef(value.firstAssessmentDigest) && digestRef(value.selfReviewDigest), 'pe_report_review binds the report, first assessment and self-review');
  list(value.findingDecisions, 'findingDecisions'); list(value.batches, 'batches');
  for (const d of value.findingDecisions) {
    requireThat(present(d.findingId) && findingDecisions.includes(d.decision) && present(d.reason), 'Each finding decision needs findingId, decision and reason');
    if (d.decision === 'return') requireThat([...countedReturnReasons, ...uncountedReturnReasons].includes(d.returnReason), 'A return names its reason');
  }
  for (const b of value.batches) requireThat(present(b.batchId) && riskLevels.includes(b.peRisk) && typeof b.groupConfirmed === 'boolean', 'Each batch records PE risk and group confirmation');
  requireThat(['complete', 'incomplete'].includes(value.coverage), 'PE records the reviewed coverage');
  return value;
}

function validatePreventionProposals(value) {
  requireThat(isObject(value) && Number.isSafeInteger(value.ledgerRevision), 'prevention_proposals binds the ledger revision used for counts');
  list(value.patterns, 'patterns');
  for (const p of value.patterns) {
    requireThat(present(p.patternId) && Number.isSafeInteger(p.threshold) && Array.isArray(p.occurrences), 'Pattern needs id, threshold and occurrences');
    const occurrences = Object.fromEntries(p.occurrences.map(o => [o.fingerprint, { ...o, patternId: p.patternId }]));
    requireThat(Object.keys(occurrences).length === p.occurrences.length, 'Repeated diagnostics of one occurrence count once');
    const count = countPatternOccurrences(occurrences, p.patternId);
    requireThat(count === p.count, 'Recompute the PE-confirmed count for ' + p.patternId);
    if (p.proposal) {
      requireThat(count >= p.threshold, 'Withdraw the proposal for ' + p.patternId + ': it is below threshold');
      const r = p.proposal;
      requireThat(['existing-rule', 'configured-rule', 'generated-rule', 'regression-check'].includes(r.kind) && present(r.ruleId) && present(r.standardRef), 'Proposal needs kind, ruleId and standard');
      requireThat(r.ambiguous !== true, 'Keep ambiguous rules out of enforcement');
      requireThat(r.autofix !== true, 'Default to diagnostics without automatic rewrites');
      const proof = r.proof;
      requireThat(isObject(proof) && present(proof.offending) && present(proof.correction) && Array.isArray(proof.controls) && proof.controls.length > 0 &&
        present(proof.baselineScan) && Array.isArray(proof.unexpectedMatches) && proof.cost !== undefined, 'Prove the rule on the offending example, its correction and lookalike controls');
      if (r.kind === 'regression-check') requireThat(present(r.lintGapReason), 'Record why lint cannot distinguish the defect');
      requireThat(riskLevels.includes(r.leRisk), 'Prevention proposal needs an LE risk rating');
      requireThat(['repository', 'scoped'].includes(r.scope) && isObject(r.rollback) && typeof r.rollback.viable === 'boolean', 'Proposal declares its enforcement scope and rollback');
    }
  }
  return value;
}

function validatePreventionReview(value) {
  requireThat(isObject(value) && digestRef(value.proposalsDigest), 'prevention_review binds the proposals digest');
  list(value.assessments, 'assessments');
  for (const a of value.assessments) requireThat(present(a.patternId) && ['endorse', 'withdraw', 'revise'].includes(a.decision) && present(a.rationale), 'Each prevention assessment needs a decision and rationale');
  return value;
}

function validateReviewedReport(value) {
  requireThat(isObject(value) && digestRef(value.reportDigest) && digestRef(value.reviewDigest), 'reviewed_grooming_report preserves the original report and the PE disposition');
  requireThat(['complete', 'incomplete'].includes(value.status), 'Reviewed report status is complete or incomplete');
  list(value.selectableBatches, 'selectableBatches'); list(value.pendingHumanDecisions, 'pendingHumanDecisions');
  return value;
}

function validateRemedyRevision(value) {
  requireThat(isObject(value) && Array.isArray(value.batches) && value.batches.length > 0, 'remedy_revision lists revised batches');
  for (const b of value.batches) { requireThat(present(b.batchId) && present(b.revision), 'Revised batch needs id and revision'); for (const m of b.members ?? []) requireThat(present(m.id), 'Member id'); if (b.remedy) validateRemedy(b.remedy, 'Batch ' + b.batchId); }
  return value;
}

function validateLinkedSelection(value) {
  requireThat(isObject(value) && digestRef(value.reportDigest) && Number.isSafeInteger(value.ledgerRevision), 'linked_selection binds the report digest and ledger revision');
  requireThat(isObject(value.reviewedReport) && isObject(value.report) && isObject(value.review), 'linked_selection carries the reviewed report, original report and PE disposition');
  validateReviewedReport(value.reviewedReport); validateReport(value.report); validateReportReview(value.review);
  list(value.revalidations, 'revalidations');
  return value;
}

function validateHandoffs(value) {
  list(value?.units, 'grooming_handoffs.units');
  ids(value.units, 'batchId', 'handoff units');
  for (const u of value.units) {
    requireThat(['handed-off', 'pending', 'declined', 'deferred', 'held'].includes(u.status), 'Unknown handoff status');
    if (['handed-off', 'pending'].includes(u.status)) {
      requireThat(Object.hasOwn(downstreamStarters, u.destination), 'Unknown downstream destination ' + u.destination);
      requireThat(present(u.workRef) && present(u.sourceEventId), 'Each authorized unit has an independent work reference and stable source event');
      requireThat(downstreamStarters[u.destination].includes(u.starterRole), u.starterRole + ' cannot start ' + u.destination);
    }
    // The receiving host compares the exact handoff document with this record, so a downstream
    // run can only carry the handoff the grooming run itself bound and reviewed.
    if (['handed-off', 'pending'].includes(u.status)) requireThat(isObject(u.handoff), 'Each authorized unit records the grooming_handoff it hands to the downstream run');
    if (u.status === 'handed-off') requireThat(present(u.receipt?.runId ?? u.receipt?.ref), 'A handed-off unit records the receiving receipt');
    if (u.status === 'pending') requireThat(present(u.owner) && present(u.nextAction), 'A pending handoff keeps an owner and next action');
    if (['deferred', 'held'].includes(u.status)) requireThat(present(u.owner) && present(u.reason) && present(u.resumeCondition), 'A deferral or hold records owner, reason and resume condition');
    if (u.status === 'declined') requireThat(present(u.reason), 'A decline records a reason');
  }
  return value;
}

export const groomingArtifactValidators = Object.freeze({
  audit_scope: validateAuditScope,
  check_manifest: validateCheckManifest,
  grooming_candidates: validateCandidates,
  grooming_confirmation: validateConfirmation,
  grooming_report: validateReport,
  le_self_review: validateSelfReview,
  pe_first_assessment: validateFirstAssessment,
  pe_report_review: validateReportReview,
  prevention_proposals: validatePreventionProposals,
  prevention_review: validatePreventionReview,
  reviewed_grooming_report: validateReviewedReport,
  remedy_revision: validateRemedyRevision,
  linked_selection: validateLinkedSelection,
  grooming_handoffs: validateHandoffs,
});

export const groomingNodes = Object.freeze({
  authors: ['inventory', 'inspect', 'confirm', 'publish-report', 'prevent-recurrence', 'publish-reviewed-report', 'revise-remedy', 'load-linked-report', 'handoff'],
  hostRoutes: ['entry-route', 'prevention-route', 'intent-route', 'route-remedy', 'revalidate-approval'],
});

/**
 * Adapter contract supplied by each host:
 *   request()             normalized grooming_request
 *   artifact(kind)        latest completed artifact value or undefined
 *   author(nodeId)        { id, session } of the latest accepted submission
 *   mode                  manual | assisted | autonomous
 *   now                   ISO time
 */
export function checkGroomingSubmission(run, nodeId, artifacts, actor, observations) {
  const request = run.request();
  for (const [kind, value] of Object.entries(artifacts))
    if (groomingArtifactValidators[kind]) groomingArtifactValidators[kind](value);
  const a = kind => artifacts[kind] ?? run.artifact(kind);
  if (nodeId === 'inventory') {
    const scope = a('audit_scope');
    requireThat(scope.projectId === request.projectId && scope.repository === request.repository && scope.baselineSha === request.baselineSha, 'audit_scope must freeze the requested project, repository and baseline');
    requireThat(stableJson(scope.settings) === stableJson(request.settings), 'audit_scope must pin the effective project settings');
    requireThat(stableJson(scope.scope) === stableJson(request.scope), 'audit_scope must label the requested scope, paths and exclusions');
  }
  if (nodeId === 'inspect') {
    const planned = a('audit_scope').plannedChecks.map(c => c.id).sort();
    const recorded = a('check_manifest').checks.map(c => c.id).sort();
    requireThat(stableJson(planned) === stableJson(recorded), 'Record every planned check as run, failed to execute, skipped or inapplicable');
  }
  if (nodeId === 'confirm') {
    const leads = a('grooming_candidates').candidates.map(c => c.id).sort();
    const c = a('grooming_confirmation');
    const classified = ['findings', 'protected', 'observing', 'unresolved', 'disproved'].flatMap(k => c[k].map(r => r.id)).sort();
    requireThat(stableJson(leads) === stableJson(classified), 'Confirmation must classify every candidate exactly once');
    for (const f of c.findings)
      requireThat(f.proof.reproduction.revision === request.baselineSha, 'Reproduce finding ' + f.id + ' at the frozen audit baseline');
    for (const f of c.findings) if (f.removal) {
      requireThat(observations, 'Removal confirmation requires the project observation ledger');
      const candidate = f.removal.candidate;
      const previous = observations[candidate?.symbolId];
      if (previous?.status === 'protected') {
        requireThat(candidate.protections?.some(p => p.releaseCondition === previous.releaseCondition &&
          present(p.releaseEvidenceRef) && p.releasedAt && time(p.releasedAt, 'releasedAt') <= time(run.now, 'now')),
          'The previous protection requires dated release evidence before observation can restart');
      }
      const verdict = assessRemovalCandidate(candidate, { settings: request.settings, now: run.now, previous });
      requireThat(verdict.status === 'eligible', 'Removal ' + f.id + ' is ' + verdict.status + ': ' + verdict.reasons.join('; '));
    }
  }
  if (nodeId === 'publish-report') {
    const report = a('grooming_report'), confirmation = a('grooming_confirmation'), manifest = a('check_manifest'), scope = a('audit_scope');
    requireThat(report.baselineSha === request.baselineSha, 'Report baseline differs from the frozen baseline');
    requireThat(stableJson(report.findings.map(f => f.id).sort()) === stableJson(confirmation.findings.map(f => f.id).sort()), 'Report every confirmed finding and only confirmed findings');
    const confirmed = new Map(confirmation.findings.map(f => [f.id, f]));
    for (const row of report.findings) {
      const source = confirmed.get(row.id);
      for (const key of ['category', 'claim', 'proof', 'removal', 'occurrence'])
        requireThat(stableJson(row[key]) === stableJson(source[key]), 'Report must preserve confirmed ' + key + ' for ' + row.id);
    }
    const incomplete = !manifest.checks.length || manifest.checks.some(c => !['run', 'inapplicable'].includes(c.status)) ||
      scope.protectedInputs.coverage !== 'complete' || scope.missingInputs?.length > 0;
    if (incomplete) requireThat(report.coverage.status === 'incomplete', 'An incomplete scan cannot report full coverage');
    requireThat(stableJson(report.unresolved.map(u => u.id).sort()) === stableJson(confirmation.unresolved.map(u => u.id).sort()), 'Keep unresolved leads visible and out of confirmed totals');
    const batchMembers = report.batches.flatMap(b => b.members);
    for (const f of report.findings) requireThat(batchMembers.includes(f.id) || f.remedy.rollback.viable === false || f.priority === 'P0', 'Finding ' + f.id + ' needs a batch or an explicit blocked remedy');
    requireThat(a('le_self_review').reportDigest === groomingDigest(report), 'LE self-review must bind the published report');
  }
  if (nodeId === 'review-report') {
    const report = a('grooming_report'), first = run.artifact('pe_first_assessment'), review = a('pe_report_review');
    requireThat(review.reportDigest === groomingDigest(report) && review.firstAssessmentDigest === groomingDigest(first) && review.selfReviewDigest === groomingDigest(run.artifact('le_self_review')), 'PE review must reconcile the exact report, first assessment and self-review');
    requireThat(stableJson(review.findingDecisions.map(d => d.findingId).sort()) === stableJson(report.findings.map(f => f.id).sort()), 'Record a decision for every finding');
    requireThat(stableJson(review.batches.map(b => b.batchId).sort()) === stableJson(report.batches.map(b => b.id).sort()), 'Confirm every delivery batch and group');
    if (report.coverage.status === 'incomplete') requireThat(review.coverage === 'incomplete', 'PE cannot upgrade incomplete coverage');
    checkIndependent(actor, groomingNodes.authors.map(id => run.author(id)), 'Report review');
  }
  if (nodeId === 'first-assessment') {
    requireThat(a('pe_first_assessment').reportDigest === groomingDigest(run.artifact('grooming_report')), 'First assessment must trace the published report');
    checkIndependent(actor, groomingNodes.authors.map(id => run.author(id)), 'First assessment');
  }
  if (nodeId === 'prevent-recurrence') {
    const proposals = a('prevention_proposals');
    for (const p of proposals.patterns) requireThat(p.threshold === request.settings.lintOccurrenceThreshold, 'Use the approved lint threshold');
  }
  if (nodeId === 'review-prevention') {
    const review = a('prevention_review');
    requireThat(review.proposalsDigest === groomingDigest(run.artifact('prevention_proposals')), 'Prevention review must bind the exact proposals');
    const proposed = run.artifact('prevention_proposals').patterns.filter(p => p.proposal).map(p => p.patternId).sort();
    requireThat(stableJson(review.assessments.map(x => x.patternId).sort()) === stableJson(proposed), 'Assess every proposed rule');
    checkIndependent(actor, groomingNodes.authors.map(id => run.author(id)), 'Prevention review');
  }
  if (nodeId === 'publish-reviewed-report') {
    const reviewed = a('reviewed_grooming_report'), report = run.artifact('grooming_report'), review = run.artifact('pe_report_review');
    requireThat(reviewed.reportDigest === groomingDigest(report) && reviewed.reviewDigest === groomingDigest(review), 'Publish the reviewed report against the exact original report and PE disposition');
    if (run.artifact('prevention_review')) requireThat(reviewed.preventionDigest === groomingDigest(run.artifact('prevention_review')), 'Attach the prevention assessment');
    if (review.coverage === 'incomplete') requireThat(reviewed.status === 'incomplete', 'Publish incomplete when evidence or scoped checks are missing');
    const eligible = selectableBatches(run);
    requireThat(stableJson([...reviewed.selectableBatches].sort()) === stableJson(eligible), 'Only PE-confirmed remedies and endorsed rules are selectable');
  }
  if (nodeId === 'revise-remedy') {
    const batches = a('remedy_revision').batches;
    requireThat(stableJson(batches.map(b => b.batchId).sort()) === stableJson(selectedBatchIds(run)),
      'Pin exactly one revision per selected batch before approval');
  }
  if (nodeId === 'load-linked-report') {
    const linked = a('linked_selection');
    requireThat(linked.reportDigest === request.linkedReport.reportDigest && groomingDigest(linked.reviewedReport) === linked.reportDigest &&
      linked.reviewedReport.reportDigest === groomingDigest(linked.report) && linked.reviewedReport.reviewDigest === groomingDigest(linked.review),
    'Linked run must load the exact reviewed report, original report and PE disposition');
    requireThat(request.linkedReport.selectedIds.every(id => linked.reviewedReport.selectableBatches.includes(id)), 'Select only batches the reviewed report marks selectable');
    if (linked.preventionReview !== undefined || linked.preventionProposals !== undefined) {
      requireThat(isObject(linked.preventionReview) && isObject(linked.preventionProposals) &&
        linked.reviewedReport.preventionDigest === groomingDigest(linked.preventionReview) &&
        linked.preventionReview.proposalsDigest === groomingDigest(linked.preventionProposals),
      'Linked prevention proposals must be the ones the reviewed report attached');
    } else requireThat(linked.reviewedReport.preventionDigest === undefined, 'Load the prevention review the reviewed report attached');
    const findingIds = new Set(linked.report.findings.map(f => f.id));
    for (const id of request.linkedReport.selectedIds)
      for (const member of linked.report.batches.find(b => b.id === id)?.members ?? [])
        requireThat(findingIds.has(member) || linked.preventionProposals?.patterns?.some(p => p.patternId === member && p.proposal),
          'Selected batch ' + id + ' member ' + member + ' is not in the loaded report or prevention proposals');
    const reval = new Set(linked.revalidations.map(r => r.batchId));
    requireThat(request.linkedReport.selectedIds.every(id => reval.has(id)), 'Revalidate prior decisions for every selected batch before using them');
  }
  if (nodeId === 'handoff') checkHandoffCompletion(run, a('grooming_handoffs'));
  return true;
}

/** Batches the operator may select: every finding member PE-confirmed, or an endorsed prevention rule. */
export function selectableBatches(run) {
  const report = run.artifact('grooming_report'), review = run.artifact('pe_report_review');
  if (!report || !review) return [];
  const confirmed = new Set(review.findingDecisions.filter(d => d.decision === 'confirm').map(d => d.findingId));
  const endorsed = new Set((run.artifact('prevention_review')?.assessments ?? []).filter(x => x.decision === 'endorse').map(x => x.patternId));
  const groups = new Map(review.batches.map(b => [b.batchId, b]));
  return report.batches.filter(b => groups.get(b.id)?.groupConfirmed === true && b.members.every(m => confirmed.has(m) || endorsed.has(m)))
    .map(b => b.id).sort();
}

export function selectedBatchIds(run) {
  const request = run.request();
  if (request.linkedReport) return [...request.linkedReport.selectedIds].sort();
  return [...(run.decision('select-remedies')?.grooming?.selection?.batchIds ?? [])].sort();
}

function batchRecord(run, batchId) {
  const linked = run.artifact('linked_selection');
  const report = run.artifact('grooming_report') ?? linked?.report;
  const batch = report?.batches?.find(b => b.id === batchId);
  const review = run.artifact('pe_report_review') ?? linked?.review;
  const peBatch = review?.batches?.find(b => b.batchId === batchId);
  const revision = run.artifact('remedy_revision')?.batches?.find(b => b.batchId === batchId);
  const proposals = run.artifact('prevention_proposals') ?? linked?.preventionProposals;
  const members = (batch?.members ?? []).map(id => report.findings?.find(f => f.id === id) ?? (() => {
    const proposal = proposals?.patterns?.find(p => p.patternId === id)?.proposal;
    return { id, prevention: true, leRisk: proposal?.leRisk, remedy: proposal && { rollback: proposal.rollback, uncertainty: proposal.uncertainty },
      repositoryWide: proposal?.scope === 'repository' };
  })());
  return { batch, peBatch, members, revision };
}

/** Recompute the batch risk and recovery readiness used for routing. */
export function batchRouting(run, batchId, peRisk) {
  const { batch, peBatch, members, revision } = batchRecord(run, batchId);
  requireThat(batch, 'Unknown batch ' + batchId);
  const remedies = members.map(m => revision?.remedy ?? m.remedy);
  const ratings = members.map(m => m.leRisk).filter(Boolean);
  const risk = groomingBatchRisk({ policyFloor: batch.policyFloor ?? 'low', leRating: ratings.length === members.length ? highestRisk(...ratings) : undefined,
    peRating: peRisk ?? peBatch?.peRisk, memberRisks: batch.memberRisks ?? [],
    repositoryWideBlockingRule: batch.repositoryWideBlockingRule === true || members.some(m => m.repositoryWide) });
  if (remedies.some(r => !r)) return { batchId, risk: { status: 'hold', reason: 'A member has no remedy or rule rollback plan' }, unproven: true, irreversible: false, members: batch.members };
  const unproven = remedies.some(r => r.rollback?.viable !== true || r.uncertainty?.compatibility || r.uncertainty?.impact || r.rollback?.rehearsed !== true);
  const irreversible = remedies.some(r => r.rollback?.viable === false);
  return { batchId, risk, unproven, irreversible, members: batch.members, groupId: batch.kind === 'group' ? batch.id : null };
}

/**
 * The exact subject a PE or owner approval covers: the reviewed report, the batch as LE declared
 * it (members, grouping, dependencies and delivery plan), the reviewed proposal revision with its
 * selected remedy, and every member's confirmed finding or prevention proposal. Any change to the
 * solution or the delivery plan changes the digest, so an approval never carries over to it.
 */
export function approvalSubject(run, batchId) {
  const request = run.request();
  const linked = run.artifact('linked_selection');
  const { batch, revision } = batchRecord(run, batchId);
  requireThat(batch, 'Unknown batch ' + batchId);
  const report = run.artifact('grooming_report') ?? linked?.report;
  const proposals = run.artifact('prevention_proposals') ?? linked?.preventionProposals;
  const reviewed = run.artifact('reviewed_grooming_report');
  const reportDigest = request.linkedReport?.reportDigest ?? (reviewed ? groomingDigest(reviewed) : undefined);
  requireThat(digestRef(reportDigest), 'Approve only batches of a published reviewed report');
  const members = batch.members.map(id => {
    const finding = report?.findings?.find(f => f.id === id);
    if (finding) return { id, finding };
    const pattern = proposals?.patterns?.find(p => p.patternId === id);
    requireThat(pattern?.proposal, 'Batch ' + batchId + ' member ' + id + ' has no confirmed finding or prevention proposal');
    return { id, prevention: { patternId: pattern.patternId, count: pattern.count, threshold: pattern.threshold, proposal: pattern.proposal } };
  });
  return { kind: 'grooming-approval-subject', version: 1, projectId: request.projectId, repository: request.repository,
    baselineSha: request.baselineSha, reportDigest, batch, revision: revision ?? null, members };
}
export const approvalSubjectDigest = (run, batchId) => groomingDigest(approvalSubject(run, batchId));

const decisionPayload = (d, kind) => { requireThat(isObject(d?.grooming), kind + ' needs the grooming decision payload'); return d.grooming; };

/**
 * Validate a gate decision and return the outcome the host requires. The submitted outcome must
 * equal it, so a recording actor cannot route work differently from the evidence.
 */
export function checkGroomingDecision(run, nodeId, outcome, decision) {
  const request = run.request();
  const expect = expected => requireThat(outcome === expected, nodeId + ' must record ' + expected + ' for the current evidence, not ' + outcome);
  const actor = decision.actor;
  const authors = groomingNodes.authors.map(id => run.author(id));
  const peHuman = () => {
    if (humanPeReviewRequired(request, run.mode))
      requireThat(actor.kind === 'human' && actor.roles?.includes('principal-engineer'), 'Manual grooming requires a human with PE authority');
  };
  switch (nodeId) {
    case 'entry-route': return expect(request.linkedReport ? 'linked' : 'audit');
    case 'report-disposition': {
      checkIndependent(actor, authors, 'Report disposition'); peHuman();
      const review = run.artifact('pe_report_review');
      return expect(review.findingDecisions.some(d => d.decision === 'return') ? 'return' : 'continue');
    }
    case 'prevention-route': return expect(run.artifact('prevention_proposals').patterns.some(p => p.proposal) ? 'review' : 'none');
    case 'intent-route': return expect(request.auditIntent === 'audit-only' ? 'report-only' : 'remediate');
    case 'select-remedies': {
      requireThat(actor.kind === 'human', 'Only the human operator selects remedies for delivery');
      const g = decisionPayload(decision, nodeId);
      const selection = g.selection;
      requireThat(isObject(selection) && selection.reportDigest === groomingDigest(run.artifact('reviewed_grooming_report')), 'Selection binds the reviewed report digest');
      strings(selection.batchIds, 'selection.batchIds');
      const eligible = new Set(selectableBatches(run));
      requireThat(selection.batchIds.every(id => eligible.has(id)), 'Select only PE-confirmed batches and endorsed rules');
      return expect(selection.batchIds.length ? 'selected' : 'none');
    }
    case 'approve-remedy': {
      checkIndependent(actor, authors, 'Remedy approval'); peHuman();
      const g = decisionPayload(decision, nodeId);
      list(g.batches, 'batches');
      const pending = pendingApprovalBatches(run);
      requireThat(stableJson(g.batches.map(b => b.batchId).sort()) === stableJson(pending), 'Decide every selected batch still awaiting approval');
      for (const b of g.batches) {
        requireThat(remedyDecisions.includes(b.decision) && present(b.reason) && riskLevels.includes(b.peRisk), 'Each batch decision needs decision, reason and PE risk');
        if (b.decision === 'approve') {
          requireThat(digestRef(b.subjectDigest) && b.membershipConfirmed === true, 'Approval binds the subject digest and confirms complete group membership');
          const subject = approvalSubjectDigest(run, b.batchId);
          requireThat(b.subjectDigest === subject, 'Approval of ' + b.batchId + ' must bind the reviewed remedy, revision and delivery plan (subject ' + subject + ')');
          requireThat(present(b.issuedAt) && time(b.issuedAt, 'PE approval') <= time(run.now, 'now'), 'PE approval needs a valid issue time');
        }
        if (['defer', 'revise'].includes(b.decision)) requireThat(present(b.owner) && present(b.revisitCondition), 'A deferral or return records owner and revisit condition');
        if (b.decision === 'revise') requireThat([...countedReturnReasons, ...uncountedReturnReasons].includes(b.returnReason), 'A return names its reason');
        // Drift, holds and expiry consume no attempt. The second counted rejection defers the item.
        const counted = priorReturns(run).filter(row => row.itemId === b.batchId && countedReturnReasons.includes(row.reason)).length;
        if (counted >= 2 || (counted === 1 && b.decision === 'revise' && countedReturnReasons.includes(b.returnReason)))
          requireThat(['defer', 'decline'].includes(b.decision), 'Batch ' + b.batchId + ' has two counted rejections. Defer it with an owner and a revisit condition.');
      }
      const has = d => g.batches.some(b => b.decision === d);
      return expect(has('approve') ? 'route' : has('revise') ? 'revise' : 'closed');
    }
    case 'route-remedy': {
      const routes = remedyRoutes(run);
      const g = decisionPayload(decision, nodeId);
      requireThat(stableJson(g.routes) === stableJson(routes), 'Record the host-computed route for every approved batch');
      return expect(routeOutcome(routes));
    }
    case 'owner-approval': {
      requireThat(actor.kind === 'human' && (actor.roles ?? []).includes('human-owner'), 'High-risk remedies need an authenticated human owner in every mode');
      checkIndependent(actor, authors, 'Owner approval');
      requireThat(run.decision('approve-remedy'), 'Owner approval is a separate decision after PE review');
      const g = decisionPayload(decision, nodeId);
      const high = Object.entries(remedyRoutes(run)).filter(([, r]) => r.route === 'owner').map(([id]) => id).sort();
      requireThat(stableJson(g.batches.map(b => b.batchId).sort()) === stableJson(high), 'Decide exactly the high-risk batches routed to the owner');
      for (const b of g.batches) {
        requireThat(ownerDecisions.includes(b.decision) && present(b.reason), 'Each owner decision needs a decision and reason');
        if (b.decision === 'approve') {
          const routing = batchRouting(run, b.batchId);
          requireThat(!routing.irreversible && !routing.unproven, 'A change with no viable or rehearsed rollback stays blocked after human review');
          for (const key of ['affectedUsers', 'whatCouldBreak', 'safestAlternative', 'deferralCost', 'residualRisk', 'recoveryRehearsal', 'authorizedScope'])
            requireThat(b.brief?.[key] !== undefined, 'The owner brief must include ' + key);
          const pe = run.decision('approve-remedy').grooming.batches.find(row => row.batchId === b.batchId);
          requireThat(b.subjectDigest === approvalSubjectDigest(run, b.batchId), 'Owner approval of ' + b.batchId + ' must bind the current reviewed subject');
          requireThat(pe?.decision === 'approve' && b.subjectDigest === pe.subjectDigest && present(b.issuedAt) &&
            time(b.issuedAt, 'owner approval') >= time(pe.issuedAt, 'PE approval') && time(b.issuedAt, 'owner approval') <= time(run.now, 'now'),
          'Owner approval must follow PE approval of the same subject');
        }
        if (['hold', 'defer'].includes(b.decision)) requireThat(present(b.owner) && present(b.resumeCondition), 'Hold or deferral records owner and resume condition');
      }
      const remaining = Object.values(remedyRoutes(run)).some(r => r.route === 'revalidate') || g.batches.some(b => b.decision === 'approve');
      return expect(remaining ? 'continue' : g.batches.some(b => b.decision === 'redesign') ? 'redesign' : 'closed');
    }
    case 'revalidate-approval': {
      const g = decisionPayload(decision, nodeId);
      const due = revalidationBatches(run);
      list(g.revalidations, 'revalidations');
      requireThat(stableJson(g.revalidations.map(r => r.batchId).sort()) === stableJson(due), 'Revalidate every approved batch before handoff');
      const outcomes = g.revalidations.map(r => {
        const result = assessRevalidation(r.facts, { settings: request.settings, now: run.now });
        if (result.outcome === 'retain') {
          requireThat(r.facts.baselineSha === request.baselineSha, 'Revalidation needs the original baseline');
          for (const node of ['approve-remedy', 'owner-approval']) {
            const gate = run.decision(node);
            const approval = gate?.grooming?.batches?.find(b => b.batchId === r.batchId && b.decision === 'approve');
            if (!approval) continue;
            const kind = node === 'approve-remedy' ? 'remedy' : 'owner';
            requireThat(r.facts.decisions.some(d => d.id === gate.id + ':' + r.batchId && d.kind === kind && d.issuedAt === approval.issuedAt) &&
              !expired(decisionExpiry({ kind: 'remedy', issuedAt: approval.issuedAt }, request.settings), run.now),
            'Revalidation must cover each current, unexpired approval for ' + r.batchId);
          }
        }
        requireThat(r.outcome === result.outcome, 'Revalidation of ' + r.batchId + ' must record ' + result.outcome);
        return result.outcome;
      });
      return expect(outcomes.includes('retain') ? 'pass' : outcomes.some(o => o.startsWith('reopen')) ? 'reopen' : 'hold');
    }
    default: return true;
  }
}

/** Returns recorded by earlier PE and owner decisions of this run, for attempt counting. */
function priorReturns(run) {
  return (run.decisions ?? []).filter(d => ['approve-remedy', 'owner-approval'].includes(d.nodeId))
    .flatMap(d => (d.grooming?.batches ?? []).filter(b => ['revise', 'redesign'].includes(b.decision))
      .map(b => ({ itemId: b.batchId, type: 'return', reason: b.returnReason ?? 'redesign-other' })));
}

/**
 * Batches that need a PE decision now. A repeated approval covers every selected batch that
 * is not finally declined or deferred, so a re-decision can never silently drop one.
 */
/** Outcomes a host route must record, computed from the evidence alone. */
export function expectedHostRoute(run, nodeId) {
  const request = run.request();
  if (nodeId === 'entry-route') return request.linkedReport ? 'linked' : 'audit';
  if (nodeId === 'intent-route') return request.auditIntent === 'audit-only' ? 'report-only' : 'remediate';
  if (nodeId === 'prevention-route') return run.artifact('prevention_proposals')?.patterns.some(p => p.proposal) ? 'review' : 'none';
  if (nodeId === 'route-remedy') return routeOutcome(remedyRoutes(run));
  return undefined;
}

export function pendingApprovalBatches(run) {
  const selected = selectedBatchIds(run);
  const prior = run.decision('approve-remedy')?.grooming?.batches ?? [];
  const closed = new Set(prior.filter(b => ['decline', 'defer'].includes(b.decision)).map(b => b.batchId));
  return selected.filter(id => !closed.has(id));
}

/** Host routing per approved batch: unproven recovery returns to LE, high risk goes to the owner. */
export function remedyRoutes(run) {
  const approved = (run.decision('approve-remedy')?.grooming?.batches ?? []).filter(b => b.decision === 'approve');
  return Object.fromEntries(approved.map(b => {
    const r = batchRouting(run, b.batchId, b.peRisk);
    if (r.risk.status !== 'rated') return [b.batchId, { route: 'return', reason: r.risk.reason }];
    if (r.unproven) return [b.batchId, { route: 'return', reason: 'Unproven recovery, compatibility or impact', risk: r.risk.effective }];
    return [b.batchId, { route: r.risk.effective === 'high' ? 'owner' : 'revalidate', risk: r.risk.effective }];
  }).sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * Deliverable batches never wait for another batch's owner decision. When low or medium risk
 * batches can proceed, the run revalidates and hands them off; the high-risk batches are held
 * for the owner and resume through a linked run. Only a run with no deliverable batch waits at
 * owner-approval.
 */
export function routeOutcome(routes) {
  const values = Object.values(routes).map(r => r.route);
  return values.includes('revalidate') ? 'revalidate' : values.includes('owner') ? 'owner' : 'return';
}

/** High-risk batches routed to the owner that this run releases without an owner decision. */
export function ownerPendingBatches(run) {
  const routes = remedyRoutes(run);
  if (routeOutcome(routes) !== 'revalidate') return [];
  const owner = new Map((run.decision('owner-approval')?.grooming?.batches ?? []).map(b => [b.batchId, b.decision]));
  return Object.entries(routes).filter(([id, r]) => r.route === 'owner' && !owner.has(id)).map(([id]) => id).sort();
}

export function revalidationBatches(run) {
  const routes = remedyRoutes(run);
  const owner = new Map((run.decision('owner-approval')?.grooming?.batches ?? []).map(b => [b.batchId, b.decision]));
  return Object.entries(routes).filter(([id, r]) => r.route === 'revalidate' || (r.route === 'owner' && owner.get(id) === 'approve'))
    .map(([id]) => id).sort();
}

/**
 * Approval revalidation of one batch against the current target. Facts come from the host:
 * decision validity, Git comparison, refreshed external evidence and repeated decisive checks.
 */
export function assessRevalidation(facts, { settings, now }) {
  requireThat(isObject(facts), 'Revalidation needs observed facts');
  requireThat(sha(facts.baselineSha) && sha(facts.currentSha), 'Revalidation compares original and current SHAs');
  list(facts.decisions, 'facts.decisions');
  if (!facts.decisions.length || facts.currentShaObserved === false)
    return { outcome: 'hold', reasons: ['Missing approval or observed target revision'] };
  const reasons = [];
  for (const d of facts.decisions) {
    requireThat(['finding', 'remedy', 'owner'].includes(d.kind) && present(d.id) && present(d.issuedAt), 'Each decision records kind, id and issue time');
    if (time(d.issuedAt, 'issuedAt') > time(now, 'now')) return { outcome: 'hold', reasons: ['Future approval time'] };
    const expiresAt = decisionExpiry({ ...d, kind: d.kind === 'finding' ? 'finding' : 'remedy' }, settings);
    if (d.revoked || d.superseded) return { outcome: d.kind === 'finding' ? 'reopen-finding' : 'reopen-remedy', reasons: ['Decision ' + d.id + ' was revoked or superseded'] };
    if (expired(expiresAt, now)) return { outcome: d.kind === 'finding' ? 'reopen-finding' : 'reopen-remedy', reasons: ['Decision ' + d.id + ' expired at ' + expiresAt + '; renew with the appropriate reviewer'] };
  }
  const e = facts.externalEvidence;
  if (!isObject(e) || !present(e.observedAt) || e.complete !== true) return { outcome: 'hold', reasons: ['Missing, stale or incomplete external evidence'] };
  if (time(e.observedAt, 'observedAt') > time(now, 'now')) return { outcome: 'hold', reasons: ['Future observation time'] };
  if (e.flagChanged) return { outcome: 'reopen-finding', reasons: ['Feature flag changed. Refresh the protection review.'] };
  if (expired(new Date(time(e.observedAt, 'observedAt') + resolveGroomingSettings(settings).externalEvidenceMaxAgeHours * 3_600_000).toISOString(), now))
    return { outcome: 'hold', reasons: ['External evidence expired. Refresh it and reassess.'] };
  if (e.newCallers?.length) return { outcome: 'reopen-finding', reasons: ['New caller cancels the removal candidate'] };
  if (e.protectionRestored) return { outcome: 'reopen-finding', reasons: ['Protection restored even on an unchanged commit'] };
  if (facts.claimFactsChanged) return { outcome: 'reopen-finding', reasons: ['Facts behind the finding changed'] };
  if (facts.scopeChanged || facts.recoveryPlanChanged || facts.dependencyAssumptionChanged || facts.riskIncreased)
    return { outcome: 'reopen-remedy', reasons: ['Remedy scope, dependency, risk or recovery changed'] };
  if (facts.currentSha !== facts.baselineSha) {
    requireThat(Array.isArray(facts.comparisons) && facts.comparisons.length > 0, 'Record the comparisons and decisive checks that justify retention');
    if (facts.comparisons.some(c => c.result !== 'unchanged' && c.result !== 'pass')) return { outcome: 'hold', reasons: ['A decisive check did not prove equivalence'] };
    if (facts.equivalenceProven !== true) return { outcome: 'hold', reasons: ['Path disjointness alone is insufficient'] };
  }
  return { outcome: 'retain', reasons };
}

/** Complete when each selected batch has a receipt, a recorded decline or deferral, or a durable hold. */
export function checkHandoffCompletion(run, handoffs) {
  const selected = selectedBatchIds(run);
  const units = new Map(handoffs.units.map(u => [u.batchId, u]));
  const passed = new Set((run.decision('revalidate-approval')?.grooming?.revalidations ?? []).filter(r => r.outcome === 'retain').map(r => r.batchId));
  for (const id of selected) requireThat(units.has(id), 'Account for selected batch ' + id + ' in the handoff record');
  const awaitingOwner = new Set(ownerPendingBatches(run));
  for (const [id, u] of units) {
    if (awaitingOwner.has(id))
      requireThat(u.status === 'held' && u.owner === 'human-owner', 'High-risk batch ' + id + ' awaits the human owner. Record it as held with owner human-owner and resume it through a linked run.');
    if (['handed-off', 'pending'].includes(u.status)) requireThat(passed.has(id), 'Only a batch that passed revalidation can be handed off: ' + id);
    if (['handed-off', 'pending'].includes(u.status)) requireThat(u.sourceEventId === handoffSourceEventId(run.request(), id), 'Reuse the stable source event ID for ' + id);
    if (['handed-off', 'pending'].includes(u.status)) checkUnitHandoff(run, id, u);
  }
  return true;
}

/**
 * The handoff document a unit carries must be exactly what this run approved: its origin,
 * batch, destination, members, effective risk, approval decisions with their expiries and the
 * revalidation decision. The downstream host relies on this record, not on the caller.
 */
function checkUnitHandoff(run, batchId, unit) {
  const request = run.request();
  const h = unit.handoff;
  requireThat(h.kind === 'grooming-handoff' && h.version === 1 && isObject(h.origin) && isObject(h.delivery) && isObject(h.risk) && isObject(h.authority),
    'Unit ' + batchId + ' must carry a versioned grooming-handoff');
  const reportDigest = request.linkedReport?.reportDigest ?? (run.artifact('reviewed_grooming_report') && groomingDigest(run.artifact('reviewed_grooming_report')));
  const { batch } = batchRecord(run, batchId);
  const route = remedyRoutes(run)[batchId];
  const approval = run.decision('approve-remedy');
  const approved = approval?.grooming?.batches?.find(b => b.batchId === batchId && b.decision === 'approve');
  const ownerDecision = run.decision('owner-approval');
  const ownerApproved = ownerDecision?.grooming?.batches?.find(b => b.batchId === batchId && b.decision === 'approve');
  const revalidation = run.decision('revalidate-approval');
  const o = h.origin, d = h.delivery;
  requireThat(o.proposalRevision === run.artifact('remedy_revision')?.batches.find(b => b.batchId === batchId)?.revision,
    'Handoff must bind the reviewed proposal revision for ' + batchId);
  requireThat(o.sourceRunId === run.runId && o.projectId === request.projectId && o.repository === request.repository &&
    o.auditIntent === request.auditIntent && o.originalMode === (request.linkedReport?.originalMode ?? run.mode) &&
    o.humanPeReviewRequired === humanPeReviewRequired(request, run.mode) && o.reportDigest === reportDigest,
  'Handoff origin for ' + batchId + ' must match this run, its report and its original mode');
  requireThat(batch && stableJson([...(o.subjectIds ?? [])].sort()) === stableJson([...batch.members].sort()), 'Handoff subjects for ' + batchId + ' must equal the approved batch members');
  requireThat(d.batchId === batchId && d.destination === unit.destination, 'Handoff delivery must name batch ' + batchId + ' and destination ' + unit.destination);
  requireThat(route && h.risk.effective === route.risk, 'Handoff effective risk for ' + batchId + ' must equal the host-computed risk ' + route?.risk);
  // The delivery plan and risk components the receiver relies on must be the approved ones.
  const routing = batchRouting(run, batchId, approved?.peRisk);
  const groupMembers = (d.deliveryGroupMembers ?? []).map(m => m.memberId).sort();
  requireThat(stableJson(groupMembers) === stableJson([...batch.members].sort()), 'Handoff delivery members for ' + batchId + ' must equal the approved batch members');
  if (batch.kind === 'group') requireThat(d.deliveryGroupId === batch.id, 'Handoff delivery group for ' + batchId + ' must name the approved group');
  requireThat(routing.risk.status === 'rated' && h.risk.policyFloor === routing.risk.policyFloor && h.risk.leRating === routing.risk.leRating &&
    h.risk.peRating === routing.risk.peRating, 'Handoff risk components for ' + batchId + ' must equal the recorded policy floor, LE and PE ratings');
  // A linked run has no audit_scope of its own; its host compares the digest with the source run.
  const inventory = run.artifact('audit_scope')?.protectedInputs;
  if (inventory) requireThat(h.risk.protectedInputDigest === inventory.digest, 'Handoff protectedInputDigest for ' + batchId + ' must equal the audited protected input inventory');
  requireThat(approved && present(approval.id), 'Batch ' + batchId + ' has no current PE approval');
  const expected = [{ id: approval.id + ':' + batchId, subjectDigest: approved.subjectDigest,
    expiresAt: decisionExpiry({ kind: 'remedy', issuedAt: approved.issuedAt }, request.settings) }];
  if (route.route === 'owner') {
    requireThat(ownerApproved && present(ownerDecision.id), 'High-risk batch ' + batchId + ' needs the owner approval before handoff');
    expected.push({ id: ownerDecision.id + ':' + batchId, subjectDigest: ownerApproved.subjectDigest,
      expiresAt: decisionExpiry({ kind: 'remedy', issuedAt: ownerApproved.issuedAt }, request.settings) });
  }
  const recorded = (h.authority.decisions ?? []).map(x => ({ id: x.id, subjectDigest: x.subjectDigest, expiresAt: x.expiresAt }));
  requireThat(stableJson(recorded) === stableJson(expected), 'Handoff authority for ' + batchId + ' must list exactly the current approvals and their expiries');
  requireThat(revalidation && h.authority.latestRevalidation === revalidation.id, 'Handoff authority must cite the revalidation decision');
  return true;
}

export const handoffSourceEventId = (request, batchId) => 'grooming:' + groomingDigest({ projectId: request.projectId, repository: request.repository,
  report: request.linkedReport?.reportDigest ?? request.baselineSha, batchId }).slice(7, 39);

export function groomingStartCheck({ graphId, request, actor, mode }) {
  if (graphId !== GROOMING_WORKFLOW) return null;
  const normalized = validateGroomingRequest(request);
  requireThat(['lead-engineer', 'principal-engineer', 'human-owner'].some(r => (actor?.roles ?? []).includes(r)), 'Only LE, PE or the human owner may request an audit');
  if (normalized.settingsAuthority.requiresHuman) requireThat(actor?.kind === 'human' || normalized.settingsChange?.decisions?.owner?.kind === 'human', 'These settings need a human owner decision');
  return { request: normalized, humanPeReviewRequired: humanPeReviewRequired(normalized, mode) };
}
