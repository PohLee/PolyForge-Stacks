import { validateReviewHandoff } from './review-handoff.mjs';
import { validateConceptSet } from '../adapters/concept-gallery/index.mjs';
import { validateInterviewArtifact } from '../adapters/interview/index.mjs';
import { validateContractPins } from './contract-pins.mjs';

const text = value => typeof value === 'string' && value.trim().length > 0;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const list = value => Array.isArray(value) && value.length > 0;
const ref = value => object(value) && text(value.id ?? value.artifactId) && text(value.version);
const required = {
  screenshot:['id','version'], recording:['id','version'],
  interaction_design:['id','version','intentRef','states','scenarioRefs'],
  visual_manifest:['id','version','productContractRef','interactionRef','designBaselineRef','assets','tokens','components','systemScope'],
  design_publication_request:['id','version'],
  review_handoff_receipt:['id','version','sourceRunId','sourceDecisionId','sourceRevision','ownerId','trackingRef','nextAction','resumeWhen','evidenceRefs'],
  visual_audit:['id','version','manifestRef','findings'],
  context_inventory:['summary','sources'], clarification_record:['questions','knownAnswers'], creative_brief:['objective','audience'],
  product_design_research:['id','version','briefRef','sources','needs','constraints','unknowns'],
  wireframe_direction:['id','version','researchRef','thesis','artifactRef'],
  direction_review:['id','version','directionRefs','criteria','disposition','findings','reviewerExecutionId','subjectAuthorExecutionIds'],
  product_design_direction:['id','version','researchRef','selectedDirectionRefs','reviewRefs','decisionRef'],
  ui_change_context:['id','version','briefRef','designBaselineRef','requirementsRef'],
  minor_ui_candidate:['id','version','contextRef','states','source'],
  minor_ui_evaluation:['id','version','candidateRef','contextRef','reviewerExecutionId','disposition','findings'],
  minor_ui_design_package:['id','version','candidateRef','evaluationRef','decisionRef','changes'],
  pinned_ui_design_context:['id','version','briefRef','productDirectionRef'],
  ui_candidate:['id','version','directionRef','thesis','surface','states','source'],
  frozen_ui_candidate:['id','version','candidateRef','digest'],
  ui_candidate_review:['id','version','candidateRefs','directionRef','reviewerExecutionId','subjectAuthorExecutionIds','disposition','findings'],
  ui_candidate_shortlist:['id','version','candidateRefs','reviewRefs','criteria','rejectionReasons'],
  ui_candidate_set:['id','version','directionRef','candidateRefs','reviewRef','decisionRef'],
  pinned_ui_finalists:['id','version','candidateSetRef','candidateRefs','criteria'],
  ui_prototype:['id','version','candidateRef','prototypeRef','evaluationTasks'],
  ui_prototype_comparison:['id','version','candidateRefs','prototypeRefs','criteria','findings','reviewerExecutionId'],
  ui_no_prototype_record:['id','version','candidateRefs','criteria','reason'],
  ui_design_selection:['id','version','selectedCandidateRef','candidateSetRef','selectionEvidenceRef','decisionRef'],
  concept_sprint_brief:['id','version','briefRef','requestedCount','explorationMode','comparisonCriteria'], concept_plan:['id','version','hypotheses'],
  concept_candidate:['id','version','title','thesis','description','choices','fit','tradeoff','image','provider'],
  concept_selection:['id','version','kind','type','disposition','setId','setVersion','candidateId','candidateVersion','imageDigest','selectedBy','createdAt'],
  concept_set_review:['id','version','disposition','candidateRefs','findings'], concept_gallery:['id','version','path','digest','setRef','candidateRefs'],
  direction_contract:['id','version','conceptRef','invariants'], page_section_map:['id','version','conceptRef','pages'],
  desktop_web_design:['id','version','conceptRef','pageRef','sections','source'], mobile_web_design:['id','version','conceptRef','pageRef','sections','source'],
  web_design_review:['id','version','conceptRef','pageMapRef','desktopRef','mobileRef','disposition','findings','reviewerExecutionId','subjectAuthorExecutionIds'],
  web_design_package:['id','version','conceptRef','pageMapRef','desktopRef','mobileRef','reviewRef'],
  pinned_design_context:['id','version','designBaselineRef','requirementRef'], saas_state_permission_matrix:['id','version','states','permissions','unknowns','contractRefs'],
  be_contract_review:['id','version','contractRefs','unknowns','ownerRefs'], saas_feature_design:['id','version','baselineRef','stateMatrixRef','pages'],
  creative_design_handoff:['id','version','requirementRef','designBaselineRef','designSpecRef','acceptanceCriteria'],
  saas_design_review:['id','version','handoffRef','disposition','findings','reviewerExecutionId','subjectAuthorExecutionIds'],
  saas_design_package:['id','version','handoffRef','baselineRef','apiContractRefs','stateMatrixRef','reviewRef'],
  design_system_inventory:['id','version','baselineRef','tokens','components','consumers'],
  design_system_change_proposal:['id','version','expectedBaselineRef','changes','migrationImpact'],
  design_system_validation:['id','version','proposalRef','representativePages','findings'],
  design_system_review:['id','version','proposalRef','validationRef','disposition','findings'],
  design_baseline:['id','version','tokensRef','componentsRef','patternsRef','decisionRef','migrationRef'],
  matrix_evidence:['id','version','subjectRef','manifestDigest','verificationReportDigest','accessPhases'],
  visual_observation_record:['id','version','subjectRef','reviewerExecutionId','digest','persistedAt'],
  review_subject:['id','version','subjectRefs','subjectAuthorExecutionIds','scope'],
  visual_review_findings:['id','version','subjectRefs','reviewerExecutionId','subjectAuthorExecutionIds','findings'],
  behavior_review_findings:['id','version','subjectRefs','reviewerExecutionId','subjectAuthorExecutionIds','findings'],
  design_review:['id','version','subjectRefs','reviewerExecutionId','subjectAuthorExecutionIds','scope','disposition','findings'],
  brand_evidence_ledger:['id','version','sources','claims','unknowns'], brand_strategy:['id','version','evidenceRef','audience','positioning','promise','proof'],
  brand_foundation_review:['id','version','strategyRef','identityRef','voiceRef','disposition','findings','reviewerExecutionId','subjectAuthorExecutionIds'],
  brand_foundation_package:['id','version','strategyRef','identityRef','voiceRef','evidenceRefs','reviewRef','acceptanceDecisionRef'],
  brand_context_snapshot:['id','version','projectId','fields','unknowns'],
  brand_architecture_map:['id','version','contextRef','model','relationships','tradeoffs'],
  brand_name_candidates:['id','version','architectureRef','territories','candidates'],
  brand_name_screening:['id','version','candidateRef','checks','sources'],
  brand_naming_review:['id','version','candidateRef','screeningRef','disposition','findings','reviewerExecutionId'],
  logo_design_brief:['id','version','brandBaselineRef','name','scope','uses'],
  logo_concept_plan:['id','version','briefRef','concepts'],
  logo_candidate_set:['id','version','briefRef','candidates'],
  logo_concept_selection:['id','version','candidateSetRef','candidateId','candidateVersion','selectedBy'],
  logo_file_audit:['id','version','candidateSetRef','findings','disposition','reviewerExecutionId'],
  logo_concept_review:['id','version','candidateSetRef','fileAuditRef','disposition','findings','reviewerExecutionId'],
  identity_kit_context:['id','version','brandBaselineRef','candidateSetRef','selectionRef'],
  brand_identity_options:['id','version','contextRef','options'],
  brand_identity_checks:['id','version','optionsRef','language','measurements','findings','reviewerExecutionId'],
  brand_identity_kit:['id','version','contextRef','optionsRef','checksRef','language','assetRefs','tokens'],
  brand_identity_kit_review:['id','version','kitRef','checksRef','disposition','findings','reviewerExecutionId'],
  brand_approval_context:['id','version','previousBaselineRef','kitRef','reviewRef','changeSummary'],
  guidelines_context:['id','version','brandBaselineRef','assetRefs'],
  brand_guidelines_draft:['id','version','contextRef','sections','assetRefs'],
  brand_guidelines_review:['id','version','draftRef','disposition','findings','reviewerExecutionId'],
  packaging_context:['id','version','brandBaselineRef','productRefs','unknowns'],
  packaging_design_brief:['id','version','contextRef','structure','hierarchy','materials','sku'],
  packaging_brief_review:['id','version','briefRef','disposition','findings','reviewerExecutionId'],
  brand_rollout_context:['id','version','brandBaselineRef','channels','launchType'],
  brand_rollout_plan:['id','version','contextRef','phases','dependencies'],
  brand_measurement_plan:['id','version','contextRef','metrics','sources'],
  brand_rollout_review:['id','version','rolloutRef','measurementRef','disposition','findings','reviewerExecutionId'],
  brand_territories:['id','version','strategyRef','territories'], brand_identity_system:['id','version','strategyRef','territoryRef','rules','assetRefs'],
  brand_voice_system:['id','version','strategyRef','voice','messaging','factBoundaries'], brand_review:['id','version','strategyRef','identityRef','voiceRef','disposition','findings'],
  brand_baseline:['id','version','strategyRef','identityRef','voiceRef','decisionRef'], campaign_brief:['id','version','brandBaselineRef','channels','claims'],
  campaign_concept:['id','version','briefRef','brandBaselineRef','thesis','claims'], campaign_asset_package:['id','version','conceptRef','assets','sourceRefs'],
  campaign_review:['id','version','assetPackageRef','disposition','findings'],
  campaign_final_package:['id','version','brandBaselineRef','conceptRef','assetPackageRef','reviewRef','decisionRef'],
  be_contract:['id','version','digest','content'], research_evidence:['id','version','sources','claims'],
};

