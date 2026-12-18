import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { packs } from '../index.mjs';
import { portableReviewSummary } from '../runtime/engine.mjs';
import { reviewHandoffs } from '../shared/adlc-creative-team/contracts/review-handoff.mjs';
import { validateDomain } from '../runtime/domain.mjs';
const check = ({
  graph = 'request-triage',
  node = 'admission-route',
  action = 'decide',
  state = {},
  payload = {},
} = {}) =>
  validateDomain({
    graph: { id: graph, ...(graph === 'verification' && { version: '0.1.9' }) },
    node: { id: node },
    action,
    state: { artifacts: {}, inputs: {}, mode: 'manual', ...state },
    payload,
  });
const art = (value) => ({ value, version: '1' });

test('bug triage routes only from the completed triage report', () => {
  const state = { completed: { 'triage-bug': { attempt: 1 } }, artifacts: {
    bug_triage: { ...art({ outcome: 'needs-info' }), nodeId: 'triage-bug', attempt: 1 },
  } };
  const args = { graph: 'bug-fast-lane', node: 'bug-triage-route', state };
  assert.equal(check({ ...args, payload: { outcome: 'needs-info' } }).ok, true);
  assert.match(check({ ...args, payload: { outcome: 'ready-for-agent' } }).errors.join(), /completed bug triage/);
  assert.match(check({ ...args, state: { ...state, completed: {} },
    payload: { outcome: 'needs-info' } }).errors.join(), /completed bug triage/);
});
test('technical and Creative gates honor the current assessment', () => {
  const spike = {
    graph: 'implementation', node: 'spike-route', state: { artifacts: { spike_plan: art({ required: true }) } },
  };
  assert.equal(check({ ...spike, payload: { outcome: 'skip' } }).ok, false);
  assert.equal(check({ ...spike, payload: { outcome: 'required' } }).ok, true);
  const conclusion = {
    graph: 'implementation', node: 'spike-result',
    state: { artifacts: { spike_conclusion: art({ outcome: 'pe' }) } },
  };
  assert.equal(check({ ...conclusion, payload: { outcome: 'pass' } }).ok, false);
  assert.equal(check({ ...conclusion, payload: { outcome: 'pe' } }).ok, true);
  const candidateRef = { id: 'candidate', version: '2' };
  const contextRef = { id: 'context', version: '1' };
  const evaluation = { id: 'evaluation', version: '1', candidateRef, contextRef, disposition: 'complete', findings: [] };
  const artifacts = {
    minor_ui_candidate: { ...art({ ...candidateRef, contextRef }), nodeId: 'make-minor-change' },
    ui_change_context: { ...art(contextRef), nodeId: 'pin-current-design' },
    minor_ui_evaluation: { ...art(evaluation), nodeId: 'independent-evaluation' },
  };
  const minor = {
    graph: 'minor-ui-change', node: 'minor-disposition',
    state: {
      artifacts,
      completed: { 'make-minor-change': {}, 'pin-current-design': {}, 'independent-evaluation': {} },
    },
  };
  const accepted = { ...minor, payload: { outcome: 'accepted' } };
  assert.equal(check(accepted).ok, true);
  artifacts.minor_ui_evaluation.value = { ...evaluation, candidateRef: { ...candidateRef, version: '1' } };
  assert.match(check(accepted).errors.join(), /exact candidate/);
  artifacts.minor_ui_evaluation.value = { ...evaluation, contextRef: { ...contextRef, version: '0' } };
  assert.match(check(accepted).errors.join(), /exact change context/);
  artifacts.minor_ui_evaluation.value = { ...evaluation, disposition: 'revision' };
  assert.match(check(accepted).errors.join(), /complete independent evaluation/);
});

function creativeDecisionFixture(graphId, nodeId) {
  const definition = JSON.parse(readFileSync(new URL('../dist/portable/adlc-creative/definition.json', import.meta.url)));
  const graph = definition.graphs.find((item) => item.id === graphId);
  const state = { inputs: {}, completed: {}, artifacts: {}, artifactHistory: [], decisions: [] };
  const save = (producer, name, value) => {
    const record = { version: value.version, value, nodeId: producer, attempt: 1 };
    state.artifacts[name] = record;
    state.artifactHistory.push({ name, ...record });
    state.completed[producer] = { attempt: 1 };
  };
  const invoke = (action, id, payload) => validateDomain({ definition, graph, state, action,
    node: graph.nodes.find((item) => item.id === id), payload });
  return { state, save, invoke, decide: (payload) => invoke('decide', nodeId, payload) };
}

test('portable product direction requires complete independent reviews of both wireframes', () => {
  const { save, decide } = creativeDecisionFixture('product-design-discovery', 'promote-directions');
  const a = { id: 'direction-a', version: '1' }, b = { id: 'direction-b', version: '1' };
  save('wireframe-a', 'wireframe_a', a);
  save('wireframe-b', 'wireframe_b', b);
  const reviewed = { id: 'review', version: '1', directionRefs: [a, b], disposition: 'complete' };
  save('design-norms-review', 'direction_norms_review', { ...reviewed, id: 'norms' });
  save('requirement-fit-review', 'direction_fit_review', { ...reviewed, id: 'requirements' });
  const record = (changes = {}) => save('blind-direction-evaluation', 'blind_direction_evaluation', {
    ...reviewed, id: 'blind', ...changes,
  });
  record({ disposition: 'incomplete' });
  assert.match(decide({ outcome: 'both' }).errors.join(), /three complete independent reviews/);
  record({ directionRefs: [a, { ...b, version: 'old' }] });
  assert.match(decide({ outcome: 'both' }).errors.join(), /both exact current wireframe references/);
  record();
  assert.deepEqual(decide({ outcome: 'both' }).errors, []);
});

