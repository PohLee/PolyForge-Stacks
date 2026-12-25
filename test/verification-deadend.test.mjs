import test from 'node:test';
import assert from 'node:assert/strict';
import { createAdlcHostApi } from '../shared/adlc/runtime/host-api.mjs';
import { validateDomain } from '../runtime/domain.mjs';

const head = 'a'.repeat(40);
const digest = 'b'.repeat(64);
const pe = { id: 'pe-1', kind: 'agent', roles: ['principal-engineer'], executionId: 'exec-pe' };
const reviewer = { id: 'rev-1', kind: 'agent', roles: ['principal-engineer'], executionId: 'exec-rev' };
const security = { id: 'sec-1', kind: 'agent', roles: ['security-reviewer'], executionId: 'exec-sec' };

function makeReview(headSha = head, finding = null) {
  const axes = ['security', 'correctness', 'architecture', 'tests', 'readability'];
  const findings = finding ? [finding] : [];
  return {
    id: 'rev-report',
    version: '1',
    headSha,
    reviews: {
      interrogate: { status: 'completed', dimensions: axes, findings: [] },
      'deep-review': { status: 'completed', dimensions: axes, findings },
      'edge-cases': { status: 'completed', dimensions: axes, findings: [] },
      'security-review': { status: 'completed', dimensions: axes, findings: [] },
      council: { status: 'completed', findings: [] },
    },
  };
}

const unfixedP1 = { id: 'F-1', severity: 'P1', summary: 'Missing null guard', disposition: 'open' };
const fixedP1 = { id: 'F-1', severity: 'P1', summary: 'Missing null guard', disposition: 'fixed' };

function makeEgmReport(converged) {
  return {
    id: 'egm-1',
    version: '1',
    scope: 'small',
    complianceRelevant: false,
    deliverables: [{ key: 'prd', revisionId: 'r1', digest }],
    rounds: [
      {
        reviewers: { 'naive-reader': 'ran', 'bdd-testability': 'ran' },
        findings: converged
          ? []
          : [{ disposition: 'ESCALATE', severity: 'Blocker', resolved: false, rationale: 'Ambiguous requirement' }],
      },
    ],
  };
}

function completedNode(actor, kind, payload) {
  const ref = { id: payload.id, version: payload.version, kind };
  return {
    status: 'completed',
    artifacts: [ref],
    attempts: [
      {
        actor,
        artifacts: [ref],
        output: { adlcProductMethods: { [kind]: payload } },
      },
    ],
  };
}

function makeHostedHarness({ graphId, version, reviewRouteNode, input = {}, nodeStates = {} }) {
  const run = {
    id: `run-${graphId}-${version}`,
    packId: 'adlc',
    mode: 'assisted',
    status: 'active',
    graph: {
      id: graphId,
      version,
      nodes: [
        reviewRouteNode ?? {
          id: 'review-route',
          type: 'decision',
          outcomes: ['pass', 'rework', 'rework-code', 'escalate'],
          maxReworks: 7,
          reworkTarget: 'security-review',
        },
        { id: 'security-review', type: 'task', produces: ['head_security_review'] },
        { id: 'review-head', type: 'task', produces: ['pr_reviews'] },
        { id: 'challenge-requirements', type: 'task', produces: ['egm_report'] },
        { id: 'egm-route', type: 'decision', outcomes: ['pass', 'rework', 'escalate'], maxReworks: 2 },
      ],
    },
    input: {
      projectId: 'proj-1',
      pr_head: { repository: 'org/repo', pullNumber: 7, headSha: head },
      ...input,
    },
    nodeStates: {
      'review-route': { status: 'active', reworkCount: 0, attempts: [] },
      'egm-route': { status: 'active', reworkCount: 0, attempts: [] },
      ...nodeStates,
    },
  };
  const engine = {
    async getRun(id) { return id === run.id ? run : null; },
    async decideNode(args) { return { ok: true, outcome: args.outcome, nodeId: args.nodeId }; },
    async resolveHumanGate(args) { return { ok: true, outcome: args.outcome, nodeId: args.nodeId }; },
  };
  const api = createAdlcHostApi({
    engine,
    resolveActor: async ({ claimedActor }) => claimedActor,
    runValidationDigest: () => 'digest-1',
  });
  return { run, api };
}

