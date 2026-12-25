import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pack, createAdlcHostApi } from '../shared/adlc/index.mjs';
import { productCouncilRoles } from '../shared/adlc/target-workflow-graphs.mjs';
import { validateProductSpecBasis } from '../shared/adlc/product-review.mjs';
import { targetEntryVersion } from '../shared/adlc/product-method-contracts.mjs';
import { assertVerificationRoute, checkCompatibilityProof, checkModernizeBasis, checkReviewAxes,
  checkDesignBasis, checkDesignReadback, checkLeadHandoff } from '../shared/adlc/runtime/technical-workflow.mjs';

const { GraphEngine, runValidationDigest } = await import(process.env.PINNED_CORE_ARTIFACT
  ? pathToFileURL(resolve(process.env.PINNED_CORE_ARTIFACT, 'src/core/index.mjs')).href
  : new URL('../../Paperclip-PolyForge-Graph/src/core/index.mjs', import.meta.url).href);
const owner = { id: 'owner', roles: ['human-owner'], kind: 'human', executionId: null };
const actorFor = role => ({ id: role, roles: [role], executionId: role + '-execution', kind: 'agent' });
const ids = Object.keys(productCouncilRoles);
const digest = value => createHash('sha256').update(value).digest('hex');
const subjects = ['prd', 'acceptance.feature'].map(key => ({ key, revisionId: key + '-revision', digest: digest(key) }));
const basis = { id: 'draft', version: 'v1', deliverables: subjects, sourceRefs: ['decision-1'], changeType: 'existing',
  behaviors: [{ currentBehavior: 'Saved drafts survive reload', observationRefs: ['test/save-draft'], commitment: 'Preserve saved drafts',
    bddIds: ['BDD-1'], rationaleStatus: 'unknown', rationale: 'No earlier decision found' }] };
const opinion = (id, verdict = 'pass') => ({ id, version: '1', deliverables: subjects, basisRef: { id: 'draft', version: 'v1' },
  verdict, rationale: 'Checked the saved draft scenario', evidenceRefs: ['BDD-1'],
  findings: verdict === 'pass' ? [] : [{ id: 'F-1', severity: 'blocking', finding: 'Missing error behavior', sourceRef: 'prd' }] });
const ref = (kind, { id, version }) => ({ kind, id, version });
function completed(kind, payload, actor) {
  const artifacts = [ref(kind, payload)];
  const output = { adlcProductMethods: { [kind]: payload } };
  return { status: 'completed', artifacts, output, attempts: [{ actor, artifacts, output }] };
}

test('G4 requires sourced alternatives and independent readback for a boundary change; LE binds each PR observation once', () => {
  const spec = { id: 'SPEC-01', invariantIds: ['INV-settings'], designBasis: { crossBoundary: true, boundary: 'project settings',
    sourceRef: 'store.mjs', callingPath: 'settings > store', stateOwner: 'project', history: 'Protect old clients', historyRef: 'ADR-1',
    alternatives: [{ shape: 'versioned updates', tradeoff: 'one extra field' }, { shape: 'replace', tradeoff: 'old clients break' }], selected: 'versioned updates' } };
  checkDesignBasis([spec]);
  assert.throws(() => checkDesignBasis([{ ...spec, designBasis: { ...spec.designBasis, alternatives: [] } }]), /alternatives/);
  const readback = { specId: spec.id, invariantId: 'INV-settings', callingPath: 'settings uses store',
    stateOwner: 'project', check: 'read saved setting with legacy query', sourceRef: 'store.mjs#getGraphConfig' };
  checkDesignReadback({ passed: true, readbacks: [readback] }, [spec]);
  assert.throws(() => checkDesignReadback({ passed: true, readbacks: [{ ...readback, invariantId: 'INV-unrelated' }] }, [spec]), /independently restate/);
  checkDesignBasis([{ designBasis: { crossBoundary: false, boundary: 'existing setting', sourceRef: 'store.mjs' } }]);
  const headSha = 'a'.repeat(40);
  const event = { id: 'github:check:123', headSha, disposition: 'passed', evidenceRef: 'ci/123' };
  const handoff = { headSha, ownerAgentId: 'lead', ciStatus: 'success', ciEvidence: 'ci/123', outstanding: [],
    watchStatus: 'watching', watcherRef: 'watch:repo/7', events: [event] };
  checkLeadHandoff({ headSha, handoff }, 'lead');
  assert.throws(() => checkLeadHandoff({ headSha, handoff }, 'other'), /owning LE/);
  assert.throws(() => checkLeadHandoff({ headSha, handoff: { ...handoff, events: [event, event] } }, 'lead'), /once/);
  assert.throws(() => checkLeadHandoff({ headSha, handoff: { ...handoff, events: [{ ...event, headSha: 'b'.repeat(40) }] } }, 'lead'), /observed head/);
});