test('portable prototype selection binds resolved evidence and the published finalist to the decision', () => {
  const { state, save, decide, invoke } = creativeDecisionFixture('ui-prototype-experiment', 'select-final-ui');
  const a = { id: 'finalist-a', version: '1' }, b = { id: 'finalist-b', version: '2' };
  const candidateSetRef = { id: 'candidate-set', version: '1' };
  state.inputs.uiCandidateSetRef = candidateSetRef;
  save('pin-ui-shortlist', 'pinned_ui_finalists', { id: 'finalists', version: '1', candidateRefs: [a, b] });
  state.completed['prototype-route'] = { outcome: 'prototype' };
  const comparisonRef = { id: 'comparison', version: '1' };
  const compare = (findings) => save('compare-prototypes', 'ui_prototype_comparison', { ...comparisonRef, findings });
  const selection = { outcome: 'selected', supportingEvidence: { selected_candidate_version: { ref: a } } };
  compare([{ status: 'open' }]);
  assert.match(decide(selection).errors.join(), /prototype comparison with unresolved findings/);
  compare([{ status: 'resolved' }]);
  assert.match(decide({ outcome: 'selected' }).errors.join(), /bind one current pinned finalist/);
  assert.deepEqual(decide(selection).errors, []);
  const decision = { ...selection, id: 'choice', revision: 7, nodeId: 'select-final-ui', authorityVerified: true };
  state.decisions.push(decision);
  state.completed[decision.nodeId] = { outcome: decision.outcome };
  const published = { id: 'selection', version: '1', selectedCandidateRef: a,
    candidateSetRef, selectionEvidenceRef: comparisonRef, decisionRef: { id: decision.id, version: '7' } };
  const publish = (candidate) => invoke('submit', 'freeze-ui-selection', { artifacts: { ui_design_selection: art(candidate) } });
  assert.match(publish({ ...published, selectedCandidateRef: b }).errors.join(), /differs from the signed selection/);
  assert.match(publish({ ...published, decisionRef: { ...published.decisionRef, version: '5' } }).errors.join(), /exact accepted decision record/);
  assert.deepEqual(publish(published).errors, []);
});

test('current verification rejects compatibility proof for a superseded plan at the same head', () => {
  const headSha = 'a'.repeat(40);
  const plan = { id: 'plan', version: '2', headSha, riskProbe: { applicable: true, checkName: 'compatibility' } };
  const manifest = {
    id: 'manifest', version: '1', checkoutSha: headSha, expectedScenarios: ['S1'], dimensions: [],
    results: [{ scenarioId: 'S1', result: 'pass', dimensions: {}, evidenceRefs: ['receipt'], environment: 'CI' }],
  };
  const compatibilityProof = {
    planRef: { id: plan.id, version: plan.version }, headSha, result: 'pass', callerVersion: '1',
    procedure: 'Run the prior caller', observed: 'Pass', environment: 'CI', receiptRef: 'receipt',
    checkName: 'compatibility',
  };
  const validate = (proof, modernize = plan) => validateDomain({
    graph: { id: 'verification', version: '0.1.11' },
    node: { id: 'verify-head' }, action: 'submit',
    state: { artifacts: { modernize_report: art(modernize) } },
    payload: { artifacts: { verification_manifest: art({ ...manifest, compatibilityProof: proof }) } },
  });
  assert.deepEqual(validate(compatibilityProof).errors, []);
  const stale = { ...compatibilityProof, planRef: { ...compatibilityProof.planRef, version: '1' } };
  assert.match(validate(stale).errors.join(), /requires a current plan/);
  assert.match(validate(undefined, { ...plan, riskProbe: {} }).errors.join(), /declared compatibility probe/);
  assert.match(validate(
    { ...compatibilityProof, planRef: { id: plan.id } },
    { ...plan, version: undefined },
  ).errors.join(), /versioned compatibility plan/);
});