test('hosted verification@0.1.12 keeps 8-round escalation requirement and rejects rework-code', async () => {
  const secReview = { id: 'sec-1', version: '1', headSha: head, review: { status: 'completed', dimensions: ['security', 'correctness', 'architecture', 'tests', 'readability'], findings: [] } };
  const prReviews = makeReview(head, unfixedP1);
  const { run, api } = makeHostedHarness({
    graphId: 'verification',
    version: '0.1.12',
    reviewRouteNode: {
      id: 'review-route',
      type: 'decision',
      outcomes: ['pass', 'rework', 'escalate'],
      maxReworks: 7,
      reworkTarget: 'security-review',
    },
    nodeStates: {
      'security-review': completedNode(security, 'head_security_review', secReview),
      'review-head': completedNode(reviewer, 'pr_reviews', prReviews),
      'review-route': { status: 'active', reworkCount: 0, attempts: [] },
    },
  });

  await assert.rejects(
    api.decideNode({ runId: run.id, nodeId: 'review-route', outcome: 'escalate', actor: pe }),
    /Review escalation requires eight rounds/,
  );

  await assert.rejects(
    api.decideNode({ runId: run.id, nodeId: 'review-route', outcome: 'rework-code', actor: pe }),
    /rework-code outcome is not supported/,
  );

  // At round 7 (maxReworks), legacy escalation is allowed.
  run.nodeStates['review-route'].reworkCount = 7;
  const escalated = await api.decideNode({ runId: run.id, nodeId: 'review-route', outcome: 'escalate', actor: pe });
  assert.equal(escalated.outcome, 'escalate');
});

test('hosted verification@0.1.13 allows early escalation and rework-code while still blocking pass on unfixed P1', async () => {
  const secReview = { id: 'sec-1', version: '1', headSha: head, review: { status: 'completed', dimensions: ['security', 'correctness', 'architecture', 'tests', 'readability'], findings: [] } };
  const prReviews = makeReview(head, unfixedP1);
  const { run, api } = makeHostedHarness({
    graphId: 'verification',
    version: '0.1.13',
    reviewRouteNode: {
      id: 'review-route',
      type: 'decision',
      outcomes: ['pass', 'rework', 'rework-code', 'escalate'],
      allowEarlyEscalation: true,
      maxReworks: 7,
      reworkTarget: 'security-review',
    },
    nodeStates: {
      'security-review': completedNode(security, 'head_security_review', secReview),
      'review-head': completedNode(reviewer, 'pr_reviews', prReviews),
      'review-route': { status: 'active', reworkCount: 0, attempts: [] },
    },
  });

  // Early escalation succeeds at round 0.
  const escalated = await api.decideNode({ runId: run.id, nodeId: 'review-route', outcome: 'escalate', actor: pe });
  assert.equal(escalated.outcome, 'escalate');

  // rework-code succeeds even with unfixed P1 findings.
  const reworkCode = await api.decideNode({ runId: run.id, nodeId: 'review-route', outcome: 'rework-code', actor: pe });
  assert.equal(reworkCode.outcome, 'rework-code');

  // pass is rejected when P1 finding is unfixed.
  await assert.rejects(
    api.decideNode({ runId: run.id, nodeId: 'review-route', outcome: 'pass', actor: pe }),
    /Blocking reviews must pass/,
  );

  // Even without allowEarlyEscalation flag, verification patch >= 13 allows early escalation.
  delete run.graph.nodes[0].allowEarlyEscalation;
  const escalatedByVersion = await api.decideNode({ runId: run.id, nodeId: 'review-route', outcome: 'escalate', actor: pe });
  assert.equal(escalatedByVersion.outcome, 'escalate');
});

