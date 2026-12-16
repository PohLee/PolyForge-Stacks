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
  technicalValidators, technicalVersions, validateTechnicalInputs, checkModernizeBasis, checkCompatibilityProof,
  checkDesignBasis, checkDesignReadback, checkLeadHandoff, checkSpikeRoute, checkSpikeReadinessRoute, checkPreparedSpike, checkSpikeReturn
} from './technical-workflow.mjs';
import { checkQaApprovalSubjects, checkQaRoute, checkReviewAuthors, checkVerificationEvidence, compatibilityReview, independentReview } from './verification-evidence.mjs';

import { architectureDesignVersions, automatedVerificationVersion, retrospectiveSources } from '../target-technical-graphs.mjs';
import { assessW4ImplementationRisk, automationMode, canAgentApproveMerge, mergeEvidenceComplete } from './technical-workflow.mjs';

import { assessSmallChangeAdmission, inspectSmallChangeSubmission } from './small-change.mjs';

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
  const councilGraph = run => run.graph.id === 'requirements-baseline' && run.graph.version === '0.1.4';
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
  const leadImplementation = run => run.graph.id === 'implementation' && ['0.1.9', '0.1.10', '0.1.11', '0.1.12', '0.1.13', '0.1.14'].includes(run.graph.version);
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
    (run.graph.id === 'bug-fast-lane' && run.graph.version === '0.1.1') ||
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
    assertCurrentPull(run, snapshot);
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
        if (outcome === 'pass') equal(read('comprehension-review', 'implementation_egm')?.passed, true);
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
        const limit = run.graph.nodes.find(node => node.id === nodeId).maxReworks;
        if (independentReview(run) && outcome === 'escalate' && (run.nodeStates[nodeId].reworkCount ?? 0) < limit) {
          throw new Error('Review escalation requires eight rounds');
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
    const read = (node, kind) => latestPayload(run, node, kind);
    if (leadImplementation(run)) {
      if (nodeId === 'assess-spike-readiness' && run.input.projectReadiness !== undefined) {
        readinessIndex(run.graph, run.input);
        if (!services?.verifyReadinessInventory) throw new Error('Hosted project readiness requires a repository evidence reader');
        await services.verifyReadinessInventory(run.input.projectReadiness);
      }
      if (Object.hasOwn(readinessArtifacts, nodeId))
        checkAcceptanceSubmission(run, nodeId, readinessArtifacts[nodeId], payloads[readinessArtifacts[nodeId]]);
      if (['0.1.13', '0.1.14'].includes(run.graph.version) && nodeId === 'inspect-spike')
        checkPreparedSpike(payloads.spike_plan, read('assess-spike-readiness', 'spike_readiness'));
      if (payloads.spike_return_receipt) checkReceivedSpike(run, nodeId, payloads.spike_return_receipt, actor.id);
      if (['0.1.11', '0.1.12', '0.1.13', '0.1.14'].includes(run.graph.version) && payloads.implementation_pr) checkLeadHandoff(payloads.implementation_pr, actor.id);
      if (payloads.spike_conclusion) {
        const spike = read('inspect-spike', 'spike_plan'), result = payloads.spike_conclusion;
        if (!spike?.required || !result.executionId || !result.assignee) throw new Error('Spike requires an independent execution against the PE plan');
        await services.confirmDeveloperExecutions({ nodeId, actor, assignments: [
          { id: spike.id, executionId: result.executionId, assignee: result.assignee }
        ] });
      }
      if (payloads.technical_tickets?.tickets.some(ticket => !ticket.assignee?.trim())) throw new Error('Each ticket requires an assignee');
      if (payloads.completion_ledger?.done.some(row => !row.executionId?.trim())) throw new Error('Completed tickets require an execution reference');
    }
    for (const [kind, payload] of Object.entries(payloads)) checkVerificationEvidence(run, kind, payload, latestPayload);
    if (run.graph.id === 'bug-fast-lane' && run.graph.version === '0.1.1') {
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
      if (payloads[kind] && !samePins(payloads[kind].contract_pins, pins)) throw new Error('Record must cite run contract_pins');
    }
    for (const ticket of payloads.technical_tickets?.tickets ?? []) {
      if (!samePins(ticket.contract_pins, pins)) throw new Error('Ticket must cite run contract_pins');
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
      'product-discovery@0.2.3': ['discovery-gate', 'grill-discovery']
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
    if(nodeId==='requirements-gate' && run.graph.id==='requirements-baseline' && ['0.1.2','0.1.3','0.1.4'].includes(run.graph.version) && outcome==='accept') {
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
          if (run.graph.id === 'implementation' && ['0.1.13', '0.1.14'].includes(run.graph.version) && kind === 'spike_plan')
            checkPreparedSpike(payload, latestPayload(run, 'assess-spike-readiness', 'spike_readiness'));
          if (kind === 'spike_return_receipt') checkReceivedSpike(run, node.id, payload, attempt.actor.id);
          if (designHandoff(run) && kind === 'technical_specs') checkDesignBasis(payload.specs);
          if (designHandoff(run) && kind === 'implementation_egm') {
            checkDesignReadback(payload, latestPayload(run, 'draft-technical-design', 'technical_specs').specs);
          }
          if (leadImplementation(run) && ['0.1.11', '0.1.12', '0.1.13', '0.1.14'].includes(run.graph.version) && kind === 'implementation_pr') checkLeadHandoff(payload, attempt.actor.id);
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
  return Object.freeze({
    schedulingKernel,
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
      request.graphVersion ??= targetEntryVersion(pack, args.graphId, args.input);
      const graph = pack.graphs.find(item => item.id === args.graphId &&
        (request.graphVersion === undefined || item.version === request.graphVersion));
      if (!graph) throw new Error('Graph not found in pinned Pack');
      ticketAcceptanceEnabled(graph, args.input?.ticketAcceptance);
      readinessIndex(graph, args.input);
      const target = { graph };
      if (automatedMerge(target)) request.mode = automationMode(args.mode, await projectConfig(args));
      if (pinnedTechnicalRun(target)) {
        validateTechnicalInputs(args.graphId, args.input);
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
      if (args.graphId !== 'small-change') return engine.startRun({ ...request, actor });
      if (actor.kind !== 'human' || !actor.roles.includes('human-owner')) throw new Error('Small-change admission requires a human owner');
      const admission = await assessSmallChangeAdmission(request, services?.inspectSmallChange);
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
      const productMethods={};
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
          const dual = execution.reviewTier === 'dual';
          if (peer && (!dual || first.route !== 'dual')) throw new Error('Missing two-vendor judge assignment');
          output = { [kind]: value, ...(!peer && { route: dual ? 'dual' : 'single' }),
            ...((peer || !dual) && { arenaFeedback: feedback }) };
        }
      }
      await checkProductSubmission(run, nodeId, productMethods, actor);
      await validateTechnicalSubmission(run, nodeId, productMethods, actor);
      if (requiresGuardrails(node)) checkGuardrails(rest.evidence, artifacts, node.role, principleIds);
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
      return engine.submitNode({runId,nodeId,actor,output:{...output,adlcProductMethods:productMethods},artifacts,
        ...rest,expectedRunDigest,submissionReview});
    },
    async decideNode({runId,nodeId,actor,outcome,...rest}) {
      const run=await engine.getRun(runId);
      if(!run||run.packId!=='adlc') throw new Error('ADLC run not found');
      actor=await trustedActor(actor,{operation:'decideNode',run,nodeId,outcome});
      if (automatedMerge(run) && nodeId === 'g5' && actor.kind === 'agent' && outcome !== 'human') automationMode(run.mode, await projectConfig(run));
      await validateDecisionRoute(run,nodeId,outcome);
      await validateTechnicalRoute(run,nodeId,outcome,actor,rest.evidence);
      const expectedRunDigest=snapshotDigest(run);
      rest.evidence = withImplementationRisk(run, nodeId, outcome, rest.evidence);
      return engine.decideNode({runId,nodeId,actor,outcome,...rest,expectedRunDigest});
    },
    async resolveHumanGate({runId,nodeId,actor,outcome,...rest}) {
      const run=await engine.getRun(runId);
      if(!run||run.packId!=='adlc') throw new Error('ADLC run not found');
      actor=await trustedActor(actor,{operation:'resolveHumanGate',run,nodeId,outcome});
      await validateDecisionRoute(run,nodeId,outcome);
      await validateTechnicalRoute(run,nodeId,outcome,actor,rest.evidence);
      rest.evidence = withImplementationRisk(run, nodeId, outcome, rest.evidence);
      const expectedRunDigest=snapshotDigest(run);
      return engine.resolveHumanGate({runId,nodeId,actor,outcome,...rest,expectedRunDigest});
    },
    async recordSelfReview({runId,nodeId,actor,findings=[],fixes=[],artifactVersion,revisedArtifact=null,revisedPayload,revisedOutput:callerRevisedOutput,evidence=[],...rest}) {
      if(callerRevisedOutput!==undefined) throw new Error('revisedOutput is host-owned; submit revisedPayload with its artifact envelope');
      const run=await engine.getRun(runId);
      if(!run||run.packId!=='adlc') throw new Error('ADLC run not found');
      actor=await trustedActor(actor,{operation:'recordSelfReview',run,nodeId});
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
