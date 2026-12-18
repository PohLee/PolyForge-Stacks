import {
  GROOMING_WORKFLOW, MAINTENANCE_WORKFLOW, riskLevels, requireThat, present, isObject, unique, stableJson, groomingDigest, time,
  resolveGroomingSettings, expiryOf, expired, highestRisk, checkIndependent, documentationOnlyPath, canonicalRepoPath, notFuture, GroomingBlocked,
} from './grooming-policy.mjs';
import { downstreamStarters } from './grooming-contracts.mjs';
import { foldLedger, prBindingKey } from './grooming-ledger.mjs';

// Downstream authority for grooming work: the versioned handoff, the PE review receipt,
// limited merge delegation, ordered delivery and the maintenance contract.

const sha = value => typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);
const digestRef = value => typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value);

/**
 * Capabilities a host must declare before it may use each grooming path. Versions are the
 * minimum the release supports. `tested` stays false until the activation scenarios in
 * docs/codebase-grooming.md have passed on both hosts; untested capabilities cannot activate.
 * `portableEvidence` names the automated Portable tests that cover the capability so far.
 */
const portableTest = 'test/grooming-portable.test.mjs';
const portableVerificationTest = 'test/grooming-verification.test.mjs';
export const groomingCapabilityMatrix = Object.freeze({
  'grooming-audit': { portableEvidence: [portableTest, 'test/grooming-evidence.test.mjs'], pack: 'adlc@1.1.0', graphs: ['codebase-grooming@0.1.0'], portable: '@polyforge/stacks@1.2.1', graph: 'Paperclip-PolyForge-Graph (unreleased)', tested: false,
    requires: ['startRun and node validation through createAdlcHostApi', 'services.groomingLedger', 'services.groomingObservations'] },
  'grooming-remediation': { portableEvidence: [portableTest], pack: 'adlc@1.1.0', graphs: ['codebase-grooming@0.1.0'], portable: '@polyforge/stacks@1.2.1', graph: 'Paperclip-PolyForge-Graph (unreleased)', tested: false,
    requires: ['grooming-audit', 'authenticated human owner decisions', 'services.groomingObservations for revalidation'] },
  'downstream-grooming-enforcement': { portableEvidence: [portableTest, portableVerificationTest], pack: 'adlc@1.1.0', graphs: ['implementation', 'verification', 'request-triage', 'bug-fast-lane', 'architecture-improvement', 'technical-design'],
    portable: '@polyforge/stacks@1.2.1 (start, resume and exact G5 and request-merge with signed PE receipts and separately attested observations; ordered groups only on a signed group observation)', graph: 'Paperclip-PolyForge-Graph (unreleased)', tested: false,
    requires: ['grooming-remediation', 'source grooming run and services.groomingLedger to verify the handoff', 'services.groomingPrBindings', 'services.resolveGroomingPeReviewReceipt at G5', 'services.groomingObservations at G5 and before the merge write'] },
  'maintenance-admission': { portableEvidence: [portableVerificationTest], pack: 'adlc@1.1.0', graphs: ['maintenance-change@0.1.0', 'verification'],
    portable: '@polyforge/stacks@1.2.1 (verification@0.1.12 with its ordinary contract pins; implementation does not accept the receipt)', graph: 'Paperclip-PolyForge-Graph (unreleased)', tested: false,
    requires: ['downstream-grooming-enforcement', 'verification start that accepts a host-verified maintenance_admission_receipt', 'verify-maintenance cites that verification run'] },
  // Separate from maintenance-admission so a host that supports the contracted path does not
  // silently gain the standalone one. createAdlcHostApi does not implement it yet.
  'standalone-maintenance-admission': { portableEvidence: [portableVerificationTest, 'test/grooming-closure.test.mjs'], pack: 'adlc@1.1.0', graphs: ['maintenance-change@0.1.0', 'verification@0.1.12'],
    portable: '@polyforge/stacks@1.2.1 (attestor-signed contract inventory and change observation; verification@0.1.12 without contract pins)', graph: 'disabled until the host implements it', tested: false,
    requires: ['maintenance-admission', 'a trusted contract-inventory observation of the baseline and the candidate head, refreshed at verification start, G5 and the merge request',
      'a trusted maintenance-change-observation of the actual diff and contract impact', 'verification@0.1.12 start that accepts standalone_maintenance_admission with empty contract_pins'] },
  'grooming-merge-delegation': { portableEvidence: [], pack: 'adlc@1.1.0', graphs: ['verification'], portable: 'unsupported', graph: 'requires migration 041, branch sync and delegation opt-in', tested: false,
    requires: ['downstream-grooming-enforcement', 'assessGroomingMerge on the delegated path', 'services.resolveGroomingPeReviewReceipt', 'services.observeProtectedInputs', 'services.groomingObservations'] },
  'architecture-grooming-offer': { portableEvidence: [portableTest], pack: 'adlc@1.1.0', graphs: ['architecture-improvement@0.1.0'], portable: '@polyforge/stacks@1.2.1', graph: 'Paperclip-PolyForge-Graph (unreleased)', tested: false,
    requires: ['run completion event', 'services.groomingLedger for idempotent offers', 'operator prompt surface'] },
});

/** Check declared host capabilities at admission and resume. Missing support blocks with the interface it needs. */
export function requireGroomingCapability(declared = {}, capability) {
  const row = groomingCapabilityMatrix[capability];
  requireThat(row, 'Unknown grooming capability ' + capability);
  const host = declared[capability];
  if (!host?.enabled) throw new GroomingBlocked('grooming_capability_missing', capability + ' is not enabled on this host. Required: ' + row.requires.join('; '), { capability, requires: row.requires });
  return host;
}