test('hosted allowEarlyEscalation flag allows early escalation on older verification version', async () => {
  const prReviews = makeReview(head, unfixedP1);
  const { run, api } = makeHostedHarness({
    graphId: 'verification',
    version: '0.1.12',
    reviewRouteNode: {
      id: 'review-route',
      type: 'decision',
      outcomes: ['pass', 'rework', 'escalate'],
      allowEarlyEscalation: true,
      maxReworks: 7,
      reworkTarget: 'security-review',
    },
    nodeStates: {
      'review-head': completedNode(reviewer, 'pr_reviews', prReviews),
      'review-route': { status: 'active', reworkCount: 0, attempts: [] },
    },
  });

  const escalated = await api.decideNode({ runId: run.id, nodeId: 'review-route', outcome: 'escalate', actor: pe });
  assert.equal(escalated.outcome, 'escalate');
});

test('hosted requirements-baseline@0.1.5 egm-route pass requires converged egm_report', async () => {
  const { run, api } = makeHostedHarness({
    graphId: 'requirements-baseline',
    version: '0.1.5',
    nodeStates: {
      'challenge-requirements': completedNode(reviewer, 'egm_report', makeEgmReport(false)),
      'egm-route': { status: 'active', reworkCount: 0, attempts: [] },
    },
  });

  await assert.rejects(
    api.decideNode({ runId: run.id, nodeId: 'egm-route', outcome: 'pass', actor: pe }),
    /EGM report must converge/,
  );

  run.nodeStates['challenge-requirements'] = completedNode(reviewer, 'egm_report', makeEgmReport(true));
  const passed = await api.decideNode({ runId: run.id, nodeId: 'egm-route', outcome: 'pass', actor: pe });
  assert.equal(passed.outcome, 'pass');
});

test('portable review-route rejects unfixed P1 on pass and allows rework-code', () => {
  const graph = { id: 'verification', version: '0.1.13', nodes: [] };
  const node = { id: 'review-route', type: 'decision', outcomes: ['pass', 'rework', 'rework-code', 'escalate'] };

  // Missing pr_reviews fails closed on pass.
  const missing = validateDomain({
    definition: { id: 'adlc' },
    graph,
    node,
    state: { runId: 'r1', mode: 'assisted', inputs: { pr_head: { headSha: head } }, completed: {}, artifacts: {} },
    action: 'decide',
    payload: { outcome: 'pass' },
  });
  assert.equal(missing.ok, false);
  assert.match(missing.errors.join('; '), /Missing current PR review/);

  // Unfixed P1 is rejected immediately at review-route on pass.
  const blocked = validateDomain({
    definition: { id: 'adlc' },
    graph,
    node,
    state: {
      runId: 'r1',
      mode: 'assisted',
      inputs: { pr_head: { headSha: head } },
      completed: { 'review-head': { outcome: null } },
      artifacts: { pr_reviews: { nodeId: 'review-head', value: makeReview(head, unfixedP1) } },
    },
    action: 'decide',
    payload: { outcome: 'pass' },
  });
  assert.equal(blocked.ok, false);
  assert.match(blocked.errors.join('; '), /Blocking reviews must pass/);

  // Mismatched headSha is rejected on pass.
  const stale = validateDomain({
    definition: { id: 'adlc' },
    graph,
    node,
    state: {
      runId: 'r1',
      mode: 'assisted',
      inputs: { pr_head: { headSha: head } },
      completed: { 'review-head': { outcome: null } },
      artifacts: { pr_reviews: { nodeId: 'review-head', value: makeReview('b'.repeat(40), fixedP1) } },
    },
    action: 'decide',
    payload: { outcome: 'pass' },
  });
  assert.equal(stale.ok, false);
  assert.match(stale.errors.join('; '), /head does not match/);

  // Fixed P1 passes review-route.
  const passed = validateDomain({
    definition: { id: 'adlc' },
    graph,
    node,
    state: {
      runId: 'r1',
      mode: 'assisted',
      inputs: { pr_head: { headSha: head } },
      completed: { 'review-head': { outcome: null } },
      artifacts: { pr_reviews: { nodeId: 'review-head', value: makeReview(head, fixedP1) } },
    },
    action: 'decide',
    payload: { outcome: 'pass' },
  });
  assert.equal(passed.ok, true, passed.errors.join('; '));

  // rework-code is allowed with unfixed P1 findings without requiring reviewPasses.
  const reworked = validateDomain({
    definition: { id: 'adlc' },
    graph,
    node,
    state: {
      runId: 'r1',
      mode: 'assisted',
      inputs: { pr_head: { headSha: head } },
      completed: { 'review-head': { outcome: null } },
      artifacts: { pr_reviews: { nodeId: 'review-head', value: makeReview(head, unfixedP1) } },
    },
    action: 'decide',
    payload: { outcome: 'rework-code' },
  });
  assert.equal(reworked.ok, true, reworked.errors.join('; '));

  // Legacy node without rework-code rejects rework-code.
  const legacyRejected = validateDomain({
    definition: { id: 'adlc' },
    graph: { id: 'verification', version: '0.1.12', nodes: [] },
    node: { id: 'review-route', type: 'decision', outcomes: ['pass', 'rework', 'escalate'] },
    state: {
      runId: 'r1',
      mode: 'assisted',
      inputs: { pr_head: { headSha: head } },
      completed: { 'review-head': { outcome: null } },
      artifacts: { pr_reviews: { nodeId: 'review-head', value: makeReview(head, unfixedP1) } },
    },
    action: 'decide',
    payload: { outcome: 'rework-code' },
  });
  assert.equal(legacyRejected.ok, false);
  assert.match(legacyRejected.errors.join('; '), /rework-code outcome is not supported/);
});