test('portable council derives reviewer provenance from verified assignments', () => {
  const deliverables = ['prd', 'acceptance.feature'].map((key) => ({
    key, revisionId: '1', digest: createHash('sha256').update(key).digest('hex'),
  }));
  const basis = { id: 'basis', version: '1', deliverables };
  const author = { nodeId: 'draft-requirements', name: 'product_spec_basis', actor: 'pm', session: 'pm-session', value: basis };
  const seats = ['value', 'behavior', 'evidence'].map((axis) => {
    const nodeId = 'product-council-' + axis;
    const actor = axis + '-reviewer';
    const session = axis + '-session';
    return {
      entry: {
        nodeId, name: 'product_council_opinion', actor, session, attempt: 1,
        value: {
          id: axis, version: '1', basisRef: { id: basis.id, version: basis.version }, deliverables,
          verdict: 'pass', rationale: 'Reviewed', findings: [], evidenceRefs: ['receipt'],
        },
      },
      assignment: { actor, session, seat: { agentId: actor, vendor: axis, model: axis + '-model' } },
    };
  });
  const state = {
    artifactHistory: [author, ...seats.map(({ entry }) => entry)],
    completed: Object.fromEntries([author, ...seats.map(({ entry }) => entry)].map(({ nodeId }) => [nodeId, { attempt: 1 }])),
    assignments: Object.fromEntries(seats.map(({ entry, assignment }) => [entry.nodeId, assignment])),
  };
  const validate = () => check({
    graph: 'requirements-baseline', node: 'product-council-route', state,
    payload: {
      outcome: 'pass', attestationVerified: true,
      attestorRoles: ['evidence-attestor'], verifiedClaims: { reviewIndependence: true },
    },
  });
  assert.deepEqual(validate().errors, []);
  for (const { entry, assignment } of seats) {
    entry.value.reviewer = { agentId: entry.actor, executionId: entry.session, vendor: entry.actor, model: entry.actor };
    assignment.seat.vendor = 'same-vendor';
  }
  assert.match(validate().errors.join(), /independent authenticated vendors/);
});
test('G1 admission route uses source rules, including costly and manual research', () => {
  const plan = { entry: 'entry-a', writesPlanned: true, newHighCostEpic: false, researchConclusion: true };
  const state = { artifacts: { admission_plan: art(plan) } };
  assert.equal(check({ state, payload: { outcome: 'write' } }).ok, false);
  assert.equal(check({ state, payload: { outcome: 'human-review' } }).ok, true);
  assert.equal(check({ state: { ...state, mode: 'assisted' }, payload: { outcome: 'write' } }).ok, true);
  assert.equal(
    check({
      state: { artifacts: { admission_plan: art({ ...plan, newHighCostEpic: true, writesPlanned: false }) } },
      payload: { outcome: 'skip' },
    }).ok,
    false,
  );
});
test('triage cannot advance unresolved direction; G1 requires verified human', () => {
  assert.equal(
    check({
      node: 'triage-disposition',
      state: { artifacts: { grill_record: art({ status: 'needs-info' }) } },
      payload: { outcome: 'ready' },
    }).ok,
    false,
  );
  assert.equal(
    check({
      node: 'triage-disposition',
      state: { artifacts: { grill_record: art({ status: 'needs-info' }) } },
      payload: { outcome: 'needs-info' },
    }).ok,
    true,
  );
  assert.equal(
    check({ node: 'g1', payload: { outcome: 'approve', kind: 'agent', authorityVerified: true } }).ok,
    false,
  );
  assert.equal(
    check({ node: 'g1', payload: { outcome: 'approve', kind: 'human', authorityVerified: true } }).ok,
    true,
  );
});
test('G3 routes behavior changes back and rejects old or unverified audits', () => {
  const m = { id: 'm', version: '2', behaviorChanged: true, systemScope: 'in-system' };
  const a = {
    id: 'a',
    version: '1',
    manifestRef: { id: 'm', version: '2' },
    behaviorChanged: true,
    findings: [],
  };
  const state = { artifacts: { visual_manifest: art(m), visual_audit: art(a) } };
  assert.equal(
    check({ graph: 'g3-visual-contract', node: 'g3', state, payload: { outcome: 'return-to-g2' } }).ok,
    true,
  );
  assert.equal(
    check({
      graph: 'g3-visual-contract',
      node: 'g3',
      state,
      payload: { outcome: 'approve', kind: 'human', authorityVerified: true },
    }).ok,
    false,
  );
  assert.equal(
    check({
      graph: 'g3-visual-contract',
      node: 'g3',
      state: {
        artifacts: {
          visual_manifest: art(m),
          visual_audit: art({ ...a, manifestRef: { id: 'm', version: '1' } }),
        },
      },
      payload: { outcome: 'return-to-g2' },
    }).ok,
    false,
  );
  const clean = {
    artifacts: {
      visual_manifest: art({ ...m, behaviorChanged: false }),
      visual_audit: art({ ...a, behaviorChanged: false, unverified: ['contrast'] }),
    },
    mode: 'assisted',
  };
  assert.match(
    check({
      graph: 'g3-visual-contract',
      node: 'g3',
      state: clean,
      payload: { outcome: 'approve', kind: 'agent', authorityVerified: true },
    }).errors.join(),
    /verified audit/,
  );
});
test('G2 and G5 fail closed when trusted facts are unavailable; holds stay possible', () => {
  assert.equal(
    check({
      graph: 'requirements-baseline',
      node: 'requirements-gate',
      payload: { outcome: 'accept', kind: 'agent' },
    }).ok,
    false,
  );
  assert.equal(
    check({ graph: 'requirements-baseline', node: 'requirements-gate', payload: { outcome: 'hold' } }).ok,
    true,
  );
  assert.equal(
    check({
      graph: 'verification',
      node: 'g5',
      payload: { outcome: 'accept', kind: 'human', authorityVerified: true },
    }).ok,
    false,
  );
  assert.equal(check({ graph: 'verification', node: 'g5', payload: { outcome: 'hold' } }).ok, true);
});
test('source validators reject malformed artifacts and permit valid admission plan', () => {
  assert.equal(
    check({ action: 'submit', payload: { artifacts: { admission_plan: art({ entry: 'entry-a' }) } } }).ok,
    false,
  );
  assert.equal(
    check({
      action: 'submit',
      payload: {
        artifacts: {
          admission_plan: art({
            entry: 'entry-a',
            writesPlanned: false,
            newHighCostEpic: false,
            researchConclusion: false,
          }),
        },
      },
    }).ok,
    true,
  );
  assert.equal(
    check({
      graph: 'pre-g2-interaction',
      node: 'design-interaction',
      action: 'submit',
      payload: { artifacts: { interaction_design: art({ id: 'x', version: '1' }) } },
    }).ok,
    false,
  );
});
test('engineering pins are checked and merge provenance cannot be self asserted', () => {
  const pins = [
    { contractId: 'PRC-1', section: 'product', commit: 'a'.repeat(40) },
    { contractId: 'PRC-1', section: 'technical', commit: 'b'.repeat(40) },
  ];
  assert.equal(
    check({ graph: 'implementation', action: 'start', state: { inputs: { contract_pins: pins } } }).ok,
    false,
  );
  assert.equal(
    check({ graph: 'technical-design', action: 'start', state: { inputs: { contract_pins: [pins[0]] } } }).ok,
    true,
  );
  assert.equal(
    check({
      graph: 'technical-design',
      action: 'start',
      state: { inputs: { contract_pins: [{ ...pins[0], commit: 'bad' }] } },
    }).ok,
    false,
  );
});