test('both product routes converge on a draft, all three reviews and EGM before human G2', async () => {
  const engine = new GraphEngine();
  await engine.registerPack(pack);
  const api = createAdlcHostApi({ engine, resolveActor: ({ claimedActor }) => claimedActor, runValidationDigest });
  const run = await api.startRun({ graphId: 'requirements-baseline', packId: pack.id, packVersion: pack.version,
    input: { accepted_intent: { id: 'intent', version: '1' } }, actor: owner });
  assert.equal(run.graph.version, '0.1.5');
  assert.ok(pack.roles['product-manager'].skills.includes('to-spec'));
  assert.match(run.graph.nodes.find(n => n.id === 'draft-requirements').purpose, /bundled to-spec/);
  for (const mode of ['manual', 'assisted', 'autonomous']) {
    const rules = new Map(pack.decisionRules.filter(row => row.mode === mode).map(row => [row.type, row]));
    assert.deepEqual(rules.get('product-council-disposition').allowedRoles, ['cpo']);
    assert.equal(rules.get('product-council-disposition').requiresHuman, false);
    assert.equal(rules.get('requirements-acceptance').requiresHuman, true);
  }
  const outgoing = id => run.graph.edges.filter(edge => edge.from === id).map(edge => edge.to);
  assert.deepEqual(outgoing('draft-requirements'), ids);
  assert.equal(run.graph.edges.find(edge => edge.from === 'scope-route' && edge.when === 'small').to, 'draft-requirements');
  assert.deepEqual(outgoing('judge'), ['draft-requirements', 'judge-peer']);
  assert.deepEqual(outgoing('judge-peer'), ['draft-requirements']);
  assert.deepEqual(outgoing('product-council-join'), ['product-council-route']);
  assert.deepEqual(outgoing('product-council-route'), ['challenge-requirements']);
  for (const id of ids) assert.deepEqual(outgoing(id), ['product-council-join']);
  assert.ok(pack.decisionRules.filter(rule => rule.type === 'requirements-acceptance').every(rule => rule.requiresHuman));
  assert.equal(targetEntryVersion(pack, 'verification', { pr_head: {} }), '0.1.13');
  assert.equal(targetEntryVersion(pack, 'verification', { implementation_candidate: {} }), undefined);
});

