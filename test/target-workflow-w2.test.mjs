import test from 'node:test';
import assert from 'node:assert/strict';
import adlc, { dedupeKey, effectivePriority, grillSla, routeIssue, validateIntelTrigger, validateLegalSignal } from '../shared/adlc/index.mjs';
import { validateGrillRecord } from '../shared/adlc/backlog.mjs';
import { egmConverged } from '../shared/adlc/product-review.mjs';
import { createAdlcHostApi } from '../shared/adlc/runtime/host-api.mjs';
import { canonicalDigest } from '../shared/adlc/product-method-contracts.mjs';
import { productSeats } from '../shared/adlc/target-workflow-graphs.mjs';
import creative, { creativeRequiredServicesByGraph } from '../shared/adlc-creative-team/index.mjs';
import { validateCreativeArtifact } from '../shared/adlc-creative-team/contracts/validate.mjs';

const find = (pack, id, version) => pack.graphs.find(graph => graph.id === id && graph.version === version);
const owner = { id: 'owner', kind: 'human', roles: ['human-owner'], executionId: null };

test('WP2.1 preserves explicit priority overrides and routes only verified nonbot bugs to G-T4', () => {
  assert.equal(effectivePriority({ humanPriority: 0, agentPriority: 2 }), 0);
  assert.equal(effectivePriority({ humanPriority: '', agentPriority: 2 }), 2);
  assert.equal(dedupeKey(' webhook-1 '), 'webhook-1');
  assert.throws(() => dedupeKey('   '), /Source Event ID/);
  const event = { repository: 'org/repo', sourceRepository: 'org/repo', action: 'opened', labels: ['bug'], isBot: false };
  assert.equal(routeIssue(event), 'g-t4');
  assert.equal(routeIssue({ ...event, isBot: true }), 'triage');
  assert.equal(routeIssue({ ...event, labels: ['bug', 'product-item'] }), 'backlog');
  assert.equal(routeIssue({ ...event, repository: 'other/repo' }), 'ignore');
  assert.ok(adlc.roles['product-owner'].skills.includes('backlog-github-projects'));
});

test('WP2.2 publishes only admission-aware G-P1 workflows and applies the two reminders and deadline', () => {
  for (const [id, old, next] of [['request-triage', '0.2.1', '0.2.2'], ['product-discovery', '0.2.2', '0.2.3']]) {
    assert.equal(find(adlc, id, old), undefined);
    assert.ok(find(adlc, id, next).nodes.some(node => node.produces?.includes('grill_record')));
  }
  const context = { sentAt: '2026-01-01T00:00Z', unanswered: [{ suggestedAnswer: 'Keep the current default' }] };
  const record = { ...context, itemId: 'item', itemVersion: '1', asOf: '2026-01-04T00:00Z',
    humanQuestions: [{ suggestedAnswer: 'Keep the current default', productDirection: false, answered: false }],
    factualAnswers: [{ citations: ['Product decision 7'] }], status: 'assumed', assumptions: ['Keep the current default'] };
  assert.equal(validateGrillRecord(record), record);
  assert.throws(() => validateGrillRecord({ ...record, humanQuestions: Array(6).fill(record.humanQuestions[0]) }), /at most five/);
  assert.deepEqual(grillSla({ ...context, now: '2026-01-02T00:00Z' }).remindersDue, [24]);
  assert.deepEqual(grillSla({ ...context, now: '2026-01-03T00:00Z', reminders: [24] }).remindersDue, [48]);
  assert.deepEqual(grillSla({ ...context, now: '2026-01-04T00:00Z' }),
    { status: 'assumed', assumptions: ['Keep the current default'] });
  assert.equal(grillSla({ ...context, now: '2026-01-04T00:00Z', unanswered: [{ productDirection: true }] }).status, 'needs-info');
});

const completed = (kind, payload) => {
  const record = { artifacts: [{ kind, id: payload.id, version: payload.version }], output: { adlcProductMethods: { [kind]: payload } } };
  return { status: 'completed', ...record, attempts: [record] };
};
function apiFor(graph, nodeStates) {
  const run = { packId: adlc.id, graph, nodeStates, mode: 'autonomous' };
  return createAdlcHostApi({
    engine: { getRun: async () => run, decideNode: async args => args, resolveHumanGate: async args => args },
    runValidationDigest: () => 'snapshot',
    resolveActor: async () => owner
  });
}