test('real triage contract checks report and exact route', async () => {
  const { readFileSync } = await import('node:fs');
  const definition = JSON.parse(
    readFileSync(new URL('../dist/portable/adlc/definition.json', import.meta.url)),
  );
  const graph = definition.graphs.find((g) => g.id === 'request-triage' && g.version === '0.2.2');
  const source_request = { id: 'request', version: '1' };
  const report = {
    id: 'report',
    version: '1',
    requestRefs: [{ id: 'request', version: '1' }],
    category: 'bug',
    surface: 'issue',
    disposition: 'ready',
    duplicateCheck: { result: 'none', sourceRef: 'search' },
    priorDecisionCheck: { result: 'none', sourceRef: 'search' },
    claimCheck: { result: 'confirmed', sourceRef: 'repro' },
    brief: {
      problem: 'bad',
      acceptanceBoundary: 'fixed',
      evidenceRef: 'repro',
      owner: 'owner',
      nextGraph: 'implementation',
    },
  };
  const node = graph.nodes.find((n) => n.id === 'assess-request');
  const state = { inputs: { source_request }, artifacts: {}, completed: {}, mode: 'manual' };
  assert.equal(validateDomain({ definition, graph, node: null, state, action: 'start' }).ok, true);
  assert.equal(
    validateDomain({
      definition,
      graph,
      node,
      state,
      action: 'submit',
      payload: { artifacts: { triage_report: art(report) } },
    }).ok,
    true,
  );
  const bad = { ...report, claimCheck: { result: 'unverified', sourceRef: 'repro' } };
  assert.equal(
    validateDomain({
      definition,
      graph,
      node,
      state,
      action: 'submit',
      payload: { artifacts: { triage_report: art(bad) } },
    }).ok,
    false,
  );
  const gate = graph.nodes.find((n) => n.id === 'triage-disposition');
  state.artifacts = {
    triage_report: { ...art(report), nodeId: node.id },
    grill_record: art({ status: 'complete' }),
  };
  state.completed[node.id] = {};
  assert.equal(
    validateDomain({ definition, graph, node: gate, state, action: 'decide', payload: { outcome: 'ready' } })
      .ok,
    true,
  );
  assert.equal(
    validateDomain({ definition, graph, node: gate, state, action: 'decide', payload: { outcome: 'closed' } })
      .ok,
    false,
  );
});
test('attested G3 clean approval and G4 require scoped local evidence', () => {
  const state = {
    mode: 'assisted',
    artifacts: {
      visual_manifest: art({ id: 'm', version: '1', behaviorChanged: false, systemScope: 'in-system' }),
      visual_audit: art({
        id: 'a',
        version: '1',
        manifestRef: { id: 'm', version: '1' },
        behaviorChanged: false,
        findings: [],
        unverified: [],
      }),
    },
  };
  const payload = {
    outcome: 'approve',
    kind: 'agent',
    roles: ['design-director'],
    authorityVerified: true,
    attestationVerified: true,
    attestorRoles: ['evidence-attestor'],
    verifiedClaims: { candidateProvenance: true, reviewIndependence: true },
  };
  assert.equal(check({ graph: 'g3-visual-contract', node: 'g3', state, payload }).ok, true);
  assert.equal(
    check({ graph: 'g3-visual-contract', node: 'g3', state, payload: { ...payload, attestorRoles: [] } }).ok,
    false,
  );
  const g4 = {
    ...payload,
    outcome: 'accept',
    verifiedClaims: { currentContracts: true, reviewIndependence: true },
  };
  assert.equal(check({ graph: 'technical-design', node: 'g4', payload: g4 }).ok, true);
  assert.equal(
    check({
      graph: 'technical-design',
      node: 'g4',
      payload: { ...g4, verifiedClaims: { currentContracts: true } },
    }).ok,
    false,
  );
});

test('G2 accepts exact reviewed revisions only with human and scoped attestation', () => {
  const deliverables = [
    { key: 'prd', revisionId: '1', digest: 'a'.repeat(64) },
    { key: 'acceptance.feature', revisionId: '2', digest: 'b'.repeat(64) },
  ];
  const manifest = {
    id: 'manifest',
    version: '1',
    egmReportRef: 'egm',
    supersedes: null,
    unresolvedEscalations: [],
    assumptions: [],
    deliverables,
  };
  const egm = {
    id: 'egm',
    scope: 'small',
    complianceRelevant: false,
    deliverables,
    rounds: [{ reviewers: { 'naive-reader': 'ran', 'bdd-testability': 'ran' }, findings: [] }],
  };
  const state = { artifacts: { approval_manifest: art(manifest), egm_report: art(egm) } };
  const args = {
    graph: { id: 'requirements-baseline', version: '0.1.2' },
    node: { id: 'requirements-gate' },
    state,
    action: 'decide',
    payload: {
      outcome: 'accept',
      kind: 'human',
      authorityVerified: true,
      attestationVerified: true,
      attestorRoles: ['evidence-attestor'],
      verifiedClaims: { currentDocuments: true, reviewIndependence: true },
    },
  };
  assert.equal(validateDomain(args).ok, true);
  assert.equal(
    validateDomain({
      ...args,
      state: {
        artifacts: {
          ...state.artifacts,
          egm_report: art({
            ...egm,
            deliverables: [{ ...deliverables[0], revisionId: 'old' }, deliverables[1]],
          }),
        },
      },
    }).ok,
    false,
  );
  assert.equal(validateDomain({ ...args, payload: { ...args.payload, kind: 'agent' } }).ok, false);
});

