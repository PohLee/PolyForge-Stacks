import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pack } from '../shared/adlc/index.mjs';
import { cloudflareAuditRevision } from '../shared/adlc/runtime/engineering-principles.mjs';
import { createAdlcHostApi } from '../shared/adlc/runtime/host-api.mjs';
import {
  assessImplementationRisk, assertCurrentPull, assertVerificationRoute,
  checkPreparedSpike, checkSpikeExecution, checkSpikeReadinessRoute, reviewPasses, technicalValidators, technicalVersions, validateTechnicalInputs
} from '../shared/adlc/runtime/technical-workflow.mjs';

const headSha = 'a'.repeat(40);
const commit = 'b'.repeat(40);
const pins = ['technical', 'product'].map(section => ({ contractId: 'C1', section, commit }));
const graph = id => pack.graphs.find(g => g.id === id && g.version === technicalVersions[id]);
const node = (id, name) => graph(id).nodes.find(n => n.id === name);

test('spike readiness requires verified prerequisites and keeps the experiment on the assessed revision', () => {
  const item = { capabilityId: 'transactions', owner: 'platform', trackingRef: 'platform/transactions',
    acceptance: 'Real integration check passed', status: 'missing' };
  const report = { id: 'readiness', version: '1', baseCommit: commit, reason: 'Ambiguous rollback behavior',
    outcome: 'blocked', evidenceRefs: ['inspected-code/tree'], prerequisites: [item] };
  checkSpikeReadinessRoute('blocked', report);
  assert.throws(() => checkSpikeReadinessRoute('skip', report), /match the recorded/);
  assert.throws(() => checkSpikeReadinessRoute('ready', { ...report, outcome: 'ready' }), /must remain blocked/);
  const ready = { ...report, outcome: 'ready', prerequisites: [{ ...item, status: 'verified', evidenceRefs: ['ci/1'] }] };
  const plan = { required: true, hypothesis: 'Rollback leaves no audit entries', threshold: 'No residual rows',
    budgetMinutes: 10, baseCommit: commit };
  checkSpikeReadinessRoute('ready', ready);
  checkPreparedSpike(plan, ready);
  assert.throws(() => checkPreparedSpike({ ...plan, baseCommit: headSha }, ready), /exact base commit/);
  assert.throws(() => checkPreparedSpike({ required: false }, ready), /ready assessment/);
});

test('host spike return submission binds the authenticated receiving owner to the current decision', async () => {
  const graph = pack.graphs.find(g => g.id === 'implementation' && g.version === '0.1.12');
  const actor = { id: 'product-user', kind: 'agent', roles: ['product-owner'], executionId: 'separate-execution' };
  const gate = { status: 'completed', outcome: 'product', attempts: [{ decisionId: 'routing-decision' }] };
  const run = { id: 'implementation-run', packId: 'adlc', graph, input: { contract_pins: pins }, nodeStates: { 'spike-result': gate } };
  const api = createAdlcHostApi({ engine: { getRun: async () => run, submitNode: async args => args },
    resolveActor: () => actor, runValidationDigest: () => 'fixture' });
  const receipt = { id: 'return', version: 'v1', sourceRunId: run.id, sourceDecisionId: 'routing-decision',
    outcome: 'product', ownerId: actor.id, trackingRef: 'product/42', nextAction: 'Review the change in scope',
    resumeWhen: 'Owner accepts a revised baseline', dependencies: [{ ref: 'change/3', owner: 'owner', needed: 'Approved scope' }],
    evidenceRefs: ['spike/conclusion-v1'] };
  const submit = value => api.submitNode({ runId: run.id, nodeId: 'receive-product-return', actor,
    artifacts: [{ kind: 'spike_return_receipt', id: receipt.id, version: receipt.version }], payloads: { spike_return_receipt: value } });
  assert.deepEqual((await submit(receipt)).output.adlcProductMethods.spike_return_receipt, receipt);
  for (const patch of [{ ownerId: 'other' }, { sourceDecisionId: 'older' }, { sourceRunId: 'other' }, { outcome: 'pe' }])
    await assert.rejects(submit({ ...receipt, ...patch }), /current spike-result decision/);
  gate.status = 'pending';
  await assert.rejects(submit(receipt), /completed spike-result/);
});

