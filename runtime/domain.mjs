import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { acceptanceArtifacts, checkPlanRevision, checkTicketAcceptance, ticketAcceptanceEnabled } from '../shared/adlc/runtime/ticket-acceptance.mjs';
import { readinessIndex, readinessArtifacts, checkReadinessArtifact } from '../shared/adlc/runtime/project-readiness.mjs';
import { verifyReadinessInventory } from './initial-contract-baseline.mjs';
import { councilGraph } from '../shared/adlc/runtime/code-council.mjs';
import { prJuries, validatePortableCouncil } from './code-council.mjs';
import {
  readProductCouncil,
  checkCouncilManifest,
  egmConverged,
  validateEgmReport,
  validateCouncilOpinion,
  validateProductSpecBasis,
} from '../shared/adlc/product-review.mjs';
import {
  artifactRefs,
  validateRunContracts,
  validateOutputContract,
  validateDecisionContract,
} from '../shared/adlc/evidence-contracts.mjs';
import { checkVerificationDecision } from '../shared/adlc/lifecycle-evidence.mjs';
import { validateGrillRecord } from '../shared/adlc/backlog.mjs';
import {
  canAgentApproveMerge,
  reviewPasses,
  samePins,
  technicalValidators,
  validateTechnicalInputs,
  validateVerificationInputs,
  assertVerificationRoute,
  checkCompatibilityProof,
  checkModernizeBasis,
  checkSpikeRoute,
  checkSpikeReadinessRoute,
  checkPreparedSpike, checkSpikeExecution,
  checkSpikeReturn,
  mergeEvidenceComplete,
  assertCurrentPull,
} from '../shared/adlc/runtime/technical-workflow.mjs';
import { checkVerificationEvidence, compatibilityReview, independentReview } from '../shared/adlc/runtime/verification-evidence.mjs';
import { checkReviewHandoff, reviewHandoffs } from '../shared/adlc-creative-team/contracts/review-handoff.mjs';
import { assertAssuranceConsistency, assertAssuranceStartRefs } from '../shared/adlc-creative-team/contracts/assurance.mjs';
import { assertMinorEvaluation, validateCreativeArtifact } from '../shared/adlc-creative-team/contracts/validate.mjs';
import { acceptanceReview, assertMinorEvaluationSubject, createArtifactLineage, equalArtifactRefs } from '../shared/adlc-creative-team/runtime/artifact-lineage.mjs';
import { checkAdmissionRoute, validateAdmissionPlan } from '../shared/adlc/admission.mjs';
import {
  validateRequestBrief,
  validateEvidenceLedger,
  validateExperimentRecord,
  validateExperimentRoute,
  validateRequirementsHandoff,
  validateCompetitiveDiff,
  validateCompetitiveRoute,
  validateInvestmentCase,
  validateApprovalManifest,
  validateContractPublicationRequest,
  judgeVerificationManifest,
} from '../shared/adlc/product-method-contracts.mjs';
import { requiresVisualContractPins, validateContractPins } from '../shared/adlc-creative-team/contracts/contract-pins.mjs';
import { isGitObjectId } from '../shared/adlc-creative-team/contracts/git-object-id.mjs';
import { sameProjectPath } from './project-path.mjs';
import { observedRequirement } from './host-observation.mjs';
import { validatePortableGrooming, validatePortableDownstream } from './grooming-host.mjs';
import { isGroomingGraph } from '../shared/adlc/runtime/grooming-transitions.mjs';

const productValidators = {
  product_spec_basis: validateProductSpecBasis,
  product_council_opinion: validateCouncilOpinion,
  egm_report: validateEgmReport,
  grill_record: validateGrillRecord,
  request_brief: validateRequestBrief,
  evidence_ledger: validateEvidenceLedger,
  experiment_record: validateExperimentRecord,
  requirements_handoff: validateRequirementsHandoff,
  competitive_diff: validateCompetitiveDiff,
  investment_case: validateInvestmentCase,
  approval_manifest: validateApprovalManifest,
  contract_publication_request: validateContractPublicationRequest,
  admission_plan: validateAdmissionPlan,
  contract_pins: validateContractPins,
};
const value = (state, payload, name) =>
  payload?.artifacts?.[name]?.value ??
  state.artifacts?.[name]?.value ??
  state.inputs?.[name]?.value ??
  state.inputs?.[name];
const completedArtifact = (state, nodeId, kind) => {
  const record = state.artifacts?.[kind];
  return record?.nodeId === nodeId && state.completed?.[nodeId] ? record.value : undefined;
};
const sameRef = (a, b) =>
  !!(
    a &&
    b &&
    (a.id ?? a.artifactId) &&
    (a.id ?? a.artifactId) === (b.id ?? b.artifactId) &&
    a.version &&
    a.version === b.version
  );
const contractKind = (node) =>
  ({
    'acceptance-matrix': 'acceptance_matrix',
    'architecture-baseline': 'architecture_baseline',
    'delivery-report': 'delivery_report',
    'triage-report': 'triage_report',
    'work-plan': 'implementation_plan',
    'work-completion': 'integration_test_report',
    'technical-design': 'technical_design',
    'design-comprehension': 'design_comprehension',
    'design-audit': 'design_audit',
    'design-drift-report': 'design_drift_report',
  })[node.outputContract] ?? node.produces?.[0];
const present = (x) => typeof x === 'string' && !!x.trim();
const blocking = (findings) =>
  !Array.isArray(findings) || findings.some((f) => !['P2', 'P3', 'nit'].includes(f?.severity));
const requireThat = (condition, message) => {
  if (!condition) throw new Error(message);
};
const attested = (payload, ...claims) =>
  payload.attestationVerified === true &&
  payload.attestorRoles?.includes('evidence-attestor') &&
  claims.every((key) => payload.verifiedClaims?.[key] === true);