test('G5 requires matching PR head, passing evidence and current pins', () => {
  const head = 'a'.repeat(40),
    pins = [
      { contractId: 'p', section: 'product', commit: 'b'.repeat(40) },
      { contractId: 'p', section: 'technical', commit: 'c'.repeat(40) },
    ];
  const manifest = {
    checkoutSha: head,
    expectedScenarios: ['S1'],
    dimensions: [],
    results: [{ scenarioId: 'S1', result: 'pass', dimensions: {}, evidenceRefs: ['receipt'] }],
  };
  const reviews = {
    headSha: head,
    reviews: Object.fromEntries(
      ['interrogate', 'deep-review', 'edge-cases', 'security-review'].map((k) => [
        k,
        { status: 'completed', findings: [] },
      ]),
    ),
  };
  const state = {
    inputs: { pr_head: { headSha: head }, contract_pins: pins },
    artifacts: { verification_manifest: art(manifest), pr_reviews: art(reviews) },
  };
  const snapshot = { headSha: head, upToDate: true, checksPassed: true, currentPins: pins, prPins: pins };
  const payload = {
    outcome: 'accept',
    kind: 'human',
    attestationVerified: true,
    attestorRoles: ['evidence-attestor'],
    verifiedClaims: {
      currentContracts: true,
      reviewIndependence: true,
      currentPull: true,
      headSha: head,
      pullSnapshot: snapshot,
    },
  };
  assert.equal(check({ graph: 'verification', node: 'g5', state, payload }).ok, true);
  assert.equal(
    check({
      graph: 'verification',
      node: 'g5',
      state,
      payload: {
        ...payload,
        verifiedClaims: { ...payload.verifiedClaims, pullSnapshot: { ...snapshot, headSha: 'd'.repeat(40) } },
      },
    }).ok,
    false,
  );
  assert.equal(
    check({
      graph: 'verification',
      node: 'g5',
      state: {
        ...state,
        artifacts: { ...state.artifacts, verification_manifest: art({ ...manifest, results: [] }) },
      },
      payload,
    }).ok,
    false,
  );
});

test('implementation start accepts an exact publication pin only with signed local attestation', () => {
  const pins = [
    { contractId: 'p', section: 'product', commit: 'a'.repeat(40) },
    { contractId: 'p', section: 'technical', commit: 'b'.repeat(40) },
  ];
  const inputs = {
    contract_pins: pins,
    contract_merge_receipt: {
      section: 'technical',
      contractId: 'p',
      mergeCommitSha: 'b'.repeat(40),
      supersedes: null,
    },
  };
  const args = {
    graph: { id: 'implementation' },
    node: null,
    state: { inputs },
    action: 'start',
    payload: {
      attestationVerified: true,
      attestorRoles: ['evidence-attestor'],
      verifiedClaims: { currentContracts: true, publicationVerified: true },
    },
  };
  assert.equal(validateDomain(args).ok, true);
  assert.equal(
    validateDomain({ ...args, payload: { ...args.payload, attestationVerified: false } }).ok,
    false,
  );
  assert.equal(
    validateDomain({
      ...args,
      state: {
        inputs: {
          ...inputs,
          contract_merge_receipt: { ...inputs.contract_merge_receipt, mergeCommitSha: 'c'.repeat(40) },
        },
      },
    }).ok,
    false,
  );
});

test('contract-receipt implementation validates a supplied triage handoff', () => {
  const definition = JSON.parse(readFileSync(new URL('../dist/portable/adlc/definition.json', import.meta.url)));
  const graph = definition.graphs.find((item) => item.id === 'implementation' && item.version === '0.1.11');
  const project = '/fixture-project';
  const pins = [{ contractId: 'p', section: 'product', commit: 'a'.repeat(40) },
    { contractId: 'p', section: 'technical', commit: 'b'.repeat(40) }];
  const reportRef = { id: 'triage-report', version: '1' };
  const input = { projectId: 'product', contract_pins: pins, contract_merge_receipt: {
    contractId: 'p', section: 'technical', mergeCommitSha: pins[1].commit, supersedes: null,
  } };
  const publication = { currentContracts: true, publicationVerified: true };
  const payload = { attestationVerified: true, attestorRoles: ['evidence-attestor'], verifiedClaims: publication };
  const args = { definition, graph, node: null, action: 'start', state: { project, inputs: input }, payload };
  assert.equal(validateDomain(args).ok, true);
  const startFrom = (source, handoff = reportRef) => validateDomain({ ...args,
    state: { project, inputs: { ...input, triage_handoff: handoff } }, payload: source
      ? { ...payload, verifiedClaims: { ...publication, crossRunVerified: true, sourceRuns: [source] } } : payload,
  });
  assert.match(startFrom().errors.join(), /signed local source-run attestation/);
  const grillRef = { id: 'grill-record', version: '1' };
  const source = { id: 'triage-run', project, packId: 'adlc', status: 'completed', input: { projectId: 'product' },
    graph: { id: 'request-triage', version: '0.2.2' }, nodeStates: {
      'assess-request': { status: 'completed', artifacts: [
        { ...reportRef, kind: 'triage_report' }, { ...grillRef, kind: 'grill_record' },
      ], output: { ...reportRef, brief: { nextGraph: 'implementation' } } },
      'triage-disposition': { outcome: 'ready' }, 'triage-ready': { status: 'completed' }, g1: { outcome: 'accept' },
    },
  };
  assert.equal(startFrom(source).ok, true);
  assert.match(startFrom(source, grillRef).errors.join(), /exactly one current triage report/);
  assert.match(startFrom(source, [reportRef, grillRef]).errors.join(), /exactly one current triage report/);
  const assessment = source.nodeStates['assess-request'];
  const withEnvelopeIdentity = { ...source, nodeStates: { ...source.nodeStates, 'assess-request': {
    ...assessment, output: { brief: assessment.output.brief },
  } } };
  assert.equal(startFrom(withEnvelopeIdentity).ok, true);
  const olderRef = { id: reportRef.id, version: '0' };
  const stale = { ...source, nodeStates: { ...source.nodeStates, 'assess-request': {
    ...assessment, artifacts: [...assessment.artifacts, { ...olderRef, kind: 'triage_report' }],
  } } };
  assert.match(startFrom(stale, olderRef).errors.join(), /exactly one current triage report/);
  assert.match(startFrom({ ...source, nodeStates: { ...source.nodeStates, g1: { outcome: 'hold' } } }).errors.join(),
    /Triage handoff needs a ready report/);
});