test('CTO acknowledges the exact PR or technical review and previous graph versions retain their direct exits', async () => {
  const actor = { kind: 'agent', id: 'engineering-cto', executionId: 'cto-session', roles: ['cto-caio'] };
  for (const [id, previous, version, gate, producer, kind, end] of [
    ['verification', '0.1.11', '0.1.12', 'review-route', 'review-head', 'pr_reviews', 'review-escalation'],
    ['technical-design', '0.1.7', '0.1.9', 'egm-route', 'comprehension-review', 'implementation_egm', 'technical-review-escalation'],
    ['technical-design', '0.1.8', '0.1.10', 'egm-route', 'comprehension-review', 'implementation_egm', 'technical-review-escalation']
  ]) {
    const lookup = v => pack.graphs.find(g => g.id === id && g.version === v);
    const route = g => g.edges.find(edge => edge.from === gate && edge.when === 'escalate').to;
    const graph = lookup(version), receiver = route(graph);
    assert.equal(route(lookup(previous)), end);
    assert.equal(graph.nodes.find(n => n.id === receiver).role, 'cto-caio');
    assert.deepEqual(graph.edges.filter(edge => edge.to === end), [{ from: receiver, to: end }]);
    const run = { id: 'escalation', packId: 'adlc', graph, input: { contract_pins: pins },
      nodeStates: { [gate]: { status: 'completed', outcome: 'escalate', attempts: [{ decisionId: 'current' }] },
        [producer]: { status: 'completed', artifacts: [{ kind, version: 'r1' }, { kind, version: 'r8' }] } } };
    const api = createAdlcHostApi({ engine: { getRun: async () => run, submitNode: async args => args },
      resolveActor: () => actor, runValidationDigest: () => 'test' });
    const receipt = { id: 'escalation-receipt', version: '1', sourceRunId: run.id, sourceDecisionId: 'current', sourceRevision: 'r8',
      ownerId: actor.id, trackingRef: 'engineering/42', nextAction: 'Resolve the disputed findings',
      resumeWhen: 'A corrected revision is ready', evidenceRefs: ['review/r8'] };
    const submit = patch => api.submitNode({ runId: run.id, nodeId: receiver, actor,
      artifacts: [{ kind: 'review_handoff_receipt', id: receipt.id, version: receipt.version }],
      payloads: { review_handoff_receipt: { ...receipt, ...patch } } });
    assert.deepEqual((await submit({})).output.adlcProductMethods.review_handoff_receipt, receipt);
    for (const bad of [{ sourceRunId: 'other' }, { sourceDecisionId: 'old' }, { sourceRevision: 'r1' }, { ownerId: 'another' }])
      await assert.rejects(submit(bad), /current decision/);
    run.nodeStates[gate].outcome = 'pass';
    await assert.rejects(submit({}), /current decision/);
  }
});

test('W3 versions declare contract pins and preserve legacy pins', () => {
  for (const id of Object.keys(technicalVersions)) {
    assert.ok(graph(id).requiredRunInputs.includes('contract_pins'));
    assert.ok(graph(id).nodes.filter(n => n.type === 'task').every(n => n.requiredInputs.includes('contract_pins')));
    if (id !== 'bug-fast-lane') assert.equal(pack.graphs.filter(g => g.id === id).length,
      ({ 'technical-design': 11, verification: 7, implementation: 12 })[id] ?? 2);
  }
});

test('WP3.1 G4 binds the technical approval manifest and offers all clarification outcomes', () => {
  const g4 = node('technical-design', 'g4');
  assert.equal(g4.role, 'cto-caio');
  assert.equal(g4.decisionType, 'technical-contract-approval');
  assert.deepEqual(g4.candidateKinds, ['technical_approval_manifest']);
  assert.deepEqual(node('technical-design', 'clarification').outcomes, ['accepted', 'rejected', 'timed-out', 'superseded']);
  const review = node('technical-design', 'comprehension-review');
  assert.ok(review.freshContextRequired);
  assert.equal(review.seat.name, 'implementation-goldfish');
  assert.deepEqual(review.seat.judgeVendorNotIn, [node('technical-design', 'draft-technical-design').seat.name]);
  for (const version of ['0.1.9', '0.1.10']) {
    const current = pack.graphs.find(g => g.id === 'technical-design' && g.version === version);
    assert.deepEqual(current.nodes.find(n => n.id === 'comprehension-review').seat.preferVendorOutside, ['spec-author']);
  }
  assert.throws(() => technicalValidators.technical_specs({ specs: [{ id: 'SPEC-01' }] }), /Incomplete technical spec/);
  assert.throws(() => technicalValidators.technical_approval_manifest({ version: '1', revisionId: '2', deliverables: [] }), /exact technical revisions/);
});