export function validateGroomingHandoff(h) {
  requireThat(isObject(h) && h.kind === 'grooming-handoff' && h.version === 1 && present(h.id) && present(h.revision), 'grooming_handoff must be a versioned grooming-handoff');
  const o = h.origin, d = h.delivery, r = h.risk, a = h.authority;
  requireThat(isObject(o) && present(o.projectId) && present(o.repository) && present(o.sourceRunId) && ['audit-only', 'audit-and-remediate'].includes(o.auditIntent) &&
    ['manual', 'assisted', 'autonomous'].includes(o.originalMode) && typeof o.humanPeReviewRequired === 'boolean' && Array.isArray(o.subjectIds) && o.subjectIds.length &&
    digestRef(o.reportDigest) && present(o.proposalRevision), 'Handoff origin is incomplete');
  requireThat(o.auditIntent === 'audit-and-remediate', 'Audit-only results cannot be handed off for delivery');
  if (o.originalMode === 'manual') requireThat(o.humanPeReviewRequired === true, 'A manual grooming origin requires a human PE review on every head');
  requireThat(isObject(d) && present(d.scope) && Array.isArray(d.contractRefs) && present(d.batchId) && Array.isArray(d.deliveryGroupMembers) && d.deliveryGroupMembers.length > 0 &&
    present(d.recoveryEvidence) && Object.hasOwn(downstreamStarters, d.destination), 'Handoff delivery binding is incomplete');
  for (const m of d.deliveryGroupMembers) requireThat(present(m.memberId) && present(m.repository) && Number.isSafeInteger(m.stage), 'Each group member records repository and stage order');
  requireThat(unique(d.deliveryGroupMembers.map(m => m.memberId)), 'Duplicate delivery group member');
  if (d.deliveryGroupMembers.length > 1) {
    requireThat(present(d.deliveryGroupId) && present(d.groupPlanRef), 'A delivery group names its shared versioned plan');
    requireThat(unique(d.deliveryGroupMembers.map(m => m.stage)), 'Each ordered delivery member needs a distinct stage');
  }
  requireThat(isObject(r) && riskLevels.includes(r.policyFloor) && riskLevels.includes(r.leRating) && riskLevels.includes(r.peRating) && riskLevels.includes(r.effective) &&
    digestRef(r.protectedInputDigest) && present(r.protectedInventoryRef), 'Handoff risk and protected inputs are incomplete');
  requireThat(r.effective === highestRisk(r.policyFloor, r.leRating, r.peRating, ...(r.memberRisks ?? [])), 'Effective risk must be the highest component');
  requireThat(isObject(a) && Array.isArray(a.decisions) && a.decisions.length && present(a.latestRevalidation), 'Handoff authority needs original decisions and the latest revalidation');
  for (const x of a.decisions) requireThat(present(x.id) && digestRef(x.subjectDigest) && present(x.expiresAt), 'Each decision binds subject digest and expiry');
  return h;
}

export const groomingHandoffDigest = handoff => groomingDigest(validateGroomingHandoff(handoff));

/**
 * Resolve a fresh grooming_pe_review_receipt for the exact repository, PR, head and subject.
 * Manual grooming requires a human PE; an assisted downstream review cannot satisfy it.
 */
export function checkPeReviewReceipt(receipt, { handoff, repository, pullNumber, headSha, authors = [], now, settings }) {
  requireThat(isObject(receipt) && receipt.kind === 'grooming_pe_review_receipt', 'Missing grooming_pe_review_receipt for the current head');
  requireThat(!receipt.revoked, 'PE review receipt was revoked');
  requireThat(receipt.handoffId === handoff.id && receipt.handoffRevision === handoff.revision, 'PE review receipt is for another grooming handoff');
  requireThat(present(receipt.reviewedAt), 'PE review receipt records when the head was reviewed');
  notFuture(receipt.reviewedAt, now, 'PE review time');
  requireThat(receipt.repository === repository && receipt.pullNumber === pullNumber && receipt.headSha === headSha, 'PE review receipt is for another PR or head');
  requireThat(receipt.groomingRunId === handoff.origin.sourceRunId && receipt.subjectDigest === handoff.authority.decisions[0].subjectDigest &&
    receipt.groupRevision === (handoff.delivery.groupRevision ?? handoff.revision), 'PE review receipt does not bind the approved subject and group revision');
  requireThat(receipt.outcome === 'approve' && (receipt.reviewer?.roles ?? []).includes('principal-engineer') && present(receipt.executionId) && present(receipt.evidenceRef), 'PE review receipt lacks approval, PE authority, execution or evidence');
  if (handoff.origin.humanPeReviewRequired) requireThat(receipt.reviewer.kind === 'human', 'Manual grooming requires a fresh human PE review of this head');
  checkIndependent({ id: receipt.reviewer.id, session: receipt.executionId }, authors, 'PE review');
  const expiresAt = expiryOf({ issuedAt: receipt.reviewedAt, maxAgeDays: resolveGroomingSettings(settings).remediationApprovalMaxAgeDays, issuerExpiresAt: receipt.expiresAt });
  requireThat(!expired(expiresAt, now), 'PE review receipt expired');
  return { ...receipt, expiresAt };
}

/**
 * Decide the merge path for grooming work. Returns { path: 'delegated' | 'exact' | 'blocked', reasons }.
 * Missing mandatory evidence or an unresolved protection blocks both paths.
 */