function approvedSubject(state, gate, outcome, name) {
  const decision = (state.decisions ?? []).findLast((d) => d.nodeId === gate);
  const subject = state.artifacts?.[name]?.value;
  requireThat(
    decision?.id &&
      decision.outcome === outcome &&
      state.completed?.[gate]?.outcome === outcome &&
      subject?.id &&
      subject?.version,
    'Current approved decision and subject required',
  );
  const saved = decision.subjects?.[name];
  const digest = createHash('sha256').update(JSON.stringify(subject)).digest('hex');
  requireThat(
    saved?.version === subject.version && saved?.digest === digest,
    'Approved subject changed after decision',
  );
  return { decision, subject };
}
function validMergeRequest(r, { standalone = false } = {}) {
  requireThat(
    present(r?.runId) &&
      present(r.decisionId) &&
      /^[^/\s]+\/[^/\s]+$/.test(r.repository ?? '') &&
      Number.isSafeInteger(r.pullNumber) &&
      r.pullNumber > 0 &&
      isGitObjectId(r.headSha) &&
      present(r.manifest?.id) &&
      present(r.manifest?.revisionId) &&
      ['low', 'medium', 'high'].includes(r.riskLevel) &&
      Array.isArray(r.neverAutoMerge),
    'Merge request requires exact run, decision, PR, manifest and risk',
  );
  if (standalone) requireThat(isDeepStrictEqual(r.contract_pins, []), 'Standalone merge request requires empty contract_pins');
  else validateContractPins(r.contract_pins);
}
function council(state) {
  const rows = state.artifactHistory ?? [];
  const read = (nodeId, kind) => {
    const record = rows.findLast((a) => a.nodeId === nodeId && a.name === kind);
    if (!record || kind !== 'product_council_opinion') return record?.value;
    const assignment = state.assignments?.[nodeId];
    const seat = assignment?.seat;
    if (!seat || assignment.actor !== record.actor || assignment.session !== record.session ||
        seat.agentId !== record.actor || state.completed?.[nodeId]?.attempt !== record.attempt)
      return null;
    return {
      ...record.value,
      reviewer: {
        agentId: seat.agentId,
        executionId: assignment.session,
        model: seat.model,
        vendor: seat.vendor,
        identity: seat.identity,
        diversity: seat.diversity,
      },
    };
  };
  const nodeStates = {};
  for (const id of [
    'draft-requirements',
    'product-council-value',
    'product-council-behavior',
    'product-council-evidence',
  ]) {
    const row = rows.findLast((a) => a.nodeId === id);
    if (row && state.completed?.[id])
      nodeStates[id] = { attempts: [{ actor: { id: row.actor, executionId: row.session } }] };
  }
  return readProductCouncil({ nodeStates }, read);
}
const isCreative = (definition, graph) =>
  ['creative-team', 'adlc-creative', 'adlc-creative-team'].includes(
    definition?.pack?.id ?? definition?.id ?? definition?.stack,
  ) || ['g3-visual-contract', 'pre-g2-interaction', 'creative-intake'].includes(graph?.id);

export function projectContractRun(graph, state, { creative = false } = {}) {
  const history = new Map();
  for (const record of state.artifactHistory ?? []) {
    if (!history.has(record.nodeId)) history.set(record.nodeId, []);
    history.get(record.nodeId).push(record);
  }
  const nodeStates = {};
  for (const n of graph.nodes ?? []) {
    const entries = Object.entries(state.artifacts ?? {}).filter(([, a]) => a.nodeId === n.id);
    const artifacts = entries.map(([kind, a]) => ({
      kind,
      id: a.ref?.id ?? a.ref?.artifactId ?? a.value?.id,
      version: a.version,
    }));
    const kind = n.outputContract
      ? contractKind(n)
      : n.produces?.find((k) => entries.some(([name]) => name === k));
    const attempts = new Map();
    for (const record of history.get(n.id) ?? []) {
      if (!attempts.has(record.attempt)) attempts.set(record.attempt, { artifacts: [] });
      const attempt = attempts.get(record.attempt);
      attempt.artifacts.push({
        kind: record.name,
        id: record.ref?.id ?? record.ref?.artifactId ?? record.value?.id,
        version: record.version,
      });
      if (creative) {
        attempt.output ??= { creativeArtifacts: {} };
        attempt.output.creativeArtifacts[record.name] = record.value;
      } else if (record.name === kind) attempt.output = record.value;
    }
    for (const review of state.reviews ?? []) {
      if (review.nodeId === n.id && attempts.has(review.attempt)) {
        attempts.get(review.attempt).supervisorReview = {
          outcome: review.outcome === 'approve' ? 'accept' : review.outcome,
        };
      }
    }
    nodeStates[n.id] = {
      status: state.completed?.[n.id] ? 'completed' : 'pending',
      outcome: state.completed?.[n.id]?.outcome,
      output: creative && entries.length
        ? { creativeArtifacts: Object.fromEntries(entries.map(([name, record]) => [name, record.value])) }
        : entries.find(([name]) => name === kind)?.[1].value,
      artifacts,
      attempts: [...attempts.values()],
    };
  }
  return { id: state.runId, packId: state.packId, graph, input: state.inputs ?? {}, nodeStates };
}

function checkCreativeAcceptance(contractRun, state, nodeId, outcome, selectedCandidate) {
  const accepted = acceptanceReview(nodeId, outcome, (producer, kind) => completedArtifact(state, producer, kind));
  if (['web_design_review', 'saas_design_review'].includes(accepted?.kind)) {
    const { report, reviewNode, kind } = accepted;
    const producers = contractRun.graph.nodes.find((node) => node.id === reviewNode)?.independentOf ?? [];
    const sessions = producers.map((id) => state.completed?.[id] && state.assignments?.[id]?.session);
    const authors = new Set(sessions);
    const reviewer = state.artifacts[kind].session;
    requireThat(present(reviewer) && report.reviewerExecutionId === reviewer &&
      sessions.length > 0 && sessions.every(present) && !authors.has(reviewer) &&
      Array.isArray(report.subjectAuthorExecutionIds) && report.subjectAuthorExecutionIds.length === authors.size &&
      new Set(report.subjectAuthorExecutionIds).size === authors.size &&
      report.subjectAuthorExecutionIds.every((id) => authors.has(id)),
    'Review must bind the recorded independent reviewer and candidate author executions');
  }
  createArtifactLineage(contractRun).decision(nodeId, outcome);
  if (nodeId === 'select-final-ui' && outcome === 'selected') {
    const finalists = completedArtifact(state, 'pin-ui-shortlist', 'pinned_ui_finalists');
    requireThat(finalists?.candidateRefs.some((ref) => equalArtifactRefs([ref], [selectedCandidate])),
      'Final UI selection must bind one current pinned finalist in selected_candidate_version');
  }
}