test('WP3.2 requires the merged technical receipt, spike authorization and an acyclic vertical-slice plan', () => {
  const input = { contract_pins: pins,
    contract_merge_receipt: { contractId: 'C1', section: 'technical', mergeCommitSha: commit, supersedes: null } };
  validateTechnicalInputs('implementation', input);
  assert.throws(() => validateTechnicalInputs('implementation', { ...input,
    contract_merge_receipt: { ...input.contract_merge_receipt, mergeCommitSha: headSha } }), /matching technical contract/);
  assert.throws(() => technicalValidators.spike_plan({ required: true, hypothesis: 'H', threshold: 'T' }), /PE hypothesis/);
  const ticket = { id: 'T1', blockedBy: ['T1'], likelyFiles: ['src/main'], acceptanceCheck: 'check' };
  assert.throws(() => technicalValidators.technical_tickets({ tickets: [ticket] }), /cyclic/);
  assert.ok(node('implementation', 'independent-implementation-review').independentOf.includes('build-tickets'));
  assert.equal(node('implementation', 'implementation-gate').decisionType, 'implementation-acceptance');
});

test('WP3.3 review is capped, all four blocking checks must pass, and P0/P1 need reproduction', () => {
  assert.equal(node('verification', 'review-route').maxReworks, 2);
  const dimensions = ['security', 'performance', 'logic', 'data-migration', 'tests', 'api-maintainability'];
  const clean = { status: 'completed', dimensions, findings: [] };
  const report = { headSha, reviews: { interrogate: clean, 'deep-review': clean, 'edge-cases': clean,
    'security-review': clean, council: { status: 'not-run', findings: [] } } };
  assert.ok(reviewPasses(technicalValidators.pr_reviews(report)));
  report.reviews.interrogate = { status: 'not-run', findings: [] };
  assert.ok(!reviewPasses(technicalValidators.pr_reviews(report)));
  report.reviews.interrogate = { ...clean, findings: [{ severity: 'P1', dimension: 'logic',
    location: 'src/main:1', trigger: 'invalid application state', verification: 'Check invariant' }] };
  assert.throws(() => technicalValidators.pr_reviews(report), /reproduction/);
});

test('WP3.3 checks QA scope, exception, risk floors, current head and current pins', () => {
  const manifest = { checkoutSha: headSha, expectedScenarios: ['BDD-01'], dimensions: [], results: [] };
  assert.throws(() => assertVerificationRoute(manifest, 'accept'), /human exception/);
  assertVerificationRoute(manifest, 'exception');
  assertVerificationRoute(manifest, 'accept', true);
  const result = { scenarioId: 'BDD-01', dimensions: {}, environment: 'ci', evidenceRefs: ['test-report'] };
  assertVerificationRoute({ ...manifest, results: [{ ...result, result: 'pass' }] }, 'accept');
  assert.throws(() => assertVerificationRoute({ ...manifest, results: [{ ...result, result: 'fail' }] }, 'accept', true), /zero failures/);
  const diff = { changedFiles: [], majorDependencyBump: false, neverAutoMerge: [] };
  for (const path of ['db/migrations/a.sql', 'src/auth/token.ts', 'src/payments/charge.ts', '.github/workflows/ci.yml']) {
    assert.equal(assessImplementationRisk('low', { ...diff, changedFiles: [path] }).riskLevel, 'medium');
  }
  assert.equal(assessImplementationRisk('low', { ...diff, majorDependencyBump: true }).riskLevel, 'medium');
  assert.deepEqual(assessImplementationRisk('high', { ...diff, neverAutoMerge: ['infrastructure'] }),
    { riskLevel: 'high', neverAutoMerge: ['infrastructure'] });
  const run = { input: { pr_head: { headSha }, contract_pins: pins } };
  const pull = { headSha, upToDate: true, checksPassed: true, currentPins: pins, prPins: pins };
  assertCurrentPull(run, pull);
  assert.throws(() => assertCurrentPull(run, { ...pull, headSha: commit }), /head changed/);
  assert.throws(() => assertCurrentPull(run, { ...pull, currentPins: [{ ...pins[0], commit: headSha }] }), /must match current contracts/);
});