export function groomingMergePath(input) {
  const { handoff, peReceipt, grant, syncs, verification, liveChecks, host = {}, now, settings, authors = [], priorMergeUnknown } = input;
  const reasons = [];
  const s = resolveGroomingSettings(settings);
  validateGroomingHandoff(handoff);
  time(now, 'now');
  if (priorMergeUnknown) return { path: 'blocked', reasons: ['A prior merge result is unknown. Reconcile before any write.'] };
  if (!present(input.repository) || !Number.isSafeInteger(input.pullNumber) || !sha(input.headSha)) return { path: 'blocked', reasons: ['Name the exact repository, PR and head SHA'] };
  if (!isObject(liveChecks) || liveChecks.ran !== true) return { path: 'blocked', reasons: ['Grooming checks could not run before the merge write'] };
  if (liveChecks.revalidation !== 'retain') return { path: 'blocked', reasons: ['Approval revalidation did not retain the decision: ' + liveChecks.revalidation] };
  try { notFuture(liveChecks.externalEvidenceAt, now, 'externalEvidenceAt'); }
  catch { return { path: 'blocked', reasons: ['External evidence time is missing or lies in the future'] }; }
  if (expired(new Date(time(liveChecks.externalEvidenceAt, 'externalEvidenceAt') + s.externalEvidenceMaxAgeHours * 3_600_000).toISOString(), now) || liveChecks.freshBeforeWrite !== true)
    return { path: 'blocked', reasons: ['External evidence must be refreshed immediately before the merge'] };
  if (liveChecks.newCaller || liveChecks.protectionActive || liveChecks.flagChanged) return { path: 'blocked', reasons: ['A new use or renewed protection blocks the removal'] };
  try { checkPeReviewReceipt(peReceipt, { handoff, repository: input.repository, pullNumber: input.pullNumber, headSha: input.headSha, authors, now, settings }); }
  catch (error) { return { path: 'blocked', reasons: [error.message] }; }
  const batchRisk = handoff.risk.effective;
  const vRisk = verification?.status === 'rated' && riskLevels.includes(verification.level) ? verification.level : undefined;
  if (!vRisk) return { path: 'blocked', reasons: ['Verified risk evidence is missing'] };
  if (verification.headSha !== input.headSha) return { path: 'blocked', reasons: ['Verification risk belongs to another head'] };
  const effective = highestRisk(batchRisk, vRisk);
  if (effective === 'high') reasons.push('High risk always needs human confirmation of this head');
  if (riskLevels.indexOf(effective) > riskLevels.indexOf(batchRisk)) return { path: 'blocked', reasons: ['Risk rose to ' + effective + '. Return to remediation approval and repeat routing.'] };
  if (handoff.delivery.deliveryGroupMembers.length > 1) {
    try { checkGroupMerge(handoff, input, input.group); }
    catch (error) { return { path: 'blocked', reasons: [error.message] }; }
    return { path: 'exact', reasons: [...reasons, 'Every member of a multi-PR delivery group needs exact approval'] };
  }
  if (!grant) return { path: 'exact', reasons: [...reasons, 'No sync grant'] };
  if (!host.delegation || !host.migration041 || !host.branchSync || !host.delegationOptIn || !host.groomingChecksOnDelegatedPath)
    return { path: 'exact', reasons: [...reasons, 'Host delegation prerequisites are missing'] };
  if (effective !== 'low' || batchRisk !== 'low') return { path: 'exact', reasons: [...reasons, 'Delegation needs low batch and Verification risk'] };
  if (verification.neverAutoMerge) return { path: 'exact', reasons: ['neverAutoMerge restriction'] };
  let issued, grantExpiry;
  try {
    issued = time(grant.issuedAt, 'grant issuedAt');
    grantExpiry = time(grant.expiresAt, 'grant expiresAt');
    notFuture(grant.issuedAt, now, 'grant issuedAt', 0);
  } catch { return { path: 'exact', reasons: ['Grant issue or expiry time is missing, invalid or in the future'] }; }
  const limit = issued + s.syncGrantMaxAgeHours * 3_600_000;
  if (grant.revoked || grant.consumed || grantExpiry <= issued || grantExpiry > limit || time(now, 'now') >= grantExpiry)
    return { path: 'exact', reasons: ['Grant is revoked, consumed, expired or exceeds syncGrantMaxAgeHours'] };
  if (grant.repository !== input.repository || grant.pullNumber !== input.pullNumber || grant.handoffId !== handoff.id || grant.handoffRevision !== handoff.revision || !sha(grant.approvedHeadSha))
    return { path: 'exact', reasons: ['Grant does not bind this repository, PR, grooming handoff and approved head'] };
  if (grant.issuer?.kind !== 'human' || !(grant.issuer.roles ?? []).includes('human-owner') || grant.gate !== 'g5')
    return { path: 'exact', reasons: ['Only the authenticated human owner acting as G5 approver can issue the grant'] };
  try { checkIndependent({ id: grant.issuer.id, session: grant.issuer.executionId }, authors, 'Grant issuer'); }
  catch { return { path: 'exact', reasons: ['The author cannot issue a merge grant for their own work'] }; }
  // A grant covers only observed syncs that lead from the approved head to the current head.
  if (!Array.isArray(syncs) || syncs.length === 0) return { path: 'exact', reasons: ['No observed sync connects the approved head to this head'] };
  let head = grant.approvedHeadSha;
  for (const sync of syncs) {
    if (!isObject(sync) || sync.headBefore !== head || !sha(sync.headAfter)) return { path: 'exact', reasons: ['Observed syncs do not form one chain from the approved head'] };
    const verdict = syncEligible(sync);
    if (!verdict.eligible) return { path: 'exact', reasons: verdict.reasons };
    head = sync.headAfter;
  }
  if (head !== input.headSha) return { path: 'exact', reasons: ['The last observed sync does not produce the head under review'] };
  return { path: 'delegated', reasons: ['Single low-risk delivery with proven documentation-only syncs'] };
}