for (const version of ['0.1.10', '0.1.11']) {
  test(`portable verification ${version} binds G5 to completed independent security evidence`, () => {
    const headSha = 'a'.repeat(40);
    const pins = [{ contractId: 'p', section: 'product', commit: 'b'.repeat(40) }];
    const record = (nodeId, value) => ({ ...art(value), nodeId, attempt: 1 });
    const review = { status: 'completed', findings: [],
      dimensions: ['security', 'performance', 'logic', 'data-migration', 'tests', 'api-maintainability'] };
    const assessment = { conclusion: 'Reviewed', evidenceRefs: ['review-log'] };
    const aggregate = { id: 'combined', version: '1', headSha,
      reviews: Object.fromEntries(['interrogate', 'deep-review', 'edge-cases', 'security-review', 'council']
        .map((kind) => [kind, review])), assessments: { standards: assessment, spec: assessment } };
    const state = { inputs: { pr_head: { headSha }, contract_pins: pins }, completed: {
      'security-review': { attempt: 1 }, 'review-head': { attempt: 1 },
    }, artifacts: {
      head_security_review: record('security-review', { id: 'security', version: '1', headSha, review }),
      pr_reviews: record('review-head', aggregate),
      modernize_report: record('modernize', { id: 'plan', version: '1', headSha, riskProbe: { applicable: false } }),
      verification_manifest: record('verify-head', { checkoutSha: headSha, expectedScenarios: ['S1'], dimensions: [],
        results: [{ scenarioId: 'S1', result: 'pass', dimensions: {}, evidenceRefs: ['receipt'] }] }),
    } };
    const args = { graph: { id: 'verification', version }, state };
    const submit = () => validateDomain({ ...args, action: 'submit', node: { id: 'review-head' },
      payload: { artifacts: { pr_reviews: art(aggregate) } } });
    const decide = () => validateDomain({ ...args, action: 'decide', node: { id: 'g5' }, payload: {
      outcome: 'accept', kind: 'human', attestationVerified: true, attestorRoles: ['evidence-attestor'], verifiedClaims: {
        currentContracts: true, reviewIndependence: true, currentPull: true, headSha,
        pullSnapshot: { headSha, upToDate: true, checksPassed: true, currentPins: pins, prPins: pins },
      },
    } });
    assert.deepEqual(submit().errors, []);
    assert.deepEqual(decide().errors, []);
    state.artifacts.head_security_review.value.review = { status: 'not-run', findings: [] };
    assert.match(submit().errors.join(), /preserve the independent security review/);
    assert.match(decide().errors.join(), /preserve the independent security review/);
  });
}

test('G3 design publication binds exact approved decision, audit, manifest and pins', async () => {
  const { createHash } = await import('node:crypto');
  const digest = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
  const pins = [{ contractId: 'p', section: 'product', commit: 'a'.repeat(40) }];
  const manifest = { id: 'manifest', version: '1' },
    audit = { id: 'audit', version: '1', manifestRef: { id: 'manifest', version: '1' } };
  const request = {
    id: 'pub',
    version: '1',
    section: 'design',
    runId: 'run',
    decisionId: 'decision',
    manifest: { id: 'manifest', revisionId: '1' },
    audit: { id: 'audit', revisionId: '1' },
    pullNumber: 1,
    contract_pins: pins,
  };
  const state = {
    runId: 'run',
    inputs: { contract_pins: pins },
    completed: { g3: { outcome: 'approve' } },
    artifacts: { visual_manifest: art(manifest), visual_audit: art(audit) },
    decisions: [
      {
        id: 'decision',
        nodeId: 'g3',
        outcome: 'approve',
        subjects: {
          visual_manifest: { version: '1', digest: digest(manifest) },
          visual_audit: { version: '1', digest: digest(audit) },
        },
      },
    ],
  };
  const args = {
    definition: { id: 'creative-team' },
    graph: { id: 'g3-visual-contract', version: '0.1.3' },
    node: { id: 'publish-design' },
    state,
    action: 'submit',
    payload: { artifacts: { design_publication_request: art(request) } },
  };
  assert.equal(validateDomain(args).ok, true);
  assert.equal(
    validateDomain({
      ...args,
      payload: { artifacts: { design_publication_request: art({ ...request, decisionId: 'old' }) } },
    }).ok,
    false,
  );
  assert.equal(
    validateDomain({
      ...args,
      state: { ...state, artifacts: { ...state.artifacts, visual_audit: art({ ...audit, version: '2' }) } },
    }).ok,
    false,
  );
  assert.equal(
    validateDomain({
      ...args,
      payload: { artifacts: { design_publication_request: art({ ...request, contract_pins: [] }) } },
    }).ok,
    false,
  );
});

test('triage follow-up accepts only attested matching prior needs-info run', async () => {
  const { readFileSync } = await import('node:fs');
  const def = JSON.parse(readFileSync(new URL('../dist/portable/adlc/definition.json', import.meta.url)));
  const graph = def.graphs.find((g) => g.id === 'request-triage' && g.version === '0.2.2');
  const source = {
    id: 'old-run',
    project: 'project',
    packId: 'adlc',
    graph: { id: 'request-triage', version: '0.2.2' },
    status: 'completed',
    input: { projectId: 'p', source_request: { id: 'request', version: '1' } },
    nodeStates: {
      'assess-request': {
        artifacts: [{ id: 'report', version: '1' }],
        output: { disposition: 'needs-info' },
      },
      'triage-disposition': { outcome: 'needs-info' },
    },
  };
  const state = {
    project: 'project',
    inputs: {
      projectId: 'p',
      source_request: { id: 'request', version: '2' },
      previous_triage: { id: 'report', version: '1' },
      reporter_update: { id: 'update', version: '1' },
    },
  };
  const payload = {
    attestationVerified: true,
    attestorRoles: ['evidence-attestor'],
    verifiedClaims: { crossRunVerified: true, sourceRuns: [source] },
  };
  const args = { definition: def, graph, node: null, state, action: 'start', payload };
  assert.equal(validateDomain(args).ok, true);
  assert.equal(validateDomain({ ...args, payload: { ...payload, attestationVerified: false } }).ok, false);
  assert.equal(
    validateDomain({
      ...args,
      payload: {
        ...payload,
        verifiedClaims: { ...payload.verifiedClaims, sourceRuns: [{ ...source, project: 'other' }] },
      },
    }).ok,
    false,
  );
  assert.equal(
    validateDomain({
      ...args,
      state: { ...state, inputs: { ...state.inputs, previous_triage: { id: 'report', version: 'old' } } },
    }).ok,
    false,
  );
});