test('WP3.3 host checks the owner and rereads the PR before G5 approval', async () => {
  const context = { id: 'R1', version: '1', modelRisk: 'low', risk: { riskLevel: 'low', neverAutoMerge: [] } };
  const attempt = { artifacts: [{ id: context.id, version: context.version, kind: 'merge_context' }],
    output: { adlcProductMethods: { merge_context: context } } };
  const run = { id: 'run', packId: 'adlc', graph: graph('verification'), input: { pr_head: { headSha }, contract_pins: pins },
    nodeStates: { 'prepare-g5': { status: 'completed', ...attempt, attempts: [attempt] } } };
  const owner = { id: 'owner', kind: 'human', executionId: null, roles: ['human-owner'] };
  let actualHead = headSha;
  const api = createAdlcHostApi({ engine: { getRun: async () => run, decideNode: async args => args },
    resolveActor: ({ claimedActor }) => claimedActor, runValidationDigest: () => 'digest',
    services: { inspectImplementationPull: async () => ({ headSha: actualHead, upToDate: true, checksPassed: true,
      currentPins: pins, prPins: pins, changedFiles: ['src/main'], majorDependencyBump: false, neverAutoMerge: [] }) } });
  const decision = { runId: run.id, nodeId: 'g5', actor: owner, outcome: 'accept' };
  assert.equal((await api.decideNode(decision)).outcome, 'accept');
  await assert.rejects(api.decideNode({ ...decision, actor: { ...owner, roles: ['cto'] } }), /human owner/);
  actualHead = commit;
  await assert.rejects(api.decideNode(decision), /head changed/);
});

test('WP3.4 preserves the red test and requires an independent acceptance ID for older defects', () => {
  const lane = graph('bug-fast-lane');
  assert.deepEqual(node(lane.id, 'bug-triage-route').outcomes, ['needs-info', 'ready-for-agent', 'wontfix']);
  assert.equal(node(lane.id, 'integrate-candidate').deliveryCheck.kind, 'fix_reverify');
  assert.ok(lane.edges.some(edge => edge.when === 'working-as-designed' && edge.to === 'product-return'));
  const proof = { redCommit: commit, testPaths: ['test/red.test.mjs'], changedPaths: ['src/main'],
    defectAcceptanceId: 'DEFECT-10', violatedCommitment: 'C1 behavior', redTest: 'test/red.test.mjs' };
  assert.equal(technicalValidators.defect_fix_proof(proof), proof);
  assert.throws(() => technicalValidators.defect_fix_proof({ ...proof, changedPaths: proof.testPaths }), /preserve/);
  assert.throws(() => technicalValidators.defect_fix_proof({ ...proof, defectAcceptanceId: undefined }), /acceptance ID/);
});

test('WP3.2 host allows the receipt only after Core records the matching technical event', async () => {
  const actor = { kind: 'agent', id: 'pe', executionId: 'execution', roles: ['principal-engineer'] };
  const contract_merge_receipt = { contractId: 'C1', section: 'technical', mergeCommitSha: commit, supersedes: null };
  const args = { packId: 'adlc', graphId: 'implementation', graphVersion: '0.1.8', actor,
    input: { projectId: 'P1', contract_pins: pins, contract_merge_receipt } };
  const audit = [];
  const api = createAdlcHostApi({ engine: { getAudit: async () => audit, startRun: async request => request },
    resolveActor: ({ claimedActor }) => claimedActor, runValidationDigest: () => 'digest' });
  await assert.rejects(api.startRun(args), /recorded technical contract merge event/);
  audit.push({ kind: 'contract.merged', projectId: 'P1', ...contract_merge_receipt });
  assert.equal((await api.startRun(args)).input.contract_merge_receipt, contract_merge_receipt);
  await assert.rejects(api.startRun({ ...args, input: { ...args.input, initial_contract_baseline: { commit } } }),
    /verified local implementation/);
  await assert.rejects(api.startRun({ ...args, input: { ...args.input,
    contract_merge_receipt: { ...contract_merge_receipt, source: 'initial-project-baseline' } } }),
    /verified local implementation/);
  await assert.rejects(api.startRun({ ...args, input: { ...args.input, local_contract_revision: { commit } } }),
    /verified local implementation/);
  await assert.rejects(api.startRun({ ...args, input: { ...args.input,
    contract_merge_receipt: { ...contract_merge_receipt, source: 'local-contract-revision' } } }),
    /verified local implementation/);
});