test('product council binds authenticated identities, all current opinions, and the actual G2 document revisions', async () => {
  let documentsCurrent = true, vendorAvailable = true, fallback = false;
  const graph = pack.graphs.find(g => g.id === 'requirements-baseline' && g.version === '0.1.4');
  const states = { 'draft-requirements': completed('product_spec_basis', basis, actorFor('product-manager')),
    'classify-scope': completed('product_scope', { id: 'scope', version: '1', requiresInteractionDesign: false }, owner) };
  const run = { id: 'local', input: {}, mode: 'manual', graph, nodeStates: states, packId: 'adlc' };
  const api = createAdlcHostApi({ engine: { getRun: async () => run, submitNode: async args => args,
    resolveHumanGate: async args => args, decideNode: async args => args }, resolveActor: ({ claimedActor }) => claimedActor,
    runValidationDigest: () => 'snapshot', services: {
      confirmProductDocuments: () => { if (!documentsCurrent) throw new Error('stale document'); },
      getCouncilExecution: ({ nodeId }) => vendorAvailable ? { model: 'model-' + nodeId, vendor: fallback ? 'one' : 'vendor-' + nodeId,
        ...(fallback && { identity: { family: 'astra', version: String(ids.indexOf(nodeId)) }, diversity: 'family-or-version' }) } : null
    } });
  const submit = (id, document) => api.submitNode({ runId: run.id, nodeId: id, actor: actorFor(productCouncilRoles[id]),
    artifacts: [ref('product_council_opinion', document)], payloads: { product_council_opinion: document } });
  const route = outcome => api.decideNode({ runId: run.id, nodeId: 'product-council-route', actor: owner, outcome });
  await assert.rejects(route('pass'), /three independent/);
  vendorAvailable = false;
  await assert.rejects(submit(ids[0], opinion(ids[0])), /authenticated model seat/);
  vendorAvailable = true;
  for (const id of ids) {
    const args = await submit(id, { ...opinion(id), reviewer: { vendor: 'untrusted' } });
    const result = args.output.adlcProductMethods.product_council_opinion;
    assert.equal(result.reviewer.vendor, 'vendor-' + id);
    states[id] = completed('product_council_opinion', result, args.actor);
  }
  await assert.rejects(submit(ids[0], { ...opinion(ids[0]), basisRef: { id: 'draft', version: 'old' } }), /different product revision/);
  const last = states[ids[2]].output.adlcProductMethods.product_council_opinion;
  last.reviewer.vendor = 'vendor-' + ids[0];
  await assert.rejects(route('pass'), /three independent/);
  last.reviewer.vendor = 'vendor-' + ids[2];
  Object.assign(last, opinion(ids[2], 'rework'));
  await assert.rejects(route('pass'), /route must match/);
  await route('rework');
  Object.assign(last, opinion(ids[2]));
  await route('pass');
  fallback = true;
  for (const id of ids) {
    const args = await submit(id, opinion(id));
    states[id] = completed('product_council_opinion', args.output.adlcProductMethods.product_council_opinion, args.actor);
  }
  await route('pass');
  const manifest = { id: 'manifest', version: '1', deliverables: structuredClone(subjects), assumptions: [],
    unresolvedEscalations: [], supersedes: null, egmReportRef: 'egm', councilRefs: ids.map(nodeId => ({ nodeId, id: nodeId, version: '1' })) };
  states['challenge-requirements'] = completed('egm_report', { id: 'egm', version: '1', deliverables: subjects,
    scope: 'small', complianceRelevant: false, rounds: [{ reviewers: { 'naive-reader': 'ran', 'bdd-testability': 'ran' }, findings: [] }] }, actorFor('analyst'));
  states['prepare-g2'] = completed('approval_manifest', manifest, actorFor('cpo'));
  const approve = () => api.resolveHumanGate({ runId: run.id, nodeId: 'requirements-gate', outcome: 'accept', actor: owner });
  await approve();
  documentsCurrent = false;
  await assert.rejects(approve(), /stale document/);
  documentsCurrent = true;
  manifest.councilRefs[0].version = 'stale';
  await assert.rejects(approve(), /exact revisions/);
  manifest.councilRefs[0].version = '1';
  manifest.deliverables[1].digest = digest('edited BDD');
  await assert.rejects(approve(), /exact revisions/);
  assert.throws(() => validateProductSpecBasis({ ...basis, behaviors: [{ ...basis.behaviors[0], observationRefs: [] }] }), /current behavior/);
});

test('QA ties compatibility results to the planned check, current head and actual test outcome', () => {
  const head = 'd'.repeat(40), base = 'a'.repeat(40);
  const plan = { id: 'modernize', version: '1', intent: 'Upgrade stored draft', rationale: 'Old readers are still deployed',
    headSha: head, baseSha: base, mergeBaseSha: base, baseBranch: 'main', evidenceRefs: ['ADR-1'],
    riskProbe: { applicable: true, assumption: 'v1 can still read', caller: 'v1', expected: 'saved draft returned', checkName: 'old-client' } };
  const proof = { planRef: { id: plan.id, version: plan.version }, headSha: head, callerVersion: 'v1', procedure: 'read old draft',
    observed: 'same contents', environment: 'test', result: 'pass', checkName: 'old-client', receiptRef: 'github-check:123' };
  const manifest = { checkoutSha: head, expectedScenarios: ['BDD-1'], dimensions: [],
    results: [{ scenarioId: 'BDD-1', dimensions: {}, result: 'pass', evidenceRefs: ['bdd-result'] }], compatibilityProof: proof };
  checkModernizeBasis(plan, head);
  assert.throws(() => checkModernizeBasis({ ...plan, outcome: 'MODERNIZE' }, head,
    { baseRef: 'main', baseSha: 'c'.repeat(40) }), /merge base changed/);
  checkCompatibilityProof(manifest, plan);
  assertVerificationRoute(manifest, 'accept', false, true);
  for (const invalid of [{ headSha: base }, { checkName: 'unrelated' }, { receiptRef: '' }, { planRef: { id: plan.id, version: '2' } }]) {
    assert.throws(() => checkCompatibilityProof({ ...manifest, compatibilityProof: { ...proof, ...invalid } }, plan), /Compatibility proof/);
  }
  assert.throws(() => checkReviewAxes({ assessments: { standards: { conclusion: 'ok', evidenceRefs: ['ADR-1'] } } }), /spec assessments/);
  for (const result of ['fail', 'unverified']) {
    const blocked = { ...manifest, compatibilityProof: { ...proof, result, reason: 'Old reader unavailable' } };
    assert.throws(() => assertVerificationRoute(blocked, 'accept', false, true), /Verification failures/);
    assertVerificationRoute(blocked, 'rework', false, true);
  }
});

