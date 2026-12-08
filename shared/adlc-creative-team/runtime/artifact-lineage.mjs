import { validateSelection } from '../adapters/concept-gallery/index.mjs';
import { currentNodePayload } from './current-candidate.mjs';
import { sameAssuranceRefs } from '../contracts/assurance.mjs';

const refId=ref=>ref?.id??ref?.artifactId;
const isRef=ref=>ref&&typeof ref==='object'&&refId(ref)&&ref.version;
const same=(left,right)=>isRef(left)&&isRef(right)&&refId(left)===refId(right)&&left.version===right.version;
export const equalArtifactRefs=(left,right)=>Array.isArray(left)&&Array.isArray(right)&&left.length===right.length&&left.every((ref,index)=>same(ref,right[index])&&ref.digest===right[index].digest);

const directionReviewKinds = {
  'design-norms-review': 'direction_norms_review',
  'requirement-fit-review': 'direction_fit_review',
  'blind-direction-evaluation': 'blind_direction_evaluation',
};

const acceptanceReviews = new Map([
  ['accept-brand-foundation:ready', ['review-brand-foundation', 'brand_foundation_review', 'accepted']],
  ['brand-disposition:ready', ['brand-review', 'brand_review', 'accepted']],
  ['web-design-disposition:ready', ['fidelity-review', 'web_design_review', 'complete']],
  ['saas-disposition:ready', ['saas-independent-review', 'saas_design_review', 'complete']],
  ['system-disposition:accepted', ['impact-review', 'design_system_review', 'accepted']],
  ['assurance-disposition:verified', ['disposition', 'design_review', 'verified']],
  ['campaign-disposition:ready', ['campaign-review', 'campaign_review', 'accepted']],
]);

export function acceptanceReview(nodeId, outcome, read) {
  const rule = acceptanceReviews.get(`${nodeId}:${outcome}`);
  if (!rule) return null;
  const [reviewNode, kind, disposition] = rule;
  const report = read(reviewNode, kind);
  if (report?.disposition !== disposition)
    throw new Error(`${nodeId} ${outcome} requires matching review disposition evidence`);
  if (report.findings?.some((finding) => !['resolved', 'accepted-exception'].includes(finding.status)))
    throw new Error(`${nodeId} cannot accept unresolved findings`);
  if (report.unverified === true) throw new Error(`${nodeId} cannot accept unverified evidence`);
  return { report, reviewNode, kind };
}

export function assertMinorEvaluationSubject(evaluation, candidate, context) {
  if (!same(evaluation?.candidateRef, candidate)) throw new Error('Minor UI evaluation must cite the exact candidate');
  if (!same(evaluation.contextRef, context)) throw new Error('Minor UI evaluation must cite the exact change context');
  if (!same(candidate.contextRef, context)) throw new Error('Minor UI candidate must cite the current change context');
}