test('target Graphs require their contract pin sections', () => {
  const [technical, product] = pins;
  assert.throws(() => validateTechnicalInputs('technical-design', { contract_pins: [technical] }), /product contract pin/);
  for (const id of ['implementation', 'verification', 'code-delivery']) {
    assert.throws(() => validateTechnicalInputs(id, { contract_pins: [product] }), /technical contract pin/);
    assert.throws(() => validateTechnicalInputs(id, { contract_pins: [technical] }), /product contract pin/);
  }
  assert.doesNotThrow(() => validateTechnicalInputs('bug-fast-lane', { contract_pins: [technical] }));
  assert.throws(() => validateTechnicalInputs('bug-fast-lane', { contract_pins: [] }), /contract_pins/);
});

test('versionless starts validate the first Graph while explicit versions stay pinned', async () => {
  const api = createAdlcHostApi({ engine: { startRun: async request => request },
    resolveActor: ({ claimedActor }) => claimedActor, runValidationDigest: () => 'digest' });
  const args = { packId: 'adlc', actor: { kind: 'agent', id: 'pe', executionId: 'execution', roles: ['principal-engineer'] } };
  await assert.rejects(api.startRun({ ...args, graphId: 'bug-fast-lane' }), /contract_pins/);
  const contract_pins = ['product', 'technical'].map(section => ({ contractId: 'C1', section, commit: 'a'.repeat(40) }));
  for (const [graphId, input, expected] of [['bug-fast-lane', { contract_pins }, '0.1.2'], ['code-delivery', { contract_pins, implementation_merge_request: {} }, '0.1.1']]) {
    assert.equal((await api.startRun({ ...args, graphId, input })).graphVersion, expected);
  }
  await assert.rejects(api.startRun({ ...args, graphId: 'implementation', packVersion: '0.3.2' }), /host adapter/);
  const legacy = pack.graphs.find(item => item.id === 'implementation');
  const request = await api.startRun({ ...args, graphId: 'implementation' });
  assert.equal(request.graphVersion, undefined);
  await assert.rejects(api.startRun({ ...args, graphId: legacy.id, graphVersion: technicalVersions[legacy.id] }), /contract_pins/);
  await assert.rejects(api.startRun({ ...args, graphId: legacy.id, graphVersion: '0.1.10' }), /contract_pins/);
  await assert.rejects(api.startRun({ ...args, graphId: 'technical-design', graphVersion: '0.1.5' }), /contract_pins/);
  await assert.rejects(api.startRun({ ...args, graphId: legacy.id, graphVersion: 'unknown' }), /Graph not found/);
});


test('an accepted verification exception ends with a distinct owner exception output', async () => {
  const coreArtifact = process.env.PINNED_CORE_ARTIFACT;
  const coreUrl = coreArtifact ? pathToFileURL(resolve(coreArtifact, 'src/core/index.mjs')).href :
    new URL('../../Paperclip-PolyForge-Graph/src/core/index.mjs', import.meta.url).href;
  const { GraphEngine, runValidationDigest } = await import(coreUrl);
  const engine = new GraphEngine({ availableCapabilities: {
    'company-control': '1.0.0', 'cross-pack-plans': '1.0.0', 'cross-pack-handoff': '1.0.0'
  } });
  await engine.registerPack(pack);
  const api = createAdlcHostApi({ engine, runValidationDigest, resolveActor: ({ claimedActor }) => claimedActor });
  const owner = { id: 'owner', kind: 'human', executionId: null, roles: ['human-owner', 'cpo'] };
  const start = { packId: pack.id, packVersion: pack.version, actor: owner };
  const projectId = 'project';
  const publication = await api.startRun({ ...start, graphId: 'system-architecture',
    input: { projectId, system_id: 'system', architecture_brief: 'Architecture baseline' } });
  const pr_head = { id: 'pr:example/project#1', version: headSha, repository: 'example/project', pullNumber: 1, headSha };
  for (const [index, pin] of pins.entries()) {
    await engine.recordContractMerge(publication.id, { ...pin, mergeCommitSha: pin.commit,
      repository: pr_head.repository, pullNumber: index + 2, supersedes: null });
  }
  const verification_scope = { id: 'scope', version: '1', expectedScenarios: ['BDD-1'], dimensions: [] };
  const run = await api.startRun({ ...start, graphId: 'verification', graphVersion: technicalVersions.verification,
    input: { projectId, pr_head, contract_pins: pins, verification_scope } });
  const manifest = { ...verification_scope, id: 'manifest', checkoutSha: headSha, results: [] };
  const artifact = { kind: 'verification_manifest', id: manifest.id, version: manifest.version };

  // Seed the work preceding the exception gate. The Host and Core perform the actual decision and transition.
  const state = await engine.store.read();
  const nodes = state.runs[run.id].nodeStates;
  for (const [id, outcome] of Object.entries({
    modernize: null, 'modernize-route': 'MODERNIZE', 'review-head': null, 'review-route': 'pass',
    'verify-head': null, 'acceptance-gate': 'exception'
  })) Object.assign(nodes[id], { status: 'completed', outcome });
  nodes['verify-head'].artifacts = [artifact];
  nodes['verify-head'].attempts = [{ artifacts: [artifact], output: { adlcProductMethods: { verification_manifest: manifest } } }];
  await engine.store.write(state, state.revision);

  const decision = await api.decideNode({ runId: run.id, nodeId: 'verification-exception', actor: owner, outcome: 'accept',
    reason: 'Accept missing verification', evidence: [{ kind: 'acceptance_exception', reason: 'Missing evidence',
      risk: 'Acceptance scenario unverified', subjectRefs: [{ artifactId: manifest.id, version: manifest.version }] }] });
  assert.equal(decision.decision.actor.id, owner.id);
  const [terminal] = await engine.getReadyNodes(run.id);
  assert.equal(terminal.id, 'verification-exception-accepted');
  assert.equal(terminal.output, 'verification_exception_accepted');
  await api.submitNode({ runId: run.id, nodeId: terminal.id, actor: owner });
  assert.equal((await engine.getRun(run.id)).status, 'completed');
});

