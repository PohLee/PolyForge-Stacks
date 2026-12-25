import { checkVerificationDecision, validateIncidentBrief } from '../lifecycle-evidence.mjs';
import { validateAdmissionPlan, checkAdmissionRoute } from '../admission.mjs';
import { arenaFeedback, paperclipArenaSource, validateArenaRubric } from '../arena.mjs';
import { createHash } from 'node:crypto';
import { councilGraph as implementationCouncil, councilSeats, opinionKind, publisher, checkOpinion,
  councilReport, checkReceipt, observedReceipt, publishCouncilReview, checkLivePull } from './code-council.mjs';
import * as schedulingKernel from '../scheduling/index.mjs';
import { pack } from '../index.mjs';
import { acceptanceArtifacts, checkPlanRevision, checkTicketAcceptance, ticketAcceptanceEnabled } from './ticket-acceptance.mjs';
import { readinessArtifacts, readinessIndex, checkReadinessArtifact } from './project-readiness.mjs';
import { blocksAcceptance, checkAttemptGuardrails, checkGuardrails, checkPrincipleProposal, principleIdsFrom, requiresGuardrails } from './engineering-principles.mjs';
import { checkReviewHandoff } from '../../adlc-creative-team/contracts/review-handoff.mjs';
import { mergeProducers, currentAttemptPayload } from '../merge-producers.mjs';
import { currentNodePayload } from '../../adlc-creative-team/runtime/current-candidate.mjs';
import {
  validateRequestBrief, validateEvidenceLedger, validateExperimentRecord, validateExperimentRoute,
  validateRequirementsHandoff, validateCompetitiveDiff, validateCompetitiveRoute, validateInvestmentCase,
  validateApprovalManifest, validateContractPublicationRequest, assessDeterministicRisk, targetEntryVersion,
} from '../product-method-contracts.mjs';

import { validateGrillRecord, validateIntelTrigger, validateLegalSignal } from '../backlog.mjs';
import { egmConverged, validateEgmReport, checkCouncilManifest, checkCouncilSubject,
  readProductCouncil, validateCouncilOpinion, validateProductSpecBasis } from '../product-review.mjs';
import { productCouncilRoles } from '../target-workflow-graphs.mjs';

import {
  assertCurrentPull, assessImplementationRisk, reviewPasses, samePins,
  verificationFlowPolicy, technicalValidators, technicalVersions, validateTechnicalInputs, validateStandaloneVerificationInputs, checkModernizeBasis, checkCompatibilityProof,
  checkDesignBasis, checkDesignReadback, checkLeadHandoff, checkSpikeRoute, checkSpikeReadinessRoute, checkPreparedSpike, checkSpikeExecution, checkSpikeReturn
} from './technical-workflow.mjs';
import { checkQaApprovalSubjects, checkQaRoute, checkReviewAuthors, checkVerificationEvidence, compatibilityReview, independentReview } from './verification-evidence.mjs';

import { architectureDesignVersions, automatedVerificationVersion, retrospectiveSources } from '../target-technical-graphs.mjs';
import { assessW4ImplementationRisk, automationMode, canAgentApproveMerge, mergeEvidenceComplete } from './technical-workflow.mjs';

import { assessSmallChangeAdmission, inspectSmallChangeSubmission } from './small-change.mjs';
import {
  GROOMING_WORKFLOW, MAINTENANCE_WORKFLOW, GroomingBlocked, groomingArtifactValidators, groomingRunAdapter, checkGroomingTransition,
  groomingLedgerEvents, isGroomingGraph, groomingStartCheck, requireGroomingCapability, validateGroomingHandoff, groomingDigest,
  revalidationBatches, assessRevalidation, planArchitectureOffer, answerArchitectureOffer, foldLedger, settingsChangeAuthority,
  unrecordedLedgerEvents, verifyHandoffSource, checkDownstreamStarter, downstreamReceiptEvents, prBindingEvent, checkPrBinding,
  groomingDestinations, groomingMergePath, highestRisk, maintenanceAdmissionReceipt, checkMaintenanceAdmissionReceipt, validateGroomingRequest,
  STANDALONE_MAINTENANCE, isStandaloneMaintenance, checkContractInventory, checkStandaloneChangeEvidence,
  standaloneMaintenanceAdmission, checkStandaloneMaintenanceAdmission, present, isObject,
  approvalSubjectDigest, selectedBatchIds, resolveGroomingCapabilities, groomingCapabilityActive,
} from './grooming.mjs';

const validators=Object.freeze({
  ...Object.fromEntries([...councilSeats.map(opinionKind), 'code_council_publication'].map(kind => [kind, value => value])),
  ...technicalValidators,
  product_scope: payload => {
    if (typeof payload.requiresInteractionDesign !== 'boolean') throw new Error('Declare whether the scope requires interaction design');
    return payload;
  },
  grill_record:validateGrillRecord,
  intel_snapshot: snapshot => {
    if (!Array.isArray(snapshot.signals)) throw new Error('Intel snapshot needs a signals array');
    snapshot.signals.forEach(validateLegalSignal);
    return snapshot;
  },
  admission_plan: validateAdmissionPlan,
  ...groomingArtifactValidators,
  maintenance_contract: value => { if (!value || value.kind !== 'maintenance-contract') throw new Error('maintenance_contract must be a maintenance-contract'); return value; },
  maintenance_candidate: value => { if (!value || typeof value.headSha !== 'string') throw new Error('maintenance_candidate records the exact head'); return value; },
  egm_report:validateEgmReport,
  product_spec_basis: validateProductSpecBasis,
  product_council_opinion: validateCouncilOpinion,
  approval_manifest:validateApprovalManifest,
  contract_publication_request: payload => validateContractPublicationRequest({
    ...payload, contract_pins: Object.hasOwn(payload, 'contract_pins') ? payload.contract_pins : []
  }),
  request_brief:validateRequestBrief, evidence_ledger:validateEvidenceLedger, experiment_record:validateExperimentRecord,
  requirements_handoff:validateRequirementsHandoff, competitive_diff:validateCompetitiveDiff, investment_case:validateInvestmentCase,
});
const stableJson=value=>JSON.stringify(value,(_key,item)=>item&&typeof item==='object'&&!Array.isArray(item)
  ?Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])):item);
// Two missing identities must never count as the same project.
const sameProject=(left,right)=>typeof left?.projectId==='string'&&left.projectId.trim()!==''&&left.projectId===right?.projectId;

function latestPayload(run,nodeId,kind) {
  return run.nodeStates[nodeId]?.status === 'completed'
    ? currentNodePayload(run, nodeId, kind, 'adlcProductMethods') : null;
}

function checkAcceptanceSubmission(run, nodeId, kind, payload) {
  if (readinessArtifacts[nodeId] === kind) {
    const index = readinessIndex(run.graph, run.input);
    if (index) checkReadinessArtifact(run.input, index, kind, payload, latestPayload(run, 'plan-tickets', 'technical_tickets'));
  }
  if (run.input?.ticketAcceptance === undefined || acceptanceArtifacts[nodeId] !== kind) return;
  ticketAcceptanceEnabled(run.graph, run.input.ticketAcceptance);
  checkTicketAcceptance(kind, payload, latestPayload(run, 'plan-tickets', 'technical_tickets'),
    latestPayload(run, 'build-tickets', 'completion_ledger'), run.input.ticketAcceptance);
  if (kind === 'technical_tickets') {
    const history = (id, name) => (run.nodeStates[id]?.attempts ?? []).map(a => a.output?.adlcProductMethods?.[name]).filter(Boolean);
    checkPlanRevision(payload, history('plan-tickets', kind), history('build-tickets', 'completion_ledger'));
  }
}

export function candidatePayload(run, ref) {
  return currentAttemptPayload(run, ref, 'adlcProductMethods');
}