test('G5 detects a migration independently and checks the exact QA receipt before preparing merge authority', async () => {
  const graph = pack.graphs.find(g => g.id === 'verification' && g.version === '0.1.11');
  const head = 'c'.repeat(40), base = 'd'.repeat(40);
  const pr = { repository: 'example/repo', pullNumber: 7, headSha: head };
  const pins = ['product', 'technical'].map(section => ({ section, contractId: 'A', commit: head }));
  const plan = { id: 'modernize', version: '1', outcome: 'MODERNIZE', headSha: head, baseBranch: 'main', baseSha: base,
    mergeBaseSha: base, intent: 'Preserve old settings', rationale: 'Still required on main', evidenceRefs: ['BDD-1'],
    riskProbe: { applicable: false, reason: 'Originally assessed as a local change' } };
  const verification = { id: 'qa', version: '1', checkoutSha: head, expectedScenarios: ['BDD-1'], dimensions: [],
    results: [{ scenarioId: 'BDD-1', dimensions: {}, result: 'pass', evidenceRefs: ['regression'] }] };
  const actor = actorFor('principal-engineer');
  const run = { id: 'local', packId: 'adlc', graph, input: { projectId: 'project', pr_head: pr, contract_pins: pins },
    nodeStates: { modernize: completed('modernize_report', plan, actor), 'verify-head': completed('verification_manifest', verification, actorFor('qa-engineer')) } };
  let receiptValid = false;
  const api = createAdlcHostApi({ engine: { getRun: async () => run, submitNode: async args => args }, runValidationDigest: () => 'snapshot',
    resolveActor: ({ claimedActor }) => claimedActor, services: {
      inspectImplementationPull: () => ({ ...pr, baseRef: 'main', baseSha: base, upToDate: true, checksPassed: true,
        currentPins: pins, prPins: pins, changes: [{ path: 'migrations/012_settings.sql' }], dependencyChanges: [] }),
      confirmCompatibilityCheck: (actual, proof) => {
        assert.equal(actual.headSha, head);
        if (!receiptValid || proof.receiptRef !== 'github-check:123') throw new Error('CI receipt unavailable');
      }
    } });
  const prRef = { id: 'pr:example/repo#7', version: head };
  const payloads = { merge_context: { id: 'merge', version: '1', modelRisk: 'low' }, merge_pr_head: prRef };
  const artifacts = Object.entries(payloads).map(([kind, body]) => ref(kind, body));
  const result = { status: 'met', finding: 'Legacy settings adapter verified on this PR', evidenceRef: 'qa' };
  const prepare = () => api.submitNode({ runId: run.id, nodeId: 'prepare-g5', actor, artifacts, payloads,
    evidence: [{ kind: 'engineering-guardrails', subjectRefs: artifacts.map(a => ({ artifactId: a.id, version: a.version })),
      principles: [{ id: 'principle-prove-it-works', decision: 'Verify the old caller', evidenceRef: 'qa' }],
      cleanArchitecture: result, ddd: result }] });
  await assert.rejects(prepare(), /requires passing compatibility proof/);
  plan.riskProbe = { applicable: true, assumption: 'v1 remains compatible', caller: 'settings v1', expected: 'mode preserved', checkName: 'old-client' };
  verification.compatibilityProof = { planRef: { id: plan.id, version: plan.version }, headSha: head, callerVersion: 'v1',
    procedure: 'save and reopen settings', observed: 'assisted', result: 'pass', environment: 'postgres', checkName: 'old-client', receiptRef: 'github-check:123' };
  await assert.rejects(prepare(), /CI receipt unavailable/);
  receiptValid = true;
  assert.equal((await prepare()).output.adlcProductMethods.merge_context.neverAutoMerge.includes('database-migration'), true);
});