test('WP2.3 supports every intel trigger and forces high-cost epics through G1', async () => {
  for (const trigger of ['entry-d', 'entry-e', 'schedule', 'okr-change', 'signal-threshold']) {
    assert.equal(validateIntelTrigger(trigger), trigger);
  }
  assert.throws(() => validateIntelTrigger('unrecognized'), /trigger/);
  const signal = { sourceType: 'legal', jurisdiction: 'US', effectiveDate: '2026-02-01', officialSource: 'https://example.gov/rule' };
  assert.equal(validateLegalSignal(signal), signal);
  assert.throws(() => validateLegalSignal({ ...signal, effectiveDate: '2026-02-31' }), /effective date/);
  assert.throws(() => validateLegalSignal({ ...signal, officialSource: '' }), /official source/);
  const graph = find(adlc, 'external-intel-rerank', '0.1.0');
  const api = apiFor(graph, {
    'prepare-admission': completed('admission_plan', { id: 'plan', version: '1', entry: 'entry-a', researchConclusion: false, newHighCostEpic: true, writesPlanned: true })
  });
  await assert.rejects(api.decideNode({ nodeId: 'admission-route', outcome: 'write' }), /G1 human/);
  assert.equal((await api.decideNode({ nodeId: 'admission-route', outcome: 'human-review' })).outcome, 'human-review');
  assert.ok(adlc.decisionRules.filter(rule => rule.type === 'backlog-human-approval').every(rule => rule.requiresHuman));
});

test('WP2.4 uses the old human rule once and gates acceptance on a valid manifest and EGM', async () => {
  const graph = find(adlc, 'requirements-baseline', '0.1.2');
  assert.ok(find(adlc, 'requirements-baseline', '0.1.1'));
  assert.equal(graph.nodes.filter(node => node.decisionType === 'requirements-acceptance').length, 1);
  assert.ok(adlc.decisionRules.filter(rule => rule.type === 'requirements-acceptance').every(rule => rule.requiresHuman));
  const report = { id: 'egm', version: '1', scope: 'small', complianceRelevant: false,
    rounds: [{ reviewers: { 'naive-reader': 'ran', 'bdd-testability': 'ran' }, findings: [] }] };
  const manifest = { id: 'manifest', version: '1', egmReportRef: 'egm', assumptions: [],
    supersedes: null, unresolvedEscalations: [], deliverables: ['prd', 'acceptance.feature'].map(key =>
      ({ key, revisionId: 'rev-' + key, digest: 'a'.repeat(64) })) };
  report.deliverables = structuredClone(manifest.deliverables);
  const state = {
    'prepare-g2': completed('approval_manifest', manifest),
    'challenge-requirements': completed('egm_report', report)
  };
  const accept = () => apiFor(graph, state).resolveHumanGate({ nodeId: 'requirements-gate', outcome: 'accept' });
  assert.equal((await accept()).outcome, 'accept');
  manifest.deliverables[0].revisionId = 'stale-revision';
  await assert.rejects(accept(), /exact revisions/);
  manifest.deliverables[0].revisionId = report.deliverables[0].revisionId;
  report.rounds[0].reviewers['naive-reader'] = 'not-run';
  assert.equal(egmConverged(report), false);
  await assert.rejects(accept(), /nonconvergence/);
  manifest.deliverables.pop();
  await assert.rejects(accept(), /acceptance.feature/);
  assert.throws(() => egmConverged({ ...report, rounds: Array(3).fill(report.rounds[0]) }), /cap/);
});

test('WP2.5 pre-G2 starts from intent and visual behavior changes have a G2 return', () => {
  const interaction = find(creative, 'pre-g2-interaction', '0.1.0');
  assert.deepEqual(interaction.nodes[0].requiredInputs, ['draft_product_intent']);
  const ref = { id: 'intent', version: '1' };
  const result = validateCreativeArtifact('interaction_design', { ...ref, intentRef: ref, states: ['loading'],
    scenarioRefs: [ref], suppliedDesigns: [{ designRef: ref, use: 'unknown' }] });
  assert.equal(result.valid, false);
  const visual = find(creative, 'g3-visual-contract', '0.1.0');
  assert.ok(visual.edges.some(edge => edge.from === 'g3' && edge.when === 'return-to-g2'));
  assert.ok(creative.decisionRules.find(rule => rule.type === 'g3-visual-approval' && rule.mode === 'manual').requiresHuman);
});

test('seat nodes declare the exact dispatch constraints', () => {
  const graph = find(adlc, 'requirements-baseline', '0.1.2');
  assert.ok(productSeats.find(declaration => declaration.name === 'pm-author'));
  assert.equal(graph.nodes.find(node => node.id === 'draft-requirements').seat?.name, 'pm-author');
  for (const [id, seat] of Object.entries({
    'candidate-a': 'candidate-a', 'candidate-b': 'candidate-b', judge: 'judge',
    'draft-requirements': 'pm-author', 'challenge-requirements': 'goldfish'
  })) {
    assert.deepEqual(graph.nodes.find(node => node.id === id).seat,
      productSeats.find(declaration => declaration.name === seat));
  }
});

test('both Creative handoffs require trusted decision evidence', () => {
  assert.ok(Object.hasOwn(creativeRequiredServicesByGraph, 'pre-g2-interaction'));
  assert.ok(creativeRequiredServicesByGraph['g3-visual-contract'].includes('resolveDecisionEvidence'));
});

