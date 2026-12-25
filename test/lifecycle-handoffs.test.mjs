import test from 'node:test';
import assert from 'node:assert/strict';
import {
  pack,
  validateVerificationDecision,
  validateIncidentBrief
} from '../shared/adlc/index.mjs';
import { previousContractedEntry, targetEntryVersion } from '../shared/adlc/product-method-contracts.mjs';
import { verificationFlowPolicy, verificationPolicy, technicalValidators } from '../shared/adlc/runtime/technical-workflow.mjs';

const findGraph = (id, version) => pack.graphs.find(graph => graph.id === id && graph.version === version);
const findNode = (graph, id) => graph.nodes.find(node => node.id === id);
const headSha = 'a'.repeat(40);

test('verification@0.1.13 adds direct rework-code exit, early escalation policy, and verification_decision producer', () => {
  const prev = findGraph('verification', '0.1.12');
  const next = findGraph('verification', '0.1.13');
  assert.ok(prev, 'verification@0.1.12 stays preserved');
  assert.ok(next, 'verification@0.1.13 exists');

  const route = findNode(next, 'review-route');
  assert.deepEqual(route.outcomes, ['pass', 'rework', 'rework-code', 'escalate']);
  assert.equal(route.reworkTarget, 'security-review');
  assert.equal(route.maxReworks, 7);
  assert.ok(next.edges.some(edge => edge.from === 'review-route' && edge.to === 'pr-rework' && edge.when === 'rework-code'));
  assert.ok(next.edges.some(edge => edge.from === 'review-route' && edge.to === 'receive-review-escalation' && edge.when === 'escalate'));

  const requestMerge = findNode(next, 'request-merge');
  assert.ok(requestMerge.produces.includes('implementation_merge_request'));
  assert.ok(requestMerge.produces.includes('verification_decision'));

  assert.equal(verificationFlowPolicy(prev).allowEarlyEscalation, false);
  assert.equal(verificationFlowPolicy(next).allowEarlyEscalation, true);
  assert.equal(verificationFlowPolicy(next).directCodeRework, true);
  assert.equal(verificationFlowPolicy(next).producesVerificationDecision, true);
  // Existing verificationPolicy shape stays intact for pinned callers.
  assert.deepEqual(verificationPolicy(next), {
    automationCeiling: true,
    independentReview: true,
    compatibilityProof: true
  });

  assert.equal(previousContractedEntry.verification['0.1.13'], '0.1.12');
  assert.equal(targetEntryVersion(pack, 'verification', { pr_head: { repository: 'o/r', pullNumber: 1, headSha } }), '0.1.13');
});

test('rework targets tighten on bug-fast-lane@0.1.2 and implementation@0.1.17 while preserving predecessors', () => {
  assert.equal(findNode(findGraph('bug-fast-lane', '0.1.1'), 'implementation-gate').reworkTarget, 'triage-bug');
  assert.equal(findNode(findGraph('bug-fast-lane', '0.1.2'), 'implementation-gate').reworkTarget, 'fix-defect');
  assert.equal(previousContractedEntry['bug-fast-lane']['0.1.2'], '0.1.1');
  assert.equal(targetEntryVersion(pack, 'bug-fast-lane', { contract_pins: [] }), '0.1.2');

  assert.equal(findNode(findGraph('implementation', '0.1.16'), 'implementation-gate').reworkTarget, 'assess-spike-readiness');
  assert.equal(findNode(findGraph('implementation', '0.1.17'), 'implementation-gate').reworkTarget, 'build-tickets');
  assert.equal(previousContractedEntry.implementation['0.1.17'], '0.1.16');
  assert.equal(targetEntryVersion(pack, 'implementation', { contract_merge_receipt: {} }, { portable: true }), '0.1.17');
  assert.equal(targetEntryVersion(pack, 'implementation', { contract_merge_receipt: {} }, { portable: false }), '0.1.15');
});

test('requirements-baseline@0.1.5 inserts automated egm-route after challenge-requirements', () => {
  const prev = findGraph('requirements-baseline', '0.1.4');
  const next = findGraph('requirements-baseline', '0.1.5');
  assert.ok(prev.edges.some(edge => edge.from === 'challenge-requirements' && edge.to === 'prepare-g2'));
  assert.ok(!next.edges.some(edge => edge.from === 'challenge-requirements' && edge.to === 'prepare-g2'));

  const egmRoute = findNode(next, 'egm-route');
  assert.equal(egmRoute.type, 'decision');
  assert.equal(egmRoute.reworkTarget, 'draft-requirements');
  assert.equal(egmRoute.maxReworks, 2);
  assert.deepEqual(egmRoute.outcomes, ['pass', 'rework', 'escalate']);
  assert.ok(next.edges.some(edge => edge.from === 'challenge-requirements' && edge.to === 'egm-route'));
  assert.ok(next.edges.some(edge => edge.from === 'egm-route' && edge.to === 'prepare-g2' && edge.when === 'pass'));
  assert.ok(next.edges.some(edge => edge.from === 'egm-route' && edge.to === 'requirements-gate' && edge.when === 'escalate'));

  assert.equal(previousContractedEntry['requirements-baseline']['0.1.5'], '0.1.4');
  assert.equal(targetEntryVersion(pack, 'requirements-baseline', {}), '0.1.5');
});

