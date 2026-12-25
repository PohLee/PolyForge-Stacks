import { validateReviewHandoff } from '../../adlc-creative-team/contracts/review-handoff.mjs';
import { validateContractPins } from '../../adlc-creative-team/contracts/contract-pins.mjs';
import { isGitObjectId as sha } from '../../adlc-creative-team/contracts/git-object-id.mjs';
import { retrospectiveSources } from '../target-technical-graphs.mjs';
import {
  assessDeterministicRisk, judgeVerificationManifest, validateCompletionLedger, validateReturnRequest,
  validateReviewFindings, validateVerificationManifest
} from '../product-method-contracts.mjs';
import { validateIncidentBrief, validateVerificationDecision } from '../lifecycle-evidence.mjs';

const nonempty = value => typeof value === 'string' && Boolean(value.trim());
const dimensions = ['security', 'performance', 'logic', 'data-migration', 'tests', 'api-maintainability'];
const blocking = ['interrogate', 'deep-review', 'edge-cases', 'security-review'];
const riskLevels = ['low', 'medium', 'high'];
const assert = (ok, message) => { if (!ok) throw new Error(message); };

export const technicalVersions = {
  'technical-design': '0.1.3', implementation: '0.1.8', verification: '0.1.8',
  'code-delivery': '0.1.1', 'bug-fast-lane': '0.1.0'
};

export { validateContractPins };

const pinKey = ({ contractId, section, commit }) => JSON.stringify([contractId, section, commit]);
export function samePins(pins, expected, { standalone = false } = {}) {
  // A standalone maintenance run carries no pins on either side. Ordinary runs keep the non-empty validation below.
  if (standalone) return Array.isArray(pins) && Array.isArray(expected) && !pins.length && !expected.length;
  validateContractPins(pins);
  const keys = new Set(validateContractPins(expected).map(pinKey));
  return keys.size === pins.length && pins.every(pin => keys.has(pinKey(pin)));
}

const requiredPinSections = {
  'technical-design': ['product'],
  implementation: ['product', 'technical'],
  verification: ['product', 'technical'],
  'code-delivery': ['product', 'technical']
};

export function validateTechnicalInputs(graphId, input, { initialBaseline = false, localRevision = false } = {}) {
  if (!initialBaseline && (Object.hasOwn(input ?? {}, 'initial_contract_baseline') ||
      input?.contract_merge_receipt?.source === 'initial-project-baseline')) {
    throw new Error('Initial baseline bindings require verified local implementation');
  }
  if (!localRevision && (Object.hasOwn(input ?? {}, 'local_contract_revision') ||
      input?.contract_merge_receipt?.source === 'local-contract-revision')) {
    throw new Error('Contract revision bindings require verified local implementation');
  }
  const pins = validateContractPins(input?.contract_pins);
  for (const section of requiredPinSections[graphId] ?? []) {
    assert(pins.some(pin => pin.section === section), `${graphId} requires a ${section} contract pin`);
  }
  if (graphId === 'implementation') {
    const receipt = input.contract_merge_receipt;
    assert(receipt?.section === 'technical' && Object.hasOwn(receipt, 'supersedes') &&
      pins.some(pin => pin.section === receipt.section && pin.contractId === receipt.contractId &&
        pin.commit === receipt.mergeCommitSha), 'Implementation requires a matching technical contract merge receipt');
  }
  if (graphId === 'verification') validateVerificationInputs(input);
}

export function validateVerificationInputs(input) {
  const { repository, pullNumber, headSha } = input.pr_head ?? {};
  assert(/^[^/\s]+\/[^/\s]+$/.test(repository) && Number.isSafeInteger(pullNumber) &&
    pullNumber > 0 && sha(headSha), 'Verification requires an exact PR head');
  const scope = validateVerificationManifest({ ...input.verification_scope, checkoutSha: headSha, results: [] });
  assert(scope.expectedScenarios.length, 'Verification scope must enumerate approved acceptance IDs');
}

/**
 * Inputs of a verification run admitted through standalone maintenance. The project has no product
 * or technical contract, so the pins are empty and no publication input may stand in for them.
 * This only describes the shape; the host proves the admission itself before the run starts.
 */