test('publication and merge submissions require approved exact subjects and current attestation', async () => {
  const { createHash } = await import('node:crypto');
  const dig = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
  const pins = [
    { contractId: 'p', section: 'product', commit: 'a'.repeat(40) },
    { contractId: 'p', section: 'technical', commit: 'b'.repeat(40) },
  ];
  const doc = { id: 'm', version: '1', supersedes: null };
  const decision = {
    id: 'd',
    nodeId: 'requirements-gate',
    outcome: 'accept',
    subjects: { approval_manifest: { version: '1', digest: dig(doc) } },
  };
  const state = {
    runId: 'r',
    inputs: { contract_pins: pins },
    completed: { 'requirements-gate': { outcome: 'accept' } },
    decisions: [decision],
    artifacts: { approval_manifest: art(doc) },
  };
  const request = {
    section: 'product',
    runId: 'r',
    decisionId: 'd',
    manifest: { id: 'm', revisionId: '1' },
    pullNumber: 1,
    contract_pins: [],
  };
  const attest = {
    attestationVerified: true,
    attestorRoles: ['evidence-attestor'],
    verifiedClaims: { currentDocuments: true, publicationReady: true },
  };
  const args = {
    graph: { id: 'requirements-baseline' },
    node: { id: 'publish-baseline' },
    state,
    action: 'submit',
    payload: { ...attest, artifacts: { contract_publication_request: art(request) } },
  };
  assert.equal(validateDomain(args).ok, true);
  assert.equal(
    validateDomain({
      ...args,
      payload: { ...args.payload, artifacts: { contract_publication_request: art({}) } },
    }).ok,
    false,
  );
  assert.equal(
    validateDomain({
      ...args,
      state: { ...state, artifacts: { approval_manifest: art({ ...doc, version: '2' }) } },
    }).ok,
    false,
  );
  assert.equal(
    validateDomain({ ...args, payload: { ...args.payload, attestationVerified: false } }).ok,
    false,
  );
  const tech = { id: 't', version: '1' },
    td = {
      id: 'g4d',
      nodeId: 'g4',
      outcome: 'accept',
      subjects: { technical_approval_manifest: { version: '1', digest: dig(tech) } },
    };
  const ts = {
    runId: 'r',
    inputs: { contract_pins: pins },
    completed: { g4: { outcome: 'accept' } },
    decisions: [td],
    artifacts: { technical_approval_manifest: art(tech) },
  };
  const tr = {
    section: 'technical',
    runId: 'r',
    decisionId: 'g4d',
    manifest: { id: 't', revisionId: '1' },
    pullNumber: 2,
    contract_pins: pins,
  };
  const tp = {
    attestationVerified: true,
    attestorRoles: ['evidence-attestor'],
    verifiedClaims: { currentContracts: true, publicationReady: true },
    artifacts: { technical_publication_request: art(tr) },
  };
  const ta = {
    graph: { id: 'technical-design' },
    node: { id: 'publish-technical' },
    state: ts,
    action: 'submit',
    payload: tp,
  };
  assert.equal(validateDomain(ta).ok, true);
  assert.equal(
    validateDomain({
      ...ta,
      payload: { ...tp, artifacts: { technical_publication_request: art({ ...tr, decisionId: 'old' }) } },
    }).ok,
    false,
  );
  const head = 'c'.repeat(40),
    manifest = { id: 'v', version: '1' },
    md = {
      id: 'g5d',
      nodeId: 'g5',
      outcome: 'accept',
      subjects: { verification_manifest: { version: '1', digest: dig(manifest) } },
    };
  const context = { riskLevel: 'low', neverAutoMerge: [], authorAgentId: 'author', evidenceComplete: true };
  const ms = {
    runId: 'r',
    inputs: { contract_pins: pins, pr_head: { repository: 'o/r', pullNumber: 3, headSha: head } },
    completed: { g5: { outcome: 'accept' } },
    decisions: [md],
    artifacts: { verification_manifest: art(manifest), merge_context: art(context) },
  };
  const mr = {
    runId: 'r',
    decisionId: 'g5d',
    repository: 'o/r',
    pullNumber: 3,
    headSha: head,
    manifest: { id: 'v', revisionId: '1' },
    contract_pins: pins,
    ...context,
  };
  const mp = {
    attestationVerified: true,
    attestorRoles: ['evidence-attestor'],
    verifiedClaims: { currentContracts: true, currentPull: true, headSha: head },
    artifacts: { implementation_merge_request: art(mr) },
  };
  const ma = {
    graph: { id: 'verification', version: '0.1.11' },
    node: { id: 'request-merge' },
    state: ms,
    action: 'submit',
    payload: mp,
  };
  assert.equal(validateDomain(ma).ok, true);
  assert.equal(
    validateDomain({
      ...ma,
      payload: {
        ...mp,
        artifacts: { implementation_merge_request: art({ ...mr, headSha: 'd'.repeat(40) }) },
      },
    }).ok,
    false,
  );
  const receipt = {
    repository: 'o/r',
    pullNumber: 3,
    headSha: head,
    decisionId: 'g5d',
    manifestId: 'v',
    revisionId: '1',
    mergeCommitSha: 'e'.repeat(40),
  };
  const da = {
    graph: { id: 'code-delivery', version: '0.1.1' },
    node: { id: 'collect-delivery-evidence' },
    state: { inputs: { contract_pins: pins, implementation_merge_request: mr } },
    action: 'submit',
    payload: {
      attestationVerified: true,
      attestorRoles: ['evidence-attestor'],
      verifiedClaims: { mergeReceiptVerified: true, currentContracts: true, mergeReceipt: receipt },
      artifacts: { implementation_merge_observation: art({ receipt }) },
    },
  };
  assert.equal(validateDomain(da).ok, true);
  assert.equal(
    validateDomain({
      ...da,
      payload: { ...da.payload, artifacts: { implementation_merge_observation: art({}) } },
    }).ok,
    false,
  );
});