test('incident-intake@0.1.0 and handoffContracts wire the back half of the lifecycle', () => {
  const intake = findGraph('incident-intake', '0.1.0');
  assert.ok(intake, 'incident-intake@0.1.0 exists');
  assert.equal(intake.start, 'triage-incident');
  assert.deepEqual(findNode(intake, 'triage-incident').requiredInputs, ['incident_brief']);
  assert.deepEqual(findNode(intake, 'incident-route').outcomes, ['bug-fast-lane', 'request-triage', 'watch', 'close']);
  assert.ok(Array.isArray(pack.graphStartRoles['incident-intake']));
  assert.ok(pack.dashboard.views.find(view => view.id === 'release').graphIds.includes('incident-intake'));

  const byContract = Object.fromEntries(pack.handoffContracts.map(entry => [entry.contract, entry]));
  for (const [name, sourceGraph, sourceVersion, targetGraph, targetVersion, artifact] of [
    ['verification-to-release-process', 'verification', '0.1.13', 'release-process', '0.1.0', 'verification_decision'],
    ['release-observation-to-incident-intake', 'release-observation', '0.1.0', 'incident-intake', '0.1.0', 'incident_brief'],
    ['production-monitoring-to-incident-intake', 'production-monitoring', '0.1.0', 'incident-intake', '0.1.0', 'incident_brief']
  ]) {
    const entry = byContract[name];
    assert.ok(entry, name);
    assert.equal(entry.sourceGraphId, sourceGraph);
    assert.equal(entry.sourceVersion, sourceVersion);
    assert.equal(entry.targetGraphId, targetGraph);
    assert.equal(entry.targetVersion, targetVersion);
    assert.equal(entry.eventArtifactKind, artifact);
    assert.equal(entry.artifact, artifact);

    const producers = findGraph(sourceGraph, sourceVersion).nodes.filter(node => node.produces?.includes(artifact));
    assert.equal(producers.length, 1, `${sourceGraph}@${sourceVersion} must have exactly one producer for ${artifact}`);
    assert.equal(producers[0].id, entry.sourceNode);
    const targetNode = findNode(findGraph(targetGraph, targetVersion), entry.targetNode);
    assert.ok(targetNode.requiredInputs.includes(artifact));
  }
});

test('validateVerificationDecision accepts valid payloads and rejects incomplete ones', () => {
  const valid = {
    id: 'vd-1',
    version: '1',
    decisionId: 'dec-g5-1',
    candidateRefs: [{ artifactId: 'cand-1', version: 'v2' }],
    outcome: 'accept',
    decidedAt: '2026-12-25T06:00:00Z',
    decidedBy: 'cto-caio',
    manifestRef: { artifactId: 'man-1', version: 'v2' },
    prHead: { repository: 'org/repo', pullNumber: 42, headSha },
    riskLevel: 'low',
    neverAutoMerge: []
  };
  assert.equal(validateVerificationDecision(valid), valid);
  assert.equal(technicalValidators.verification_decision, validateVerificationDecision);
  assert.throws(() => validateVerificationDecision({ ...valid, decisionId: '' }), /decisionId/);
  assert.throws(() => validateVerificationDecision({ ...valid, outcome: 'merge' }), /outcome/);
  assert.throws(() => validateVerificationDecision({ ...valid, candidateRefs: [] }), /candidate references/);
  assert.throws(() => validateVerificationDecision({ ...valid, prHead: { ...valid.prHead, headSha: 'short' } }), /headSha/);
  assert.throws(() => validateVerificationDecision({ ...valid, riskLevel: 'critical' }), /riskLevel/);
});

test('validateIncidentBrief accepts valid payloads and rejects incomplete ones', () => {
  const valid = {
    id: 'inc-1',
    version: '1',
    sourceGraph: 'production-monitoring',
    sourceRunId: 'run-mon-1',
    symptom: 'Elevated 5xx error rate on checkout',
    affectedUsers: 'EU web shoppers',
    timeWindow: { start: '2026-12-25T05:00:00Z', end: '2026-12-25T05:15:00Z' },
    candidateRefs: [{ artifactId: 'rel-1', version: 'v9' }],
    evidenceRefs: ['obs://metrics/5xx-spike'],
    owner: 'qa-engineer',
    severity: 'P1',
    firstFailingSignal: 'http_5xx_ratio'
  };
  assert.equal(validateIncidentBrief(valid), valid);
  assert.throws(() => validateIncidentBrief({ ...valid, sourceGraph: 'implementation' }), /sourceGraph/);
  assert.throws(() => validateIncidentBrief({ ...valid, evidenceRefs: [] }), /evidenceRefs/);
  assert.throws(() => validateIncidentBrief({ ...valid, timeWindow: { start: '', end: '2026-12-25T05:15:00Z' } }), /timeWindow\.start/);
  assert.throws(() => validateIncidentBrief({ ...valid, severity: 'high' }), /severity/);
  const withoutCandidate = { ...valid };
  delete withoutCandidate.candidateRefs;
  assert.equal(validateIncidentBrief(withoutCandidate), withoutCandidate);
});
