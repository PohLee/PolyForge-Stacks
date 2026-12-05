import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDomain } from '../runtime/domain.mjs';
const check = ({
  graph = 'request-triage',
  node = 'admission-route',
  action = 'decide',
  state = {},
  payload = {},
} = {}) =>
  validateDomain({
    graph: { id: graph },
    node: { id: node },
    action,
    state: { artifacts: {}, inputs: {}, mode: 'manual', ...state },
    payload,
  });
const art = (value) => ({ value, version: '1' });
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
    artifacts: { verification_manifest: art(manifest) },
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