export function createArtifactLineage(run) {
  function latest(nodeId,kind) {
    return currentNodePayload(run, nodeId, kind, 'creativeArtifacts');
  }
  function exactRecord(ref) {
    let envelope = null;
    for(const node of run.graph.nodes) for(const attempt of run.nodeStates[node.id]?.attempts??[]) {
      const item=(attempt.artifacts??[]).find(item=>same(item,ref));
      if (!item) continue;
      const payload = attempt.output?.creativeArtifacts?.[item.kind];
      if (same(payload, item)) return { item, attempt, node, payload };
      // Self-review can replace the saved output while retaining the earlier envelope.
      envelope ??= { item, attempt, node, payload: null };
    }
    return envelope;
  }
  function completed(nodeId, kind) {
    return run.nodeStates[nodeId]?.status === 'completed' ? latest(nodeId, kind) : null;
  }
  function current(ref,nodeId,kind,message) {
    const expected=completed(nodeId,kind);
    if(!same(ref,expected)) throw new Error(message);
    return expected;
  }
  function selectedConceptRef(ref) {
    const set=run.input.concept_set,selection=run.input.concept_selection;
    if(!validateSelection(selection,set).valid) throw new Error('Run does not contain a current human-selected concept');
    const selected=set.candidates.find(candidate=>candidate.id===selection.candidateId);
    if(!same(ref,selected)||(ref.imageDigest&&ref.imageDigest!==selected.image.digest)) throw new Error('Design output must remain bound to the exact human-selected concept id, version, and digest (imageDigest)');
    return selected;
  }
  function submission(nodeId,payloads) {
    if(nodeId==='pin-current-design') {
      const context=payloads.ui_change_context;
      if(!same(context.briefRef,run.input.creative_brief)) throw new Error('Minor UI context must pin the current creative brief');
      if(!same(context.designBaselineRef,run.input.designBaselineRef)||!same(context.requirementsRef,run.input.requirementsRef)) throw new Error('Minor UI context must pin the exact baseline and requirements inputs');
    }
    if(nodeId==='make-minor-change') current(payloads.minor_ui_candidate.contextRef,'pin-current-design','ui_change_context','Minor UI candidate must cite the current change context');
    if(nodeId==='independent-evaluation') {
      assertMinorEvaluationSubject(
        payloads.minor_ui_evaluation,
        completed('make-minor-change','minor_ui_candidate'),
        completed('pin-current-design','ui_change_context'),
      );
    }
    if(nodeId==='publish-minor-change') {
      const pkg=payloads.minor_ui_design_package;
      const candidate=current(pkg.candidateRef,'make-minor-change','minor_ui_candidate','Minor UI package must pin the exact candidate');
      const evaluation=current(pkg.evaluationRef,'independent-evaluation','minor_ui_evaluation','Minor UI package must pin the exact independent evaluation');
      if(!same(evaluation.candidateRef,candidate)) throw new Error('Minor UI package evaluation must assess its exact candidate');
    }
    if(nodeId==='research-user-needs'&&!same(payloads.product_design_research.briefRef,run.input.creative_brief)) throw new Error('Product research must pin the current creative brief');
    if(nodeId==='wireframe-a'||nodeId==='wireframe-b') current(payloads[nodeId==='wireframe-a'?'wireframe_a':'wireframe_b'].researchRef,'research-user-needs','product_design_research','Wireframe direction must cite the current product research');
    if (Object.hasOwn(directionReviewKinds, nodeId)) {
      const review = payloads[directionReviewKinds[nodeId]];
      const expected=[latest('wireframe-a','wireframe_a'),latest('wireframe-b','wireframe_b')];
      if(!equalArtifactRefs(review.directionRefs,expected)) throw new Error('Product-direction review must cite both exact current wireframe versions');
    }
    if(nodeId==='freeze-product-direction') {
      const direction=payloads.product_design_direction;
      current(direction.researchRef,'research-user-needs','product_design_research','Product direction must cite current research');
      const currentReviews = Object.entries(directionReviewKinds).map(([node, kind]) => completed(node, kind));
      if(!equalArtifactRefs(direction.reviewRefs,currentReviews)) throw new Error('Product direction must retain all three exact current direction review versions');
      const outcome=run.nodeStates['promote-directions']?.outcome;
      const expected=outcome==='a'?['wireframe-a']:outcome==='b'?['wireframe-b']:['wireframe-a','wireframe-b'];
      if(direction.selectedDirectionRefs.length!==expected.length||expected.some((id,index)=>!same(direction.selectedDirectionRefs[index],latest(id,id==='wireframe-a'?'wireframe_a':'wireframe_b')))) throw new Error('Product direction must match the promoted wireframe decision');
    }
    if(nodeId==='pin-product-direction') {
      if(!same(payloads.pinned_ui_design_context.productDirectionRef,run.input.productDesignDirectionRef)) throw new Error('UI candidate context must pin the exact input product direction');
      if(!same(payloads.pinned_ui_design_context.briefRef,run.input.creative_brief)) throw new Error('UI candidate context must pin the current creative brief');
    }
    if(/^design-[ab]\d$/.test(nodeId)) current(payloads[`ui_candidate_${nodeId.slice(7)}`].directionRef,'pin-product-direction','pinned_ui_design_context','UI candidate must cite the current pinned design context');
    if(/^freeze-[ab]\d$/.test(nodeId)) {
      const suffix=nodeId.slice(7),frozen=payloads[`frozen_ui_candidate_${suffix}`];
      current(frozen.candidateRef,`design-${suffix}`,`ui_candidate_${suffix}`,'Frozen UI candidate must pin its exact current design candidate');
      if(!/^[a-f0-9]{64}$/.test(frozen.digest??'')) throw new Error('Frozen UI candidate needs an immutable SHA-256 digest');
    }
    if(/^qc-[ab]\d$/.test(nodeId)) {
      const suffix=nodeId.slice(3),review=payloads[`ui_candidate_review_${suffix}`];
      current(review.directionRef,'pin-product-direction','pinned_ui_design_context','UI candidate review must cite the pinned design context');
      current(review.candidateRefs[0],`freeze-${suffix}`,`frozen_ui_candidate_${suffix}`,'UI candidate review must cite its exact frozen candidate');
    }
    if(nodeId==='shortlist-ui-candidates') {
      const shortlist=payloads.ui_candidate_shortlist;
      if(shortlist.candidateRefs.length>2) throw new Error('UI candidate shortlist may contain at most two candidates');
      if(shortlist.reviewRefs.length!==shortlist.candidateRefs.length) throw new Error('UI candidate shortlist requires one current QC review for every frozen candidate');
      for(const ref of shortlist.candidateRefs) {
        const record=exactRecord(ref);
        if(!record||!/^frozen_ui_candidate_[ab]\d$/.test(record.item.kind)) throw new Error('UI shortlist must cite exact frozen candidates');
        const suffix=record.item.kind.slice('frozen_ui_candidate_'.length);
        current(ref,`freeze-${suffix}`,`frozen_ui_candidate_${suffix}`,'UI shortlist must cite the current frozen candidate version');
        const review=latest(`qc-${suffix}`,`ui_candidate_review_${suffix}`),reviewRef=shortlist.reviewRefs.find(candidate=>same(candidate,review));
        if(!review||review.disposition!=='complete'||!reviewRef) throw new Error('UI shortlist requires a complete QC review for every frozen candidate');
        current(reviewRef,`qc-${suffix}`,`ui_candidate_review_${suffix}`,'UI shortlist must cite the current QC review version');
      }
      for(const ref of shortlist.reviewRefs) {
        const record=exactRecord(ref);
        if(!record||!/^ui_candidate_review_[ab]\d$/.test(record.item.kind)) throw new Error('UI shortlist must cite exact UI candidate reviews');
      }
    }
    if(nodeId==='freeze-ui-candidate-set') {
      const set=payloads.ui_candidate_set,shortlist=latest('shortlist-ui-candidates','ui_candidate_shortlist');
      if(!same(set.directionRef,run.input.productDesignDirectionRef)||!equalArtifactRefs(set.candidateRefs,shortlist?.candidateRefs)||!same(set.reviewRef,shortlist)) throw new Error('UI candidate set must preserve the exact direction and reviewed shortlist');
    }
    if(nodeId==='pin-ui-shortlist') {
      const finalists=payloads.pinned_ui_finalists;
      if(!same(finalists.candidateSetRef,run.input.uiCandidateSetRef)||!equalArtifactRefs(finalists.candidateRefs,run.input.ui_candidate_set?.candidateRefs)) throw new Error('Prototype finalists must pin the exact input candidate set and finalists');
    }
    if(nodeId==='record-no-prototype') {
      const record=payloads.ui_no_prototype_record,finalists=latest('pin-ui-shortlist','pinned_ui_finalists');
      if(!equalArtifactRefs(record.candidateRefs,finalists?.candidateRefs)||JSON.stringify(record.criteria)!==JSON.stringify(finalists?.criteria)) throw new Error('Direct selection rationale must cite the exact pinned finalists and criteria');
    }
    if(nodeId==='prototype-a'||nodeId==='prototype-b') {
      const prototype=payloads[`ui_${nodeId.replaceAll('-','_')}`],finalists=latest('pin-ui-shortlist','pinned_ui_finalists');
      const expected=finalists?.candidateRefs[nodeId==='prototype-a'?0:1];
      if(!same(prototype.candidateRef,expected)) throw new Error('Each prototype must target its distinct pinned finalist');
    }
    if(nodeId==='compare-prototypes') {
      const comparison=payloads.ui_prototype_comparison,finalists=latest('pin-ui-shortlist','pinned_ui_finalists');
      if(!equalArtifactRefs(comparison.candidateRefs,finalists?.candidateRefs)||!same(comparison.prototypeRefs[0],latest('prototype-a','ui_prototype_a'))||!same(comparison.prototypeRefs[1],latest('prototype-b','ui_prototype_b'))) throw new Error('Prototype comparison must cite the exact finalists and both prototype versions');
    }
    if(nodeId==='freeze-ui-selection') {
      const selection=payloads.ui_design_selection,finalists=latest('pin-ui-shortlist','pinned_ui_finalists');
      if(!same(selection.candidateSetRef,run.input.uiCandidateSetRef)||!finalists?.candidateRefs.some(ref=>same(ref,selection.selectedCandidateRef))) throw new Error('UI selection must preserve the exact candidate set and selected finalist');
      const evidence=latest('record-no-prototype','ui_no_prototype_record')??latest('compare-prototypes','ui_prototype_comparison');
      if(!same(selection.selectionEvidenceRef,evidence)) throw new Error('UI selection must cite the exact direct-selection rationale or prototype comparison');
    }
    if(nodeId==='interpret-selection') selectedConceptRef(payloads.direction_contract.conceptRef);
    if(nodeId==='map-page') {
      const ref=payloads.page_section_map.conceptRef;
      if(!same(ref,latest('interpret-selection','direction_contract')?.conceptRef)) throw new Error('Page map must preserve the selected concept version');
      selectedConceptRef(ref);
    }
    if(nodeId==='desktop-design'||nodeId==='mobile-design') {
      const design=payloads[nodeId==='desktop-design'?'desktop_web_design':'mobile_web_design'];
      current(design.pageRef,'map-page','page_section_map','Desktop/mobile design must cover the exact page map');
      selectedConceptRef(design.conceptRef);
    }
    if(nodeId==='read-baseline'&&!same(payloads.pinned_design_context.designBaselineRef,run.input.designBaselineRef)) throw new Error('SaaS design context must preserve the exact input baseline revision');
    if(nodeId==='map-permissions'&&!equalArtifactRefs(payloads.saas_state_permission_matrix.contractRefs,run.input.beContracts)) throw new Error('SaaS state/permission matrix must cite the exact pinned BE contracts');
    if(nodeId==='be-contract-review'&&!equalArtifactRefs(payloads.be_contract_review.contractRefs,run.input.beContracts)) throw new Error('BE contract review must cite the exact pinned contract references');
    if(nodeId==='design-feature') {
      const design=payloads.saas_feature_design;
      if(!same(design.stateMatrixRef,latest('map-permissions','saas_state_permission_matrix'))||!same(design.baselineRef,run.input.designBaselineRef)) throw new Error('SaaS feature design must preserve its exact state matrix and baseline inputs');
    }
    if(nodeId==='handoff') {
      const handoff=payloads.creative_design_handoff;
      if(!same(handoff.designSpecRef,latest('design-feature','saas_feature_design'))||!same(handoff.designBaselineRef,run.input.designBaselineRef)) throw new Error('SaaS handoff must pin the exact feature design and original baseline');
    }
    if(nodeId==='inventory-system'||nodeId==='propose-system-change') {
      const expected=run.input.designBaselineRef??run.input.bootstrapRef;
      const ref=nodeId==='inventory-system'?payloads.design_system_inventory.baselineRef:payloads.design_system_change_proposal.expectedBaselineRef;
      if(!same(ref,expected)||ref.digest!==expected?.digest) throw new Error(nodeId==='inventory-system'?'Design-system inventory must cite the exact existing or bootstrap baseline':'Design-system proposal must retain the exact expected baseline');
    }
    if(nodeId==='pin-review-subject'&&!sameAssuranceRefs(payloads.review_subject.subjectRefs,run.input.reviewSubjectRefs)) throw new Error('Pinned design assurance subject must exactly match the start reviewSubjectRefs');
    if(nodeId==='visual-review'||nodeId==='behavior-review') {
      const kind=nodeId==='visual-review'?'visual_review_findings':'behavior_review_findings';
      const subject=latest('pin-review-subject','review_subject');
      if(!sameAssuranceRefs(payloads[kind].subjectRefs,subject?.subjectRefs)) throw new Error('Design assurance review must cite the exact frozen subject references');
    }
    if(['pin-logo-brief','pin-selected-logo','pin-approved-brand','pin-packaging-scope','pin-rollout-scope'].includes(nodeId)) {
      const kind={
        'pin-logo-brief':'logo_design_brief',
        'pin-selected-logo':'identity_kit_context',
        'pin-approved-brand':'guidelines_context',
        'pin-packaging-scope':'packaging_context',
        'pin-rollout-scope':'brand_rollout_context',
      }[nodeId];
      const context=payloads[kind];
      if(!same(context.brandBaselineRef,run.input.brandBaselineRef)||context.brandBaselineRef?.digest!==run.input.brandBaselineRef?.digest) throw new Error('Brand context must preserve the exact pinned baseline revision');
      if(nodeId==='pin-selected-logo'&&(!same(context.candidateSetRef,run.input.logoCandidateSetRef)||context.candidateSetRef?.digest!==run.input.logoCandidateSetRef?.digest||!same(context.selectionRef,run.input.logoSelectionRef)||context.selectionRef?.digest!==run.input.logoSelectionRef?.digest)) throw new Error('Identity kit context must preserve the exact selected candidate set and selection references');
    }
    if(nodeId==='campaign-concept') {
      const concept=payloads.campaign_concept;
      current(concept.briefRef,'read-campaign-brief','campaign_brief','Campaign concept must cite the current campaign brief');
      if(!same(concept.brandBaselineRef,run.input.brandBaselineRef)) throw new Error('Campaign concept must preserve the pinned brand baseline');
    }
    if(nodeId==='produce-assets') current(payloads.campaign_asset_package.conceptRef,'campaign-concept','campaign_concept','Campaign assets must cite the current campaign concept');
    if(nodeId==='campaign-review') current(payloads.campaign_review.assetPackageRef,'produce-assets','campaign_asset_package','Campaign review must cite the exact current asset package version');
    if(nodeId==='publish-campaign-package') {
      const pkg=payloads.campaign_final_package;
      if(!same(pkg.brandBaselineRef,run.input.brandBaselineRef)) throw new Error('Campaign package must preserve the exact pinned brand baseline');
      current(pkg.conceptRef,'campaign-concept','campaign_concept','Campaign package must cite the current campaign concept');
      const assets=current(pkg.assetPackageRef,'produce-assets','campaign_asset_package','Campaign package must pin the exact reviewed asset package version');
      const review=current(pkg.reviewRef,'campaign-review','campaign_review','Campaign package must pin the exact campaign review version');
      if(!same(review.assetPackageRef,assets)||!same(assets.conceptRef,pkg.conceptRef)) throw new Error('Campaign package must preserve the exact reviewed asset lineage');
    }
    if (run.graph.id === 'brand-foundation-contract') {
      const bindings = {
        evidenceRef: ['collect-brand-evidence', 'brand_evidence_ledger'],
        strategyRef: ['develop-brand-strategy', 'brand_strategy'],
        territoryRef: ['develop-brand-territory', 'brand_territories'],
        identityRef: ['develop-brand-identity', 'brand_identity_system'],
        voiceRef: ['develop-brand-voice', 'brand_voice_system'],
        reviewRef: ['review-brand-foundation', 'brand_foundation_review'],
      };
      const output = Object.values(payloads)[0];
      for (const [field, [producer, kind]] of Object.entries(bindings)) {
        if (output?.[field]) current(output[field], producer, kind, 'Brand foundation must pin the current ' + kind);
      }
      if (nodeId === 'publish-foundation-package') {
        const refs = output.evidenceRefs;
        if (refs?.length !== 1) throw new Error('Foundation package requires the reviewed evidence ledger');
        current(refs[0], ...bindings.evidenceRef, 'Foundation package must pin the reviewed evidence ledger');
      }
    }
    if(nodeId==='brand-review') {
      const review=payloads.brand_review;
      current(review.strategyRef,'positioning','brand_strategy','Brand review must cite the current strategy');
      current(review.identityRef,'identity-system','brand_identity_system','Brand review must cite the current identity system');
      current(review.voiceRef,'voice-system','brand_voice_system','Brand review must cite the current voice system');
    }
    if(nodeId==='publish-brand-baseline') {
      const baseline=payloads.brand_baseline,review=latest('brand-review','brand_review');
      for(const [field,node,kind] of [['strategyRef','positioning','brand_strategy'],['identityRef','identity-system','brand_identity_system'],['voiceRef','voice-system','brand_voice_system']]) {
        current(baseline[field],node,kind,`Brand baseline must pin the exact ${field} version reviewed`);
        if(!same(baseline[field],review?.[field])) throw new Error(`Brand baseline ${field} differs from the accepted review`);
      }
    }
    if(nodeId==='fidelity-review') {
      const review=payloads.web_design_review;
      selectedConceptRef(review.conceptRef);
      for(const [field,node,kind] of [['pageMapRef','map-page','page_section_map'],['desktopRef','desktop-design','desktop_web_design'],['mobileRef','mobile-design','mobile_web_design']]) current(review[field],node,kind,`Web acceptance review must cite the exact ${field} version`);
    }
    if(nodeId==='publish-web-package') {
      const pkg=payloads.web_design_package,review=current(pkg.reviewRef,'fidelity-review','web_design_review','Web package must pin the exact fidelity review version');
      selectedConceptRef(pkg.conceptRef);
      if(!same(pkg.conceptRef,review.conceptRef)) throw new Error('Web package concept differs from the accepted review');
      for(const [field,node,kind] of [['pageMapRef','map-page','page_section_map'],['desktopRef','desktop-design','desktop_web_design'],['mobileRef','mobile-design','mobile_web_design']]) {
        current(pkg[field],node,kind,`Web design package must pin the exact ${field} artifact`);
        if(!same(pkg[field],review[field])) throw new Error(`Web package ${field} differs from the accepted review`);
      }
    }
    if(nodeId==='saas-independent-review') current(payloads.saas_design_review.handoffRef,'handoff','creative_design_handoff','SaaS acceptance review must cite the exact handoff version');
    if(nodeId==='publish-saas-package') {
      const pkg=payloads.saas_design_package,review=current(pkg.reviewRef,'saas-independent-review','saas_design_review','SaaS package must pin the exact independent review version');
      const handoff=current(pkg.handoffRef,'handoff','creative_design_handoff','SaaS package must pin the exact handoff version');
      current(pkg.stateMatrixRef,'map-permissions','saas_state_permission_matrix','SaaS package must pin the exact contract-derived state matrix');
      if(!same(review.handoffRef,handoff)||!same(pkg.baselineRef,run.input.designBaselineRef)||!equalArtifactRefs(pkg.apiContractRefs,run.input.beContracts)) throw new Error('SaaS package must pin exact baseline, contracts, handoff, and independent review');
    }
    if(nodeId==='impact-review') {
      const review=payloads.design_system_review;
      current(review.proposalRef,'propose-system-change','design_system_change_proposal','Design-system review must cite the current proposal');
      current(review.validationRef,'validate-representative-pages','design_system_validation','Design-system review must cite the current validation');
    }
    if(nodeId==='publish-design-baseline') {
      const baseline=payloads.design_baseline;
      for(const [field,node,kind] of [['tokensRef','inventory-system','design_system_inventory'],['componentsRef','propose-system-change','design_system_change_proposal'],['patternsRef','validate-representative-pages','design_system_validation'],['migrationRef','impact-review','design_system_review']]) current(baseline[field],node,kind,`Design baseline must pin the exact ${field} version`);
    }
  }
  function decision(nodeId,outcome) {
    if (nodeId === 'promote-directions' && ['a', 'b', 'both'].includes(outcome)) {
      const directions = [completed('wireframe-a', 'wireframe_a'), completed('wireframe-b', 'wireframe_b')];
      const reviews = Object.entries(directionReviewKinds).map(([node, kind]) => completed(node, kind));
      if (directions.some((direction) => !direction) || reviews.some((review) => review?.disposition !== 'complete'))
        throw new Error('Product direction promotion requires both current wireframes and all three complete independent reviews');
      for (const review of reviews) {
        if (!equalArtifactRefs(review.directionRefs, directions))
          throw new Error('Product direction review must retain both exact current wireframe references');
      }
    }
    if (nodeId === 'candidate-disposition' && outcome === 'ready') {
      const shortlist = completed('shortlist-ui-candidates', 'ui_candidate_shortlist');
      if (!shortlist?.candidateRefs?.length || shortlist.candidateRefs.length > 2)
        throw new Error('UI candidate acceptance requires a non-empty shortlist of at most two candidates');
      submission('shortlist-ui-candidates', { ui_candidate_shortlist: shortlist });
    }
    if (nodeId === 'prototype-route' && outcome === 'prototype') {
      const finalists = completed('pin-ui-shortlist', 'pinned_ui_finalists')?.candidateRefs;
      if (finalists?.length !== 2 || same(...finalists))
        throw new Error('Prototype route requires exactly two distinct pinned finalists');
    }
    if (nodeId === 'select-final-ui' && outcome === 'selected') {
      const route = run.nodeStates['prototype-route']?.outcome;
      const evidence = route === 'direct' ? completed('record-no-prototype', 'ui_no_prototype_record')
        : route === 'prototype' ? completed('compare-prototypes', 'ui_prototype_comparison') : null;
      if (!evidence)
        throw new Error('Final UI selection requires the route-specific direct rationale or completed prototype comparison');
      if (route === 'prototype' && evidence.findings?.some((item) => !['resolved', 'accepted-exception'].includes(item.status)))
        throw new Error('Final UI selection cannot rely on a prototype comparison with unresolved findings');
    }
    if(nodeId==='campaign-disposition'&&outcome==='ready') current(latest('campaign-review','campaign_review')?.assetPackageRef,'produce-assets','campaign_asset_package','Campaign acceptance review must cite the exact current asset package version');
    if (nodeId === 'accept-brand-foundation' && outcome === 'ready') {
      submission('review-brand-foundation', {brand_foundation_review: latest('review-brand-foundation', 'brand_foundation_review')});
    }
    if(nodeId==='brand-disposition'&&outcome==='ready') submission('brand-review',{brand_review:latest('brand-review','brand_review')});
    if(nodeId==='web-design-disposition'&&outcome==='ready') submission('fidelity-review',{web_design_review:latest('fidelity-review','web_design_review')});
    if(nodeId==='saas-disposition'&&outcome==='ready') submission('saas-independent-review',{saas_design_review:latest('saas-independent-review','saas_design_review')});
    if(nodeId==='system-disposition'&&outcome==='accepted') submission('impact-review',{design_system_review:latest('impact-review','design_system_review')});
  }
  return {latest,exactRecord,current,selectedConceptRef,submission,decision};
}