/** One intervening sync qualifies only as a clean two-parent merge of documentation outside every protected input. */
export function syncEligible(sync) {
  const reasons = [];
  if (!isObject(sync)) return { eligible: false, reasons: ['Sync record is missing'] };
  if (sync.cleanTwoParentMerge !== true || sync.base !== 'main') reasons.push('Not a proven clean two-parent merge of main');
  if (sync.repair || sync.exception || sync.release || sync.contractOrPolicyChange || sync.scopeChange || sync.riskIncrease) reasons.push('Sync carries a repair, exception, contract, policy, scope, risk or release change');
  if (sync.discoveryComplete !== true) reasons.push('Protected input discovery is incomplete');
  // Both inventories must be observed; a missing inventory is incomplete discovery, not an empty one.
  if (!Array.isArray(sync.protectedBefore) || !Array.isArray(sync.protectedAfter)) reasons.push('Protected inventories at both ends of the sync are missing');
  // An empty change list proves nothing about what the sync carried.
  if (!Array.isArray(sync.changes) || sync.changes.length === 0) reasons.push('The sync records no observed changes');
  const protectedPaths = new Set([...(sync.protectedBefore ?? []), ...(sync.protectedAfter ?? [])].map(f => f?.path ?? f));
  for (const change of Array.isArray(sync.changes) ? sync.changes : []) {
    if (!isObject(change) || !['added', 'modified', 'deleted', 'renamed'].includes(change.status)) { reasons.push('Each change records added, modified, deleted or renamed'); continue; }
    const paths = change.status === 'renamed' ? [change.from, change.to] : [change.path];
    if (paths.some(path => typeof path !== 'string' || !canonicalRepoPath(path))) { reasons.push('Change path ' + JSON.stringify(paths) + ' is not a canonical repository path'); continue; }
    for (const path of paths) {
      if (!documentationOnlyPath(path)) reasons.push(path + ' is outside README.md, CHANGELOG.md and docs Markdown');
      if (protectedPaths.has(path)) reasons.push(path + ' is a protected build, runtime, policy or evidence input');
    }
    if (change.overlapsPr !== false) reasons.push(paths.join(' -> ') + ' is not proven disjoint from the PR');
  }
  return { eligible: reasons.length === 0, reasons };
}

// Bind host-observed receipts to the approved order. A list of successful
// members with a hole in it is never evidence that the next stage is safe.
export function checkGroupMerge(handoff, pr, group) {
  const d = handoff.delivery;
  if (d.deliveryGroupMembers.length === 1) return;
  const revision = d.groupRevision ?? handoff.revision;
  requireThat(group?.groupId === d.deliveryGroupId && group.groupRevision === revision &&
    group.groupPlanRef === d.groupPlanRef && group.groupRisk === handoff.risk.effective,
  'The host must revalidate the approved group revision, plan and risk');
  requireThat(Array.isArray(group.receipts) && Array.isArray(group.failures) && group.priorMergeUnknown === false &&
    Array.isArray(group.stages) && group.stages.length === d.deliveryGroupMembers.length,
  'Incomplete group history or uncertain merge result');
  const stages = [...group.stages].sort((a, b) => a.stage - b.stage);
  for (const member of d.deliveryGroupMembers) {
    const stage = stages.find(s => s.memberId === member.memberId);
    requireThat(stage && stage.stage === member.stage && stage.repository === member.repository &&
      (member.pullNumber === undefined || stage.pullNumber === member.pullNumber),
    'Group membership, order or PR assignment differs from approval');
  }
  for (const [index, receipt] of group.receipts.entries()) {
    const stage = stages[index];
    requireThat(stage && receipt.memberId === stage.memberId && receipt.repository === stage.repository &&
      Number.isSafeInteger(receipt.pullNumber) && receipt.pullNumber === stage.pullNumber &&
      receipt.groupRevision === revision && receipt.status === 'merged' && sha(receipt.mergeSha) &&
      receipt.intermediateVerified === true && present(receipt.verificationRef),
    'A preceding merge or its intermediate verification is missing or out of order');
  }
  const next = nextGroupStep({ ...group, stages }, group.receipts, group);
  requireThat(next.action === 'merge-with-exact-approval', 'Ordered delivery requires ' + next.action);
  const stage = stages[group.receipts.length];
  requireThat(stage?.memberId === next.memberId && stage.repository === pr.repository &&
    stage.pullNumber === pr.pullNumber && stage.headSha === pr.headSha,
  'This head is not the next authorized delivery stage');
}

/** Ordered delivery: revalidate the whole group before each merge and stop on failure. */
export function nextGroupStep(plan, receipts = [], { groupRevalidated, priorMergeUnknown, failures = [] } = {}) {
  requireThat(isObject(plan) && present(plan.groupId) && Array.isArray(plan.stages) && plan.stages.length, 'Delivery plan needs a group and stages');
  requireThat(plan.stages.every(s => present(s?.memberId) && Number.isSafeInteger(s.stage)) &&
    unique(plan.stages.map(s => s.stage)) && unique(plan.stages.map(s => s.memberId)), 'Delivery stages need distinct members and stage numbers');
  const stages = [...plan.stages].sort((a, b) => a.stage - b.stage);
  if (failures.length) return { action: 'recover', reason: 'Stop remaining work, reconcile uncertain writes and run the approved recovery plan in dependency-safe order',
    recoveryOrder: stages.reverse().map(s => s.memberId) };
  if (priorMergeUnknown === true || !Array.isArray(receipts) || receipts.length > stages.length || receipts.some((r, index) =>
    r?.memberId !== stages[index].memberId || r?.status !== 'merged' || (index < receipts.length - 1 && r.intermediateVerified !== true)))
    return { action: 'hold-reconcile', reason: 'Reconcile uncertain or out-of-order delivery receipts before merging' };
  const last = receipts.at(-1);
  if (last && last.intermediateVerified !== true) return { action: 'verify-intermediate', memberId: last.memberId };
  const next = stages[receipts.length];
  if (!next) return { action: 'verify-end-to-end' };
  if (groupRevalidated !== true) return { action: 'revalidate-group', memberId: next.memberId };
  for (const key of ['compatibilityCheck', 'rollbackRehearsal']) requireThat(present(next[key]), 'Stage ' + next.memberId + ' needs ' + key);
  return { action: 'merge-with-exact-approval', memberId: next.memberId, risk: plan.groupRisk };
}