function checkCreativePublication(contractRun, state, nodeId, artifacts) {
  if (nodeId === 'publish-web-package') {
    requireThat(state.completed?.['web-design-disposition']?.outcome === 'ready',
      'Web package requires the recorded ready disposition');
    checkCreativeAcceptance(contractRun, state, 'web-design-disposition', 'ready');
  }
  if (nodeId === 'freeze-product-direction' || nodeId === 'freeze-ui-selection') {
    const selection = nodeId === 'freeze-ui-selection';
    const gate = selection ? 'select-final-ui' : 'promote-directions';
    const kind = selection ? 'ui_design_selection' : 'product_design_direction';
    const artifact = artifacts[kind];
    const decision = state.decisions?.findLast((record) => record.nodeId === gate);
    const outcomes = selection ? ['selected'] : ['a', 'b', 'both'];
    requireThat(decision?.authorityVerified && outcomes.includes(decision.outcome) &&
      state.completed?.[gate]?.outcome === decision.outcome &&
      sameRef(artifact?.decisionRef, { id: decision.id, version: String(decision.revision) }),
    `${kind} must reference the exact accepted decision record`);
    const selected = decision.supportingEvidence?.selected_candidate_version?.ref;
    checkCreativeAcceptance(contractRun, state, gate, decision.outcome, selected);
    if (selection)
      requireThat(equalArtifactRefs([artifact.selectedCandidateRef], [selected]),
        'Published UI finalist differs from the signed selection');
  }
}