/** Trusted host boundary for pack-owned ADLC product-method contracts. */
export function createAdlcHostApi({engine,resolveActor,runValidationDigest,services}={}) {
  const principleIds = principleIdsFrom(pack.skills['engineering-principles']);
  if(!engine) throw new TypeError('engine is required');
  if(typeof runValidationDigest!=='function') throw new TypeError('Trusted runValidationDigest function is required');
  async function trustedActor(claimedActor,context) {
    if(typeof resolveActor!=='function') throw new Error('Trusted host actor resolver is required; caller-supplied actor fields are not accepted');
    const actor=await resolveActor({claimedActor,context});
    const validExecution=actor?.kind==='agent'
      ? typeof actor.executionId==='string'&&Boolean(actor.executionId.trim())
      : actor?.kind==='human'&&(actor.executionId===null||(typeof actor.executionId==='string'&&Boolean(actor.executionId.trim())));
    const validSystem=actor?.kind==='system'&&context.operation==='submitNode'&&['join','end'].includes(context.node?.type)
      &&typeof actor.id==='string'&&Boolean(actor.id.trim())&&Array.isArray(actor.roles)&&actor.roles.length===0&&actor.executionId===null;
    if(!actor||typeof actor.id!=='string'||!actor.id.trim()||!['agent','human','system'].includes(actor.kind)||!Array.isArray(actor.roles)||(!validExecution&&!validSystem)) throw new Error('Host actor resolver returned an invalid authenticated actor');
    return actor;
  }
  const snapshotDigest=run=> {
    const digest=runValidationDigest(run);
    if(typeof digest!=='string'||!digest.trim()) throw new Error('Trusted runValidationDigest returned an invalid digest');
    return digest;
  };
  const councilGraph = run => run.graph.id === 'requirements-baseline' && ['0.1.4', '0.1.5'].includes(run.graph.version);
  const currentCouncil = run => readProductCouncil(run, (node, kind) => latestPayload(run, node, kind));
  function implementationPull(run) {
    return latestPayload(run, 'integrate-candidate', 'implementation_pr');
  }
  async function verifiedReviewer(run, nodeId, actor) {
    const authorIds = ['integrate-candidate','build-tickets','independent-implementation-review']
      .map(id => run.nodeStates[id]?.attempts.at(-1)?.actor?.id)
      .concat((latestPayload(run, 'plan-tickets', 'technical_tickets')?.tickets ?? []).map(t => t.assignee));
    const profile = await services?.getCouncilExecution?.({ nodeId, actor });
    if (actor?.kind !== 'agent' || !actor.executionId || authorIds.includes(actor.id) || !profile?.model || !profile.vendor)
      throw new Error('An independently dispatched code council execution is required');
    return { agentId: actor.id, executionId: actor.executionId, ...profile };
  }
  function reviewedReport(run) {
    return councilReport(run.id, implementationPull(run), councilSeats.map(id => {
      const opinion = latestPayload(run, id, opinionKind(id));
      return { opinion, reviewer: opinion?.reviewer };
    }));
  }
  async function verifyPublished(run, receipt, live) {
    const pr = implementationPull(run), report = reviewedReport(run);
    checkReceipt(receipt, pr, report);
    const request = await services.codeCouncilRequest(pr);
    if (live) checkLivePull(await request('GET', ''), pr);
    observedReceipt(await request('GET', '/reviews/' + receipt.reviewId), pr, report);
  }
  async function checkProductSubmission(run, nodeId, payloads, actor) {
    if (!councilGraph(run)) return;
    if (payloads.product_spec_basis) {
      const scope = latestPayload(run, 'classify-scope', 'product_scope');
      if (!scope || (scope.requiresInteractionDesign && !payloads.product_spec_basis.deliverables.some(doc => doc.key === 'interaction-design'))) {
        throw new Error('Pin the applicable Creative interaction revision before product council');
      }
      await services.confirmProductDocuments(payloads.product_spec_basis.deliverables);
    }
    if (Object.hasOwn(productCouncilRoles, nodeId)) {
      const opinion = payloads.product_council_opinion;
      const basis = latestPayload(run, 'draft-requirements', 'product_spec_basis');
      checkCouncilSubject(opinion, basis);
      const author = run.nodeStates['draft-requirements'].attempts.at(-1)?.actor;
      const profile = await services?.getCouncilExecution?.({ nodeId, actor });
      if (!profile?.model?.trim() || !profile.vendor?.trim() || profile.vendor.toLowerCase() === 'unverified' ||
          actor.kind !== 'agent' || actor.id === author?.id || actor.executionId === author?.executionId) {
        throw new Error('Council requires an authenticated model seat independent of the PM');
      }
      payloads.product_council_opinion = { ...opinion, reviewer: { agentId: actor.id, executionId: actor.executionId,
        model: profile.model, vendor: profile.vendor.trim().toLowerCase(),
        ...(profile.identity && { identity: profile.identity }),
        ...(profile.diversity === 'family-or-version' && { diversity: profile.diversity }) } };
    }
    if (payloads.approval_manifest) checkCouncilManifest(currentCouncil(run), payloads.approval_manifest);
  }
  const automatedMerge = run => independentReview(run) || (run.graph.id === 'verification' && run.graph.version === automatedVerificationVersion);
  const architectureDesign = run => run.graph.id === 'technical-design' && architectureDesignVersions.includes(run.graph.version);
  const leadImplementation = run => run.graph.id === 'implementation' && ['0.1.9', '0.1.10', '0.1.11', '0.1.12', '0.1.13', '0.1.14', '0.1.15', '0.1.16', '0.1.17'].includes(run.graph.version);
  function checkReceivedSpike(run, nodeId, receipt, actorId) {
    const gate = run.nodeStates['spike-result'];
    if (gate?.status !== 'completed') throw new Error('Spike return requires a completed spike-result decision');
    checkSpikeReturn(receipt, { runId: run.id, decisionId: gate?.attempts?.at(-1)?.decisionId,
      outcome: gate?.outcome, nodeId, actorId });
  }
  const designHandoff = run => run.graph.id === 'technical-design' && ['0.1.7', '0.1.8', '0.1.9', '0.1.10'].includes(run.graph.version);
  const improvement = run => run.graph.id === 'architecture-improvement' && run.graph.version === '0.1.0';
  const retrospective = run => run.graph.id === 'retro-correct' && ['0.1.0', '0.1.1'].includes(run.graph.version);
  const pinnedTechnicalRun = run => automatedMerge(run) || architectureDesign(run) ||
    technicalVersions[run.graph.id] === run.graph.version ||
    leadImplementation(run) || designHandoff(run) ||
    (run.graph.id === 'bug-fast-lane' && ['0.1.1', '0.1.2'].includes(run.graph.version)) ||
    (run.graph.id === 'technical-design' && ['0.1.1', '0.1.5'].includes(run.graph.version));
  const technicalRun = run => pinnedTechnicalRun(run) || improvement(run) || retrospective(run);
  function checkRetroPrinciples(run, report) {
    for (const item of report.corrections.filter(item => item.scope === 'engineering-principle')) {
      if (run.graph.version !== '0.1.1') throw new Error('Principle proposals require retro-correct@0.1.1.');
      for (const ref of item.evidenceRefs) {
        if (!retrospectiveSources.includes(ref.source) || run.input?.retro_evidence?.[ref.source]?.[ref.index] == null) {
          throw new Error('Principle proposal must cite a record in the frozen retro evidence.');
        }
      }
    }
  }
  const projectConfig = async ({ input }) => {
    if (typeof input?.projectId !== 'string' || !input.projectId.trim()) {
      throw new Error('verification@0.1.9 requires projectId');
    }
    return await services?.getProjectConfig?.(input.projectId) ?? {};
  };
  async function mergeContext(run, modelRisk, snapshot, project) {
    if (!automatedMerge(run)) return assessImplementationRisk(modelRisk, snapshot);
    if (compatibilityReview(run)) {
      const plan = latestPayload(run, 'modernize', 'modernize_report');
      const verification = latestPayload(run, 'verify-head', 'verification_manifest');
      if (!verification || !plan) throw new Error('Missing current QA compatibility assessment');
      checkModernizeBasis(plan, run.input.pr_head.headSha, snapshot);
      checkCompatibilityProof(verification, plan);
      const needsProof = plan.riskProbe.applicable || assessDeterministicRisk(snapshot).rules.includes('migration');
      if (needsProof) {
        if (verification.compatibilityProof?.result !== 'pass') throw new Error('G5 requires passing compatibility proof for this change');
        await services.confirmCompatibilityCheck(run.input.pr_head, verification.compatibilityProof);
      }
    }
    return {
      ...assessW4ImplementationRisk(modelRisk, snapshot, project),
      authorAgentId: snapshot.authorAgentId ?? null,
      evidenceComplete: mergeEvidenceComplete(latestPayload(run, 'verify-head', 'verification_manifest'),
        latestPayload(run, 'review-head', 'pr_reviews'), run.input.pr_head.headSha)
    };
  }
  async function inspectPull(run) {
    await engine.assertCurrentContractPins?.(run.id);
    const snapshot = await services?.inspectImplementationPull?.({ run, ...run.input.pr_head });
    // A standalone run (verified at start and on every transition) has no pins on either side.
    assertCurrentPull(run, snapshot, { standalone: run.input.standalone_maintenance_admission !== undefined });
    return snapshot;
  }
  function checkGuardrailRoute(run, nodeId, outcome) {
    const guarded = {
      'implementation-gate:accept': ['independent-implementation-review'],
      'review-route:pass': ['security-review', 'review-head'],
      'g5:accept': ['security-review', 'review-head'],
      // verification@0.1.7 records its security review on this node.
      'acceptance-gate:accept': ['security']
    }[nodeId + ':' + outcome] ?? [];
    if (guarded.some(id => blocksAcceptance(run.nodeStates[id]))) {
      throw new Error('Resolve the recorded engineering guardrail violation before acceptance.');
    }
  }
  function checkSnapshotRoute(run, nodeId, outcome, actor) {
    const read = (node, kind) => latestPayload(run, node, kind);
    const equal = (actual, expected) => {
      if (actual !== expected) throw new Error('Decision route must match validated technical evidence');
    };
    const required = (node, kind) => {
      const payload = read(node, kind);
      if (!payload) throw new Error(`Decision route requires the current ${kind}`);
      return payload;
    };
    switch (nodeId) {
      case 'prd-route': equal(outcome, read('review-prd', 'prd_technical_review')?.outcome); break;
      case 'clarification':
      case 'amendment': equal(outcome, read(nodeId + '-request', 'return_request')?.resolution); break;
      case 'spike-readiness-route': checkSpikeReadinessRoute(outcome, read('assess-spike-readiness', 'spike_readiness')); break;
      case 'spike-route': checkSpikeRoute(outcome, read('inspect-spike', 'spike_plan')); break;
      case 'spike-result': equal(outcome, read('run-spike', 'spike_conclusion')?.outcome); break;
      case 'ticket-route': {
        const ledger = required('build-tickets', 'completion_ledger');
        const ready = ['notDone', 'blocked', 'unverified', 'skipped'].every(group => !ledger[group].length);
        equal(outcome, ready ? 'integrate' : 'amend');
        break;
      }
      case 'bug-triage-route': equal(outcome, read('triage-bug', 'bug_triage')?.outcome); break;
      case 'modernize-route': equal(outcome, read('modernize', 'modernize_report')?.outcome); break;
      case 'review-route': {
        const report = read('review-head', 'pr_reviews');
        if (!report || report.headSha !== run.input.pr_head.headSha) throw new Error('Missing current PR review');
        if (outcome === 'pass' && !reviewPasses(report)) throw new Error('Blocking reviews must pass');
        break;
      }
      case 'egm-route':
        if (outcome === 'pass') {
          if (run.graph.id === 'requirements-baseline') {
            const report = read('challenge-requirements', 'egm_report');
            if (!report || !egmConverged(report)) throw new Error('EGM report must converge before passing egm-route');
          } else {
            equal(read('comprehension-review', 'implementation_egm')?.passed, true);
          }
        }
        break;
      case 'authorize-tech-debt':
        if (actor.kind !== 'agent' || !actor.roles.includes('cto-caio')) throw new Error('Architecture authorization requires the CTO');
        break;
      case 'retro-route': {
        const corrections = required('write-retro-report', 'retro_report').corrections;
        equal(outcome, corrections.some(item => item.scope !== 'ordinary') ? 'owner' :
          corrections.length ? 'correct' : 'close');
        break;
      }
      case 'retro-governance':
        if (actor.kind !== 'human' || !actor.roles.includes('human-owner')) throw new Error('Governance requires the human owner');
        if (outcome === 'acknowledge-and-correct' &&
          !read('write-retro-report', 'retro_report')?.corrections.some(item => item.scope === 'ordinary')) {
          throw new Error('Only ordinary corrections can proceed to a correction PR');
        }
        break;
      case 'g4':
        if (outcome === 'accept' && (actor.kind !== 'agent' || !actor.roles.includes('cto-caio'))) throw new Error('G4 requires the CTO');
        break;
      case 'g5': {
        const humanOwner = actor.kind === 'human' && actor.roles.includes('human-owner');
        if (automatedMerge(run) && outcome === 'hold' && !humanOwner) throw new Error('Refer G5 to the human owner');
        if (!automatedMerge(run) && outcome === 'accept' && !humanOwner) throw new Error('G5 requires a human owner');
        break;
      }
    }
  }
  async function validateTechnicalRoute(run, nodeId, outcome, actor, evidence = []) {
    if (implementationCouncil(run.graph) && nodeId === 'implementation-gate' && outcome === 'accept')
      await verifyPublished(run, latestPayload(run, publisher, 'code_council_publication'), true);
    checkGuardrailRoute(run, nodeId, outcome);
    if (!technicalRun(run)) return;
    if (outcome === 'human') return;
    checkSnapshotRoute(run, nodeId, outcome, actor);
    const read = (node, kind) => latestPayload(run, node, kind);
    switch (nodeId) {
      case 'review-route': {
        const routeNode = run.graph.nodes.find(node => node.id === nodeId);
        const limit = routeNode.maxReworks;
        const allowsEarlyEscalation = verificationFlowPolicy(run.graph)?.allowEarlyEscalation === true;
        if (independentReview(run) && outcome === 'escalate' && !allowsEarlyEscalation && (run.nodeStates[nodeId].reworkCount ?? 0) < limit) {
          throw new Error('Review escalation requires eight rounds');
        }
        if (outcome === 'rework-code' && !routeNode.outcomes?.includes('rework-code')) {
          throw new Error('rework-code outcome is not supported by this graph version');
        }
        if (outcome === 'rework' && run.nodeStates[nodeId].reworkCount >= limit) throw new Error('Escalate after ' + (limit + 1) + ' review rounds');
        break;
      }
      case 'acceptance-gate':
      case 'verification-exception':
        checkQaRoute(run, nodeId, outcome, actor, evidence, latestPayload);
        break;
      case 'egm-route':
        if (outcome === 'rework' && run.nodeStates[nodeId].reworkCount >= 2) throw new Error('Escalate nonconvergent implementation EGM');
        break;
      case 'g5':
        if (outcome === 'accept') {
          if (automatedMerge(run)) {
            const verification = read('verify-head', 'verification_manifest');
            checkQaApprovalSubjects(run, nodeId, evidence, verification);
            if (independentReview(run)) checkVerificationEvidence(run, 'verification_manifest', verification, latestPayload);
          }
          const snapshot = await inspectPull(run);
          const context = read('prepare-g5', 'merge_context');
          if (automatedMerge(run) && actor.kind === 'agent') checkReviewAuthors(run, snapshot.authorAgentId);
          const project = automatedMerge(run) ? await projectConfig(run) : {};
          const current = context && await mergeContext(run, context.modelRisk, snapshot, project);
          if (!context || stableJson(context.risk) !== stableJson(current)) {
            throw new Error('G5 risk changed; prepare new merge evidence');
          }
          if (automatedMerge(run) && !(actor.kind === 'human' && actor.roles.includes('human-owner')) &&
            !canAgentApproveMerge(actor, automationMode(run.mode, project), current)) {
            throw new Error('G5 requires a human owner for this PR');
          }
        }
        break;
    }
  }
  async function validateTechnicalSubmission(run, nodeId, payloads, actor) {
    if (implementationCouncil(run.graph) && councilSeats.includes(nodeId)) {
      const kind = opinionKind(nodeId), opinion = payloads[kind];
      checkOpinion(opinion, implementationPull(run), nodeId);
      payloads[kind] = { ...opinion, reviewer: await verifiedReviewer(run, nodeId, actor) };
    }
    const publication = mergeProducers.find(row => row.section === 'product' && row.nodeId === nodeId &&
      row.graphId === run.graph.id && row.versions.includes(run.graph.version));
    if (publication) {
      const request = payloads[publication.kind];
      const manifest = latestPayload(run, publication.candidateNodeId, publication.candidateKind);
      const gate = run.nodeStates[publication.gateNodeId];
      if (!manifest || request.runId !== run.id || gate.status !== 'completed' || gate.outcome !== 'accept' ||
          request.decisionId !== gate.attempts.at(-1)?.decisionId ||
          request.manifest.id !== manifest.id || request.manifest.revisionId !== manifest.version) {
        throw new Error('Publication must bind current G2 approval');
      }
      if (manifest.supersedes === null ? request.contract_pins.length !== 0 :
          !request.contract_pins.length || !samePins(request.contract_pins, run.input.contract_pins)) {
        throw new Error('Publication contract_pins must match the G2 publication baseline');
      }
    }
    if (payloads.review_handoff_receipt) checkReviewHandoff(run, nodeId, payloads.review_handoff_receipt, actor.id);
    if (!technicalRun(run)) return;
    const { contract_pins: pins, pr_head: pr } = run.input;
    const standalone = run.input.standalone_maintenance_admission !== undefined;
    const read = (node, kind) => latestPayload(run, node, kind);
    if (leadImplementation(run)) {
      if (nodeId === 'assess-spike-readiness' && run.input.projectReadiness !== undefined) {
        readinessIndex(run.graph, run.input);
        if (!services?.verifyReadinessInventory) throw new Error('Hosted project readiness requires a repository evidence reader');
        await services.verifyReadinessInventory(run.input.projectReadiness);
      }
      if (Object.hasOwn(readinessArtifacts, nodeId))
        checkAcceptanceSubmission(run, nodeId, readinessArtifacts[nodeId], payloads[readinessArtifacts[nodeId]]);
      if (['0.1.13', '0.1.14', '0.1.15', '0.1.16', '0.1.17'].includes(run.graph.version) && nodeId === 'inspect-spike')
        checkPreparedSpike(payloads.spike_plan, read('assess-spike-readiness', 'spike_readiness'), run.graph.version);
      if (payloads.spike_return_receipt) checkReceivedSpike(run, nodeId, payloads.spike_return_receipt, actor.id);
      if (['0.1.11', '0.1.12', '0.1.13', '0.1.14', '0.1.15', '0.1.16', '0.1.17'].includes(run.graph.version) && payloads.implementation_pr) checkLeadHandoff(payloads.implementation_pr, actor.id);
      if (payloads.spike_conclusion) {
        const spike = read('inspect-spike', 'spike_plan'), result = payloads.spike_conclusion;
        if (['0.1.15', '0.1.16', '0.1.17'].includes(run.graph.version)) checkSpikeExecution(result, spike);
        if (!spike?.required || !result.executionId || !result.assignee) throw new Error('Spike requires an independent execution against the PE plan');
        await services.confirmDeveloperExecutions({ nodeId, actor, assignments: [
          { id: spike.id, executionId: result.executionId, assignee: result.assignee }
        ] });
      }
      if (payloads.technical_tickets?.tickets.some(ticket => !ticket.assignee?.trim())) throw new Error('Each ticket requires an assignee');
      if (payloads.completion_ledger?.done.some(row => !row.executionId?.trim())) throw new Error('Completed tickets require an execution reference');
    }
    for (const [kind, payload] of Object.entries(payloads)) checkVerificationEvidence(run, kind, payload, latestPayload);
    if (run.graph.id === 'bug-fast-lane' && ['0.1.1', '0.1.2'].includes(run.graph.version)) {
      const red = read('defect-red-check', 'red_test_commit');
      const proof = payloads.defect_fix_proof;
      if (proof && (!red || proof.redCommit !== red.redCommit || stableJson(proof.testPaths) !== stableJson(red.testPaths))) {
        throw new Error('Fix must preserve the independently recorded red test');
      }
      if (payloads.implementation_pr) {
        // This map is host-owned. On self-review refresh the advisory for the revised PR.
        delete payloads.defectCaseReview;
        const review = await services.inspectDefectFix({ run, pr: payloads.implementation_pr, red,
          proof: read('fix-defect', 'defect_fix_proof') });
        if (review) payloads.defectCaseReview = review;
      }
    }
    const authorization = payloads.architecture_authorization;
    if (improvement(run) && authorization && !read('select-candidates', 'tech_debt_items')?.items.some(item =>
      item.id === authorization.itemId)) throw new Error('CTO authorization must cite a selected backlog Item');
    if (architectureDesign(run) && payloads.technical_specs) {
      const specs = payloads.technical_specs.specs;
      const { invariantIds, regressionStandards } = run.input.architecture_authorization;
      if (!invariantIds.every(id => specs.some(spec => spec.invariantIds.includes(id))) ||
        !regressionStandards.every(id => specs.some(spec => spec.bddScenarioIds.includes(id)))) {
        throw new Error('Technical specs must cover authorized invariants and regression standards');
      }
    }
    if (retrospective(run)) {
      if (payloads.retro_report) checkRetroPrinciples(run, payloads.retro_report);
      const attribution = payloads.retro_attribution;
      const frozen = payloads.retro_evidence;
      if (frozen && retrospectiveSources.some(source => stableJson(frozen[source]) !== stableJson(run.input.retro_evidence[source]))) {
        throw new Error('Retro evidence must preserve every frozen input');
      }
      if (attribution) {
        const profile = await services?.getExecutionModelProfile?.(actor.executionId);
        const priorExecution = run.nodeStates['attribute-a']?.attempts.at(-1)?.actor?.executionId;
        const prior = nodeId === 'attribute-b' && await services?.getExecutionModelProfile?.(priorExecution);
        if (!profile?.model || profile.id !== attribution.modelProfileId ||
          (nodeId === 'attribute-b' && (!prior?.model || prior.model === profile.model ||
            priorExecution === actor.executionId))) {
          throw new Error('Attribution requires distinct authenticated model profiles');
        }
      }
      if (payloads.correction_pr) {
        const report = read('write-retro-report', 'retro_report');
        const pr = payloads.correction_pr;
        const ordinary = report?.corrections.filter(item => item.scope === 'ordinary') ?? [];
        const checkIds = new Set(pr.checks.map(check => check.correctionId));
        if (checkIds.size !== ordinary.length || checkIds.size !== pr.checks.length ||
          ordinary.some(item => !checkIds.has(item.id))) {
          throw new Error('Correction PR requires one historical proof per ordinary correction and excludes governance');
        }
        const observed = await services?.inspectCorrectionPull?.({ run, repository: pr.repository,
          pullNumber: pr.pullNumber, headSha: pr.headSha });
        if (observed?.headSha !== pr.headSha || observed.touchesGovernance !== false) {
          throw new Error('Correction PR inspection must confirm the exact head excludes protected governance changes');
        }
        if (!pr.checks.every(check => observed.historicalChecks?.some(proof =>
          proof.correctionId === check.correctionId && proof.historicalErrorRef === check.historicalErrorRef &&
          proof.failureEvidenceRef === check.failureEvidenceRef && proof.result === 'fail'))) {
          throw new Error('Trusted historical replay must confirm that each new check catches its cited error');
        }
      }
    }
    for (const kind of ['implementation_pr', 'technical_publication_request', 'implementation_merge_request', 'defect_fix_proof']) {
      if (payloads[kind] && !samePins(payloads[kind].contract_pins, pins, { standalone })) throw new Error('Record must cite run contract_pins');
    }
    for (const ticket of payloads.technical_tickets?.tickets ?? []) {
      if (!samePins(ticket.contract_pins, pins, { standalone })) throw new Error('Ticket must cite run contract_pins');
    }
    if (payloads.return_request) {
      const expected = nodeId === 'amendment-request' ? 'spec-amendment-request' : 'clarification-request';
      if (payloads.return_request.kind !== expected) throw new Error('Incorrect return-request type');
    }
    if (payloads.implementation_egm) {
      const spec = read('draft-technical-design', 'technical_specs');
      if (payloads.implementation_egm.specVersion !== spec?.version) throw new Error('EGM must cite the current spec revision');
      if (designHandoff(run)) checkDesignReadback(payloads.implementation_egm, spec.specs);
    }
    if (designHandoff(run) && payloads.technical_specs) checkDesignBasis(payloads.technical_specs.specs);
    if (payloads.technical_approval_manifest) {
      const review = read('comprehension-review', 'implementation_egm');
      const approved = payloads.technical_approval_manifest;
      if (!review?.passed || stableJson(approved.deliverables) !== stableJson(review.deliverables)) {
        throw new Error('G4 manifest must match reviewed technical deliverables');
      }
    }
    if (nodeId === 'build-tickets') {
      const plan = read('plan-tickets', 'technical_tickets');
      const ledger = payloads.completion_ledger;
      const ticketIds = ['done', 'notDone', 'skipped', 'blocked', 'unverified']
        .flatMap(group => ledger[group].map(row => row.ticketId));
      if (!plan || ticketIds.length !== plan.tickets.length || new Set(ticketIds).size !== ticketIds.length ||
        !plan.tickets.every(ticket => ticketIds.includes(ticket.id))) throw new Error('Ledger must cover every planned ticket exactly once');
      if (leadImplementation(run) && ledger.done.length) {
        await services.confirmDeveloperExecutions({ nodeId, actor, assignments: ledger.done.map(row => ({
          id: row.ticketId, executionId: row.executionId, assignee: plan.tickets.find(ticket => ticket.id === row.ticketId).assignee
        })) });
      }
      if (ledger.done.some(row => !row.worktree || !row.redCommit || !row.greenCommit || !row.selfReviewRef)) {
        throw new Error('Completed tickets require worktree, red and green commits, and self-review evidence');
      }
    }
    if (nodeId === 'prepare-g5') {
      const context = payloads.merge_context;
      const head = payloads.merge_pr_head;
      if (head.id !== `pr:${pr.repository}#${pr.pullNumber}` || head.version !== pr.headSha) throw new Error('G5 PR artifact must identify the exact head');
      const risk = await mergeContext(run, context.modelRisk, await inspectPull(run), automatedMerge(run) ? await projectConfig(run) : {});
      payloads.merge_context = { ...context, ...risk, risk };
    }
    if (nodeId === 'request-merge') {
      const request = payloads.implementation_merge_request;
      const context = read('prepare-g5', 'merge_context');
      const verification = read('verify-head', 'verification_manifest');
      const decisionId = run.nodeStates.g5.attempts.at(-1)?.decisionId;
      if (run.graph.nodes.find(node => node.id === nodeId)?.produces?.includes('verification_decision'))
        checkVerificationDecision(payloads.verification_decision, { decisionId, manifest: verification, prHead: pr });
      if (independentReview(run)) checkQaApprovalSubjects(run, 'g5', run.nodeStates.g5.attempts.at(-1)?.evidence, verification);
      if (request.runId !== run.id || request.decisionId !== decisionId || request.repository !== pr.repository ||
        request.pullNumber !== pr.pullNumber || request.headSha !== pr.headSha ||
        request.manifest?.id !== verification.id || request.manifest?.revisionId !== verification.version ||
        (automatedMerge(run) && (request.authorAgentId !== context.authorAgentId || request.evidenceComplete !== context.evidenceComplete)) ||
        request.riskLevel !== context.riskLevel || stableJson(request.neverAutoMerge) !== stableJson(context.neverAutoMerge)) {
        throw new Error('Merge request must preserve the exact G5 authorization');
      }
    }
    if (nodeId === 'publish-technical') {
      const approved = read('prepare-g4', 'technical_approval_manifest');
      const request = payloads.technical_publication_request;
      if (request.section !== 'technical' || request.runId !== run.id ||
        request.decisionId !== run.nodeStates.g4.attempts.at(-1)?.decisionId ||
        request.manifest?.id !== approved.id || request.manifest?.revisionId !== approved.version ||
        !Number.isSafeInteger(request.pullNumber) || request.pullNumber < 1) throw new Error('Publication must bind current G4 approval');
    }
    if (nodeId === 'collect-delivery-evidence') {
      const request = run.input.implementation_merge_request;
      const source = await engine.getRun(request.runId);
      const receipt = source?.implementationMerges?.find(row => row.repository === request.repository &&
        row.pullNumber === request.pullNumber && row.decisionId === request.decisionId &&
        row.headSha === request.headSha && row.manifestId === request.manifest?.id &&
        row.revisionId === request.manifest?.revisionId);
      if (!receipt || !sameProject(source.input, run.input) ||
        !samePins(source.input.contract_pins, pins) ||
        stableJson(payloads.implementation_merge_observation.receipt) !== stableJson(receipt)) {
        throw new Error('Observed Core merge receipt required');
      }
    }
  }
  async function validateDecisionRoute(run,nodeId,outcome,{ recovery = false } = {}) {
    if (councilGraph(run) && nodeId === 'product-council-route' && outcome !== 'human' &&
        outcome !== currentCouncil(run).verdict) throw new Error('Council route must match all three current opinions');
    if(outcome==='human') return;
    const grillSource = {
      'request-triage@0.2.2': ['triage-disposition', 'assess-request'],
      'request-triage@0.2.3': ['triage-disposition', 'assess-request'],
      'product-discovery@0.2.3': ['discovery-gate', 'grill-discovery'],
      'product-discovery@0.2.4': ['discovery-gate', 'grill-discovery']
    }[run.graph.id + '@' + run.graph.version];
    if (grillSource?.[0] === nodeId) {
      const grill = latestPayload(run, grillSource[1], 'grill_record');
      if (!grill || (grill.status==='needs-info' && outcome!=='needs-info')) {
        throw new Error('Unresolved product direction must route to needs-info');
      }
    }
    if (nodeId === 'scope-route' && outcome === 'large' && run.graph.nodes.some(item => item.id === 'judge-peer')) {
      validateArenaRubric(paperclipArenaSource(run).rubric);
    }
    if(nodeId==='admission-route') {
      const plan=latestPayload(run,'prepare-admission','admission_plan');
      if(!plan) throw new Error('Backlog routing requires an admission plan');
      checkAdmissionRoute(plan,run.mode,outcome);
    }
    if (nodeId === 'egm-route' && run.graph.id === 'requirements-baseline' && outcome === 'pass') {
      const review = latestPayload(run, 'challenge-requirements', 'egm_report');
      if (!review || !egmConverged(review)) throw new Error('EGM report must converge before passing egm-route');
    }
    if(nodeId==='requirements-gate' && run.graph.id==='requirements-baseline' && ['0.1.2','0.1.3','0.1.4','0.1.5'].includes(run.graph.version) && outcome==='accept') {
      const manifest=validateApprovalManifest(latestPayload(run,'prepare-g2','approval_manifest'));
      const review=latestPayload(run,'challenge-requirements','egm_report');
      if(!review || manifest.egmReportRef!==review.id) throw new Error('G2 must reference the current EGM report');
      if (councilGraph(run)) {
        checkCouncilManifest(currentCouncil(run), manifest);
        if (!recovery) await services.confirmProductDocuments(manifest.deliverables);
      }
      if (run.graph.version !== '0.1.2') {
        const scope = latestPayload(run, 'classify-scope', 'product_scope');
        const interaction = manifest.deliverables.find(row => row.key === 'interaction-design');
        if (!scope || (scope.requiresInteractionDesign && !interaction)) {
          throw new Error('Frontend G2 approval requires a reviewed interaction-design revision');
        }
        if (interaction) {
          const source = interaction.sourceRunId && await engine.getRun(interaction.sourceRunId);
          const node = source?.nodeStates['design-interaction'];
          const design = node && currentNodePayload(source, 'design-interaction', 'interaction_design', 'creativeArtifacts');
          if (!design || source.packId !== 'creative-team' || source.graph.id !== 'pre-g2-interaction' ||
            source.status !== 'completed' || node.status !== 'completed' ||
            !sameProject(source.input, run.input) || source.input.paperclipCompanyId !== run.input.paperclipCompanyId ||
            design.version !== interaction.revisionId ||
            createHash('sha256').update(typeof design.interactionDocument === 'string'
              ? design.interactionDocument : stableJson(design)).digest('hex') !== interaction.digest) {
            throw new Error('Interaction revision must match the completed project Creative handoff');
          }
        }
      }
      const reviewed = new Map(review.deliverables?.map(row => [row.key, row]));
      if (reviewed.size !== manifest.deliverables.length || manifest.deliverables.some(row =>
        reviewed.get(row.key)?.revisionId !== row.revisionId || reviewed.get(row.key)?.digest !== row.digest)) {
        throw new Error('G2 deliverables must match the exact revisions reviewed by EGM');
      }
      if(!egmConverged(review) && !manifest.unresolvedEscalations.length) {
        throw new Error('EGM nonconvergence must be escalated to G2');
      }
    }
    if(nodeId==='experiment-gate') validateExperimentRoute(latestPayload(run,'assess-probe','experiment_record'),outcome);
    if(nodeId==='watch-route') validateCompetitiveRoute(latestPayload(run,'compare-snapshots','competitive_diff'),outcome);
  }
  function validateArtifact(kind,payload) {
    const validate=validators[kind];
    if(!validate) throw new Error(`No ADLC product-method validator for ${kind}`);
    const checked = validate(payload);
    if (kind === 'retro_report') {
      for (const item of checked.corrections) {
        if (item.scope === 'engineering-principle') checkPrincipleProposal(item, principleIds);
      }
    }
    return checked;
  }
  async function validateRun({run,decisions}={}) {
    const issues=[],validatedSubjectRefs=[];
    const addIssue=(code,path,message,action)=>issues.push({code,path,message,action});
    if(!run||run.packId!=='adlc'||!run.graph||!Array.isArray(run.graph.nodes)||!run.nodeStates||typeof run.nodeStates!=='object') {
      addIssue('adlc-run-invalid','run','Snapshot is not an ADLC run with graph state.','Load the exact persisted ADLC run snapshot and retry.');
      return {valid:false,issues,validatedSubjectRefs};
    }
    if(!Array.isArray(decisions)) {
      addIssue('decision-snapshot-missing','decisions','Recovery validation requires the exact decision-record snapshot.','Load the run decision records and pass them unchanged to validateRun.');
      return {valid:false,issues,validatedSubjectRefs};
    }
    // Recovery of a run carrying grooming work re-verifies the handoff, so a resumed run
    // cannot continue on a stale, superseded or revoked approval.
    if (isGroomingGraph(run.graph?.id) || (run.input?.grooming_handoff !== undefined && typeof services?.groomingCapabilities === 'function')) {
      // A resumed run needs its grooming capabilities active now, not only when it started.
      try {
        const capabilities = await groomingCapabilities();
        if (isGroomingGraph(run.graph.id)) requireGroomingGraphCapabilities(capabilities, run.graph.id, run.input?.grooming_request);
        else { requireGroomingCapability(capabilities, 'grooming-remediation'); requireGroomingCapability(capabilities, 'downstream-grooming-enforcement'); }
      } catch (error) { addIssue('grooming-capability-inactive','input',String(error.message ?? error),'Activate the grooming capabilities for this host as documented in docs/grooming-activation.md, or stop this run.'); }
    }
    if (run.input?.grooming_handoff !== undefined && run.graph?.id !== GROOMING_WORKFLOW) {
      try { await verifyDownstreamSource(run.input, run.graph.id, run.id, run.graph.version); }
      catch (error) { addIssue('grooming-handoff-invalid','input.grooming_handoff',String(error.message ?? error),'Renew the grooming approval through a linked grooming run and start a new run with the current handoff.'); }
    }
    try { ticketAcceptanceEnabled(run.graph, run.input?.ticketAcceptance); }
    catch (error) { addIssue('ticket-acceptance-invalid','input.ticketAcceptance',error.message,'Restore the original run inputs.'); }
    try {
      if (readinessIndex(run.graph, run.input) && run.nodeStates['assess-spike-readiness']?.attempts?.length) {
        if (!services?.verifyReadinessInventory) throw new Error('Hosted project readiness requires a repository evidence reader');
        await services.verifyReadinessInventory(run.input.projectReadiness);
      }
    }
    catch (error) { addIssue('project-readiness-invalid','input.projectReadiness',error.message,'Restore the original project inventory.'); }
    for(const node of run.graph.nodes) {
      const state=run.nodeStates[node.id];
      if(!state) {
        if(requiresGuardrails(node) || (node.type==='task'&&node.produces?.some(kind=>validators[kind]))) addIssue('current-artifact-mismatch',`nodeStates.${node.id}`,'Pinned contract task has no node state.','Restore a consistent run snapshot or start a new run.');
        continue;
      }
      const attempt=state.attempts?.at(-1);
      const active=['completed','awaiting_self_review','awaiting_supervisor_review'].includes(state.status);
      if (active && requiresGuardrails(node)) {
        try { checkAttemptGuardrails(state, node.role, principleIds); }
        catch (error) { addIssue('engineering-guardrails-invalid', `nodeStates.${node.id}.attempts`, error.message, 'Restore current evidence or resubmit the task.'); }
      }
      if(node.type==='task'&&active&&node.produces?.some(kind=>validators[kind])&&!attempt) {
        addIssue('current-artifact-mismatch',`nodeStates.${node.id}.attempts`,'Completed contract task has no current attempt.','Restore the persisted attempt or rerun the producing task.');
        continue;
      }
      if(node.type==='task'&&active&&attempt) for(const kind of node.produces??[]) {
        if(!validators[kind]) continue;
        const payload = currentNodePayload(run, node.id, kind, 'adlcProductMethods');
        if (!payload || !state.output?.adlcProductMethods?.[kind]) {
          addIssue('current-artifact-mismatch',`nodeStates.${node.id}.output.adlcProductMethods.${kind}`,'Current node output, attempt output, and artifact envelopes do not agree.','Restore the exact current payload or rerun the producing node.');
          continue;
        }
        try {
          validateArtifact(kind,payload);
          if (implementationCouncil(run.graph) && councilSeats.includes(node.id)) {
            checkOpinion(payload, implementationPull(run), node.id);
            if (stableJson(await verifiedReviewer(run, node.id, attempt.actor)) !== stableJson(payload.reviewer))
              throw new Error('Code council execution receipt differs');
          }
          if (implementationCouncil(run.graph) && node.id === publisher) await verifyPublished(run, payload, false);
          checkAcceptanceSubmission(run, node.id, kind, payload);
          if (kind === 'review_handoff_receipt') checkReviewHandoff(run, node.id, payload, attempt.actor.id);
          if (run.graph.id === 'implementation' && ['0.1.13', '0.1.14', '0.1.15', '0.1.16', '0.1.17'].includes(run.graph.version) && kind === 'spike_plan')
            checkPreparedSpike(payload, latestPayload(run, 'assess-spike-readiness', 'spike_readiness'), run.graph.version);
          if (run.graph.id === 'implementation' && ['0.1.15', '0.1.16', '0.1.17'].includes(run.graph.version) && kind === 'spike_conclusion')
            checkSpikeExecution(payload, latestPayload(run, 'inspect-spike', 'spike_plan'));
          if (kind === 'spike_return_receipt') checkReceivedSpike(run, node.id, payload, attempt.actor.id);
          if (designHandoff(run) && kind === 'technical_specs') checkDesignBasis(payload.specs);
          if (designHandoff(run) && kind === 'implementation_egm') {
            checkDesignReadback(payload, latestPayload(run, 'draft-technical-design', 'technical_specs').specs);
          }
          if (leadImplementation(run) && ['0.1.11', '0.1.12', '0.1.13', '0.1.14', '0.1.15', '0.1.16', '0.1.17'].includes(run.graph.version) && kind === 'implementation_pr') checkLeadHandoff(payload, attempt.actor.id);
          if (run.graph.id === 'verification' && pinnedTechnicalRun(run)) checkVerificationEvidence(run, kind, payload, latestPayload);
          if (kind === 'retro_report' && retrospective(run)) checkRetroPrinciples(run, payload);
          validatedSubjectRefs.push({id:payload.id ?? payload.artifactId,version:payload.version,kind});
        }
        catch(error) { addIssue('artifact-schema-invalid',`nodeStates.${node.id}.attempts.current.output.adlcProductMethods.${kind}`,
          `${payload.id ?? payload.artifactId}@${payload.version}: ${error.message ?? error}`,
          kind === 'verification_manifest' ? 'Return the report to QA for a new revision and review its evidence again.' : 'Repair the payload and submit a new artifact version.'); }
      }
      if(node.type==='decision'&&state.outcome!==undefined&&state.outcome!==null) {
        const decisionId=attempt?.decisionId;
        const matching=decisions.filter(item=>item.id===decisionId&&item.runId===run.id&&item.nodeId===node.id&&item.status==='decided'&&item.outcome===state.outcome);
        if(!attempt||matching.length!==1) { addIssue('decision-record-mismatch',`nodeStates.${node.id}.outcome`,'Current route does not have exactly one matching persisted decision record for this run.','Restore the matching decision record or reapply the decision through the trusted wrapper.'); continue; }
        try {
          if (run.graph.id === 'verification' && pinnedTechnicalRun(run) && state.status === 'completed' &&
              ['acceptance-gate', 'verification-exception'].includes(node.id) && state.outcome !== 'human') {
            checkQaRoute(run, node.id, state.outcome, matching[0].actor, matching[0].evidence, latestPayload);
          }
          if (automatedMerge(run) && node.id === 'g5' && state.status === 'completed' && state.outcome === 'accept') {
            const approver = matching[0].actor;
            if (approver?.kind === 'agent') {
              const context = latestPayload(run, 'prepare-g5', 'merge_context');
              if (!context?.risk || context.authorAgentId !== context.risk.authorAgentId ||
                  !canAgentApproveMerge(approver, run.mode, context.risk)) {
                throw new Error('The recorded G5 agent is ineligible for the saved PR, risk and mode');
              }
              checkReviewAuthors(run, context.risk.authorAgentId);
            } else if (approver?.kind !== 'human' || !approver.roles?.includes('human-owner')) {
              throw new Error('G5 requires a recorded approver identity');
            }
          }
          if (independentReview(run) && state.status === 'completed' && state.outcome === 'accept' &&
              ['acceptance-gate', 'g5'].includes(node.id)) {
            checkQaApprovalSubjects(run, node.id, matching[0].evidence, latestPayload(run, 'verify-head', 'verification_manifest'));
          }
          if (state.status === 'completed') {
            checkGuardrailRoute(run, node.id, state.outcome);
            if (technicalRun(run) && !['human', 'rework'].includes(state.outcome)) {
              checkSnapshotRoute(run, node.id, state.outcome, matching[0].actor);
            }
          }
          await validateDecisionRoute(run,node.id,state.outcome,{ recovery: true });
        }
        catch(error) { addIssue('decision-route-invalid',`decisions.${decisionId}.outcome`,String(error.message??error),'Rerun the source task or select a route supported by its current validated evidence.'); }
      }
    }
    return {valid:issues.length===0,issues,validatedSubjectRefs};
  }
  function withImplementationRisk(run, nodeId, outcome, evidence) {
    if (!automatedMerge(run) || nodeId !== 'g5' || outcome !== 'accept') return evidence;
    const { modelRisk } = latestPayload(run, 'prepare-g5', 'merge_context');
    const pr = run.input.pr_head;
    return [...(evidence ?? []).filter(item => item.kind !== 'implementation-risk'), {
      kind: 'implementation-risk', riskLevel: modelRisk,
      subjectRefs: [{ artifactId: `pr:${pr.repository}#${pr.pullNumber}`, version: pr.headSha }]
    }];
  }
  // ---- codebase-grooming@0.1.0 and maintenance-change@0.1.0 ------------------------------
  // The host supplies services.groomingCapabilities, services.groomingLedger and, for
  // remediation, services.groomingObservations. Missing services block with their interface.
  function groomingService(name) {
    const service = services?.[name];
    if (!service) throw new GroomingBlocked('grooming_host_service_missing', 'services.' + name + ' is required for codebase grooming. See docs/codebase-grooming.md#graph-host-interface.');
    return service;
  }
  // Support (what the host implements) and activation (what the operator turned on, at which level) are
  // separate. Only capabilities that pass the activation policy come back enabled, so every gate that
  // reads this map enforces the policy, the prerequisites and the host and pack versions with it.
  //   services.groomingCapabilities() -> { [capability]: { enabled, version, ... } }   what the host implements
  //   services.groomingActivation()   -> { host: { id, version, scopeId }, activation }  trusted build identity and the operator document
  async function groomingCapabilities() {
    const declared = await groomingService('groomingCapabilities')();
    if (!declared || typeof declared !== 'object') throw new Error('services.groomingCapabilities must return a capability map');
    const hasActivation = typeof services?.groomingActivation === 'function';
    const configured = hasActivation ? await services.groomingActivation() : undefined;
    // Standalone admission needs the host's trusted observations. Without services.groomingStandalone the
    // capability stays disabled whatever the host declares, so a host cannot gain it by a flag alone.
    const standalone = standaloneService()
      ? declared[STANDALONE_MAINTENANCE.capability] ?? { enabled: false, reason: 'The host did not declare ' + STANDALONE_MAINTENANCE.capability }
      : { enabled: false, reason: 'services.groomingStandalone (trusted contract-inventory and change observations) is not provided' };
    return resolveGroomingCapabilities({
      declared: { ...declared, [STANDALONE_MAINTENANCE.capability]: standalone },
      activation: configured?.activation,
      activationProblem: hasActivation ? undefined : { code: 'grooming_activation_missing', message: 'services.groomingActivation() is required: it returns { host: { id, version, scopeId }, activation } so the operator can opt into codebase grooming. See docs/grooming-activation.md.' },
      host: configured?.host, pack: { id: pack.id, version: pack.version },
      services: Object.keys(services ?? {}).filter(name => services[name] != null),
    });
  }
  // ---- Standalone maintenance observations ------------------------------------------------------
  // services.groomingStandalone is the host's trusted observer of the project's contracts and of the
  // candidate. A caller never supplies its answers; a missing or failing observer holds the work.
  //   observeContractInventory({ run, projectId, repository, commitSha, purpose }) -> contract-inventory observed now
  //   recallContractInventory({ run, commitSha, digest }) -> an inventory the host observed earlier with that digest, or null
  //   observeChange({ run, pr: { repository, pullNumber, headSha }, baselineSha, purpose }) -> maintenance-change-observation observed now
  function standaloneService() {
    const service = services?.groomingStandalone;
    return ['observeContractInventory', 'recallContractInventory', 'observeChange'].every(name => typeof service?.[name] === 'function') ? service : null;
  }
  async function standaloneObserved(what, call) {
    const service = standaloneService();
    if (!service) throw new GroomingBlocked('standalone_maintenance_evidence_missing', 'services.groomingStandalone is required to observe ' + what + '. The standalone path holds.');
    try { return await call(service); }
    catch (error) {
      if (error instanceof GroomingBlocked) throw error;
      throw new GroomingBlocked('standalone_maintenance_evidence_missing', 'The trusted observer could not provide ' + what + ': ' + String(error?.message ?? error) + ' The standalone path holds until it can.');
    }
  }
  // The evidence age limit is the one the source grooming run froze.
  async function standaloneScope(handoff) {
    const source = await engine.getRun(handoff.origin.sourceRunId);
    if (!source?.input?.grooming_request) throw new GroomingBlocked('grooming_maintenance_unverified', 'The grooming source run is unavailable, so the evidence age limit cannot be read');
    return { projectId: handoff.origin.projectId, repository: handoff.origin.repository, now: new Date().toISOString(),
      maxAgeHours: sourceSettings(source).externalEvidenceMaxAgeHours };
  }
  // The identity of an inventory without its observation time, to compare two observations of one contract set.
  const inventoryCore = inventory => stableJson({ projectId: inventory?.projectId, repository: inventory?.repository, commitSha: inventory?.commitSha,
    complete: inventory?.complete, sections: [...(inventory?.sections ?? [])].sort(), product: inventory?.product, technical: inventory?.technical });
  /**
   * Observe the baseline inventory and the candidate again, now, and check both. Used at verification
   * start and whenever merge authority is assessed (G5, request-merge and immediately before the write).
   * `run` is the stored run, or { input, graph } at start.
   */
  async function checkCurrentStandalone(run, { handoff, contract, candidate }, purpose) {
    const scope = await standaloneScope(handoff);
    const inventory = await standaloneObserved('the contract inventory of the baseline', service =>
      service.observeContractInventory({ run, projectId: scope.projectId, repository: scope.repository, commitSha: contract.baselineSha, purpose }));
    checkContractInventory(inventory, { ...scope, commitSha: contract.baselineSha, purpose: 'the current target' });
    const change = await standaloneObserved('the change observation', service => service.observeChange({ run,
      pr: { repository: candidate.repository, pullNumber: candidate.pullNumber, headSha: candidate.headSha }, baselineSha: contract.baselineSha, purpose }));
    checkStandaloneChangeEvidence(change, { ...scope, contract, candidate });
  }
  /**
   * Trusted evidence for a standalone maintenance transition. The admission re-observes the inventory the
   * PE reviewed and binds it; implementation records the observed diff. Both are kept on the run.
   */
  async function maintenanceStandaloneEvidence(run, adapter, capabilities, { action, nodeId, outcome, artifacts, grooming, record }) {
    const admitting = action === 'decide' && nodeId === 'admit-maintenance' && outcome === 'admit';
    const implementing = action === 'submit' && nodeId === 'implement-maintenance';
    if (!(admitting || implementing)) return {};
    const contract = adapter.artifact('maintenance_contract');
    if (!isStandaloneMaintenance(contract)) return {};
    requireGroomingCapability(capabilities, STANDALONE_MAINTENANCE.capability);
    const handoff = validateGroomingHandoff(run.input.grooming_handoff);
    const scope = await standaloneScope(handoff);
    if (admitting) {
      const digest = grooming?.standalone?.applicabilityDigest;
      const recalled = typeof digest === 'string'
        ? await standaloneObserved('the inventory the PE reviewed', service => service.recallContractInventory({ run, commitSha: contract.baselineSha, digest })) : null;
      if (!recalled || groomingDigest(recalled) !== digest)
        throw new GroomingBlocked('standalone_maintenance_evidence_missing', 'The PE must approve a contract inventory the host observed: ask the host to observe the baseline ' + contract.baselineSha +
          ' and cite the digest of the returned inventory in grooming.standalone.applicabilityDigest.');
      const live = await standaloneObserved('the contract inventory of the baseline', service =>
        service.observeContractInventory({ run, projectId: scope.projectId, repository: scope.repository, commitSha: contract.baselineSha, purpose: 'standalone-admission' }));
      if (inventoryCore(live) !== inventoryCore(recalled))
        throw new GroomingBlocked('standalone_maintenance_evidence_mismatch', 'The contracts governing ' + scope.repository + ' changed since the PE reviewed the inventory. Observe and review it again.');
      record.grooming = { hostObserved: { contractInventory: recalled } };
      return { standalone: { maxAgeHours: scope.maxAgeHours, applicability: recalled } };
    }
    const candidate = artifacts.maintenance_candidate;
    if (!isObject(candidate) || !present(candidate.headSha) || !present(candidate.repository) || !Number.isSafeInteger(candidate.pullNumber)) return {};
    const change = await standaloneObserved('the change observation', service => service.observeChange({ run,
      pr: { repository: candidate.repository, pullNumber: candidate.pullNumber, headSha: candidate.headSha }, baselineSha: contract.baselineSha, purpose: 'maintenance-implementation' }));
    record.output = { groomingStandalone: { change } };
    return { standalone: { maxAgeHours: scope.maxAgeHours, change } };
  }
  // The graph-level capabilities every grooming transition needs, at admission, resume and recovery.
  function requireGroomingGraphCapabilities(capabilities, graphId, request) {
    requireGroomingCapability(capabilities, 'grooming-audit');
    if (graphId === MAINTENANCE_WORKFLOW || request?.auditIntent === 'audit-and-remediate') requireGroomingCapability(capabilities, 'grooming-remediation');
    if (graphId === MAINTENANCE_WORKFLOW) requireGroomingCapability(capabilities, 'maintenance-admission');
  }
  // Core deduplicates startRun by key even if the process stops before run-link is appended.
  const offerStartKey = offer => 'grooming-offer:' + offer.offerId;
  const groomingLedgerKey = input => input.grooming_request
    ? { projectId: input.grooming_request.projectId, repository: input.grooming_request.repository }
    : { projectId: input.grooming_handoff?.origin?.projectId, repository: input.grooming_handoff?.origin?.repository };
  // Append only events the ledger does not hold yet. A retried transition reproduces the same
  // event IDs; a replay at a later time is a no-op and a changed body is a conflict.
  async function appendGroomingLedger(key, events, expectedRevision) {
    const ledger = groomingService('groomingLedger');
    const current = await ledger.read(key);
    const pending = unrecordedLedgerEvents(current, events);
    if (pending.length) await ledger.append(key, pending, expectedRevision ?? current.revision);
    return pending;
  }
  async function groomingRun(run, pending = {}) {
    const producers = new Map(run.graph.nodes.flatMap(node => (node.produces ?? []).map(kind => [kind, node.id])));
    const nodeOf = new Map(Object.entries(run.nodeStates ?? {}).flatMap(([id, state]) => (state.attempts ?? []).filter(a => a.decisionId).map(a => [a.decisionId, id])));
    const rows = run.id ? await engine.listDecisions({ runId: run.id }) : [];
    return groomingRunAdapter({
      graphId: run.graph.id, runId: run.id, mode: run.mode, now: new Date().toISOString(), input: run.input,
      artifacts: kind => pending[kind] ?? (producers.has(kind) ? latestPayload(run, producers.get(kind), kind) ?? undefined : undefined),
      authors: nodeId => { const actor = run.nodeStates?.[nodeId]?.attempts?.at(-1)?.actor; return actor && { id: actor.id, session: actor.executionId }; },
      decisions: rows.filter(row => row.status !== 'superseded').map(row => ({ id: row.id, nodeId: row.nodeId ?? nodeOf.get(row.id), outcome: row.outcome,
        actor: row.actor?.id, session: row.actor?.executionId, kind: row.actor?.kind, roles: row.actor?.roles, grooming: row.grooming })).filter(row => row.nodeId),
    });
  }
  // Event IDs come from the persisted run: the decision ID and attempt count it recorded, and
  // the time of that attempt. A retry therefore reproduces the same events.
  async function appendGroomingEvents(runId, transition) {
    const run = await engine.getRun(runId);
    if (!run || run.graph.id !== GROOMING_WORKFLOW) return;
    const attempts = transition.nodeId ? run.nodeStates?.[transition.nodeId]?.attempts ?? [] : [];
    const last = attempts.at(-1);
    const decisionId = transition.action === 'decide' ? (last?.decisionId ?? transition.decisionId) : undefined;
    if (transition.action === 'decide' && !decisionId) throw new Error('The engine did not record a decision ID for ' + transition.nodeId + '. Run grooming sync after it is available.');
    const at = [last?.completedAt, last?.decidedAt, last?.submittedAt, last?.createdAt, run.createdAt, run.startedAt]
      .find(value => typeof value === 'string' && /Z$|[+-]\d\d:\d\d$/.test(value)) ?? new Date().toISOString();
    const events = groomingLedgerEvents(await groomingRun(run), { ...transition, decisionId, attempt: transition.action === 'submit' ? attempts.length : undefined, at });
    if (events.length) await appendGroomingLedger(groomingLedgerKey(run.input), events);
  }
  // A carried handoff is checked against the source run's own handoff record and the ledger.
  async function verifyCarriedHandoff(handoff, destination) {
    const checked = validateGroomingHandoff(handoff);
    const source = await engine.getRun(checked.origin.sourceRunId);
    const units = source && source.graph?.id === GROOMING_WORKFLOW ? latestPayload(source, 'handoff', 'grooming_handoffs')?.units : undefined;
    const ledger = await groomingService('groomingLedger').read({ projectId: checked.origin.projectId, repository: checked.origin.repository });
    const verified = verifyHandoffSource({ handoff: checked, destination, ledger, now: new Date().toISOString(),
      source: source && { graphId: source.graph?.id, runId: source.id, units } });
    return { ...verified, source, handoff: checked };
  }
  const sourceSettings = source => validateGroomingRequest(source.input.grooming_request).settings;
  // Fresh host-observed revalidation of the handed-off batch. Anything but retain blocks.
  async function observeHandoffBatch(source, handoff, purpose, extra = {}) {
    const rows = await groomingService('groomingObservations')({ run: source, batchIds: [handoff.delivery.batchId], handoff, purpose, ...extra });
    const row = Array.isArray(rows) ? rows.find(r => r?.batchId === handoff.delivery.batchId) : undefined;
    if (!row) throw new GroomingBlocked('grooming_observation_missing', 'The host did not observe batch ' + handoff.delivery.batchId + ' for ' + purpose);
    return { row, assessment: assessRevalidation(row.facts, { settings: sourceSettings(source), now: new Date().toISOString() }) };
  }
  // Pull requests bound to grooming work. A host without grooming remediation has none.
  async function groomingBindingsFor(pr) {
    if (!pr || typeof services?.groomingCapabilities !== 'function') return [];
    const capabilities = await groomingCapabilities();
    if (!capabilities['grooming-remediation']?.enabled && !services.groomingPrBindings) return [];
    const rows = await groomingService('groomingPrBindings')({ repository: pr.repository, pullNumber: pr.pullNumber });
    if (!Array.isArray(rows)) throw new Error('services.groomingPrBindings must return a list');
    return rows;
  }
  const carriesGrooming = run => run.input?.grooming_handoff !== undefined && !isGroomingGraph(run.graph.id);
  const runPullRequest = run => run.input?.pr_head && { repository: run.input.pr_head.repository, pullNumber: run.input.pr_head.pullNumber, headSha: run.input.pr_head.headSha };
  async function checkGroomingStart(args, actor) {
    const capabilities = await groomingCapabilities();
    requireGroomingGraphCapabilities(capabilities, args.graphId, args.input?.grooming_request);
    const adapter = groomingRunAdapter({ graphId: args.graphId, runId: args.runId, mode: args.mode, now: new Date().toISOString(), input: args.input,
      artifacts: () => undefined, authors: () => undefined, decisions: [] });
    let ledger;
    if (args.graphId === GROOMING_WORKFLOW) {
      const { request } = groomingStartCheck({ graphId: args.graphId, request: args.input?.grooming_request, actor, mode: args.mode });
      ledger = await groomingService('groomingLedger').read(groomingLedgerKey(args.input));
      if (request.settingsAuthority.changed.length) {
        const verified = await groomingService('verifyGroomingSettingsChange')({ change: request.settingsChange, projectId: request.projectId,
          repository: request.repository, requestedBy: actor.id, authority: settingsChangeAuthority(request.previousSettings ?? {}, request.settings) });
        if (!verified?.pe?.roles?.includes('principal-engineer') || verified.pe.id !== request.settingsChange.decisions.pe.actor ||
            (request.settingsAuthority.requiresHuman && (verified?.owner?.kind !== 'human' || verified.owner.id !== request.settingsChange.decisions.owner.actor)))
          throw new Error('Grooming settings need authenticated PE and, where required, human owner decisions');
      }
      if (request.linkedReport) {
        const source = await engine.getRun(request.linkedReport.runId);
        const reviewed = source && latestPayload(source, 'publish-reviewed-report', 'reviewed_grooming_report');
        if (!source || source.graph.id !== GROOMING_WORKFLOW || source.status !== 'completed' || !reviewed ||
            groomingDigest(reviewed) !== request.linkedReport.reportDigest || source.mode !== request.linkedReport.originalMode ||
            !sameProject(source.input.grooming_request, request) || source.input.grooming_request.repository !== request.repository ||
            (source.input.grooming_request.auditIntent ?? 'audit-only') !== request.linkedReport.originalIntent)
          throw new Error('Linked selection must cite a completed same-project grooming report and its original mode');
      }
      if (request.source?.kind === 'architecture-offer') {
        // Only answerGroomingOffer starts an offer run, after it claimed the offer.
        const state = foldLedger(ledger);
        const offer = state.offers[request.source.offerId];
        const claim = offer?.answers.find(a => a.result.status === 'starting');
        if (!offer || !claim || offer.architectureRunId !== request.source.architectureRunId || offer.status !== 'starting' ||
            actor.kind !== 'human' || actor.id !== claim.operatorId || request.auditIntent !== 'audit-only' ||
            request.source.decisionId !== offer.decisionId || stableJson(request.scope) !== stableJson(claim.result.scope) ||
            request.baselineSha !== claim.baselineSha || (args.mode ?? 'manual') !== claim.mode ||
            args.idempotencyKey !== offerStartKey(offer) ||
            state.runs.some(r => r.source?.kind === 'architecture-offer' && r.source.offerId === request.source.offerId))
          throw new Error('Start from an offer only through answerGroomingOffer');
      }
    } else {
      requireGroomingCapability(capabilities, 'grooming-remediation');
      if (!actor.roles.includes('principal-engineer') && !(actor.kind === 'human' && actor.roles.includes('human-owner')))
        throw new Error('maintenance-change starts by the PE or the human owner after approval revalidation');
      const { source, handoff } = await verifyCarriedHandoff(args.input?.grooming_handoff, MAINTENANCE_WORKFLOW);
      checkDownstreamStarter(handoff, actor);
      const { assessment } = await observeHandoffBatch(source, handoff, 'downstream-admission');
      if (assessment.outcome !== 'retain') throw new GroomingBlocked('grooming_revalidation_failed', 'Revalidation of ' + handoff.delivery.batchId + ' recorded ' + assessment.outcome + ': ' + assessment.reasons.join('; '));
    }
    checkGroomingTransition(adapter, { action: 'start', capabilities, actor, ledger });
  }
  /**
   * Admission of grooming work into an ordinary downstream graph. A carried handoff must match
   * the source run and ledger, be current and be accepted by an authorized starter. A pull
   * request already bound to grooming work cannot start without its handoff.
   */
  async function checkDownstreamStart(args, actor) {
    const input = args.input ?? {};
    const pr = input.pr_head && { repository: input.pr_head.repository, pullNumber: input.pr_head.pullNumber };
    if (input.grooming_handoff === undefined) {
      if (input.maintenance_admission_receipt !== undefined) throw new Error('maintenance_admission_receipt needs the grooming_handoff it was admitted under');
      if (input.standalone_maintenance_admission !== undefined) throw new Error('standalone_maintenance_admission needs the grooming_handoff it was admitted under');
      checkPrBinding(await groomingBindingsFor(pr), { ...pr, handoff: undefined });
      return null;
    }
    if (!groomingDestinations.includes(args.graphId)) throw new Error(args.graphId + ' does not accept grooming work');
    const capabilities = await groomingCapabilities();
    requireGroomingCapability(capabilities, 'grooming-remediation');
    requireGroomingCapability(capabilities, 'downstream-grooming-enforcement');
    const verified = await verifyDownstreamSource(input, args.graphId, undefined, args.graphVersion);
    checkDownstreamStarter(verified.handoff, actor, args.graphId);
    const { assessment } = await observeHandoffBatch(verified.source, verified.handoff, 'downstream-admission');
    if (assessment.outcome !== 'retain') throw new GroomingBlocked('grooming_revalidation_failed', 'Revalidation of ' + verified.handoff.delivery.batchId + ' recorded ' + assessment.outcome + ': ' + assessment.reasons.join('; '));
    // The standalone path starts only on a fresh observation of the contracts and of the candidate.
    if (verified.standalone) await checkCurrentStandalone({ graph: { id: args.graphId, version: args.graphVersion }, input }, verified, 'verification-start');
    if (pr) checkPrBinding(await groomingBindingsFor(pr), { ...pr, handoff: verified.handoff });
    return verified;
  }
  // A maintenance handoff names the first receiver. Its verification successor
  // must also prove the intervening admission against the exact candidate.
  async function verifyDownstreamSource(input, destination, runId, graphVersion) {
    const receipt = input.maintenance_admission_receipt;
    const carried = input.standalone_maintenance_admission;
    if (carried !== undefined) {
      requireGroomingCapability(await groomingCapabilities(), STANDALONE_MAINTENANCE.capability);
      if (receipt === undefined) throw new Error('standalone_maintenance_admission needs its maintenance_admission_receipt');
    }
    if (receipt === undefined) return verifyCarriedHandoff(input.grooming_handoff, destination);
    if (destination !== 'verification') throw new Error('Only verification accepts a maintenance_admission_receipt');
    requireGroomingCapability(await groomingCapabilities(), 'maintenance-admission');
    const verified = await verifyCarriedHandoff(input.grooming_handoff, MAINTENANCE_WORKFLOW);
    const { receipt: expected, standalone, contract, candidate } = await expectedMaintenance(receipt?.maintenanceRunId, runId);
    if (expected.handoffDigest !== groomingDigest(verified.handoff)) throw new Error('The maintenance run was admitted under another grooming handoff');
    checkMaintenanceAdmissionReceipt(receipt, expected, input.pr_head);
    if (!standalone) {
      if (carried !== undefined) throw new Error('Only a standalone maintenance contract can supply standalone_maintenance_admission');
      return verified;
    }
    // The standalone path is a rare exception to the contract pins of verification: it exists only
    // for verification@0.1.12 or 0.1.13 with exactly the admission this host rebuilt, empty pins and nothing else.
    requireGroomingCapability(await groomingCapabilities(), STANDALONE_MAINTENANCE.capability);
    if (destination !== 'verification' || !['0.1.12', '0.1.13'].includes(graphVersion)) throw new Error('Standalone maintenance requires verification@0.1.12 or 0.1.13');
    checkStandaloneMaintenanceAdmission(carried, standalone);
    validateStandaloneVerificationInputs(input);
    const scenarios = input.verification_scope?.expectedScenarios ?? [];
    const missing = [...expected.acceptanceIds, ...expected.regressionChecks].filter(id => !scenarios.includes(id));
    if (missing.length) throw new Error('The verification scope must verify every admitted acceptance ID and regression check: ' + missing.join(', '));
    return { ...verified, standalone, contract, candidate };
  }
  // Build the admission receipt from the maintenance-change run's own records.
  // For a standalone contract this also rebuilds the standalone admission from what the host recorded:
  // the inventory the PE's admission was bound to and the change observed at implementation.
  async function expectedMaintenance(maintenanceRunId, verificationRunId) {
    const maintenance = typeof maintenanceRunId === 'string' && await engine.getRun(maintenanceRunId);
    if (!maintenance || maintenance.packId !== 'adlc' || maintenance.graph.id !== MAINTENANCE_WORKFLOW)
      throw new Error('maintenance_admission_receipt must cite a maintenance-change run on this host');
    const adapter = await groomingRun(maintenance);
    if (isStandaloneMaintenance(adapter.artifact('maintenance_contract')))
      requireGroomingCapability(await groomingCapabilities(), STANDALONE_MAINTENANCE.capability);
    const route = adapter.decision('verify-maintenance');
    if (['paused', 'stopped', 'failed', 'cancelled'].includes(maintenance.status) ||
        (maintenance.nodeStates['verify-maintenance']?.status === 'completed' &&
          (!verificationRunId || route?.outcome !== 'verification-requested' || route.grooming?.verificationRunRef !== verificationRunId)))
      throw new Error('Maintenance is inactive or was routed to a different verification run');
    const contract = adapter.artifact('maintenance_contract'), admission = adapter.decision('admit-maintenance'), candidate = adapter.artifact('maintenance_candidate');
    const receipt = maintenanceAdmissionReceipt({ maintenanceRun: { graphId: maintenance.graph.id, runId: maintenance.id },
      handoff: maintenance.input.grooming_handoff, contract, admission, candidate });
    if (!isStandaloneMaintenance(contract)) return { receipt };
    const applicability = admission.grooming?.hostObserved?.contractInventory;
    const change = maintenance.nodeStates['implement-maintenance']?.attempts?.at(-1)?.output?.groomingStandalone?.change;
    return { receipt, contract, candidate, standalone: standaloneMaintenanceAdmission({ receipt, contract, admission, applicability, change }) };
  }
  async function recordDownstreamStart(started, args, actor, verified) {
    const runId = started?.id ?? started?.runId;
    if (!verified || !runId) return;
    const input = args.input;
    const at = new Date().toISOString();
    const events = downstreamReceiptEvents({ handoff: verified.handoff, workRef: verified.workRef, runId, graphId: args.graphId,
      actor, at, pr: input.pr_head && { repository: input.pr_head.repository, pullNumber: input.pr_head.pullNumber } });
    if (input.maintenance_admission_receipt) events.push({ type: 'maintenance-admission', eventId: 'maintenance-admission:' + input.maintenance_admission_receipt.receiptId + ':' + runId,
      at, record: { ...input.maintenance_admission_receipt, verificationRunId: runId } });
    await appendGroomingLedger(groomingLedgerKey(input), events);
  }
  /**
   * The grooming checks at G5 and immediately before the merge write: current handoff, fresh
   * host observations, the exact-head PE review receipt and verified risk. Returns the merge
   * path; `grant` and `syncs` are only supplied on the delegated path.
   */
  async function groomingMergeAssessment(run, { grant, syncs, host } = {}) {
    const pr = runPullRequest(run);
    if (!pr) throw new Error('Grooming merge checks need the run pull request head');
    const verified = await verifyDownstreamSource(run.input, run.graph.id, run.id, run.graph.version);
    const { source, handoff } = verified;
    // Standalone work needs its own fresh observation each time: G5, request-merge and the final write.
    if (verified.standalone) {
      try { await checkCurrentStandalone(run, verified, 'merge'); }
      catch (error) { return { path: 'blocked', reasons: [error.message] }; }
    }
    let row, assessment;
    try { ({ row, assessment } = await observeHandoffBatch(source, handoff, 'merge', { pr })); }
    catch (error) { return { path: 'blocked', reasons: [error.message] }; }
    const evidence = row.facts?.externalEvidence ?? {};
    const receipt = await groomingService('resolveGroomingPeReviewReceipt')({ handoff, ...pr, runId: run.id });
    const context = latestPayload(run, 'prepare-g5', 'merge_context');
    const level = context?.riskLevel ?? context?.risk?.riskLevel;
    const authors = [context?.authorAgentId ?? context?.risk?.authorAgentId].filter(Boolean).map(id => ({ id }));
    const result = groomingMergePath({ handoff, peReceipt: receipt, grant, syncs, host, group: row.group, now: new Date().toISOString(), settings: sourceSettings(source), authors, ...pr,
      verification: level ? { status: 'rated', level, headSha: pr.headSha, neverAutoMerge: Array.isArray(context?.neverAutoMerge) ? context.neverAutoMerge.length > 0 : context?.neverAutoMerge === true } : undefined,
      liveChecks: { ran: true, revalidation: assessment.outcome === 'retain' ? 'retain' : assessment.outcome + ': ' + assessment.reasons.join('; '),
        externalEvidenceAt: evidence.observedAt, freshBeforeWrite: true, newCaller: (evidence.newCallers ?? []).length > 0,
        protectionActive: evidence.protectionRestored === true, flagChanged: evidence.flagChanged === true } });
    return { ...result, effective: level && highestRisk(handoff.risk.effective, level), receiptId: receipt?.id ?? receipt?.executionId, handoff };
  }
  /**
   * Every transition of a run carrying grooming work repeats the handoff checks, so a resumed
   * run rejects a stale, superseded or revoked approval. G5 and the merge request also need the
   * exact-head PE receipt and fresh observations. Runs without a handoff only check bindings.
   */
  async function checkDownstreamTransition(run, nodeId, { action, outcome, actor, payloads = {} }) {
    const pr = runPullRequest(run);
    const mergeStep = (action === 'decide' && nodeId === 'g5' && outcome === 'accept') || (action === 'submit' && nodeId === 'request-merge');
    if (!carriesGrooming(run)) {
      const prs = [pr, ...Object.values(payloads).filter(p => p && typeof p.repository === 'string' && Number.isSafeInteger(p.pullNumber))].filter(Boolean);
      if (mergeStep || prs.length > (pr ? 1 : 0))
        for (const item of prs) checkPrBinding(await groomingBindingsFor(item), { repository: item.repository, pullNumber: item.pullNumber, handoff: undefined });
      return undefined;
    }
    const capabilities = await groomingCapabilities();
    requireGroomingCapability(capabilities, 'grooming-remediation');
    requireGroomingCapability(capabilities, 'downstream-grooming-enforcement');
    const verified = await verifyDownstreamSource(run.input, run.graph.id, run.id, run.graph.version);
    const bound = Object.values(payloads).filter(p => p && typeof p.repository === 'string' && Number.isSafeInteger(p.pullNumber));
    for (const item of bound) checkPrBinding(await groomingBindingsFor(item), { repository: item.repository, pullNumber: item.pullNumber, handoff: verified.handoff });
    if (!mergeStep) return { verified, bound };
    const merge = await groomingMergeAssessment(run);
    if (merge.path === 'blocked') throw new GroomingBlocked('grooming_merge_blocked', 'Grooming merge checks block this head: ' + merge.reasons.join('; '));
    const g5 = action === 'decide' ? actor : (await engine.listDecisions({ runId: run.id })).find(row => row.id === run.nodeStates.g5?.attempts?.at(-1)?.decisionId)?.actor;
    if (merge.effective === 'high' && !(g5?.kind === 'human' && g5.roles?.includes('human-owner')))
      throw new Error('High-risk grooming work needs the human owner to confirm this exact head at G5');
    return { verified, bound, merge };
  }
  async function recordDownstreamTransition(run, checked) {
    if (!checked?.bound?.length) return;
    const at = new Date().toISOString();
    await appendGroomingLedger(groomingLedgerKey(run.input), checked.bound.map(pr =>
      prBindingEvent({ handoff: checked.verified.handoff, workRef: checked.verified.workRef, runId: run.id, at, pr })));
  }
  // `record` collects what the host itself observed and must persist with the transition:
  // record.grooming joins the decision, record.output joins the node output.
  async function checkGroomingNode(run, nodeId, { action, outcome, artifacts = {}, actor, grooming, record = {} }) {
    // Observations the host recorded are never taken from a caller.
    if (action === 'decide' && isObject(grooming) && Object.hasOwn(grooming, 'hostObserved')) {
      const { hostObserved: _caller, ...rest } = grooming;
      grooming = rest;
    }
    const capabilities = await groomingCapabilities();
    requireGroomingGraphCapabilities(capabilities, run.graph.id, run.input?.grooming_request);
    let adapter = await groomingRun(run, artifacts);
    const ledger = action === 'submit' && ['confirm', 'prevent-recurrence', 'load-linked-report'].includes(nodeId)
      ? await groomingService('groomingLedger').read(groomingLedgerKey(run.input)) : undefined;
    if (action === 'decide' && run.graph.id === GROOMING_WORKFLOW && nodeId === 'revalidate-approval') {
      // The host observes the facts; the recording actor cannot supply them.
      const observed = await groomingService('groomingObservations')({ run, batchIds: revalidationBatches(adapter) });
      adapter = { ...adapter, now: new Date().toISOString() };
      grooming = { revalidations: observed.map(row => ({ batchId: row.batchId, facts: row.facts,
        outcome: assessRevalidation(row.facts, { settings: adapter.request().settings, now: adapter.now }).outcome })) };
    }
    if (run.graph.id === MAINTENANCE_WORKFLOW) {
      // Resume and every later step re-verify the handoff against the source run and ledger.
      await verifyCarriedHandoff(run.input.grooming_handoff, MAINTENANCE_WORKFLOW);
      if (action === 'decide' && nodeId === 'verify-maintenance' && outcome === 'verification-requested') {
        requireGroomingCapability(capabilities, 'maintenance-admission');
        const { receipt: expected, standalone } = await expectedMaintenance(run.id);
        const verification = await engine.getRun(grooming?.verificationRunRef);
        if (!verification || verification.graph.id !== 'verification' ||
            stableJson(verification.input?.maintenance_admission_receipt) !== stableJson(expected) ||
            stableJson(verification.input?.standalone_maintenance_admission ?? null) !== stableJson(standalone ?? null) ||
            groomingDigest(verification.input?.grooming_handoff) !== expected.handoffDigest)
          throw new Error('verificationRunRef must name a verification run started with this maintenance admission receipt');
      }
    }
    const evidence = run.graph.id === MAINTENANCE_WORKFLOW
      ? await maintenanceStandaloneEvidence(run, adapter, capabilities, { action, nodeId, outcome, artifacts, grooming, record }) : {};
    checkGroomingTransition(adapter, { action, nodeId, outcome, artifacts, ledger, capabilities, evidence,
      actor: actor && { id: actor.id, session: actor.executionId },
      decision: action === 'decide' ? { actor: { id: actor.id, session: actor.executionId, kind: actor.kind, roles: actor.roles }, grooming } : undefined });
    return record.grooming ? { ...grooming, ...record.grooming } : grooming;
  }
  return Object.freeze({
    schedulingKernel,
    // A committed decision may have outlived an interrupted ledger append.
    // Only replay the recorded facts of the current attempt.
    async reconcileGroomingRevalidation({ runId, decisionId }) {
      const run = await engine.getRun(runId);
      const nodeId = 'revalidate-approval';
      requireGroomingCapability(await groomingCapabilities(), 'grooming-remediation');
      if (!decisionId || run?.graph.id !== GROOMING_WORKFLOW ||
          run.nodeStates[nodeId]?.attempts?.at(-1)?.decisionId !== decisionId)
        throw new Error('The grooming revalidation attempt is no longer current');
      await appendGroomingEvents(runId, { action: 'decide', nodeId, decisionId });
    },
    /** Persist one grooming offer for a completed architecture-improvement run. Replays return the same offer. */
    async recordArchitectureCompletion({ runId }) {
      const run = await engine.getRun(runId);
      if (!run || run.packId !== 'adlc' || run.graph.id !== 'architecture-improvement' || run.status !== 'completed') return null;
      // An inactive offer capability leaves the architecture run as it was: no offer and no ledger write.
      if (typeof services?.groomingCapabilities !== 'function' || !groomingCapabilityActive(await groomingCapabilities(), 'architecture-grooming-offer')) return null;
      const ledger = groomingService('groomingLedger');
      const document = await ledger.read({ projectId: run.input.projectId, repository: run.input.repository });
      const key = { projectId: document.projectId, repository: document.repository };
      const terminal = Object.entries(run.nodeStates).filter(([id, s]) => ['architecture-work-authorized', 'architecture-work-held'].includes(id) && s.status === 'completed').map(([nodeId]) => ({ nodeId }));
      const decisionId = run.nodeStates['authorize-tech-debt']?.attempts?.at(-1)?.decisionId ?? null;
      const createdAt = [run.completedAt, run.updatedAt].find(value => typeof value === 'string' && /Z$|[+-]\d\d:\d\d$/.test(value)) ?? new Date().toISOString();
      const offer = planArchitectureOffer({ ...key, now: createdAt, run: { id: run.id, graphId: run.graph.id, ends: terminal, decisionId } });
      if (!offer) return null;
      const existing = foldLedger(document).offers[offer.offerId];
      if (existing) return existing;
      await appendGroomingLedger(key, [{ type: 'architecture-offer', eventId: offer.offerId, at: offer.createdAt, offer }]);
      return foldLedger(await ledger.read(key)).offers[offer.offerId] ?? offer;
    },
    /**
     * Apply an authenticated human operator answer to a grooming offer. A starting answer first
     * claims the offer (status `starting`) against the read ledger revision, then starts the run,
     * then records `started` with the real run ID. A retry of the same answer resumes from the
     * claim and reuses a run the ledger already links to the offer, so a failed start is retried
     * instead of being reported as started, and concurrent answers cannot start two runs.
     */
    async answerGroomingOffer({ projectId, repository, offerId, answer, actor: claimedActor, start }) {
      const actor = await trustedActor(claimedActor, { operation: 'answerGroomingOffer', offerId });
      if (actor.kind !== 'human') throw new Error('Only the human operator can answer a grooming offer');
      requireGroomingCapability(await groomingCapabilities(), 'architecture-grooming-offer');
      if (!answer || typeof answer.answerId !== 'string' || !answer.answerId.trim()) throw new Error('Offer answer needs answerId');
      const key = { projectId, repository };
      const ledger = groomingService('groomingLedger');
      const document = await ledger.read(key);
      const state = foldLedger(document);
      const offer = state.offers[offerId];
      if (!offer) throw new Error('Unknown grooming offer');
      const linkedRun = () => state.runs.find(r => r.source?.kind === 'architecture-offer' && r.source.offerId === offerId);
      const claim = offer.answers.find(a => a.answerId === answer.answerId);
      const finish = async (scope, answers) => {
        const reserved = answers.find(a => a.answerId === answer.answerId);
        if (reserved?.operatorId !== actor.id) throw new Error('Only the operator who claimed the offer may resume its launch');
        let runId = linkedRun()?.runId;
        if (!runId) {
          if (!start) throw new Error('Pass start to begin the claimed grooming review');
          const { launch, ...options } = start;
          const args = { ...options, actor: claimedActor, packId: 'adlc', graphId: GROOMING_WORKFLOW,
            mode: reserved.mode, idempotencyKey: offerStartKey(offer),
            input: { ...options.input, grooming_request: { kind: 'grooming-request', version: 1, projectId, repository, scope,
              baselineSha: reserved.baselineSha, auditIntent: 'audit-only', requestedBy: 'human-owner',
              previousSettings: reserved.settings, settings: reserved.settings,
              source: { kind: 'architecture-offer', offerId, architectureRunId: offer.architectureRunId, decisionId: offer.decisionId } } } };
          const started = launch ? await launch(args) : await this.startRun(args);
          runId = started?.id ?? started?.runId;
          if (!runId) throw new Error('The engine did not return the started run ID');
        }
        const persisted = await engine.getRun(runId);
        const request = persisted?.input?.grooming_request;
        if (persisted?.graph?.id !== GROOMING_WORKFLOW || request?.source?.offerId !== offerId ||
            request.projectId !== projectId || request.repository !== repository || request.auditIntent !== 'audit-only' ||
            request.baselineSha !== reserved.baselineSha || stableJson(request.scope) !== stableJson(scope))
          throw new Error('Started run does not match the claimed grooming offer');
        await appendGroomingEvents(runId, { action: 'start' });
        const result = { status: 'started', runId, scope, auditIntent: 'audit-only' };
        await appendGroomingLedger(key, [{ type: 'offer-answer', eventId: offerId + ':' + answer.answerId + ':started', at: new Date().toISOString(), offerId,
          result: { status: 'started', runId, answers: answers.map(a => a.answerId === answer.answerId ? { ...a, result } : a) } }]);
        return result;
      };
      if (offer.status === 'starting') {
        if (claim?.result?.status !== 'starting') return { status: 'starting', reason: 'Another answer is starting this review' };
        return finish(claim.result.scope, offer.answers);
      }
      const active = await groomingService('activeGroomingReviews')({ projectId, repository });
      const outcome = answerArchitectureOffer(offer, { ...answer, runId: answer.choice === 'continue' ? answer.runId : offerStartKey(offer), operator: { kind: actor.kind, id: actor.id } },
        { activeReviews: active, derivedScope: answer.scope });
      if (outcome.unchanged || outcome.replay) return outcome.result;
      const at = new Date().toISOString();
      if (outcome.result.status !== 'started') {
        await ledger.append(key, [{ type: 'offer-answer', eventId: offerId + ':' + answer.answerId, at, offerId,
          result: { status: outcome.offer.status, ...(outcome.offer.runId && { runId: outcome.offer.runId }), answers: outcome.offer.answers } }], document.revision);
        return outcome.result;
      }
      if (!start) throw new Error('Pass start to begin a grooming review from this offer');
      const mode = start.mode ?? 'manual';
      if (!['manual', 'assisted', 'autonomous'].includes(mode)) throw new Error('Invalid grooming mode');
      const baselineSha = start.input?.grooming_request?.baselineSha ?? answer.baselineSha;
      const settings = state.settings.at(-1)?.to ?? {};
      const { scope } = validateGroomingRequest({ kind: 'grooming-request', version: 1, projectId, repository, baselineSha,
        scope: outcome.result.scope, settings, previousSettings: settings });
      const answers = outcome.offer.answers.map(a => a.answerId === answer.answerId
        ? { ...a, operatorId: actor.id, baselineSha, mode, settings, result: { status: 'starting', scope } } : a);
      // The expected revision makes a concurrent claim fail instead of starting a second run.
      await ledger.append(key, [{ type: 'offer-answer', eventId: offerId + ':' + answer.answerId, at, offerId,
        result: { status: 'starting', answers } }], document.revision);
      const claimed = foldLedger(await ledger.read(key));
      return finish(scope, claimed.offers[offerId].answers);
    },
    // Read only persisted inputs. An inspector never exposes the LE self-review or
    // lets a caller provide the proposed change that is being hashed.
    async inspectGrooming({ runId, projectId, repository }) {
      const run = await engine.getRun(runId);
      const input = run?.input?.grooming_request;
      if (run?.packId !== 'adlc' || run.graph.id !== GROOMING_WORKFLOW || !input ||
          input.projectId !== projectId || input.repository.toLowerCase() !== repository?.toLowerCase())
        throw new Error('Grooming run not found in this project and repository');
      const adapter = await groomingRun(run);
      const reviewed = adapter.artifact('reviewed_grooming_report');
      const linked = adapter.request().linkedReport;
      const selected = selectedBatchIds(adapter);
      const revised = new Set((adapter.artifact('remedy_revision')?.batches ?? []).map(b => b.batchId));
      return { runId, projectId, repository, authorizes: false,
        reportDigest: linked?.reportDigest ?? (reviewed ? groomingDigest(reviewed) : null),
        selectableBatches: linked?.selectedIds ?? reviewed?.selectableBatches ?? [],
        approvalSubjects: Object.fromEntries(selected.filter(id => revised.has(id)).map(id => [id, approvalSubjectDigest(adapter, id)])) };
    },
    /**
     * Grooming merge assessment for the delegated path. Graph calls this from its sync-grant
     * G5 handling with the grant it resolved. The host observes the syncs; delegation applies
     * only when the grooming-merge-delegation capability and all its prerequisites are enabled.
     */
    async assessGroomingMerge({ runId, grant }) {
      const run = await engine.getRun(runId);
      if (!run || run.packId !== 'adlc' || !carriesGrooming(run)) return { path: 'not-grooming', reasons: ['The run carries no grooming handoff'] };
      const capabilities = await groomingCapabilities();
      requireGroomingCapability(capabilities, 'grooming-remediation');
      requireGroomingCapability(capabilities, 'downstream-grooming-enforcement');
      const delegation = capabilities['grooming-merge-delegation'] ?? {};
      if (!grant || !delegation.enabled) return groomingMergeAssessment(run);
      const pr = runPullRequest(run);
      const syncs = await groomingService('observeProtectedInputs')({ run, ...pr, grant });
      return groomingMergeAssessment(run, { grant, syncs, host: { delegation: true, migration041: delegation.migration041 === true,
        branchSync: delegation.branchSync === true, delegationOptIn: delegation.delegationOptIn === true, groomingChecksOnDelegatedPath: delegation.groomingChecksOnDelegatedPath === true } });
    },
    /** Artifacts a grooming node may see. le_self_review stays hidden until pe_first_assessment. */
    groomingVisibleArtifacts(run, nodeId) {
      const hidden = run.graph.id === GROOMING_WORKFLOW && run.nodeStates?.['first-assessment']?.status !== 'completed' ? ['le_self_review'] : [];
      return { nodeId, hidden, freshContext: nodeId === 'first-assessment' };
    },
    async verifyUnitExecution(request) {
      if (typeof services?.verifyUnitExecution !== 'function') throw new Error('Trusted verifyUnitExecution service is required');
      return services.verifyUnitExecution(request);
    },
    validateArtifact,
    validateRun,
    async startRun(args) {
      if(args.packId!=='adlc') throw new Error('ADLC packId is required');
      if (args.packVersion && args.packVersion !== pack.version) throw new Error('Select the ADLC host adapter for the requested pack version');
      const actor=await trustedActor(args.actor,{operation:'startRun',graphId:args.graphId});
      const { admission: _callerAdmission, ...request } = args;
      const intake = ['request-triage', 'product-discovery'].includes(args.graphId);
      const floor = intake && args.input?.projectId && (await projectConfig(args)).intakeReviewRisk;
      const verifiedIntakeRisk = floor ? { floor } : undefined;
      request.graphVersion ??= targetEntryVersion(pack, args.graphId, args.input, { verifiedIntakeRisk });
      const graph = pack.graphs.find(item => item.id === args.graphId &&
        (request.graphVersion === undefined || item.version === request.graphVersion));
      if (!graph) throw new Error('Graph not found in pinned Pack');
      ticketAcceptanceEnabled(graph, args.input?.ticketAcceptance);
      readinessIndex(graph, args.input);
      const target = { graph };
      if (automatedMerge(target)) request.mode = automationMode(args.mode, await projectConfig(args));
      if (pinnedTechnicalRun(target)) {
        // A standalone maintenance admission stands in for the pins of verification@0.1.12 or 0.1.13 only. It is proven
        // against the maintenance run and the trusted observations before the run starts (checkDownstreamStart).
        if (args.input?.standalone_maintenance_admission !== undefined && args.graphId === 'verification' && ['0.1.12', '0.1.13'].includes(graph.version))
          validateStandaloneVerificationInputs(args.input);
        else validateTechnicalInputs(args.graphId, args.input);
        if (args.graphId === 'implementation') {
          const receipt = args.input.contract_merge_receipt;
          const committed = (await engine.getAudit()).some(event => event.kind === 'contract.merged' &&
            sameProject(event, args.input) && event.section === receipt.section &&
            event.contractId === receipt.contractId && event.mergeCommitSha === receipt.mergeCommitSha &&
            event.supersedes === receipt.supersedes);
          if (!committed) throw new Error('Implementation requires a recorded technical contract merge event');
        }
      }
      if (improvement(target) || retrospective(target)) {
        if (args.mode && args.mode !== 'manual') throw new Error('Improvement and retro require a manual start');
        if (!actor.roles.includes('principal-engineer') && !(actor.kind === 'human' && actor.roles.includes('human-owner'))) {
          throw new Error('Improvement and retro require the PE or owner');
        }
        if (retrospective(target)) technicalValidators.retro_evidence(args.input?.retro_evidence);
      }
      if (architectureDesign(target)) {
        const authorized = technicalValidators.architecture_authorization(args.input.architecture_authorization);
        const source = await engine.getRun(authorized.runId);
        const current = source && latestPayload(source, 'prioritize-tech-debt', 'architecture_authorization');
        const decisions = source ? await engine.listDecisions({ runId: source.id }) : [];
        const decision = decisions.find(row => row.id === authorized.decisionId);
        if (source?.packId !== 'adlc' || !improvement(source) || !sameProject(source.input, args.input) ||
          !current || !decision || decision.status !== 'decided' || decision.outcome !== 'accept' ||
          decision.actor?.kind !== 'agent' || !decision.actor.roles.includes('cto-caio') ||
          source.nodeStates['authorize-tech-debt']?.attempts.at(-1)?.decisionId !== decision.id ||
          decisions.some(row => row.supersedes === decision.id) ||
          stableJson({ ...current, runId: source.id, decisionId: decision.id }) !== stableJson(authorized)) {
          throw new Error('G-T1 requires current, same-project CTO architecture authorization');
        }
      }
      if (args.graphId === 'external-intel-rerank') validateIntelTrigger(args.input?.intel_trigger);
      if (args.graphId === 'incident-intake') {
        const brief = validateIncidentBrief(args.input?.incident_brief);
        const source = await engine.getRun(brief.sourceRunId);
        const producer = brief.sourceGraph === 'release-observation' ? 'release-incident-handoff' : 'record-incident';
        if (source?.status !== 'completed' || source.packId !== 'adlc' || source.graph.id !== brief.sourceGraph ||
            !sameProject(source.input, args.input) || source.input.paperclipCompanyId !== args.input.paperclipCompanyId ||
            stableJson(latestPayload(source, producer, 'incident_brief')) !== stableJson(brief))
          throw new Error('Incident intake needs the current brief from a completed source run in this project');
      }
      if (isGroomingGraph(args.graphId)) {
        await checkGroomingStart({ ...request, graphId: args.graphId }, actor);
        const started = await engine.startRun({ ...request, actor });
        if (args.graphId === GROOMING_WORKFLOW) await appendGroomingEvents(started?.id ?? started?.runId, { action: 'start' });
        return started;
      }
      // Grooming work keeps its authority downstream; a bound PR cannot drop its handoff.
      const groomingAdmission = await checkDownstreamStart({ ...request, graphId: args.graphId }, actor);
      if (args.graphId !== 'small-change') {
        const started = await engine.startRun({ ...request, actor });
        await recordDownstreamStart(started, { ...request, graphId: args.graphId }, actor, groomingAdmission);
        return started;
      }
      if (actor.kind !== 'human' || !actor.roles.includes('human-owner')) throw new Error('Small-change admission requires a human owner');
      const mode = request.mode ?? 'manual';
      if (!(graph.hostAdmission?.modes ?? ['manual']).includes(mode))
        throw new Error('Small-change graph does not support this mode');
      const autonomousApproved = mode === 'autonomous' && (await projectConfig(args)).allowFullAuto === true;
      if (mode === 'autonomous' && !autonomousApproved)
        throw new Error('Autonomous small-change requires explicit owner start and project authorization');
      const admission = await assessSmallChangeAdmission(request, services?.inspectSmallChange, { autonomousApproved });
      return engine.startRun({ ...request, actor, admission });
    },
    async submitNode({runId,nodeId,actor,output={},artifacts=[],payloads={},submissionReview: _callerReview,...rest}) {
      const run=await engine.getRun(runId);
      if(!run||run.packId!=='adlc') throw new Error('ADLC run not found');
      const node=run.graph.nodes.find(item=>item.id===nodeId);
      if(!node) throw new Error(`ADLC node not found: ${nodeId}`);
      actor=await trustedActor(actor,{operation:'submitNode',run,nodeId,node});
      const expectedRunDigest=snapshotDigest(run);
      if(node.type==='decision') throw new Error('Use decideNode for ADLC decisions');
      if(node.type!=='task') {
        if(artifacts.length||Object.keys(payloads).length) throw new Error('Automatic ADLC join/end nodes do not accept artifact payloads');
        return engine.submitNode({runId,nodeId,actor,output,artifacts,...rest,expectedRunDigest});
      }
      if (node.produces?.includes('incident_brief') && payloads.incident_brief &&
          (payloads.incident_brief.sourceRunId !== run.id || payloads.incident_brief.sourceGraph !== run.graph.id))
        throw new Error('Incident brief must bind the producing run and graph');
      const productMethods={};
      const callerArtifacts = artifacts;
      if (nodeId === 'request-merge' && run.graph.id === 'verification' && node.produces?.includes('verification_decision')) {
        const decisionId = run.nodeStates.g5?.attempts.at(-1)?.decisionId;
        const g5 = (await engine.listDecisions({ runId: run.id })).find(row => row.id === decisionId && row.outcome === 'accept');
        const manifest = latestPayload(run, 'verify-head', 'verification_manifest');
        const { repository, pullNumber, headSha } = run.input.pr_head ?? {};
        const context = latestPayload(run, 'prepare-g5', 'merge_context');
        if (run.nodeStates.g5?.outcome !== 'accept' || !g5?.at || !g5?.actor?.id || !manifest)
          throw new Error('Current G5 approval is required to publish a verification decision');
        const derived = {
          id: 'vd-' + g5.id, version: manifest.version, decisionId: g5.id, outcome: 'accept',
          decidedAt: g5.at, decidedBy: g5.actor.id, prHead: { repository, pullNumber, headSha },
          candidateRefs: [{ artifactId: 'pr:' + repository + '#' + pullNumber, version: headSha }],
          manifestRef: { artifactId: manifest.id, version: manifest.version },
          riskLevel: context?.riskLevel, neverAutoMerge: context?.neverAutoMerge,
        };
        if (payloads.verification_decision && stableJson(payloads.verification_decision) !== stableJson(derived))
          throw new Error('Verification decision must match current G5 approval');
        artifacts = [...artifacts.filter(item => item.kind !== 'verification_decision'), {
          kind: 'verification_decision', id: derived.id, version: derived.version,
          digest: createHash('sha256').update(stableJson(derived)).digest('hex'),
        }];
        payloads = { ...payloads, verification_decision: derived };
      }
      for(const kind of node.produces??[]) if(validators[kind]&&!artifacts.some(item=>item.kind===kind)) throw new Error(`Task ${nodeId} must submit its ${kind} artifact through the ADLC wrapper`);
      for(const artifact of artifacts) {
        if(!validators[artifact.kind]) continue;
        const payload=payloads[artifact.kind];
        if(!payload||payload.id!==artifact.id||payload.version!==artifact.version) throw new Error(`Artifact envelope identity differs from ${artifact.kind} payload`);
        productMethods[artifact.kind]=validateArtifact(artifact.kind,payload);
      }
      for(const kind of Object.keys(payloads)) if(validators[kind]&&!artifacts.some(item=>item.kind===kind)) throw new Error(`${kind} payload has no matching artifact envelope`);
      if (nodeId === 'classify-scope' && node.produces.includes('scope_record') && payloads.scope_record) {
        output = { ...output, scope_record: payloads.scope_record };
      }
      if (run.graph.id === 'requirements-baseline' && run.graph.nodes.some(item => item.id === 'judge-peer') &&
          ['candidate-a', 'candidate-b', 'judge', 'judge-peer'].includes(nodeId)) {
        const execution = await services?.getCouncilExecution?.({ nodeId, actor });
        if (!execution || actor.kind !== 'agent' || !actor.executionId) throw new Error('Verify the dispatched arena model and execution');
        for (const id of node.independentOf ?? []) {
          const prior = run.nodeStates[id]?.attempts?.at(-1)?.actor;
          if (!prior || prior.id === actor.id || prior.executionId === actor.executionId)
            throw new Error('Each arena seat needs a separate agent and execution');
        }
        const kind = node.produces[0];
        const value = payloads[kind] ?? output[kind];
        if (nodeId.startsWith('candidate-')) {
          if (typeof value?.text !== 'string' || !value.text.trim()) throw new Error('Submit anonymous draft text');
          output = { [kind]: { text: value.text } };
        } else {
          const peer = nodeId === 'judge-peer';
          const first = run.nodeStates.judge.output;
          const reports = peer ? [first.arena_report, value] : [value];
          const feedback = arenaFeedback(paperclipArenaSource(run), reports);
          const dual = execution.reviewTier === 'P2';
          if (peer && (!dual || first.route !== 'dual')) throw new Error('Missing two-vendor judge assignment');
          output = { [kind]: value, ...(!peer && { route: dual ? 'dual' : 'single' }),
            ...((peer || !dual) && { arenaFeedback: feedback }) };
        }
      }
      await checkProductSubmission(run, nodeId, productMethods, actor);
      await validateTechnicalSubmission(run, nodeId, productMethods, actor);
      if (isGroomingGraph(run.graph.id)) {
        // What the host observed (standalone change evidence) is written by the host only.
        const record = {};
        await checkGroomingNode(run, nodeId, { action: 'submit', artifacts: productMethods, actor, record });
        const { groomingStandalone: _caller, ...callerOutput } = output;
        const submitted = await engine.submitNode({runId,nodeId,actor,output:{...callerOutput,adlcProductMethods:productMethods,...record.output},artifacts,...rest,expectedRunDigest});
        await appendGroomingEvents(runId, { action: 'submit', nodeId });
        return submitted;
      }
      const groomingChecked = await checkDownstreamTransition(run, nodeId, { action: 'submit', actor, payloads: productMethods });
      if (requiresGuardrails(node)) checkGuardrails(rest.evidence, callerArtifacts, node.role, principleIds);
      const submissionReview = run.graph.hostAdmission?.reviewedNodeId === nodeId
        ? await inspectSmallChangeSubmission(run, artifacts, services?.inspectSmallChange)
        : undefined;
      if (implementationCouncil(run.graph) && nodeId === publisher) {
        if (run.nodeStates[nodeId]?.status !== 'pending' || actor.kind !== 'agent' || !actor.roles.includes(node.role) ||
            run.nodeStates['code-council-join']?.status !== 'completed' ||
            !(await engine.getReadyNodes(runId)).some(n => n.id === nodeId)) throw new Error('Council publication is not ready');
        const pr = implementationPull(run), report = reviewedReport(run);
        const receipt = await publishCouncilReview(pr, report, await services.codeCouncilRequest(pr));
        productMethods.code_council_publication = { id: productMethods.code_council_publication.id,
          version: productMethods.code_council_publication.version, ...receipt };
      }
      const submitted = await engine.submitNode({runId,nodeId,actor,output:{...output,adlcProductMethods:productMethods},artifacts,
        ...rest,expectedRunDigest,submissionReview});
      await recordDownstreamTransition(run, groomingChecked);
      return submitted;
    },
    async decideNode({runId,nodeId,actor,outcome,...rest}) {
      const run=await engine.getRun(runId);
      if(!run||run.packId!=='adlc') throw new Error('ADLC run not found');
      actor=await trustedActor(actor,{operation:'decideNode',run,nodeId,outcome});
      if (automatedMerge(run) && nodeId === 'g5' && actor.kind === 'agent' && outcome !== 'human') automationMode(run.mode, await projectConfig(run));
      await validateDecisionRoute(run,nodeId,outcome);
      await validateTechnicalRoute(run,nodeId,outcome,actor,rest.evidence);
      const expectedRunDigest=snapshotDigest(run);
      if (isGroomingGraph(run.graph.id)) {
        // Core must persist rest.grooming on the decision record and return it from listDecisions.
        rest.grooming = await checkGroomingNode(run, nodeId, { action: 'decide', outcome, actor, grooming: rest.grooming });
        const decided = await engine.decideNode({runId,nodeId,actor,outcome,...rest,expectedRunDigest});
        await appendGroomingEvents(runId, { action: 'decide', nodeId, outcome, decisionId: decided?.decisionId ?? decided?.id });
        return decided;
      }
      await checkDownstreamTransition(run, nodeId, { action: 'decide', outcome, actor });
      rest.evidence = withImplementationRisk(run, nodeId, outcome, rest.evidence);
      return engine.decideNode({runId,nodeId,actor,outcome,...rest,expectedRunDigest});
    },
    async resolveHumanGate({runId,nodeId,actor,outcome,...rest}) {
      const run=await engine.getRun(runId);
      if(!run||run.packId!=='adlc') throw new Error('ADLC run not found');
      actor=await trustedActor(actor,{operation:'resolveHumanGate',run,nodeId,outcome});
      await validateDecisionRoute(run,nodeId,outcome);
      await validateTechnicalRoute(run,nodeId,outcome,actor,rest.evidence);
      if (isGroomingGraph(run.graph.id)) {
        rest.grooming = await checkGroomingNode(run, nodeId, { action: 'decide', outcome, actor, grooming: rest.grooming });
        const decided = await engine.resolveHumanGate({runId,nodeId,actor,outcome,...rest,expectedRunDigest:snapshotDigest(run)});
        await appendGroomingEvents(runId, { action: 'decide', nodeId, outcome, decisionId: decided?.decisionId ?? decided?.id });
        return decided;
      }
      await checkDownstreamTransition(run, nodeId, { action: 'decide', outcome, actor });
      rest.evidence = withImplementationRisk(run, nodeId, outcome, rest.evidence);
      const expectedRunDigest=snapshotDigest(run);
      return engine.resolveHumanGate({runId,nodeId,actor,outcome,...rest,expectedRunDigest});
    },
    async recordSelfReview({runId,nodeId,actor,findings=[],fixes=[],artifactVersion,revisedArtifact=null,revisedPayload,revisedOutput:callerRevisedOutput,evidence=[],...rest}) {
      if(callerRevisedOutput!==undefined) throw new Error('revisedOutput is host-owned; submit revisedPayload with its artifact envelope');
      const run=await engine.getRun(runId);
      if(!run||run.packId!=='adlc') throw new Error('ADLC run not found');
      actor=await trustedActor(actor,{operation:'recordSelfReview',run,nodeId});
      if (isGroomingGraph(run.graph.id)) requireGroomingGraphCapabilities(await groomingCapabilities(), run.graph.id, run.input?.grooming_request);
      else if (carriesGrooming(run)) await checkDownstreamTransition(run, nodeId, { action: 'self-review', actor });
      const nodeState=run.nodeStates[nodeId], attempt=nodeState?.attempts?.at(-1);
      if(!attempt||attempt.actor.id!==actor.id||attempt.actor.executionId!==actor.executionId) throw new Error('Self review must use the authenticated producing actor and execution');
      let revisedOutput;
      const node = run.graph.nodes.find(item => item.id === nodeId);
      if (requiresGuardrails(node)) {
        if (revisedArtifact) checkGuardrails(evidence, [revisedArtifact], node.role, principleIds);
        else if (evidence.some(row => row?.kind === 'engineering-guardrails')) throw new Error('Submit fresh guardrails with a revised artifact.');
      }
      if(revisedArtifact) {
        if(!revisedArtifact.kind||typeof revisedArtifact.id!=='string'||typeof revisedArtifact.version!=='string') throw new Error('ADLC revised artifact needs kind, id, and version');
        const current=[...(nodeState.artifacts??[])].reverse().find(item=>item.kind===revisedArtifact.kind);
        if(!current) throw new Error(`No current ${revisedArtifact.kind} artifact to revise`);
        if(revisedArtifact.id!==current.id||revisedArtifact.version===current.version) throw new Error('Revised artifact must preserve current identity and use a new version');
        if(validators[revisedArtifact.kind]) {
          if(!revisedPayload||revisedPayload.id!==revisedArtifact.id||revisedPayload.version!==revisedArtifact.version) throw new Error(`Revised artifact envelope identity differs from ${revisedArtifact.kind} payload`);
          const validated=validateArtifact(revisedArtifact.kind,revisedPayload);
          const methods = {...(attempt.output?.adlcProductMethods??{}), [revisedArtifact.kind]: validated};
          await checkProductSubmission(run, nodeId, methods, actor);
          await validateTechnicalSubmission(run, nodeId, methods, actor);
          revisedOutput={...attempt.output,adlcProductMethods:methods};
        } else if(revisedPayload!==undefined) throw new Error(`No ADLC product-method validator for revised artifact kind ${revisedArtifact.kind}`);
      } else if(revisedPayload!==undefined) throw new Error('revisedPayload requires a revisedArtifact envelope');
      const expectedRunDigest=snapshotDigest(run);
      return engine.recordSelfReview({runId,nodeId,actor,findings,fixes,artifactVersion,revisedArtifact,revisedOutput,evidence,...rest,expectedRunDigest});
    },
  });
}