export function validateMaintenanceContract(contract, handoff) {
  requireThat(isObject(contract) && contract.kind === 'maintenance-contract' && contract.version === 1 && present(contract.id) && present(contract.revision), 'maintenance_contract must be versioned');
  validateGroomingHandoff(handoff);
  requireThat(contract.handoffDigest === groomingDigest(handoff), 'Maintenance contract must bind the authenticated grooming handoff');
  requireThat(['proven-private-deletion', 'internal-rename', 'compatible-api-replacement', 'project-lint-rule'].includes(contract.changeKind), 'Maintenance covers behavior-preserving work only. Route defects, architecture and product changes through their routes.');
  requireThat(sha(contract.baselineSha), 'Maintenance contract needs the baseline');
  for (const key of ['allowedPaths', 'excludedPaths', 'preservedBehavior', 'consumers', 'compatibilityObligations', 'acceptanceIds', 'regressionChecks'])
    requireThat(Array.isArray(contract[key]), 'maintenance_contract.' + key + ' must be an array');
  requireThat(contract.allowedPaths.length && contract.preservedBehavior.length && contract.acceptanceIds.length, 'Declare allowed paths, preserved behavior and acceptance IDs');
  requireThat(riskLevels.includes(contract.risk) && contract.risk === handoff.risk.effective, 'Maintenance risk must equal the handed-off effective risk');
  requireThat(present(contract.rollbackProof), 'Maintenance contract needs rollback proof');
  requireThat(stableJson([...contract.subjectIds].sort()) === stableJson([...handoff.origin.subjectIds].sort()), 'Maintenance contract must cover exactly the approved findings or rule');
  return contract;
}

export function checkMaintenanceCandidate(candidate, contract) {
  requireThat(isObject(candidate) && sha(candidate.headSha) && Array.isArray(candidate.changedPaths) && present(candidate.admissionReceipt), 'maintenance_candidate records admission receipt, exact head and actual diff');
  // Every path must be canonical, so a `..` segment or a backslash cannot reach outside a prefix.
  const bad = [...candidate.changedPaths, ...contract.allowedPaths, ...contract.excludedPaths].filter(p => !canonicalRepoPath(p));
  requireThat(!bad.length, 'Paths must be canonical repository paths: ' + bad.map(p => JSON.stringify(p)).join(', '));
  requireThat(candidate.changedPaths.length > 0, 'maintenance_candidate records the actual diff');
  const allowed = path => contract.allowedPaths.some(p => path === p || path.startsWith(p.replace(/\/?$/, '/'))) && !contract.excludedPaths.some(p => path === p || path.startsWith(p.replace(/\/?$/, '/')));
  const outside = candidate.changedPaths.filter(p => !allowed(p));
  requireThat(!outside.length, 'Scope expansion: ' + outside.join(', ') + '. Stop and return to grooming review.');
  requireThat(Array.isArray(candidate.checks) && contract.regressionChecks.every(id => candidate.checks.some(c => c.id === id && c.result === 'pass')), 'Record passing regression checks for the candidate');
  return candidate;
}

export { MAINTENANCE_WORKFLOW };

// ---- Downstream enforcement ---------------------------------------------------------------
// Both hosts verify a carried grooming_handoff against their own trusted records: the source
// codebase-grooming run and the project ledger. The caller's copy is only an index into them.

/** Graphs that may receive grooming work, and whether they bind a pull request head. */
export const groomingDestinations = Object.freeze(Object.keys(downstreamStarters));

/**
 * Verify a carried handoff against the source run's handoff record and the ledger.
 *   source: { graphId, runId, units }  units from the source run's grooming_handoffs
 *   ledger: the project ledger document
 * Returns { unit, binding } or throws GroomingBlocked with a stable code.
 */
export function verifyHandoffSource({ handoff, source, ledger, destination, now }) {
  validateGroomingHandoff(handoff);
  const blocked = (code, message) => { throw new GroomingBlocked(code, message); };
  if (destination !== undefined && handoff.delivery.destination !== destination)
    blocked('grooming_handoff_destination', 'This grooming handoff is for ' + handoff.delivery.destination + ', not ' + destination);
  if (!isObject(source) || source.graphId !== GROOMING_WORKFLOW || source.runId !== handoff.origin.sourceRunId)
    blocked('grooming_handoff_unverified', 'The source codebase-grooming run ' + handoff.origin.sourceRunId + ' is not available on this host');
  const unit = (source.units ?? []).find(u => u.batchId === handoff.delivery.batchId);
  if (!unit || !['handed-off', 'pending'].includes(unit.status) || unit.destination !== handoff.delivery.destination ||
      !isObject(unit.handoff) || groomingDigest(unit.handoff) !== groomingDigest(handoff))
    blocked('grooming_handoff_unverified', 'The source run did not record this exact handoff for batch ' + handoff.delivery.batchId);
  const state = foldLedger(ledger);
  if (ledger.projectId !== handoff.origin.projectId || ledger.repository !== handoff.origin.repository)
    blocked('grooming_handoff_unverified', 'The ledger belongs to another project or repository');
  const link = state.runs.find(r => r.runId === handoff.origin.sourceRunId);
  if (!link || link.humanPeReviewRequired !== handoff.origin.humanPeReviewRequired || link.auditIntent !== handoff.origin.auditIntent)
    blocked('grooming_handoff_unverified', 'The ledger has no matching start record for the source run');
  const recorded = state.handoffs[unit.sourceEventId];
  if (!recorded || recorded.batchId !== handoff.delivery.batchId || recorded.destination !== handoff.delivery.destination)
    blocked('grooming_handoff_unverified', 'The ledger has no handoff record for ' + unit.sourceEventId);
  checkHandoffAuthority(handoff, ledger, now);
  return { unit, workRef: unit.sourceEventId, state };
}

/**
 * The handoff's decisions must be the latest recorded decisions for its batch, unexpired and
 * unrevoked, and its revalidation must have retained the batch. A later decision for the same
 * batch, from this or a linked run, supersedes the handoff.
 */