export function validateDesignPublicationRequest(payload) {
  return object(payload) && payload.section === 'design' && text(payload.runId) && text(payload.decisionId) &&
    [payload.manifest, payload.audit].every(item => text(item?.id) && text(item.revisionId)) &&
    Number.isSafeInteger(payload.pullNumber) && payload.pullNumber > 0;
}

function canonicalKind(kind) {
  if (/^concept_image_\d\d$/.test(kind)) kind='concept_candidate';
  if (/^wireframe_[ab]$/.test(kind)) kind='wireframe_direction';
  if (['direction_norms_review','direction_fit_review','blind_direction_evaluation'].includes(kind)) kind='direction_review';
  if (/^frozen_ui_candidate_[ab]\d$/.test(kind)) kind='frozen_ui_candidate';
  if (/^ui_candidate_[ab]\d$/.test(kind)) kind='ui_candidate';
  if (/^ui_candidate_review_[ab]\d$/.test(kind)) kind='ui_candidate_review';
  if (/^ui_prototype_[ab]$/.test(kind)) kind='ui_prototype';
  return kind;
}

export function requiredCreativeFields(kind) {
  return [...(required[canonicalKind(kind)] ?? [])];
}

export function validateCreativeArtifact(kind, payload, { requireContractPins = false } = {}) {
  if (!text(kind)) return { valid:false,errors:['kind must be a non-empty string'] };
  if (!object(payload)) return { valid:false,errors:['payload must be an object'] };
  if (kind === 'concept_set') return validateConceptSet(payload);
  if (kind === 'interview_responses') return validateInterviewArtifact(payload);
  kind = canonicalKind(kind);
  const keys = required[kind];
  if (!keys) return { valid:false,errors:[`unknown creative artifact kind: ${kind}`] };
  const errors=[];
  if (kind==='review_handoff_receipt') {
    try { validateReviewHandoff(payload); return { valid:true, errors:[] }; }
    catch (error) { return { valid:false, errors:[error.message] }; }
  }
  if (kind==='design_publication_request' && !validateDesignPublicationRequest(payload)) {
    errors.push('Design publication needs section design, runId, decisionId, manifest and audit revisions, and a positive pullNumber');
  }
  if (kind==='design_publication_request' && requireContractPins) {
    try { validateContractPins(payload.contract_pins); }
    catch (error) { errors.push(error.message); }
  }
  if (kind==='interaction_design' && (!Array.isArray(payload.suppliedDesigns) ||
      payload.suppliedDesigns.some(item => !ref(item?.designRef) || !['reference','must-follow'].includes(item.use)))) {
    errors.push('suppliedDesigns must classify each versioned design as reference or must-follow');
  }
  if (kind==='visual_manifest' && (!['in-system','out-of-system'].includes(payload.systemScope) ||
      !Array.isArray(payload.deliverables) || !payload.deliverables.length ||
      payload.deliverables.some(row => !text(row?.key) || (typeof row.digest !== 'string' || !/^[a-f0-9]{64}$/.test(row.digest))) ||
      !Array.isArray(payload.assets) || payload.assets.some(asset => !ref(asset) || typeof asset.digest !== 'string' || !/^[a-f0-9]{64}$/.test(asset.digest)))) {
    errors.push('Visual manifest needs system scope and versioned SHA-256 asset references');
  }
  if (kind==='visual_audit' && typeof payload.behaviorChanged!=='boolean') {
    errors.push('Visual audit must state whether behavior changed');
  }
  if(kind==='be_contract'&&!/^[a-f0-9]{64}$/.test(payload.digest??'')) errors.push('BE contract digest must be SHA-256');
  if(kind==='concept_selection'&&payload.reason!==undefined&&typeof payload.reason!=='string') errors.push('reason must be a string when supplied');
  if(kind==='creative_brief' && payload.surfaceMode!==undefined && payload.surfaceMode!==null && !['persuade','operate','read','experience'].includes(payload.surfaceMode)) errors.push('surfaceMode is invalid');
  for (const key of keys) {
    const value=payload[key];
    if (['image','provider'].includes(key)) {
      if (!object(value)) errors.push(`${key} must be an object`);
      else if (key==='image' && (!text(value.path) || !text(value.digest) || !['image/png','image/jpeg','image/webp'].includes(value.mimeType) || value.path.startsWith('/') || value.path.includes('\\') || value.path.split('/').includes('..'))) errors.push('image must include a safe relative path, digest, and supported raster MIME type');
      continue;
    }
    if (key.endsWith('Ref') || key.endsWith('Refs') || key === 'subjectRefs' || key === 'candidateRefs') {
      if (key.endsWith('Refs') || key === 'subjectRefs' || key === 'candidateRefs') {
        if (!(key === 'productRefs' ? Array.isArray(value) : list(value)) || value.some(item=>!ref(item))) errors.push(`${key} must contain versioned artifact references`);
      } else if (!ref(value)) errors.push(`${key} must be a versioned artifact reference`);
    } else if (['sources','claims','unknowns','questions','knownAnswers','comparisonCriteria','hypotheses','findings','invariants','pages','sections','states','permissions','ownerRefs','tokens','components','consumers','changes','representativePages','territories','rules','assetRefs','voice','messaging','factBoundaries','acceptanceCriteria','assets','channels','choices','needs','constraints','criteria','scores','rejectionReasons','evaluationTasks','baselineDelta','relationships','tradeoffs','candidates','checks','uses','concepts','options','measurements','sections','productRefs','structure','hierarchy','materials','sku','phases','dependencies','metrics'].includes(key)) {
      const mayBeEmpty=['claims','unknowns','knownAnswers','findings','questions','tokens','components','consumers','constraints','rejectionReasons','baselineDelta','tradeoffs','checks','productRefs','sku','dependencies'].includes(key);
      if (!Array.isArray(value)||(!mayBeEmpty&&!value.length)) errors.push(`${key} must be an ${mayBeEmpty?'array':'non-empty array'}`);
    } else if (key==='accessPhases') {
      if (!Array.isArray(value) || !value.length || value.some(v=>!['clean','diagnostics'].includes(v))) errors.push('accessPhases must list supported phases');
    } else if (key==='fields') {
      if (!object(value)) errors.push('fields must be a source-qualified object');
    } else if (['kind','type','disposition','setId','candidateId','candidateVersion','imageDigest','selectedBy','createdAt'].includes(key)) {
      if (!text(value)) errors.push(`${key} must be a non-empty string`);
      if (kind==='concept_selection'&&key==='kind'&&value!=='concept_selection') errors.push('kind must be concept_selection');
      if (kind==='concept_selection'&&key==='type'&&value!=='select') errors.push('type must be select');
      if (kind==='concept_selection'&&key==='disposition'&&value!=='preference') errors.push('selection records preference only');
    } else if (['requestedCount'].includes(key)) {
      if (![3,4,5].includes(value)) errors.push(`${key} must be 3, 4, or 5`);

    } else if (['reviewerExecutionId'].includes(key)) {
      if (!text(value)) errors.push(`${key} must be a non-empty trusted execution identity`);
    } else if (['subjectAuthorExecutionIds'].includes(key)) {
      if (!Array.isArray(value) || value.some(item=>!text(item))) errors.push(`${key} must be an array of trusted author execution identities`);
    } else if (['surfaceMode'].includes(key)) {
      if (!['persuade','operate','read','experience'].includes(value)) errors.push('surfaceMode is invalid');
    } else if (['explorationMode'].includes(key)) {
      if (!['brand-territory','product-structure','surface-composition'].includes(value)) errors.push('explorationMode is invalid');
    } else if (['content'].includes(key)) {
      if (!object(value)) errors.push('content must be an object containing the contract material');
    } else if (['description','title','objective','audience','summary','scope','source','positioning','promise','proof','thesis','migrationImpact','surface','reason','outcome','projectId','model','name','launchType','changeSummary'].includes(key)) {
      if (!text(value)) errors.push(`${key} must be a non-empty string`);
    } else if (!text(value)) errors.push(`${key} must be a non-empty string`);
  }
  if (payload.requestedCount && payload.candidates && payload.candidates.length !== payload.requestedCount) errors.push('candidate count must exactly equal requestedCount');
  if (kind==='brand_context_snapshot') for (const [field,item] of Object.entries(payload.fields??{})) if(!object(item)||!['approved','unconfirmed'].includes(item.status)||!ref(item.sourceRef)||(item.status==='approved'&&!ref(item.decisionRef))) errors.push(`brand context field ${field} lacks source/status/approval`);
  if (kind==='logo_design_brief'&&!['new','refresh','keep'].includes(payload.scope)) errors.push('logo scope must be new, refresh, or keep');
  if (['brand_identity_checks','brand_identity_kit'].includes(kind)&&payload.language!=='en') errors.push('brand identity production is currently English only');
  if (kind==='brand_name_screening') for(const check of Array.isArray(payload.checks)?payload.checks:[]) if(!object(check)||!['verified','conflict','unknown'].includes(check.status)||!text(check.subject)||!text(check.channel)||!text(check.checkedAt)||!ref(check.sourceRef)) errors.push('naming checks need status, subject, channel, date and source');
  if (kind==='logo_candidate_set') {
    const candidates=Array.isArray(payload.candidates)?payload.candidates:[];
    if(candidates.length!==3||new Set(candidates.map(c=>c?.id)).size!==3) errors.push('logo concept set needs three distinct candidates');
    for(const c of candidates) if(!text(c?.id)||!text(c?.version)||!text(c?.idea)||!text(c?.svg?.path)||!(/^[a-f0-9]{64}$/).test(c?.svg?.digest??'')||c.svg.path.startsWith('/')||c.svg.path.includes('\\')||c.svg.path.split('/').includes('..')) errors.push('logo candidates need safe relative SVG paths, digests and distinct ideas');
  }
  if (kind==='brand_identity_kit') for(const asset of Array.isArray(payload.assetRefs)?payload.assetRefs:[]) if(!ref(asset)||!text(asset.path)||!/^[a-f0-9]{64}$/.test(asset.digest??'')||asset.path.startsWith('/')||asset.path.includes('\\')||asset.path.split('/').includes('..')) errors.push('identity kit assets need exact refs, safe paths and SHA-256 digests');
  if (['visual_review_findings','behavior_review_findings','design_review'].includes(kind) && payload.coverage !== undefined) {
    if (!Array.isArray(payload.coverage)) errors.push('coverage must be an array');
    else for (const row of payload.coverage) {
      if (!object(row) || !text(row.check) || typeof row.required !== 'boolean' || typeof row.relevant !== 'boolean' || !['pass','fail','unverified','not-applicable'].includes(row.status)) { errors.push('coverage checks need check, required, relevant and valid status'); continue; }
      if (row.status === 'pass' && (!Array.isArray(row.evidenceRefs) || !row.evidenceRefs.length)) errors.push('passing coverage checks require versioned evidenceRefs');
      if (row.evidenceRefs !== undefined && (!Array.isArray(row.evidenceRefs) || row.evidenceRefs.some(item => !ref(item) || !text(item.kind) || (item.id != null && item.artifactId != null && item.id !== item.artifactId) || (item.digest !== undefined && (typeof item.digest !== 'string' || !/^[a-f0-9]{64}$/.test(item.digest)))))) errors.push('coverage evidenceRefs require typed versioned references without conflicting aliases and valid SHA-256 digests');
      if (['unverified','not-applicable'].includes(row.status) && !text(row.reason)) errors.push('unverified or not-applicable coverage checks require a reason');
      if ((row.status === 'not-applicable') === row.relevant) errors.push('coverage relevance and not-applicable status contradict');
      if (row.status === 'pass' && (Array.isArray(payload.findings) ? payload.findings : []).some(f => f?.check === row.check && !['resolved','accepted-exception'].includes(f.status))) errors.push('passing coverage contradicts an unresolved finding');
      if (payload.disposition === 'verified' && row.required && row.relevant && row.status !== 'pass') errors.push('verified disposition requires relevant required coverage checks to pass');
    }
  }
  if (payload.disposition && ['complete','verified','accepted','ready'].includes(payload.disposition) && Array.isArray(payload.findings) && payload.findings.some(f=>!['resolved','accepted-exception'].includes(f.status))) errors.push('successful disposition cannot contain unresolved findings');
  if (payload.disposition && ['complete','verified','accepted','ready'].includes(payload.disposition) && payload.unverified === true) errors.push('successful disposition cannot mark evidence unverified');
  return { valid:errors.length===0,errors };
}

export function assertMinorEvaluation(evaluation) {
  if (!evaluation || evaluation.disposition !== 'complete' ||
      evaluation.findings?.some(item => !['resolved', 'accepted-exception'].includes(item.status))) {
    throw new Error('Minor UI acceptance requires a complete independent evaluation without unresolved findings');
  }
}

export function assertCreativeArtifact(kind,payload,options) {
  const result=validateCreativeArtifact(kind,payload,options);
  if (!result.valid) throw new Error(`Invalid ${kind} artifact: ${result.errors.join('; ')}`);
  return payload;
}