for (const panel of ['single', 'dual']) test('large G2 routes a verified ' + panel + ' panel and consolidates blind feedback', async () => {
  const engine = new GraphEngine();
  await engine.registerPack(pack);
  const api = createAdlcHostApi({ engine, runValidationDigest, resolveActor: ({ claimedActor }) => claimedActor,
    services: { getCouncilExecution: async () => ({ reviewTier: panel === 'dual' ? 'P2' : 'P3', model: 'fixture', vendor: 'one' }) } });
  const run = await api.startRun({ packId: pack.id, packVersion: pack.version, graphId: 'requirements-baseline',
    mode: 'autonomous', input: { accepted_intent: { id: 'intent', version: '1' } }, actor: owner });
  const runId = run.id;
  const rule = type => pack.decisionRules.find(item => item.type === type && item.mode === run.mode);
  const evidence = (type, artifacts) => rule(type).requiredEvidence.map(kind => ({ kind,
    subjectRefs: artifacts.map(item => ({ artifactId: item.id, version: item.version })) }));
  async function work(nodeId, value) {
    const node = run.graph.nodes.find(item => item.id === nodeId);
    const actor = { ...actorFor(node.role), id: nodeId, executionId: nodeId + '-run' };
    const kind = node.produces[0];
    const body = { id: nodeId, version: '1', ...value };
    const artifacts = [ref(kind, body)];
    const decision = await engine.recordWorkDecision({ runId, nodeId, actor, category: 'product', question: 'What to score?',
      options: [{ id: 'rubric', label: 'Pinned rubric' }], outcome: 'rubric', reason: 'Use the pinned rubric',
      ruleRef: 'node:' + nodeId, evidence: [{ kind: 'requirement', summary: 'Intent',
        sourceRef: { kind: 'run_input', key: 'accepted_intent' } }] });
    await api.submitNode({ runId, nodeId, actor, payloads: { [kind]: body }, artifacts,
      output: { route: panel === 'dual' ? 'single' : 'dual' }, decisionIds: [decision.id] });
    if (node.review) {
      await api.recordSelfReview({ runId, nodeId, actor, artifactVersion: '1', findings: [] });
      await engine.reviewWork({ runId, nodeId, actor: actorFor(node.review.supervisorRole), outcome: 'accept',
        reason: 'Reviewed scope', evidence: evidence(node.review.decisionType, artifacts) });
    }
    return artifacts;
  }
  const scope = await work('classify-scope', { requiresInteractionDesign: false, rubric: ['scope','risk','value'] });
  const type = run.graph.nodes.find(n => n.id === 'scope-route').decisionType;
  await api.decideNode({ runId, nodeId: 'scope-route', outcome: 'large', reason: 'Cross-module',
    actor: rule(type).requiresHuman ? owner : actorFor('cpo'), evidence: evidence(type, scope) });
  await work('candidate-a', { text: 'First draft' });
  await work('candidate-b', { text: 'Second draft' });
  const ballot = { left: { scores: [8,8,8], feedback: 'Clear' }, right: { scores: [5,5,5], feedback: 'Clarify scope' } };
  await work('judge', ballot);
  const ready = async () => (await engine.getReadyNodes(runId)).map(n => n.id);
  if (panel === 'dual') {
    assert.deepEqual(await ready(), ['judge-peer']);
    await work('judge-peer', ballot);
  }
  assert.deepEqual(await ready(), ['draft-requirements']);
  const last = panel === 'dual' ? 'judge-peer' : 'judge';
  const summary = (await engine.getRun(runId)).nodeStates[last].output.arenaFeedback;
  assert.equal(summary.disagreement, panel === 'dual');
  assert.equal(summary.needsPmDecision, panel === 'dual');
  assert.equal(summary.drafts.draft_a.feedback.length, panel === 'dual' ? 2 : 1);
});