export function checkHandoffAuthority(handoff, ledger, now) {
  time(now, 'now');
  const batchId = handoff.delivery.batchId;
  const ids = new Set(handoff.authority.decisions.map(d => d.id));
  const decisionEvents = ledger.events.filter(e => e.type === 'decision-recorded' && e.decision?.batchId === batchId);
  for (const d of handoff.authority.decisions) {
    const index = decisionEvents.findIndex(e => e.decision.id === d.id);
    const stored = decisionEvents[index]?.decision;
    if (!stored || stored.decision !== 'approve' || stored.subjectDigest !== d.subjectDigest || stored.expiresAt !== d.expiresAt)
      throw new GroomingBlocked('grooming_handoff_unverified', 'Decision ' + d.id + ' is not a recorded approval of this subject');
    if (stored.revoked) throw new GroomingBlocked('grooming_approval_stale', 'Decision ' + d.id + ' was revoked');
    if (expired(d.expiresAt, now)) throw new GroomingBlocked('grooming_approval_stale', 'Decision ' + d.id + ' expired at ' + d.expiresAt + '. Renew it through a linked grooming run.');
    const later = decisionEvents.slice(index + 1).find(e => !ids.has(e.decision.id));
    if (later) throw new GroomingBlocked('grooming_approval_stale', 'Decision ' + d.id + ' was superseded by ' + later.decision.id + '. Use the current handoff.');
  }
  const revalidation = ledger.events.find(e => e.type === 'revalidation' && e.record?.batchId === batchId && e.record.decisionId === handoff.authority.latestRevalidation);
  if (!revalidation || revalidation.record.outcome !== 'retain')
    throw new GroomingBlocked('grooming_handoff_unverified', 'The ledger has no retained revalidation ' + handoff.authority.latestRevalidation + ' for batch ' + batchId);
  return true;
}

/** The authenticated starter must hold a start role for the destination. */
export function checkDownstreamStarter(handoff, actor, destination = handoff.delivery.destination) {
  const roles = downstreamStarters[destination] ?? [];
  requireThat((actor?.roles ?? []).some(role => roles.includes(role) && (role !== 'human-owner' || actor.kind === 'human')),
    'Only ' + roles.join(', ') + ' may accept grooming work for ' + destination);
  return true;
}

/** Ledger events recording the receiving run and, when known, the bound pull request. */
export function downstreamReceiptEvents({ handoff, workRef, runId, graphId, actor, at, pr }) {
  const events = [{ type: 'handoff-receipt', eventId: 'handoff-receipt:' + workRef + ':' + runId, at, workRef,
    receipt: { runId, graphId, handoffId: handoff.id, handoffRevision: handoff.revision, acceptedBy: { id: actor.id, kind: actor.kind, roles: actor.roles } } }];
  if (pr) events.push(prBindingEvent({ handoff, workRef, runId, at, pr }));
  return events;
}

export function prBindingEvent({ handoff, workRef, runId, at, pr }) {
  requireThat(present(pr.repository) && Number.isSafeInteger(pr.pullNumber), 'A pull request binding names repository and pullNumber');
  const members = handoff.delivery.deliveryGroupMembers.filter(m => m.repository === pr.repository);
  const assigned = members.filter(m => m.pullNumber === pr.pullNumber);
  const matches = assigned.length ? assigned : members.filter(m => m.pullNumber === undefined);
  requireThat(matches.length === 1, 'Pull request ' + pr.repository + '#' + pr.pullNumber + ' must identify exactly one approved delivery member');
  const [member] = matches;
  return { type: 'pr-binding', eventId: 'pr-binding:' + prBindingKey(pr.repository, pr.pullNumber) + ':' + runId, at,
    record: { repository: pr.repository, pullNumber: pr.pullNumber, workRef, memberId: member.memberId, handoffId: handoff.id,
      sourceRunId: handoff.origin.sourceRunId, projectId: handoff.origin.projectId, boundByRun: runId } };
}

/**
 * A run for a pull request bound to grooming work must carry that work's handoff. Omitting the
 * input, or carrying a different handoff, cannot route grooming work through ordinary gates.
 */
export function checkPrBinding(bindings, { repository, pullNumber, handoff }) {
  const bound = (bindings ?? []).filter(b => b.repository === repository && b.pullNumber === pullNumber);
  if (!bound.length) return null;
  if (!handoff) throw new GroomingBlocked('grooming_handoff_required', repository + '#' + pullNumber + ' delivers grooming work. Start with its grooming_handoff.');
  requireThat(bound.every(b => b.handoffId === handoff.id && b.sourceRunId === handoff.origin.sourceRunId),
    repository + '#' + pullNumber + ' is bound to another grooming handoff');
  return bound[0];
}

// ---- Maintenance admission ------------------------------------------------------------------

/**
 * The receipt a verification run carries for standalone maintenance. Hosts build the expected
 * receipt from the maintenance-change run and compare it; a caller cannot widen it.
 */
export function maintenanceAdmissionReceipt({ maintenanceRun, handoff, contract, admission, candidate }) {
  requireThat(isObject(maintenanceRun) && maintenanceRun.graphId === MAINTENANCE_WORKFLOW && present(maintenanceRun.runId), 'Maintenance admission needs the maintenance-change run');
  requireThat(admission?.outcome === 'admit' && present(admission.id), 'The maintenance contract was not admitted');
  requireThat(admission.grooming?.contractDigest === groomingDigest(contract), 'Admission does not bind this contract');
  validateMaintenanceContract(contract, handoff);
  checkMaintenanceCandidate(candidate, contract);
  requireThat(present(candidate.repository) && Number.isSafeInteger(candidate.pullNumber), 'The maintenance candidate names its pull request');
  requireThat(candidate.admissionReceipt === admission.id && candidate.contractDigest === groomingDigest(contract), 'The candidate does not cite this admission');
  return { kind: 'maintenance-admission-receipt', version: 1, receiptId: maintenanceRun.runId + ':' + admission.id,
    maintenanceRunId: maintenanceRun.runId, admissionDecisionId: admission.id, contractDigest: groomingDigest(contract),
    handoffId: handoff.id, handoffDigest: groomingDigest(handoff), headSha: candidate.headSha,
    repository: candidate.repository, pullNumber: candidate.pullNumber, acceptanceIds: [...contract.acceptanceIds].sort(),
    regressionChecks: [...contract.regressionChecks].sort(), risk: contract.risk };
}