test('verification exception uses signed supporting evidence and never allows a failed result', () => {
  const head = 'a'.repeat(40),
    manifest = {
      checkoutSha: head,
      expectedScenarios: ['S1'],
      dimensions: [],
      results: [{ scenarioId: 'S1', result: 'unverified', dimensions: {}, evidenceRefs: ['receipt'] }],
    };
  const state = {
    inputs: { pr_head: { headSha: head } },
    artifacts: {
      verification_manifest: art(manifest),
      modernize_report: art({
        id: 'plan', version: '1', headSha: head, riskProbe: { applicable: false, reason: 'No affected callers' },
      }),
    },
  };
  const payload = {
    outcome: 'accept',
    kind: 'human',
    roles: ['human-owner'],
    evidence: ['acceptance_exception'],
    supportingEvidence: { acceptance_exception: { ref: 'risk-record', reason: 'gap', risk: 'known' } },
    attestationVerified: true,
    attestorRoles: ['evidence-attestor'],
    verifiedClaims: { currentContracts: true, reviewIndependence: true, currentPull: true, headSha: head },
  };
  const a = {
    graph: { id: 'verification', version: '0.1.11' },
    node: { id: 'verification-exception' },
    state,
    action: 'decide',
    payload,
  };
  assert.equal(validateDomain(a).ok, true);
  assert.equal(
    validateDomain({
      ...a,
      payload: {
        ...payload,
        supportingEvidence: { acceptance_exception: { ref: 'risk-record', reason: 'gap' } },
      },
    }).ok,
    false,
  );
  assert.equal(
    validateDomain({
      ...a,
      state: {
        ...state,
        artifacts: {
            ...state.artifacts,
          verification_manifest: art({ ...manifest, results: [{ ...manifest.results[0], result: 'fail' }] }),
        },
      },
    }).ok,
    false,
  );
});
test('legacy verification acceptance does not impose a PR-head contract', () => {
  const a = {
    graph: { id: 'verification', version: '0.1.7' },
    node: { id: 'acceptance-gate' },
    state: { inputs: {}, artifacts: {} },
    action: 'decide',
    payload: { outcome: 'accept' },
  };
  assert.equal(validateDomain(a).ok, true);
});

test('G3 approval requires an owner or design-director role', () => {
  const state = {
    mode: 'assisted',
    artifacts: {
      visual_manifest: art({ id: 'm', version: '1', behaviorChanged: false, systemScope: 'in-system' }),
      visual_audit: art({
        id: 'a',
        version: '1',
        manifestRef: { id: 'm', version: '1' },
        behaviorChanged: false,
        findings: [],
        unverified: [],
      }),
    },
  };
  const payload = {
    outcome: 'approve',
    kind: 'human',
    roles: ['human-owner'],
    authorityVerified: true,
    attestationVerified: true,
    attestorRoles: ['evidence-attestor'],
    verifiedClaims: { candidateProvenance: true, reviewIndependence: true },
  };
  const args = { graph: 'g3-visual-contract', node: 'g3', state, payload };
  assert.equal(check(args).ok, true);
  assert.equal(check({ ...args, payload: { ...payload, roles: [] } }).ok, false);
  assert.equal(
    check({ ...args, payload: { ...payload, kind: 'agent', roles: ['design-director'] } }).ok,
    true,
  );
  assert.equal(check({ ...args, payload: { ...payload, kind: 'agent', roles: ['other'] } }).ok, false);
});


test('portable handoff submission and recovery bind each receipt to its active source and receiver', () => {
  for (const definition of packs) for (const graph of definition.graphs) {
    const route = reviewHandoffs[graph.id];
    const node = graph.nodes.find(n => n.id === route?.receiver);
    if (!node) continue;
    const state = { runId: 'local-run', graphId: graph.id, packId: definition.id, inputs: {}, mode: 'manual',
      completed: { [route.gate]: { outcome: route.outcome }, [route.producer]: { attempt: 1 } },
      decisions: [{ id: 'route-2', nodeId: route.gate, outcome: route.outcome }],
      artifacts: { [route.kind]: { value: { id: 'report', version: '2' }, version: '2', nodeId: route.producer, attempt: 1 } }, ends: [] };
    const receipt = { id: 'handoff', version: '1', sourceRunId: state.runId, sourceRevision: '2',
      sourceDecisionId: 'route-2', ownerId: 'receiver', trackingRef: 'work/123', nextAction: 'Review findings',
      resumeWhen: 'A revised candidate is ready', evidenceRefs: ['report/2'] };
    const record = { value: receipt, version: '1', nodeId: node.id, actor: 'receiver', attempt: 1 };
    const submit = value => validateDomain({ graph, definition, node, state, action: 'submit',
      payload: { actor: record.actor, artifacts: { review_handoff_receipt: { ...record, value } } } });
    assert.deepEqual(submit(receipt).errors, []);
    assert.match(submit({ ...receipt, sourceDecisionId: 'old' }).errors.join(), /current decision/);
    state.artifacts.review_handoff_receipt = record;
    state.completed[node.id] = { attempt: 1 };
    const recover = () => validateDomain({ graph, definition, state, action: 'recover' });
    assert.deepEqual(recover().errors, []);
    assert.equal(portableReviewSummary(state).reviewHandoff, undefined);
    state.ends.push({ nodeId: route.terminal });
    assert.deepEqual(portableReviewSummary(state).reviewHandoff, receipt);
    record.actor = 'unrelated';
    assert.match(recover().errors.join(), /assigned receiving task/);
    delete state.artifacts.review_handoff_receipt;
    assert.match(recover().errors.join(), /Review handoff needs/);
  }
});