test('portable egm-route rejects non-converged egm_report and failed implementation_egm on pass', () => {
  const node = { id: 'egm-route', type: 'decision', outcomes: ['pass', 'rework', 'escalate'] };

  const badReq = validateDomain({
    definition: { id: 'adlc' },
    graph: { id: 'requirements-baseline', version: '0.1.5', nodes: [] },
    node,
    state: {
      runId: 'r1',
      mode: 'assisted',
      completed: { 'challenge-requirements': { outcome: null } },
      artifacts: { egm_report: { nodeId: 'challenge-requirements', value: makeEgmReport(false) } },
    },
    action: 'decide',
    payload: { outcome: 'pass' },
  });
  assert.equal(badReq.ok, false);
  assert.match(badReq.errors.join('; '), /EGM report must converge/);

  const goodReq = validateDomain({
    definition: { id: 'adlc' },
    graph: { id: 'requirements-baseline', version: '0.1.5', nodes: [] },
    node,
    state: {
      runId: 'r1',
      mode: 'assisted',
      completed: { 'challenge-requirements': { outcome: null } },
      artifacts: { egm_report: { nodeId: 'challenge-requirements', value: makeEgmReport(true) } },
    },
    action: 'decide',
    payload: { outcome: 'pass' },
  });
  assert.equal(goodReq.ok, true, goodReq.errors.join('; '));

  const badImpl = validateDomain({
    definition: { id: 'adlc' },
    graph: { id: 'technical-design', version: '0.1.10', nodes: [] },
    node,
    state: {
      runId: 'r1',
      mode: 'assisted',
      completed: { 'comprehension-review': { outcome: null } },
      artifacts: { implementation_egm: { nodeId: 'comprehension-review', value: { passed: false } } },
    },
    action: 'decide',
    payload: { outcome: 'pass' },
  });
  assert.equal(badImpl.ok, false);
  assert.match(badImpl.errors.join('; '), /Implementation EGM must pass/);
});