test('current graph versions assign ticket orchestration and head-specific reviews', () => {
  const find = (id, version, nodeId) => pack.graphs.find(graph => graph.id === id && graph.version === version)
    .nodes.find(node => node.id === nodeId);
  for (const id of ['plan-tickets', 'build-tickets', 'integrate-candidate']) {
    assert.equal(find('implementation', '0.1.9', id).role, 'lead-engineer');
  }
  const verify = id => find('verification', '0.1.10', id);
  assert.equal(verify('security-review').role, 'security-engineer');
  assert.equal(verify('review-head').role, 'principal-engineer');
  assert.ok(verify('review-head').independentOf.includes('security-review'));
  assert.equal(verify('review-route').maxReworks, 7);
  assert.equal(verify('review-route').reworkTarget, 'security-review');
  assert.equal(verify('verify-head').shadow.required, true);
  assert.equal(verify('verification-exception').reworkTarget, 'verify-head');
});

test('rework after skip can skip again, assess a new risk or report a missing prerequisite', () => {
  const build = version => pack.graphs.find(g => g.id === 'implementation' && g.version === version);
  const target = g => g.nodes.find(n => n.id === 'implementation-gate').reworkTarget;
  assert.equal(target(build('0.1.14')), 'inspect-spike');
  const current = build('0.1.15');
  assert.equal(target(current), 'assess-spike-readiness');
  const route = current.edges.find(e => e.from === target(current)).to;
  assert.deepEqual(Object.fromEntries(current.edges.filter(e => e.from === route).map(e => [e.when, e.to])),
    { skip: 'plan-tickets', ready: 'inspect-spike', blocked: 'spike-prerequisites-blocked' });
});

test('bounded spikes reject the E11 matrix, allow early decisions and route timeouts to PE', () => {
  const ready = { outcome: 'ready', baseCommit: commit };
  const plan = { required: true, hypothesis: 'Works without history', threshold: 'Read succeeds', baseCommit: commit,
    testGap: 'Requires shallow Git checkout', decisionImpact: 'Select lock format', stopWhen: 'Read fails',
    probes: ['Read valid lock', 'Read stale lock'], budgetMinutes: 30 };
  const validate = change => checkPreparedSpike({ ...plan, ...change }, ready, '0.1.15');
  validate({ budgetMinutes: 60 });
  assert.throws(() => validate({ budgetMinutes: 210 }), /60 minutes/);
  assert.throws(() => validate({ probes: Array.from({ length: 40 }, (_, i) => String(i)) }), /minimal probes/);
  assert.throws(() => validate({ probes: ['read', ' read'] }), /minimal probes/);
  for (const field of ['testGap', 'stopWhen', 'decisionImpact']) assert.throws(() => validate({ [field]: ' ' }), /testGap/);
  const result = { outcome: 'pass', elapsedMinutes: 4, probesRun: 1, observation: 'Read succeeded' };
  checkSpikeExecution(result, plan);
  for (const missing of [null, {}, { required: true, probes: [] }])
    assert.throws(() => checkSpikeExecution(result, missing), /completed plan/);
  for (const change of [{ elapsedMinutes: 31 }, { probesRun: 0 }, { probesRun: 40 }, { observation: '' }])
    assert.throws(() => checkSpikeExecution({ ...result, ...change }, plan));
  checkSpikeExecution({ ...result, outcome: 'pe', elapsedMinutes: 31 }, plan);
});