/** Validate local facts only. Authentication and external observations belong to a trusted host. */
export function validateDomain({
  definition = {}, graph = {}, node = {}, state = {}, action, payload = {}, approvalSources = [],
}) {
  const errors = [],
    warnings = [];
  const run = (fn) => {
    try {
      return fn();
    } catch (error) {
      errors.push(error.message);
    }
  };
  const creative = isCreative(definition, graph);
  const contractRun = projectContractRun(graph, state, { creative });
  // A run that opted into host observation never accepts an attested fact at an observed
  // step unless the host itself observed it. Holds and refusals need no live fact.
  if (state.hostObservation && ['submit', 'decide'].includes(action) && node?.id &&
      (action !== 'decide' || ['approve', 'accept'].includes(payload.outcome)) &&
      observedRequirement(graph, node.id, action) && payload.hostObserved !== true)
    errors.push('This step requires facts observed by the host, not attested claims');
  if (councilGraph(graph) || graph.id === prJuries) run(() => validatePortableCouncil(state, node, action, payload));
  if (definition.id === 'adlc' && isGroomingGraph(graph.id)) run(() => validatePortableGrooming({ state, graph, node, action, payload }));
  const standalone = definition.id === 'adlc' && !isGroomingGraph(graph.id) &&
    run(() => validatePortableDownstream({ state, graph, node, action, payload }))?.standalone;
  if (state.inputs?.projectReadiness !== undefined || state.inputs?.implementationPrerequisites !== undefined) run(() => {
    const index = readinessIndex(graph, state.inputs);
    if (action === 'start' || action === 'recover') verifyReadinessInventory(state.project, state.inputs.projectReadiness);
    const plan = completedArtifact(state, 'plan-tickets', 'technical_tickets');
    if (action === 'decide' && node?.id === 'ticket-route' && payload.outcome === 'integrate')
      checkReadinessArtifact(state.inputs, index, 'implementation_pr', undefined, plan);
    for (const [producer, kind] of Object.entries(readinessArtifacts)) {
      const current = state.artifacts?.[kind];
      if (action === 'submit' && producer === node?.id)
        checkReadinessArtifact(state.inputs, index, kind, payload.artifacts?.[kind]?.value, plan);
      if (action === 'recover' && (state.completed?.[producer] || current?.nodeId === producer)) {
        if (current?.nodeId !== producer) throw new Error('Missing project readiness artifact: ' + kind);
        checkReadinessArtifact(state.inputs, index, kind, current.value, plan);
      }
    }
  });
  if (state.inputs?.ticketAcceptance !== undefined) run(() => {
    const policy = state.inputs.ticketAcceptance;
    ticketAcceptanceEnabled(graph, policy);
    const plan = completedArtifact(state, 'plan-tickets', 'technical_tickets');
    const ledger = completedArtifact(state, 'build-tickets', 'completion_ledger');
    for (const [producer, kind] of Object.entries(acceptanceArtifacts)) {
      const current = state.artifacts?.[kind];
      const submitting = action === 'submit' && node?.id === producer;
      if (!submitting && !(action === 'recover' && (state.completed?.[producer] || current?.nodeId === producer))) continue;
      const record = submitting ? payload.artifacts?.[kind]?.value : current?.nodeId === producer ? current.value : undefined;
      checkTicketAcceptance(kind, record, plan, ledger, policy);
      if (kind === 'technical_tickets') {
        const history = (id, name) => (state.artifactHistory ?? []).filter(r => r.nodeId === id && r.name === name).map(r => r.value);
        checkPlanRevision(record, history('plan-tickets', kind), history('build-tickets', 'completion_ledger'));
      }
    }
  });
  const handoff = reviewHandoffs[graph.id];
  if (handoff && ['submit', 'recover'].includes(action)) {
    const submitting = action === 'submit';
    const record = submitting ? payload.artifacts?.review_handoff_receipt : state.artifacts?.review_handoff_receipt;
    if (record || (!submitting && state.completed?.[handoff.receiver])) {
      const decision = state.decisions?.findLast(item => item.nodeId === handoff.gate);
      run(() => checkReviewHandoff(contractRun, submitting ? node.id : record?.nodeId, record?.value,
        submitting ? payload.actor : record?.actor, decision?.id));
    }
  }
  const hasIndependentReview = independentReview(contractRun);
  if (graph.id === 'implementation' && ['0.1.12', '0.1.13', '0.1.14', '0.1.15', '0.1.16', '0.1.17'].includes(graph.version) && ['submit', 'recover'].includes(action)) {
    const decision = state.decisions?.findLast(d => d.nodeId === 'spike-result');
    const receiver = 'receive-' + decision?.outcome + '-return';
    const record = action === 'submit' ? payload.artifacts?.spike_return_receipt : state.artifacts?.spike_return_receipt;
    if (record || (action === 'recover' && state.completed?.[receiver]))
      run(() => checkSpikeReturn(record?.value, { runId: state.runId, decisionId: decision?.id,
        outcome: decision?.outcome, nodeId: action === 'submit' ? node.id : record?.nodeId,
        actorId: action === 'submit' ? payload.actor : record?.actor }));
  }
  const readCompleted = (_run, nodeId, kind) => completedArtifact(state, nodeId, kind);
  const snapshot = { runs: Object.assign(Object.create(null), { [contractRun.id]: contractRun }), decisions: [] };
  for (const source of approvalSources) {
    snapshot.runs[source.run.id] = source.run;
    snapshot.decisions.push(source.decision);
  }
  if (action === 'start' || action === 'recover') {
    if (graph.id === 'incident-intake') run(() => technicalValidators.incident_brief(state.inputs?.incident_brief));
    const input = graph.evidenceInputSource === 'workflowInput' ? state.inputs?.workflowInput : state.inputs;
    if (input?.previous_architecture && graph.nodes?.some((n) => n.outputContract === 'architecture-baseline'))
      run(() => validateRunContracts(snapshot, { inputContracts: ['architecture-context'] }, {
        architecture_context: { ...input.previous_architecture, disposition: 'baseline' },
      }));
    if (action === 'recover' && approvalSources.length)
      run(() => validateRunContracts(snapshot, {
        ...graph,
        inputContracts: (graph.inputContracts ?? []).filter((contract) =>
          ['architecture-context', 'technical-design-context-optional', 'design-drift-target'].includes(contract)),
      }, state.inputs ?? {}));
  }
  if (action === 'start' && graph.id === 'design-assurance')
    run(() => assertAssuranceStartRefs(state.inputs?.reviewSubjectRefs));
  const inputContracts = graph.inputContracts ?? [];
  const businessInput = graph.evidenceInputSource === 'workflowInput' ? state.inputs?.workflowInput : state.inputs;
  const hasTriageHandoff = businessInput?.triage_handoff !== undefined;
  if (action === 'start' && (inputContracts.length || hasTriageHandoff))
    run(() => {
      const input = businessInput ?? {};
      const handoffRefs = hasTriageHandoff ? artifactRefs(input.triage_handoff) : [];
      requireThat(!hasTriageHandoff || handoffRefs.length === 1,
        'Triage handoff must reference exactly one current triage report');
      const [handoff] = handoffRefs;
      if (input.previous_triage || handoff) {
        requireThat(
          attested(payload, 'crossRunVerified'),
          'Cross-run evidence requires a signed local source-run attestation',
        );
        const sources = payload.verifiedClaims?.sourceRuns;
        requireThat(
          Array.isArray(sources) && sources.length > 0,
          'Cross-run attestation requires exact source run snapshots',
        );
        const sourceIds = new Set(Object.keys(snapshot.runs));
        let matchingReports = 0;
        for (const source of sources) {
          requireThat(
            present(source?.id) &&
              sameProjectPath(state.project, source.project) &&
              source.graph?.id === 'request-triage' &&
              ['0.2.2', '0.2.3'].includes(source.graph?.version) &&
              source.packId === 'adlc' &&
              source.status === 'completed' &&
              source.nodeStates &&
              source.input,
            'Cross-run source must be a completed, project-matched, exact-version triage run',
          );
          const projectId = state.inputs?.projectId ?? input.projectId;
          if (projectId !== undefined)
            requireThat(source.input.projectId === projectId, 'Cross-run project ID mismatch');
          requireThat(!sourceIds.has(source.id), 'Duplicate source run ID');
          sourceIds.add(source.id);
          if (handoff) {
            const assessment = source.nodeStates['assess-request'];
            const reports = assessment?.artifacts?.filter((item) => item?.kind === 'triage_report');
            const output = assessment?.output;
            const outputId = output?.id ?? output?.artifactId;
            if (assessment?.status !== 'completed' || reports?.length !== 1 || !sameRef(reports[0], handoff) ||
                (outputId !== undefined && outputId !== handoff.artifactId) ||
                (output?.version !== undefined && output.version !== handoff.version)) continue;
            matchingReports += 1;
          }
          snapshot.runs[source.id] = source;
        }
        requireThat(!handoff || matchingReports === 1,
          'Triage handoff must reference exactly one current triage report from the signed source runs');
      }
      const contracts = hasTriageHandoff && !inputContracts.includes('triage-handoff-optional')
        ? [...inputContracts, 'triage-handoff-optional'] : inputContracts;
      validateRunContracts(snapshot, { ...graph, inputContracts: contracts }, state.inputs ?? {});
    });
  if (action === 'submit' && node?.outputContract)
    run(() => {
      const kind = contractKind(node);
      const record = payload.artifacts?.[kind];
      const artifacts = Object.entries(payload.artifacts ?? {}).map(([name, item]) => ({
        kind: name,
        id: item.ref?.id ?? item.ref?.artifactId ?? item.value?.id,
        version: item.version,
      }));
      validateOutputContract(snapshot, contractRun, node, record?.value, artifacts);
    });
  if (action === 'decide' && node?.decisionContract)
    run(() => {
      const evidence = (payload.evidence ?? []).map((name) => ({
        ...(state.artifacts?.[name]?.value ?? payload.supportingEvidence?.[name] ?? {}),
        kind: name,
      }));
      validateDecisionContract(
        snapshot,
        contractRun,
        node,
        { kind: payload.kind, roles: payload.roles ?? [] },
        payload.outcome,
        evidence,
      );
    });
  if (action === 'submit') {
    const entries = Object.entries(payload.artifacts ?? {});
    for (const [kind, record] of entries) {
      if (productValidators[kind]) run(() => productValidators[kind](record.value));
    }
    if (creative) {
      for (const [kind, record] of entries)
        run(() => {
          const result = validateCreativeArtifact(kind, record.value);
          if (!result.valid) throw new Error(`${kind}: ${result.errors.join('; ')}`);
        });
      run(() => {
        const artifacts = Object.fromEntries(entries.map(([kind, record]) => [kind, record.value]));
        checkCreativePublication(contractRun, state, node.id, artifacts);
        createArtifactLineage(contractRun).submission(node.id, artifacts);
      });
    } else {
      for (const [kind, record] of entries)
        if (technicalValidators[kind]) run(() => {
          technicalValidators[kind](record.value);
          if (kind === 'incident_brief')
            requireThat(record.value.sourceRunId === state.runId && record.value.sourceGraph === graph.id,
              'Incident brief must bind the producing run and graph');
        });
    }
    if (graph.id === 'implementation' && ['0.1.13', '0.1.14', '0.1.15', '0.1.16', '0.1.17'].includes(graph.version) && node.id === 'inspect-spike')
      run(() => checkPreparedSpike(payload.artifacts?.spike_plan?.value, completedArtifact(state, 'assess-spike-readiness', 'spike_readiness'), graph.version));
    if (graph.id === 'implementation' && ['0.1.15', '0.1.16', '0.1.17'].includes(graph.version) && node.id === 'run-spike')
      run(() => checkSpikeExecution(payload.artifacts?.spike_conclusion?.value, completedArtifact(state, 'inspect-spike', 'spike_plan')));
    if (compatibilityReview(contractRun)) {
      if (node.id === 'modernize')
        run(() => checkModernizeBasis(value(state, payload, 'modernize_report'), state.inputs?.pr_head?.headSha));
      if (node.id === 'verify-head')
        run(() => checkCompatibilityProof(
          value(state, payload, 'verification_manifest'), state.artifacts?.modernize_report?.value,
        ));
    }
    if (hasIndependentReview) {
      for (const kind of ['head_security_review', 'pr_reviews']) {
        if (Object.hasOwn(payload.artifacts ?? {}, kind))
          run(() => checkVerificationEvidence(contractRun, kind, payload.artifacts[kind].value, readCompleted));
      }
    }
    if (node.id === 'publish-baseline' && graph.id === 'requirements-baseline')
      run(() => {
        const r = value(state, payload, 'contract_publication_request');
        validateContractPublicationRequest(r);
        const { decision, subject } = approvedSubject(
          state,
          'requirements-gate',
          'accept',
          'approval_manifest',
        );
        requireThat(
          r.runId === state.runId &&
            r.decisionId === decision.id &&
            r.manifest.id === subject.id &&
            r.manifest.revisionId === subject.version,
          'Product publication must bind the current G2 decision and manifest',
        );
        if (subject.supersedes === null)
          requireThat(r.contract_pins.length === 0, 'First product publication must not cite prior pins');
        else
          requireThat(
            samePins(r.contract_pins, state.inputs?.contract_pins),
            'Product publication pins must match the approved baseline',
          );
        requireThat(
          attested(payload, 'currentDocuments', 'publicationReady'),
          'Product publication requires fresh local document and publication evidence',
        );
      });
    if (node.id === 'publish-technical' && graph.id === 'technical-design')
      run(() => {
        const r = value(state, payload, 'technical_publication_request');
        const { decision, subject } = approvedSubject(state, 'g4', 'accept', 'technical_approval_manifest');
        requireThat(
          r?.section === 'technical' &&
            r.runId === state.runId &&
            r.decisionId === decision.id &&
            r.manifest?.id === subject.id &&
            r.manifest?.revisionId === subject.version &&
            Number.isSafeInteger(r.pullNumber) &&
            r.pullNumber > 0,
          'Technical publication must bind the current G4 decision and manifest',
        );
        requireThat(
          samePins(r.contract_pins, state.inputs?.contract_pins),
          'Technical publication pins must match the run',
        );
        requireThat(
          attested(payload, 'currentContracts', 'publicationReady'),
          'Technical publication requires fresh local contract and publication evidence',
        );
      });
    if (node.id === 'request-merge' && graph.id === 'verification')
      run(() => {
        const r = value(state, payload, 'implementation_merge_request');
        validMergeRequest(r, { standalone });
        const { decision, subject } = approvedSubject(state, 'g5', 'accept', 'verification_manifest');
        const pr = state.inputs?.pr_head,
          context = value(state, {}, 'merge_context');
        if (node.produces?.includes('verification_decision')) {
          const evidence = payload.artifacts?.verification_decision?.value;
          checkVerificationDecision(evidence, { decisionId: decision.id, manifest: subject, prHead: pr });
          requireThat(evidence.decidedBy === decision.actor && evidence.riskLevel === context?.riskLevel &&
            JSON.stringify(evidence.neverAutoMerge) === JSON.stringify(context?.neverAutoMerge),
            'Verification decision must preserve the G5 actor and risk');
        }
        requireThat(
          r.runId === state.runId &&
            r.decisionId === decision.id &&
            r.repository === pr?.repository &&
            r.pullNumber === pr?.pullNumber &&
            r.headSha === pr?.headSha &&
            r.manifest.id === subject.id &&
            r.manifest.revisionId === subject.version,
          'Merge request must bind current G5, PR head and verification',
        );
        requireThat(
          (standalone || samePins(r.contract_pins, state.inputs?.contract_pins)) &&
            context &&
            r.riskLevel === context.riskLevel &&
            JSON.stringify(r.neverAutoMerge) === JSON.stringify(context.neverAutoMerge),
          'Merge request must preserve G5 pins and risk',
        );
        if (hasIndependentReview)
          requireThat(
            r.authorAgentId === context.authorAgentId && r.evidenceComplete === context.evidenceComplete,
            'Merge request must preserve current author and evidence completeness',
          );
        requireThat(
          (standalone ? attested(payload, 'currentPull') : attested(payload, 'currentContracts', 'currentPull')) &&
            payload.verifiedClaims.headSha === pr.headSha,
          standalone ? 'Merge request requires a freshly attested current PR' : 'Merge request requires freshly attested current PR and contracts',
        );
      });
    if (node.id === 'collect-delivery-evidence' && graph.id === 'code-delivery' && graph.version !== '0.1.0')
      run(() => {
        const r = state.inputs?.implementation_merge_request;
        validMergeRequest(r);
        const observation = value(state, payload, 'implementation_merge_observation'),
          receipt = observation?.receipt;
        requireThat(
          receipt &&
            receipt.repository === r.repository &&
            receipt.pullNumber === r.pullNumber &&
            receipt.headSha === r.headSha &&
            receipt.decisionId === r.decisionId &&
            receipt.manifestId === r.manifest.id &&
            receipt.revisionId === r.manifest.revisionId &&
            isGitObjectId(receipt.mergeCommitSha),
          'Delivery observation must bind an exact merge receipt',
        );
        requireThat(
          samePins(r.contract_pins, state.inputs?.contract_pins),
          'Delivery pins must match the merge request',
        );
        requireThat(
          attested(payload, 'mergeReceiptVerified', 'currentContracts') &&
            isDeepStrictEqual(payload.verifiedClaims.mergeReceipt, receipt),
          'Delivery requires a freshly attested exact merge receipt',
        );
      });
    if (graph.id === 'g3-visual-contract' && node.id === 'publish-design')
      run(() => {
        const request = value(state, payload, 'design_publication_request');
        const manifest = value(state, payload, 'visual_manifest');
        const audit = value(state, payload, 'visual_audit');
        const decision = (state.decisions ?? []).findLast((d) => d.nodeId === 'g3');
        requireThat(
          request?.runId === state.runId &&
            decision?.id &&
            request.decisionId === decision.id &&
            decision.outcome === 'approve' &&
            state.completed?.g3?.outcome === 'approve',
          'Design publication must bind the current G3 decision and run',
        );
        requireThat(
          request.manifest?.id === manifest?.id &&
            request.manifest?.revisionId === manifest?.version &&
            request.audit?.id === audit?.id &&
            request.audit?.revisionId === audit?.version &&
            sameRef(audit?.manifestRef, manifest),
          'Design publication must bind the current manifest and its audit',
        );
        for (const [name, item] of [
          ['visual_manifest', manifest],
          ['visual_audit', audit],
        ]) {
          const snap = decision.subjects?.[name];
          const digest = createHash('sha256').update(JSON.stringify(item)).digest('hex');
          requireThat(
            snap?.version === item.version && snap.digest === digest,
            'Design publication requires exact evidence approved at G3',
          );
        }
        if (requiresVisualContractPins(graph))
          requireThat(
            samePins(request.contract_pins, state.inputs?.contract_pins),
            'Design publication pins must exactly match the run inputs',
          );
      });
    if (graph.id === 'g3-visual-contract' && node.id === 'design-audit')
      run(() => {
        requireThat(
          sameRef(
            value(state, payload, 'visual_audit')?.manifestRef,
            value(state, payload, 'visual_manifest'),
          ),
          'Audit must reference the current visual manifest',
        );
      });
  }
  if (action === 'start' && requiresVisualContractPins(graph))
    run(() => {
      const pins = validateContractPins(state.inputs?.contract_pins);
      requireThat(
        pins.filter((p) => p.section === 'product').length === 1,
        'G3 requires exactly one product contract pin',
      );
    });
  if (
    action === 'start' &&
    ['technical-design', 'implementation', 'verification', 'code-delivery'].includes(graph.id) &&
    (!graph.version || graph.requiredRunInputs?.includes('contract_pins'))
  )
    run(() => {
      if (standalone) {
        validateVerificationInputs(state.inputs);
        return;
      }
      validateContractPins(value(state, payload, 'contract_pins'));
      requireThat(
        value(state, payload, 'contract_pins').some((p) => p.section === 'product'),
        `${graph.id} requires a product contract pin`,
      );
      if (graph.id !== 'technical-design')
        requireThat(
          value(state, payload, 'contract_pins').some((p) => p.section === 'technical'),
          `${graph.id} requires a technical contract pin`,
        );
      if (['implementation', 'verification', 'code-delivery'].includes(graph.id)) {
        const initialBaseline = graph.id === 'implementation' && ['0.1.11', '0.1.12', '0.1.13', '0.1.14', '0.1.15', '0.1.16', '0.1.17'].includes(graph.version) &&
          state.initialContractBaseline?.source === 'initial-project-baseline';
        const localRevision = graph.id === 'implementation' && ['0.1.13', '0.1.14', '0.1.15', '0.1.16', '0.1.17'].includes(graph.version) &&
          state.localContractRevision?.source === 'local-contract-revision';
        validateTechnicalInputs(graph.id, state.inputs ?? {}, { initialBaseline, localRevision });
        if (initialBaseline && state.mode === 'assisted')
          requireThat(attested(payload, 'currentContracts', 'initialBaselineReviewed'),
            'Assisted start requires attested current contracts and a reviewed initial baseline');
        else if (localRevision && state.mode === 'assisted')
          requireThat(attested(payload, 'currentContracts', 'localRevisionReviewed'),
            'Assisted start requires attested current contracts and an owner-reviewed local revision');
        else if (!initialBaseline && !localRevision)
          requireThat(attested(payload, 'currentContracts', 'publicationVerified'),
            'Start requires locally attested current contracts and publication receipt');
      }
    });
  if (action === 'decide' && graph.id === 'design-assurance' && node.id === 'assurance-disposition')
    run(() => {
      const current = (nodeId, kind) => state.completed?.[nodeId] && state.artifacts?.[kind]?.nodeId === nodeId ? state.artifacts[kind] : null;
      const subject = current('pin-review-subject', 'review_subject');
      const visual = current('visual-review', 'visual_review_findings');
      const behavior = current('behavior-review', 'behavior_review_findings');
      const report = current('disposition', 'design_review');
      assertAssuranceConsistency({ subject: subject?.value, visual: visual?.value, behavior: behavior?.value, report: report?.value, outcome: payload.outcome, startRefs: state.inputs?.reviewSubjectRefs, reviewerId: report?.session, sourceReviewerIds: { visual: visual?.session, behavior: behavior?.session } });
    });
  if (action === 'decide' && creative)
    run(() => checkCreativeAcceptance(contractRun, state, node.id, payload.outcome,
      payload.supportingEvidence?.selected_candidate_version?.ref));
  if (action === 'decide')
    run(() => {
      requireThat(!Object.hasOwn(payload, 'artifacts'), 'Decision evidence must come from the checkpoint');
      const outcome = payload.outcome;
      if (graph.id === 'implementation' && node.id === 'spike-readiness-route')
        checkSpikeReadinessRoute(outcome, completedArtifact(state, 'assess-spike-readiness', 'spike_readiness'));
      if (graph.id === 'implementation' && node.id === 'spike-route')
        checkSpikeRoute(outcome, value(state, payload, 'spike_plan'));
      if (graph.id === 'implementation' && node.id === 'spike-result')
        requireThat(outcome === state.artifacts?.spike_conclusion?.value?.outcome,
          'Decision route must match validated technical evidence');
      if (graph.id === 'bug-fast-lane' && node.id === 'bug-triage-route')
        requireThat(outcome === completedArtifact(state, 'triage-bug', 'bug_triage')?.outcome,
          'Decision route must match the completed bug triage');
      if (node.id === 'review-route') {
        const report = completedArtifact(state, 'review-head', 'pr_reviews') ?? state.artifacts?.pr_reviews?.value;
        if (outcome === 'pass') {
          requireThat(report, 'Missing current PR review');
          if (state.inputs?.pr_head?.headSha)
            requireThat(report.headSha === state.inputs.pr_head.headSha, 'PR review head does not match current PR head');
          requireThat(reviewPasses(report), 'Blocking reviews must pass');
        } else if (outcome === 'rework-code') {
          requireThat(node.outcomes?.includes('rework-code'), 'rework-code outcome is not supported by this graph version');
        }
      }
      if (node.id === 'egm-route' && outcome === 'pass') {
        if (graph.id === 'requirements-baseline') {
          const report = completedArtifact(state, 'challenge-requirements', 'egm_report');
          requireThat(report && egmConverged(report), 'EGM report must converge before passing egm-route');
        }
        if (graph.id === 'technical-design') {
          const report = completedArtifact(state, 'comprehension-review', 'implementation_egm');
          requireThat(report?.passed === true, 'Implementation EGM must pass before passing egm-route');
        }
      }
      if (graph.id === 'minor-ui-change' && node.id === 'minor-disposition' && outcome === 'accepted') {
        const evaluation = completedArtifact(state, 'independent-evaluation', 'minor_ui_evaluation');
        assertMinorEvaluation(evaluation);
        assertMinorEvaluationSubject(
          evaluation,
          completedArtifact(state, 'make-minor-change', 'minor_ui_candidate'),
          completedArtifact(state, 'pin-current-design', 'ui_change_context'),
        );
      }
      if (
        node.id === 'triage-disposition' ||
        (graph.id === 'product-discovery' && node.id === 'discovery-gate')
      ) {
        const grill = value(state, payload, 'grill_record');
        requireThat(grill, 'Triage requires the current grill record');
        if (grill.status === 'needs-info')
          requireThat(outcome === 'needs-info', 'Unresolved product direction must route to needs-info');
      }
      if (node.id === 'admission-route')
        checkAdmissionRoute(
          value(state, payload, 'admission_plan'),
          state.mode === 'full-auto' ? 'autonomous' : state.mode,
          outcome,
        );
      if (node.id === 'g1' && outcome === 'approve')
        requireThat(
          payload.kind === 'human' && payload.authorityVerified === true,
          'G1 requires verified human approval',
        );
      if (node.id === 'experiment-gate')
        validateExperimentRoute(value(state, payload, 'experiment_record'), outcome);
      if (node.id === 'watch-route')
        validateCompetitiveRoute(value(state, payload, 'competitive_diff'), outcome);
      if (node.id === 'requirements-gate' && outcome === 'accept') {
        requireThat(
          payload.kind === 'human' && payload.authorityVerified === true,
          'G2 requires verified human approval',
        );
        const manifest = validateApprovalManifest(value(state, payload, 'approval_manifest'));
        const review = value(state, payload, 'egm_report');
        requireThat(review && manifest.egmReportRef === review.id, 'G2 requires the current EGM report');
        requireThat(
          Array.isArray(review.deliverables) &&
            manifest.deliverables.length === review.deliverables.length &&
            manifest.deliverables.every((row) =>
              review.deliverables.some(
                (r) => r.key === row.key && r.revisionId === row.revisionId && r.digest === row.digest,
              ),
            ),
          'G2 deliverables must match the exact EGM review',
        );
        if (value(state, payload, 'product_scope')?.requiresInteractionDesign)
          requireThat(
            manifest.deliverables.some((row) => row.key === 'interaction-design'),
            'G2 requires the reviewed interaction-design revision',
          );
        if (!egmConverged(review))
          requireThat(manifest.unresolvedEscalations.length > 0, 'EGM nonconvergence must be escalated');
        if (['0.1.4', '0.1.5'].includes(graph.version)) checkCouncilManifest(council(state), manifest);
        requireThat(
          attested(
            payload,
            'currentDocuments',
            'reviewIndependence',
            ...(value(state, payload, 'product_scope')?.requiresInteractionDesign
              ? ['interactionCurrent']
              : []),
          ),
          'G2 requires locally attested current documents, independent reviews and applicable interaction handoff',
        );
      }
      if (node.id === 'product-council-route' && outcome !== 'human') {
        requireThat(
          attested(payload, 'reviewIndependence'),
          'Council reviewer identity and model provenance require local attestation',
        );
        requireThat(
          council(state).verdict === outcome,
          'Council route must match all three current opinions',
        );
      }
      if (graph.id === 'g3-visual-contract' && node.id === 'g3' && outcome !== 'hold') {
        const manifest = value(state, payload, 'visual_manifest'),
          audit = value(state, payload, 'visual_audit');
        requireThat(sameRef(audit?.manifestRef, manifest), 'G3 audit must reference the current manifest');
        requireThat(
          typeof manifest?.behaviorChanged === 'boolean' && typeof audit?.behaviorChanged === 'boolean',
          'G3 requires explicit behavior comparison',
        );
        if (manifest.behaviorChanged || audit.behaviorChanged)
          requireThat(outcome === 'return-to-g2', 'Changed product behavior must return to G2');
        if (outcome === 'approve') {
          requireThat(
            !manifest.behaviorChanged && !audit.behaviorChanged,
            'Changed behavior cannot be approved at G3',
          );
          requireThat(!blocking(audit.findings), 'G3 audit has blocking or missing findings');
          const unverified = Array.isArray(audit.unverified)
            ? audit.unverified.length > 0
            : !!audit.unverified;
          if (payload.kind === 'agent')
            requireThat(
              state.mode !== 'manual' && manifest.systemScope === 'in-system' && !unverified,
              'G3 automatic approval requires an in-system clean verified audit and an authorized automation mode',
            );
          requireThat(
            payload.authorityVerified === true &&
              ((payload.kind === 'human' && payload.roles?.includes('human-owner')) ||
                (payload.kind === 'agent' && payload.roles?.includes('design-director'))),
            'G3 approval requires a human owner or design-director agent',
          );
          requireThat(
            attested(payload, 'candidateProvenance', 'reviewIndependence'),
            'G3 requires locally attested current candidate and independent audit provenance',
          );
        }
      }
      if (
        ['g4', 'g5', 'acceptance-gate', 'verification-exception'].includes(node.id) &&
        ['approve', 'accept'].includes(outcome) &&
        !(graph.id === 'verification' && graph.version === '0.1.7' && node.id === 'acceptance-gate')
      ) {
        requireThat(
          standalone ? attested(payload, 'reviewIndependence') : attested(payload, 'currentContracts', 'reviewIndependence'),
          node.id + (standalone ? ' requires attested independent reviews' : ' requires locally attested current contracts and independent reviews'),
        );
        if (node.id === 'g5' || node.id === 'acceptance-gate' || node.id === 'verification-exception') {
          const head = value(state, payload, 'pr_head')?.headSha;
          const manifest = value(state, payload, 'verification_manifest');
          requireThat(
            present(head) &&
              manifest?.checkoutSha === head &&
              payload.verifiedClaims?.headSha === head &&
              attested(payload, 'currentPull'),
            'Verification and live pull request must match the exact attested head',
          );
          judgeVerificationManifest(manifest);
          if (compatibilityReview(contractRun))
            checkCompatibilityProof(manifest, state.artifacts?.modernize_report?.value);
          const exception = node.id === 'verification-exception';
          if (exception) {
            const evidence = (payload.evidence ?? []).map((name) => ({
              ...(state.artifacts?.[name]?.value ?? payload.supportingEvidence?.[name] ?? {}),
              kind: name,
            }));
            requireThat(
              payload.kind === 'human' &&
                payload.roles?.includes('human-owner') &&
                evidence.some(
                  (e) =>
                    e.kind === 'acceptance_exception' &&
                    present(e.ref) &&
                    present(e.reason) &&
                    present(e.risk),
                ),
              'A verification exception requires human-owner evidence with reason and risk',
            );
          }
          assertVerificationRoute(manifest, 'accept', exception, true);
          const scope = value(state, payload, 'verification_scope');
          if (scope)
            requireThat(
              isDeepStrictEqual(manifest.expectedScenarios, scope.expectedScenarios) &&
                isDeepStrictEqual(manifest.dimensions, scope.dimensions),
              'Verification must match the approved scope',
            );
          if (node.id === 'g5') {
            const reviews = hasIndependentReview
              ? completedArtifact(state, 'review-head', 'pr_reviews') : value(state, payload, 'pr_reviews');
            if (hasIndependentReview) checkVerificationEvidence(contractRun, 'pr_reviews', reviews, readCompleted);
            if (payload.kind === 'agent') {
              const claims = payload.verifiedClaims;
              const risk = value(state, payload, 'merge_context')?.risk;
              requireThat(
                risk &&
                  claims.currentRisk &&
                  isDeepStrictEqual(risk, claims.currentRisk) &&
                  claims.pullSnapshot?.authorAgentId === risk.authorAgentId &&
                  canAgentApproveMerge(
                    {
                      kind: 'agent',
                      id: payload.actor,
                      roles: payload.roles,
                      executionId: claims.executionId,
                    },
                    state.mode,
                    risk,
                  ),
                'G5 requires a human owner for this PR',
              );
            }
            requireThat(
              mergeEvidenceComplete(manifest, reviews, head),
              'G5 requires passing current-head verification and reviews',
            );
            assertCurrentPull(
              {
                input: {
                  pr_head: value(state, payload, 'pr_head'),
                  contract_pins: value(state, payload, 'contract_pins'),
                },
              },
              payload.verifiedClaims.pullSnapshot,
              { standalone },
            );
          }
        }
      }
    });
  if (action === 'recover')
    warnings.push(
      'External authorization, current candidate, publication receipts and PR state require trusted revalidation before advancement.',
    );
  return { ok: errors.length === 0, errors, warnings };
}