/** Compare a carried receipt with the expected one and the pull request under verification. */
export function checkMaintenanceAdmissionReceipt(carried, expected, prHead) {
  requireThat(isObject(carried) && carried.kind === 'maintenance-admission-receipt', 'maintenance_admission_receipt is missing');
  requireThat(stableJson(carried) === stableJson(expected), 'maintenance_admission_receipt does not match the admitted maintenance run');
  requireThat(prHead?.headSha === expected.headSha && prHead.repository === expected.repository && prHead.pullNumber === expected.pullNumber,
    'Verification must target the admitted maintenance candidate head');
  return expected;
}

// ---- Standalone maintenance admission ---------------------------------------------------------
// A project that has no product or technical contracts cannot pin them, so its maintenance
// work cannot use the ordinary contract inputs of verification. This versioned admission is the
// only alternative, and it is narrow: the maintenance contract must declare private,
// behavior-preserving work with no consumers. A trusted observer (a signed evidence attestor
// on Portable, a host service on Graph) must state the complete contract inventory at the
// baseline and again at the candidate head, and the actual diff. The PE admission binds that
// inventory. Missing or incomplete evidence never means "no contract applies": it blocks.

export const STANDALONE_MAINTENANCE = Object.freeze({ kind: 'standalone-maintenance-admission', version: 1, capability: 'standalone-maintenance-admission' });
/** Change kinds that cannot touch a consumer-facing surface. A compatible API replacement can. */
export const standaloneChangeKinds = Object.freeze(['proven-private-deletion', 'internal-rename', 'project-lint-rule']);

const notStandalone = message => { throw new GroomingBlocked('standalone_maintenance_not_applicable', message +
  ' Return to the applicable grooming, product or technical approval workflow.'); };
const standaloneEvidence = (code, message) => { throw new GroomingBlocked(code, message); };

/** Whether a maintenance contract selects the standalone admission. */
export const isStandaloneMaintenance = contract => isObject(contract) && contract.applicability !== undefined;

/**
 * The contract's explicit applicability declaration, the handoff it binds and the change kind.
 * Anything that could reach a consumer, an existing contract or more than one delivery member
 * returns the item to the contracted process.
 */
export function validateStandaloneMaintenanceContract(contract, handoff) {
  validateMaintenanceContract(contract, handoff);
  const a = contract.applicability;
  requireThat(isObject(a) && a.kind === 'standalone-maintenance' && a.version === 1,
    'maintenance_contract.applicability must be { kind: "standalone-maintenance", version: 1 }');
  requireThat(a.productContracts === 'none' && a.technicalContracts === 'none' && a.visibility === 'private' && a.behaviorChange === 'none' && present(a.rationale),
    'Standalone maintenance declares productContracts "none", technicalContracts "none", visibility "private", behaviorChange "none" and its rationale');
  if (!standaloneChangeKinds.includes(contract.changeKind)) notStandalone(contract.changeKind + ' can change a consumer-facing surface.');
  if (contract.consumers.length || contract.compatibilityObligations.length) notStandalone('The contract lists consumers or compatibility obligations, so the change is not private.');
  if (handoff.delivery.contractRefs.length) notStandalone('The grooming handoff cites contracts ' + handoff.delivery.contractRefs.join(', ') + '.');
  if (handoff.delivery.deliveryGroupMembers.length !== 1) notStandalone('Standalone admission covers one delivery member only.');
  if (handoff.delivery.deliveryGroupMembers[0].repository !== handoff.origin.repository)
    notStandalone('The maintenance candidate must belong to the originating repository.');
  const bad = [...contract.allowedPaths, ...contract.excludedPaths].filter(p => !canonicalRepoPath(p));
  requireThat(!bad.length, 'Paths must be canonical repository paths: ' + bad.map(p => JSON.stringify(p)).join(', '));
  return contract;
}

const freshWithin = (observedAt, now, maxAgeHours, what) => {
  requireThat(Number.isFinite(maxAgeHours) && maxAgeHours > 0, 'The host must state the evidence age limit');
  notFuture(observedAt, now, what + '.observedAt');
  if (time(now, 'now') - time(observedAt, what + '.observedAt') > maxAgeHours * 3_600_000)
    standaloneEvidence('standalone_maintenance_evidence_stale', what + ' was observed more than ' + maxAgeHours + ' hours ago. Observe it again.');
};

/**
 * A trusted observation of every product and technical contract that governs the repository at
 * one commit. `complete` must be true and `sections` must name both sections searched. Any listed
 * contract means the standalone path does not apply.
 *   { kind: 'contract-inventory', version: 1, projectId, repository, commitSha, observedAt,
 *     complete: true, sections: ['product', 'technical'], sources: [...], product: [], technical: [] }
 */
export function checkContractInventory(inventory, { projectId, repository, commitSha, now, maxAgeHours, purpose = 'contract inventory' }) {
  if (!isObject(inventory))
    standaloneEvidence('standalone_maintenance_evidence_missing', 'A trusted observer must record the complete product and technical contract inventory at ' + commitSha +
      ' for ' + purpose + '. Missing information is not proof that no contract applies.');
  requireThat(inventory.kind === 'contract-inventory' && inventory.version === 1, 'The contract inventory must be a versioned contract-inventory');
  if (inventory.projectId !== projectId || inventory.repository !== repository || inventory.commitSha !== commitSha)
    standaloneEvidence('standalone_maintenance_evidence_mismatch', 'The contract inventory observes ' + inventory.repository + ' at ' + inventory.commitSha + ', not ' + repository + ' at ' + commitSha);
  const sections = Array.isArray(inventory.sections) ? inventory.sections : [];
  if (inventory.complete !== true || !['product', 'technical'].every(s => sections.includes(s)) ||
      !Array.isArray(inventory.sources) || !inventory.sources.length || !inventory.sources.every(present) ||
      !Array.isArray(inventory.product) || !Array.isArray(inventory.technical))
    standaloneEvidence('standalone_maintenance_evidence_incomplete', 'The contract inventory must be complete, name its sources and search both the product and technical sections. ' +
      'An incomplete search cannot show that no contract applies.');
  if (inventory.product.length || inventory.technical.length)
    notStandalone('Contracts govern ' + repository + ': ' + [...inventory.product, ...inventory.technical].map(c => c?.contractId ?? JSON.stringify(c)).join(', ') + '.');
  freshWithin(inventory.observedAt, now, maxAgeHours, 'The contract inventory');
  return inventory;
}