for (const version of ['0.1.15', '0.1.16']) test('host checks spike bounds against the latest completed assessment on ' + version, async () => {
  const graph = pack.graphs.find(g => g.id === 'implementation' && g.version === version);
  const actor = { id: 'pe', kind: 'agent', roles: ['principal-engineer'], executionId: 'plan-session' };
  const readiness = { id: 'assessment', version: '1', outcome: 'ready', baseCommit: commit };
  const artifacts = [{ kind: 'spike_readiness', id: readiness.id, version: readiness.version }];
  const output = { adlcProductMethods: { spike_readiness: readiness } };
  const run = { id: 'spike', packId: 'adlc', graph, input: { contract_pins: pins }, nodeStates: {
    'assess-spike-readiness': { status: 'completed', artifacts, output, attempts: [{ actor, artifacts, output }] }
  } };
  const api = createAdlcHostApi({ engine: { getRun: async () => run, submitNode: async args => args },
    resolveActor: () => actor, runValidationDigest: () => 'fixture' });
  const check = { status: 'unaffected', finding: 'Plan only', evidenceRef: 'plan' };
  const evidence = [{ kind: 'engineering-guardrails', subjectRefs: [{ artifactId: 'plan', version: '1' }],
    principles: [], noneReason: 'Plan only', cleanArchitecture: check, ddd: check,
    securityAudit: { mode: 'reference', referenceRevision: cloudflareAuditRevision, evidenceRef: 'plan' } }];
  const submit = budgetMinutes => api.submitNode({ runId: run.id, nodeId: 'inspect-spike', actor, evidence,
    artifacts: [{ kind: 'spike_plan', id: 'plan', version: '1' }],
    payloads: { spike_plan: { id: 'plan', version: '1', required: true, baseCommit: commit, budgetMinutes,
      hypothesis: 'Reads without history', threshold: 'Read succeeds',
      ...(version === '0.1.15' && { testGap: 'Requires shallow clone', decisionImpact: 'Select lock format', stopWhen: 'First result' }),
      probes: ['Read lock'] } } });
  await assert.rejects(submit(210), /60 minutes/);
  await submit(30);
  run.nodeStates['assess-spike-readiness'].status = 'pending';
  await assert.rejects(submit(30), /ready assessment/);
});

test('one feasibility probe needs no duplicate rationale or supervisor handoffs', () => {
  const plan = { required: true, baseCommit: commit, hypothesis: 'Can read a shallow checkout',
    threshold: 'Read succeeds', probes: ['Read the lock once'], budgetMinutes: 15 };
  const ready = { outcome: 'ready', baseCommit: commit };
  checkPreparedSpike(plan, ready, '0.1.16');
  assert.throws(() => checkPreparedSpike(plan, ready, '0.1.15'), /testGap/);
  for (const probes of [[], [' '], ['one', 'two']])
    assert.throws(() => checkPreparedSpike({ ...plan, probes }, ready, '0.1.16'), /one minimal/);
  assert.throws(() => checkPreparedSpike({ ...plan, budgetMinutes: 61 }, ready, '0.1.16'), /60 minutes/);
  assert.throws(() => checkPreparedSpike(plan, { ...ready, outcome: 'skip' }, '0.1.16'), /ready assessment/);
  const build = v => pack.graphs.find(g => g.id === 'implementation' && g.version === v);
  const old = build('0.1.15'), current = build('0.1.16');
  for (const node of current.nodes) {
    const prior = old.nodes.find(n => n.id === node.id);
    if (['inspect-spike', 'run-spike'].includes(node.id)) {
      assert.ok(prior.review);
      assert.equal(node.review, undefined);
    } else assert.deepEqual(node, prior);
  }
  assert.deepEqual(current.edges, old.edges);
});