export function validateStandaloneVerificationInputs(input) {
  assert(Array.isArray(input?.contract_pins) && input.contract_pins.length === 0, 'Standalone verification requires empty contract_pins');
  for (const key of ['contract_merge_receipt', 'initial_contract_baseline', 'local_contract_revision'])
    assert(input[key] === undefined, 'Standalone verification takes no ' + key);
  validateVerificationInputs(input);
}

export function assessImplementationRisk(modelRisk, snapshot) {
  assert(riskLevels.includes(modelRisk), 'Invalid model risk assessment');
  assert(Array.isArray(snapshot.changedFiles) && snapshot.changedFiles.every(nonempty) &&
    typeof snapshot.majorDependencyBump === 'boolean' && Array.isArray(snapshot.neverAutoMerge) &&
    snapshot.neverAutoMerge.every(nonempty), 'Trusted diff and never-auto-merge assessment required');
  const floor = snapshot.majorDependencyBump || snapshot.changedFiles.some(path =>
    /(?:^|[\/._-])(?:migrations?|auth(?:entication|orization)?|payments?|billing|ci|circleci|buildkite|jenkinsfile|azure-pipelines)(?:$|[\/._-])|^\.github\/workflows\//i.test(path));
  return { riskLevel: riskLevels[Math.max(riskLevels.indexOf(modelRisk), floor ? 1 : 0)],
    neverAutoMerge: [...new Set(snapshot.neverAutoMerge)] };
}

export function reviewPasses(report) {
  if (report?.binding && report.binding.kind !== 'official-pr') return false;
  return blocking.every(name => report.reviews[name].status === 'completed' &&
    report.reviews[name].findings.every(finding => ['nit', 'P3'].includes(finding.severity) || finding.disposition === 'fixed'));
}

function validateReviews(report) {
  assert(sha(report?.headSha), 'Review must cite PR head');
  for (const name of [...blocking, 'council']) {
    const review = validateReviewFindings(report.reviews?.[name]);
    if (name !== 'council' && review.status === 'completed') {
      assert(Array.isArray(review.dimensions) && dimensions.every(axis => review.dimensions.includes(axis)), 'Missing review dimension');
    }
    assert(review.findings.filter(finding => finding.severity === 'nit').length <= 5, 'Too many nits');
  }
  return report;
}

const outcomeRecord = outcomes => payload => {
  assert(outcomes.includes(payload?.outcome), 'Unknown technical outcome');
  return payload;
};

export const correctLadder = Object.freeze(['architecture', 'types', 'lint', 'tests', 'docs-and-agent-rules']);
export const governanceScopes = Object.freeze(['graph', 'role', 'model-routing', 'engineering-principle']);
const nonemptyList = values => Array.isArray(values) && values.length > 0 && values.every(nonempty);

export const technicalValidators = {
  review_handoff_receipt: validateReviewHandoff,
  spike_return_receipt: receipt => {
    assert(receipt && [receipt.id, receipt.version, receipt.sourceRunId, receipt.sourceDecisionId,
      receipt.ownerId, receipt.trackingRef, receipt.nextAction, receipt.resumeWhen].every(nonempty) &&
      ['pe', 'product'].includes(receipt.outcome) && nonemptyList(receipt.evidenceRefs),
    'Spike return needs an identified receiver, source decision, tracking reference, next action, resume condition and evidence');
    assert(Array.isArray(receipt.dependencies) && receipt.dependencies.length > 0 &&
      receipt.dependencies.every(d => d && [d.ref, d.owner, d.needed].every(nonempty)),
    'Record each unresolved prerequisite or product decision with its tracking reference, owner and required evidence');
    return receipt;
  },
  tech_debt_items: payload => {
    assert(Array.isArray(payload?.items) && payload.items.every(item =>
      item?.type === 'tech-debt' && nonempty(item.id) && nonempty(item.title) && nonempty(item.sourceEventId)) &&
      new Set(payload.items.map(item => item.sourceEventId)).size === payload.items.length,
    'Expected deduplicated tech-debt backlog Items');
    return payload;
  },
  architecture_authorization: payload => {
    assert(nonempty(payload?.itemId) && nonemptyList(payload.invariantIds) &&
      payload.invariantIds.every(id => /^INV-/.test(id)) && nonemptyList(payload.regressionStandards) &&
      Number.isSafeInteger(payload.priority) && payload.priority > 0 &&
      Number.isFinite(payload.capacityShare) && payload.capacityShare > 0 && payload.capacityShare <= 1,
    'Architecture authorization requires CTO priority, capacity, invariant IDs and regression standards');
    return payload;
  },
  retro_evidence: payload => {
    assert(retrospectiveSources.every(source => Array.isArray(payload?.[source])),
      'Retro requires all six historical evidence sources');
    return payload;
  },
  retro_attribution: payload => {
    assert(nonempty(payload?.modelProfileId) && nonemptyList(payload.evidenceRefs) && nonempty(payload.attribution),
      'Attribution requires a model profile, evidence references and causes');
    return payload;
  },
  retro_report: payload => {
    assert(nonempty(payload?.summary) && Array.isArray(payload.corrections) &&
      payload.corrections.every(item => nonempty(item?.id) &&
        ['ordinary', ...governanceScopes].includes(item.scope) &&
        (item.scope === 'engineering-principle' || correctLadder.includes(item.ladder)) &&
        nonempty(item.proposal)) &&
      new Set(payload.corrections.map(item => item.id)).size === payload.corrections.length,
    'Retro report requires uniquely identified, scoped corrections');
    return payload;
  },
  correction_pr: payload => {
    assert(nonempty(payload?.repository) && Number.isSafeInteger(payload.pullNumber) && payload.pullNumber > 0 &&
      sha(payload.headSha) && Array.isArray(payload.checks) && payload.checks.every(check =>
        nonempty(check?.correctionId) && nonempty(check.historicalErrorRef) && nonempty(check.failureEvidenceRef)),
    'Correction PR requires an exact head and historical failure proof for each new check');
    return payload;
  },
  prd_technical_review: outcomeRecord(['ready', 'clarify']),
  spike_conclusion: outcomeRecord(['pass', 'pe', 'product']),
  bug_triage: payload => {
    assert(payload.from === 'needs-triage', 'Bug triage must begin at needs-triage');
    return outcomeRecord(['needs-info', 'ready-for-agent', 'wontfix'])(payload);
  },
  modernize_report: outcomeRecord(['MODERNIZE', 'REWORK', 'CLOSE']),
  implementation_egm: payload => {
    assert(payload.scope === 'implementation' && typeof payload.passed === 'boolean' &&
      nonempty(payload.specVersion) && Array.isArray(payload.deliverables) && payload.deliverables.length,
    'Implementation EGM needs a spec version and reviewed deliverables');
    return payload;
  },
  return_request: validateReturnRequest,
  completion_ledger: validateCompletionLedger,
  head_security_review: payload => {
    assert(sha(payload.headSha), 'Security review requires a PR head');
    validateReviewFindings(payload.review);
    return payload;
  },
  red_test_commit: payload => {
    assert(sha(payload.redCommit) && nonemptyList(payload.testPaths) && nonempty(payload.checkName), 'A committed failing check and its paths are required');
    return payload;
  },
  pr_reviews: validateReviews,
  verification_manifest: payload => {
    validateVerificationManifest(payload);
    assert(payload.results.every(row => nonempty(row.environment)), 'Verification results require an environment');
    return payload;
  },
  technical_specs: payload => {
    assert(Array.isArray(payload.specs) && payload.specs.length > 0, 'Technical specs required');
    payload.specs.forEach((spec, index) => {
      assert(spec.id === 'SPEC-' + String(index + 1).padStart(2, '0') &&
        nonemptyList(spec.bddScenarioIds) &&
        Array.isArray(spec.invariantIds) && spec.invariantIds.every(id => /^INV-/.test(id)) &&
        typeof spec.spikeNeeded === 'boolean' &&
        ['interfaceStandards', 'dataCompatibility', 'testSeams', 'tddStrategy', 'pauseConditions', 'rollback']
          .every(key => nonempty(spec[key])), 'Incomplete technical spec');
    });
    return payload;
  },
  technical_approval_manifest: payload => {
    assert(payload.version === payload.revisionId && Array.isArray(payload.deliverables) && payload.deliverables.length &&
      payload.deliverables.every(row => nonempty(row?.key) && nonempty(row.revisionId) && /^[a-f0-9]{64}$/.test(row.digest)),
    'Approval manifest must cite exact technical revisions and byte digests');
    return payload;
  },
  spike_readiness: report => {
    assert(report && nonempty(report.id) && nonempty(report.version) && sha(report.baseCommit) &&
      ['ready', 'skip', 'blocked'].includes(report.outcome) && nonempty(report.reason) && nonemptyList(report.evidenceRefs) &&
      Array.isArray(report.prerequisites), 'Spike readiness requires a base commit, reason, outcome and evidence');
    assert(report.prerequisites.every(item => item && [item.capabilityId, item.owner, item.trackingRef, item.acceptance].every(nonempty) &&
      (item.status === 'missing' || item.status === 'verified' && nonemptyList(item.evidenceRefs))),
      'Each readiness prerequisite needs a capability ID, owner, tracking reference and acceptance evidence when verified');
    assert(new Set(report.prerequisites.map(item => item.capabilityId)).size === report.prerequisites.length,
      'Record each shared capability once');
    assert((report.outcome === 'blocked') === report.prerequisites.some(item => item.status === 'missing'),
      'Spike readiness must remain blocked while any required capability is missing');
    return report;
  },
  spike_plan: payload => {
    assert(typeof payload.required === 'boolean' && (!payload.required ||
      (nonempty(payload.hypothesis) && nonempty(payload.threshold) && Number.isSafeInteger(payload.budgetMinutes) &&
        payload.budgetMinutes > 0)), 'Required spikes need a PE hypothesis, threshold and time budget');
    return payload;
  },
  technical_tickets: payload => {
    assert(Array.isArray(payload.tickets) && payload.tickets.length, 'Vertical-slice tickets required');
    const byId = new Map(payload.tickets.map(ticket => [ticket.id, ticket]));
    assert(byId.size === payload.tickets.length, 'Duplicate ticket ID');
    const visited = new Set();
    const active = new Set();
    function visit(id) {
      if (visited.has(id)) return;
      const ticket = byId.get(id);
      assert(nonempty(id) && ticket && !active.has(id), 'Unknown or cyclic ticket dependency');
      assert(Array.isArray(ticket.blockedBy) && Array.isArray(ticket.likelyFiles) &&
        ticket.likelyFiles.every(nonempty) && nonempty(ticket.acceptanceCheck), 'Missing ticket planning evidence');
      active.add(id);
      ticket.blockedBy.forEach(visit);
      active.delete(id);
      visited.add(id);
    }
    byId.forEach((_ticket, id) => visit(id));
    return payload;
  },
  implementation_pr: payload => {
    assert(nonempty(payload.repository) && Number.isSafeInteger(payload.pullNumber) && payload.pullNumber > 0 &&
      sha(payload.headSha), 'Implementation PR must cite its exact head');
    return payload;
  },
  defect_fix_proof: payload => {
    assert(sha(payload.redCommit) && Array.isArray(payload.testPaths) && payload.testPaths.length &&
      payload.testPaths.every(nonempty) && Array.isArray(payload.changedPaths) && payload.changedPaths.every(nonempty) &&
      !payload.testPaths.some(path => payload.changedPaths.includes(path)), 'Fix must preserve the committed red tests');
    assert(nonempty(payload.bddId) || (/^DEFECT-/.test(payload.defectAcceptanceId) &&
      nonempty(payload.violatedCommitment) && nonempty(payload.redTest)), 'Missing independently verifiable defect acceptance ID');
    return payload;
  },
  technical_publication_request: payload => payload,
  merge_context: payload => payload,
  merge_pr_head: payload => payload,
  implementation_merge_request: payload => payload,
  implementation_merge_observation: payload => payload,
  verification_decision: validateVerificationDecision,
  incident_brief: validateIncidentBrief,
};

// Registration still selects an exact trusted graph. Later patches inherit
// earlier evidence requirements even before they appear in a host manifest.
export function verificationPolicy(graph) {
  if (graph?.id !== 'verification') return {};
  const match = /^0\.1\.(0|[1-9]\d*)$/.exec(graph.version);
  if (!match || !Number.isSafeInteger(+match[1]) || +match[1] < 7)
    throw new Error('Unrecognized verification Graph version');
  const patch = +match[1];
  return { automationCeiling: patch >= 9, independentReview: patch >= 10, compatibilityProof: patch >= 11 };
}

export function verificationFlowPolicy(graph) {
  if (graph?.id !== 'verification') return {};
  const match = /^0\.1\.(0|[1-9]\d*)$/.exec(graph.version);
  if (!match || !Number.isSafeInteger(+match[1]) || +match[1] < 7)
    throw new Error('Unrecognized verification Graph version');
  const patch = +match[1];
  return {
    allowEarlyEscalation: patch >= 13,
    directCodeRework: patch >= 13,
    producesVerificationDecision: patch >= 13
  };
}

export function checkModernizeBasis(report, headSha, currentBase) {
  assert(nonempty(report?.id) && nonempty(report.version), 'Modernize needs a versioned compatibility plan');
  assert(report.headSha === headSha && sha(report.baseSha) && sha(report.mergeBaseSha) && nonempty(report.baseBranch) &&
    nonempty(report.intent) && nonempty(report.rationale) && nonemptyList(report.evidenceRefs),
    'Modernize must cite original intent, target, merge base, exact head and disposition evidence');
  if (currentBase) assert(report.outcome === 'MODERNIZE' && report.baseBranch === currentBase.baseRef &&
    report.baseSha === currentBase.baseSha && report.mergeBaseSha === currentBase.baseSha,
    'PR target or merge base changed after modernize; restart assurance');
  const probe = report.riskProbe;
  assert(typeof probe?.applicable === 'boolean' && (probe.applicable
    ? [probe.assumption, probe.caller, probe.expected, probe.checkName].every(nonempty) : nonempty(probe.reason)),
    'Declare a falsifiable compatibility assumption and caller or explain non-applicability');
}

export function checkSpikeReadinessRoute(outcome, report) {
  technicalValidators.spike_readiness(report);
  assert(outcome === report.outcome, 'Decision route must match the recorded spike readiness');
}

export function checkPreparedSpike(plan, report, version) {
  technicalValidators.spike_plan(plan);
  assert(report?.outcome === 'ready' && plan.required && plan.baseCommit === report.baseCommit,
    'The spike plan must use the ready assessment and its exact base commit');
  if (!['0.1.15', '0.1.16', '0.1.17'].includes(version)) return;
  assert(plan.budgetMinutes <= 60, 'Spike budget exceeds 60 minutes. Return to PE to narrow the experiment.');
  if (['0.1.16', '0.1.17'].includes(version)) {
    assert(Array.isArray(plan.probes) && plan.probes.length === 1 && nonempty(plan.probes[0]),
      'Specify one minimal feasibility probe. Move acceptance checks to tickets.');
    return;
  }
  assert([plan.testGap, plan.decisionImpact, plan.stopWhen].every(nonempty),
    'Explain why ordinary tests cannot decide the question (testGap), decisionImpact and stopWhen');
  assert(Array.isArray(plan.probes) && plan.probes.length >= 1 && plan.probes.length <= 3 &&
    plan.probes.every(nonempty) && new Set(plan.probes.map(p => p.trim())).size === plan.probes.length,
    'Specify one to three distinct minimal probes. Move regression coverage to tickets.');
}

export function checkSpikeExecution(result, plan) {
  assert(plan?.required === true && Array.isArray(plan.probes) && plan.probes.length > 0,
    'Spike execution requires a completed plan with approved probes');
  technicalValidators.spike_conclusion(result);
  assert(Number.isFinite(result.elapsedMinutes) && result.elapsedMinutes >= 0 && nonempty(result.observation),
    'Record elapsedMinutes and the observed evidence in observation');
  assert(Number.isSafeInteger(result.probesRun) && result.probesRun >= 0 && result.probesRun <= plan.probes.length,
    'Record probesRun within the approved experiment');
  assert(result.outcome === 'pe' || (result.elapsedMinutes <= plan.budgetMinutes && result.probesRun > 0),
    'An unmeasured or over-budget spike must return to PE');
}

export function checkSpikeRoute(outcome, plan) {
  if (typeof plan?.required !== 'boolean') throw new Error('Decision route requires the current spike_plan');
  if (outcome !== (plan.required ? 'required' : 'skip'))
    throw new Error('Decision route must match validated technical evidence');
}

export function checkSpikeReturn(receipt, { runId, decisionId, outcome, nodeId, actorId }) {
  technicalValidators.spike_return_receipt(receipt);
  assert(receipt.sourceRunId === runId && receipt.sourceDecisionId === decisionId &&
    receipt.outcome === outcome && nodeId === 'receive-' + outcome + '-return' && receipt.ownerId === actorId,
  'Spike return must acknowledge the current spike-result decision, receiving node and submitting owner');
}

export function checkCompatibilityProof(manifest, modernize) {
  assert(modernize && modernize.headSha === manifest.checkoutSha, 'Modernize and QA need the same head');
  assert(nonempty(modernize.id) && nonempty(modernize.version), 'Modernize and QA need a versioned compatibility plan');
  assert(typeof modernize.riskProbe?.applicable === 'boolean', 'Modernize needs a declared compatibility probe');
  const proof = manifest.compatibilityProof;
  if (!modernize.riskProbe.applicable) {
    assert(proof === undefined, 'Compatibility proof requires a declared assumption');
    return;
  }
  assert(proof?.planRef?.id === modernize.id && proof.planRef.version === modernize.version &&
    proof.headSha === manifest.checkoutSha && ['pass', 'fail', 'unverified'].includes(proof.result) &&
    nonempty(proof.callerVersion) && nonempty(proof.procedure) && nonempty(proof.observed) &&
    (proof.result === 'unverified' ? nonempty(proof.reason) :
      nonempty(proof.environment) && nonempty(proof.receiptRef) && proof.checkName === modernize.riskProbe.checkName),
    'Compatibility proof requires a current plan, caller version, procedure, observation and execution receipt or unverified reason');
}

export function checkReviewAxes(report) {
  for (const axis of ['standards', 'spec']) {
    const record = report.assessments?.[axis];
    assert(nonempty(record?.conclusion) && nonemptyList(record.evidenceRefs),
      'Record separate standards and spec assessments with evidence');
  }
}

export function checkDesignBasis(specs) {
  for (const spec of specs) {
    const basis = spec.designBasis;
    assert(typeof basis?.crossBoundary === 'boolean' && nonempty(basis.boundary) && nonempty(basis.sourceRef),
      'Each SPEC must identify the current boundary and its source');
    if (!basis.crossBoundary) continue;
    const options = basis.alternatives;
    assert(spec.invariantIds.length && [basis.callingPath, basis.stateOwner, basis.history, basis.historyRef].every(nonempty) &&
      Array.isArray(options) && options.length >= 2 && options.every(o => nonempty(o?.shape) && nonempty(o.tradeoff)) &&
      new Set(options.map(o => o.shape)).size === options.length && options.some(o => o.shape === basis.selected),
      'Cross-boundary SPEC needs an invariant, sourced path, history search, state owner and distinct interface alternatives');
  }
}

export function checkDesignReadback(egm, specs) {
  if (!egm.passed) return;
  const affected = specs.filter(spec => spec.designBasis.crossBoundary);
  const rows = egm.readbacks ?? [];
  assert(Array.isArray(rows) && rows.length === affected.length && affected.every(spec => rows.some(row =>
    row.specId === spec.id && spec.invariantIds.includes(row.invariantId) &&
    [row.callingPath, row.stateOwner, row.check, row.sourceRef].every(nonempty))),
    'LE must independently restate the calling path, ownership and invariant check for each affected SPEC');
}

export function checkLeadHandoff(pr, actorId) {
  const h = pr.handoff;
  assert(h?.headSha === pr.headSha && h.ownerAgentId === actorId && nonempty(h.ciStatus) && nonempty(h.ciEvidence) &&
    ['watching', 'handed-off', 'blocked'].includes(h.watchStatus) &&
    (h.watchStatus === 'blocked' ? nonempty(h.blocker) : nonempty(h.watcherRef)) &&
    Array.isArray(h.outstanding) && h.outstanding.every(nonempty), 'PR handoff requires the owning LE, exact head, CI and watcher evidence');
  assert(Array.isArray(h.events) && h.events.every(e => nonempty(e?.id) && nonempty(e.disposition) && nonempty(e.evidenceRef) && e.headSha === pr.headSha) &&
    new Set(h.events.map(e => e.id)).size === h.events.length, 'Track each PR event once on its observed head');
}

export function assertVerificationRoute(manifest, outcome, exception = false, checkCompatibility = false) {
  const { status, gaps } = judgeVerificationManifest(manifest);
  // A reported failure remains blocking even when it lacks evidence.
  const proof = checkCompatibility && manifest.compatibilityProof;
  const failed = proof?.result === 'fail' || status === 'fail' || manifest.results.some(row => row.result === 'fail');
  const unverified = gaps.length > 0 || proof?.result === 'unverified';
  if (exception) {
    assert(outcome !== 'accept' || (!failed && unverified), 'Human exception requires unverified gaps and zero failures');
  } else {
    assert(outcome === 'rework' || (!failed && (outcome === 'accept' ? status === 'pass' && !unverified : unverified)),
      'Verification failures require rework and unverified gaps require a human exception');
  }
}

export function assertCurrentPull(run, snapshot, { standalone = false } = {}) {
  const { headSha } = run.input.pr_head;
  assert(snapshot?.headSha === headSha, 'PR head changed; rerun modernize, review and verification');
  assert(snapshot.upToDate === true && snapshot.checksPassed === true, 'PR must be current against main and checks must pass');
  if (standalone) {
    assert([snapshot.currentPins, snapshot.prPins, run.input.contract_pins].every(pins => Array.isArray(pins) && pins.length === 0),
      'Standalone verification requires empty current and PR contract pins');
  } else {
    assert(samePins(snapshot.currentPins, run.input.contract_pins) && samePins(snapshot.prPins, run.input.contract_pins),
      'PR contract pins must match current contracts');
  }
}

export function assessW4ImplementationRisk(modelRisk, snapshot, project = {}) {
  assert(riskLevels.includes(modelRisk), 'Invalid model risk assessment');
  const { floor, neverAutoMerge } = assessDeterministicRisk({
    ...snapshot,
    ciPaths: snapshot.ciPaths ?? project.ciPaths,
    riskRules: project.riskRules,
    neverAutoMerge: project.neverAutoMerge
  });
  return {
    riskLevel: riskLevels[Math.max(riskLevels.indexOf(modelRisk), riskLevels.indexOf(floor))],
    neverAutoMerge
  };
}

export function automationMode(mode, project = {}) {
  const normalize = value => value === 'full-auto' ? 'autonomous' : value;
  const ceiling = normalize(project.automationMode ?? 'manual');
  const requested = normalize(mode ?? (ceiling === 'autonomous' && project.allowFullAuto !== true ? 'manual' : ceiling));
  const levels = ['manual', 'assisted', 'autonomous'];
  if (!levels.includes(requested) || levels.indexOf(requested) > levels.indexOf(ceiling) ||
      (requested === 'autonomous' && project.allowFullAuto !== true)) {
    throw new Error('Requested automation mode exceeds the project ceiling or lacks full-auto opt-in');
  }
  return requested;
}

export function canAgentApproveMerge(actor, mode, context) {
  return actor.kind === 'agent' && nonempty(actor.id) && nonempty(actor.executionId) && actor.roles?.includes('cto-caio') &&
    nonempty(context.authorAgentId) && actor.id !== context.authorAgentId &&
    context.evidenceComplete === true && Array.isArray(context.neverAutoMerge) && context.neverAutoMerge.length === 0 &&
    (mode === 'autonomous' || (mode === 'assisted' && context.riskLevel === 'low'));
}

export function mergeEvidenceComplete(manifest, reviews, headSha) {
  return Boolean(manifest?.checkoutSha === headSha && reviews?.headSha === headSha &&
    judgeVerificationManifest(manifest).status === 'pass' && reviewPasses(reviews));
}