/**
 * The trusted observation of the candidate: the actual diff from the admitted baseline, no
 * behavior change, no contract impact and the contract inventory at the candidate head.
 *   { kind: 'maintenance-change-observation', version: 1, repository, pullNumber, headSha, mergeBaseSha, targetSha,
 *     changedPaths, visibility: 'private', behaviorChange: 'none', contractImpact: { product: 'none', technical: 'none' },
 *     inventory: <contract-inventory at headSha>, evidenceRefs: [...], observedAt }
 */
export function checkStandaloneChangeEvidence(change, { candidate, contract, projectId, repository, now, maxAgeHours }) {
  if (!isObject(change))
    standaloneEvidence('standalone_maintenance_evidence_missing', 'A trusted observer must record the actual diff and contract impact of ' + (candidate?.headSha ?? 'the candidate') +
      '. The implementer\'s own record is not enough.');
  requireThat(change.kind === 'maintenance-change-observation' && change.version === 1, 'The change observation must be a versioned maintenance-change-observation');
  if (candidate.repository !== repository || change.repository !== candidate.repository ||
      change.pullNumber !== candidate.pullNumber || change.headSha !== candidate.headSha)
    standaloneEvidence('standalone_maintenance_evidence_mismatch', 'The change observation is for another pull request or head');
  if (change.mergeBaseSha !== contract.baselineSha || change.targetSha !== contract.baselineSha)
    standaloneEvidence('standalone_maintenance_evidence_mismatch', 'The current target and candidate merge base must equal the admitted baseline ' + contract.baselineSha + '. Return to admission for a new baseline.');
  const observed = Array.isArray(change.changedPaths) ? [...new Set(change.changedPaths)].sort() : null;
  requireThat(observed && observed.length && observed.every(canonicalRepoPath), 'The change observation lists the canonical changed paths');
  if (stableJson(observed) !== stableJson([...new Set(candidate.changedPaths)].sort()))
    standaloneEvidence('standalone_maintenance_evidence_mismatch', 'The recorded diff differs from the observed diff: observed ' + observed.join(', '));
  if (change.visibility !== 'private') notStandalone('The observer could not confirm the change is private.');
  if (change.behaviorChange !== 'none') notStandalone('The observer reports a behavior change.');
  if (!isObject(change.contractImpact) || change.contractImpact.product !== 'none' || change.contractImpact.technical !== 'none')
    notStandalone('The observer reports a product or technical contract impact.');
  requireThat(Array.isArray(change.evidenceRefs) && change.evidenceRefs.length && change.evidenceRefs.every(present),
    'The change observation must cite evidence of the observed diff and its effects');
  checkContractInventory(change.inventory, { projectId, repository: candidate.repository, commitSha: candidate.headSha, now, maxAgeHours, purpose: 'the candidate head' });
  freshWithin(change.observedAt, now, maxAgeHours, 'The change observation');
  return change;
}

/** The PE admission must approve the standalone path for exactly this inventory. */
export function checkStandaloneAdmissionDecision(decision, inventory) {
  const s = decision?.grooming?.standalone;
  requireThat(isObject(s) && s.kind === STANDALONE_MAINTENANCE.kind && s.version === STANDALONE_MAINTENANCE.version && s.applicabilityDigest === groomingDigest(inventory),
    'The PE admission must approve the standalone path for the observed contract inventory: grooming.standalone { kind, version: 1, applicabilityDigest }');
  return s;
}

/**
 * The standalone admission a verification run carries next to maintenance_admission_receipt.
 * Hosts rebuild it from the maintenance-change run's own records and compare it exactly.
 */
export function standaloneMaintenanceAdmission({ receipt, contract, admission, applicability, change }) {
  requireThat(isObject(receipt) && receipt.kind === 'maintenance-admission-receipt', 'Standalone admission needs the maintenance admission receipt');
  requireThat(isStandaloneMaintenance(contract), 'The maintenance contract did not select the standalone admission');
  const decision = checkStandaloneAdmissionDecision(admission, applicability);
  requireThat(isObject(change) && change.headSha === receipt.headSha, 'Standalone admission needs the observed candidate');
  return { kind: STANDALONE_MAINTENANCE.kind, version: STANDALONE_MAINTENANCE.version, receiptId: receipt.receiptId, maintenanceRunId: receipt.maintenanceRunId,
    admissionDecisionId: receipt.admissionDecisionId, contractDigest: receipt.contractDigest, changeKind: contract.changeKind, baselineSha: contract.baselineSha,
    applicabilityDigest: decision.applicabilityDigest, changeEvidenceDigest: groomingDigest(change), changedPaths: [...new Set(change.changedPaths)].sort(),
    repository: receipt.repository, pullNumber: receipt.pullNumber, headSha: receipt.headSha };
}

export function checkStandaloneMaintenanceAdmission(carried, expected) {
  requireThat(isObject(carried) && carried.kind === STANDALONE_MAINTENANCE.kind && carried.version === STANDALONE_MAINTENANCE.version,
    'standalone_maintenance_admission must be a versioned standalone-maintenance-admission');
  requireThat(stableJson(carried) === stableJson(expected), 'standalone_maintenance_admission does not match the admitted maintenance run');
  return expected;
}