test('engine sends a council objection back to PM, reruns all seats, then reaches a human G2 on the second draft', async () => {
  const engine = new GraphEngine();
  await engine.registerPack(pack);
  const api = createAdlcHostApi({ engine, runValidationDigest, resolveActor: ({ claimedActor }) => claimedActor,
    services: { confirmProductDocuments: async () => {}, getCouncilExecution: async ({ nodeId }) =>
      ({ model: nodeId + '-fixture', vendor: nodeId + '-vendor' }) } });
  const run = await api.startRun({ packId: pack.id, packVersion: pack.version, graphId: 'requirements-baseline',
    mode: 'autonomous', input: { accepted_intent: { id: 'preserve-project-mode', version: '1' } }, actor: owner });
  const runId = run.id;
  const rule = type => pack.decisionRules.find(item => item.type === type && item.mode === run.mode);
  const evidence = (kinds, artifacts) => kinds.map(kind => ({ kind,
    subjectRefs: artifacts.map(item => ({ artifactId: item.id, version: item.version })) }));
  async function work(nodeId, payloads) {
    const node = run.graph.nodes.find(item => item.id === nodeId);
    const actor = actorFor(node.role);
    const artifacts = Object.entries(payloads).map(([kind, body]) => ref(kind, body));
    const decision = await engine.recordWorkDecision({ runId, nodeId, actor, category: 'product', question: 'Which contract applies?',
      options: [{ id: 'pinned', label: 'Use the current revisions' }], outcome: 'pinned', reason: 'Follow the pinned node',
      ruleRef: 'node:' + nodeId, evidence: [{ kind: 'requirement', summary: 'Configured project mode',
        sourceRef: { kind: 'run_input', key: 'accepted_intent' } }] });
    await api.submitNode({ runId, nodeId, actor, payloads, artifacts, decisionIds: [decision.id] });
    if (node.review) {
      await api.recordSelfReview({ runId, nodeId, actor, artifactVersion: artifacts.at(-1).version, findings: [] });
      await engine.reviewWork({ runId, nodeId, actor: actorFor(node.review.supervisorRole), outcome: 'accept',
        reason: 'Verified current candidate', evidence: evidence(rule(node.review.decisionType).requiredEvidence, artifacts) });
    }
  }
  async function decide(nodeId, outcome) {
    const node = run.graph.nodes.find(item => item.id === nodeId);
    const state = (await engine.getRun(runId)).nodeStates;
    const artifacts = node.candidateNodes.flatMap(id => state[id].artifacts).filter(a => node.candidateKinds.includes(a.kind));
    return api.decideNode({ runId, nodeId, actor: rule(node.decisionType).requiresHuman ? owner : actorFor(node.role),
      reason: 'Checked current evidence', outcome, evidence: evidence(rule(node.decisionType).requiredEvidence, artifacts) });
  }
  await work('classify-scope', { product_scope: { id: 'scope', version: '1', requiresInteractionDesign: false } });
  await decide('scope-route', 'small');
  let docs;
  for (const version of ['1', '2']) {
    docs = subjects.map(row => ({ ...row, revisionId: row.key + version, digest: digest(row.key + version) }));
    const behavior = { commitment: 'Configured mode survives reopening settings', currentBehavior: 'Saved mode loads from graph_config',
      observationRefs: ['af0c0f115293b2e03c1e755c91ea762bfd21ed24:src/plugin/store.mjs#getGraphConfig'], bddIds: ['BDD-MODE'],
      rationaleStatus: 'inferred', rationale: 'Existing callers rely on the stored mode', rationaleRefs: ['migration/012_graph_config_revision'] };
    await work('draft-requirements', { requirements_draft: { id: 'requirements', version },
      product_spec_basis: { ...basis, version, deliverables: docs, behaviors: [behavior] } });
    assert.deepEqual((await engine.getReadyNodes(runId)).map(n => n.id).sort(), [...ids].sort());
    for (const id of ids) await work(id, { product_council_opinion: { ...opinion(id, version === '1' && id === ids[0] ? 'rework' : 'pass'),
      version, deliverables: docs, basisRef: { id: basis.id, version }, evidenceRefs: ['BDD-MODE'] } });
    await api.submitNode({ runId, nodeId: 'product-council-join', actor: { kind: 'system', id: 'runner', executionId: null, roles: [] } });
    await decide('product-council-route', version === '1' ? 'rework' : 'pass');
  }
  await work('challenge-requirements', { readiness_report: { id: 'readiness', version: '2' },
    egm_report: { id: 'egm', version: '2', deliverables: docs, scope: 'small', complianceRelevant: false,
      rounds: [{ reviewers: { 'naive-reader': 'ran', 'bdd-testability': 'ran' }, findings: [] }] } });
  await decide('egm-route', 'pass');
  await work('prepare-g2', { approval_manifest: { id: 'manifest', version: '2', deliverables: docs,
    egmReportRef: 'egm', councilRefs: ids.map(nodeId => ({ nodeId, id: nodeId, version: '2' })),
    supersedes: null, assumptions: [], unresolvedEscalations: [] } });
  assert.deepEqual((await engine.getReadyNodes(runId)).map(node => node.id), ['requirements-gate']);
  assert.equal((await decide('requirements-gate', 'accept')).decision.actor.kind, 'human');
  const final = await engine.getRun(runId);
  assert.ok(ids.every(id => final.nodeStates[id].attempts.length === 2));
});