test('visual publication requires bare SHA-256 deliverables', () => {
  const ref = { id: 'ref', version: '1' };
  const manifest = { ...ref, productContractRef: ref, interactionRef: ref, designBaselineRef: ref,
    assets: [{ ...ref, digest: 'a'.repeat(64) }], tokens: [], components: [], systemScope: 'in-system' };
  const deliverable = { key: 'design.json', digest: 'a'.repeat(64) };
  for (const deliverables of [undefined, [], [{ ...deliverable, digest: 'sha256:' + deliverable.digest }], [{ ...deliverable, digest: [deliverable.digest] }]]) {
    assert.equal(validateCreativeArtifact('visual_manifest', { ...manifest, deliverables }).valid, false);
  }
  assert.equal(validateCreativeArtifact('visual_manifest', { ...manifest, deliverables: [deliverable] }).valid, true);
  assert.equal(validateCreativeArtifact('visual_manifest', {
    ...manifest, deliverables: [deliverable], assets: [{ ...ref, digest: [deliverable.digest] }],
  }).valid, false);
  assert.equal(canonicalDigest({ z: [{ b: 2, a: 1 }], a: 3 }),
    canonicalDigest({ a: 3, z: [{ a: 1, b: 2 }] }));
});

test('recovery repeats the G1 human approval rule', async () => {
  const graph = find(adlc, 'external-intel-rerank', '0.1.0');
  const nodeStates = {
    'prepare-admission': completed('admission_plan', { id: 'plan', version: '1', entry: 'entry-a', researchConclusion: false, newHighCostEpic: true, writesPlanned: true }),
    'admission-route': { status: 'completed', outcome: 'write', attempts: [{ decisionId: 'd' }] }
  };
  const { issues } = await apiFor(graph, nodeStates).validateRun({ run: { packId: adlc.id, graph, nodeStates, mode: 'autonomous' },
    decisions: [{ id: 'd', nodeId: 'admission-route', status: 'decided', outcome: 'write' }] });
  assert.ok(issues.some(issue => issue.code === 'decision-route-invalid' && /G1 human/.test(issue.message)));
});

test('verification@0.1.7 acceptance blocks a recorded security guardrail violation', async () => {
  const graph = find(adlc, 'verification', '0.1.7');
  const record = { kind: 'engineering-guardrails', subjectRefs: [{ artifactId: 'security', version: '1' }],
    cleanArchitecture: { status: 'violation' }, ddd: { status: 'met' } };
  const api = apiFor(graph, { security: { status: 'completed', artifacts: [{ id: 'security', version: '1' }], attempts: [{ evidence: [record] }] } });
  await assert.rejects(api.decideNode({ nodeId: 'acceptance-gate', outcome: 'accept' }), /guardrail violation/);
});

test('recovery repeats technical route checks against the saved evidence', async () => {
  const graph = find(adlc, 'technical-design', '0.1.1');
  const nodeStates = {
    'review-prd': completed('prd_technical_review', { id: 'review', version: '1', outcome: 'clarify' }),
    'prd-route': { status: 'completed', outcome: 'ready', attempts: [{ decisionId: 'd' }] }
  };
  const { issues } = await apiFor(graph, nodeStates).validateRun({ run: { packId: adlc.id, graph, nodeStates, mode: 'manual', input: {} },
    decisions: [{ id: 'd', nodeId: 'prd-route', status: 'decided', outcome: 'ready', actor: owner }] });
  assert.ok(issues.some(issue => issue.code === 'decision-route-invalid' && /validated technical evidence/.test(issue.message)));
});

test('recovery rejects routes whose source evidence is missing', async () => {
  for (const [id, version, nodeId, outcome] of [['implementation', '0.1.8', 'spike-route', 'skip'],
    ['implementation', '0.1.8', 'ticket-route', 'amend'], ['retro-correct', '0.1.0', 'retro-route', 'close']]) {
    const graph = find(adlc, id, version);
    const nodeStates = { [nodeId]: { status: 'completed', outcome, attempts: [{ decisionId: 'd' }] } };
    const { issues } = await apiFor(graph, nodeStates).validateRun({ run: { packId: adlc.id, graph, nodeStates, mode: 'manual', input: {} },
      decisions: [{ id: 'd', nodeId, status: 'decided', outcome, actor: owner }] });
    assert.ok(issues.some(issue => issue.code === 'decision-route-invalid' && /requires the current/.test(issue.message)), nodeId);
  }
});

test('recovery applies the G5 owner rules to the recorded actor', async () => {
  for (const [version, outcome, message] of [['0.1.8', 'accept', /requires a human owner/], ['0.1.9', 'hold', /Refer G5/]]) {
    const graph = find(adlc, 'verification', version);
    const nodeStates = { g5: { status: 'completed', outcome, attempts: [{ decisionId: 'd' }] } };
    const { issues } = await apiFor(graph, nodeStates).validateRun({ run: { packId: adlc.id, graph, nodeStates, mode: 'manual', input: {} },
      decisions: [{ id: 'd', nodeId: 'g5', status: 'decided', outcome, actor: { id: 'cto', kind: 'agent', roles: ['cto-caio'] } }] });
    assert.ok(issues.some(issue => issue.code === 'decision-route-invalid' && message.test(issue.message)), version);
  }
});
