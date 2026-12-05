import test from 'node:test';
import assert from 'node:assert/strict';
import { pack } from '../shared/adlc/index.mjs';
import { candidatePayload as adlcCandidate, createAdlcHostApi } from '../shared/adlc/runtime/host-api.mjs';
import { candidatePayload as creativeCandidate } from '../shared/adlc-creative-team/runtime/host-api.mjs';
import { createArtifactLineage } from '../shared/adlc-creative-team/runtime/artifact-lineage.mjs';
import { cloudflareAuditRevision } from '../shared/adlc/runtime/engineering-principles.mjs';

const actor = { kind: 'agent', id: 'qa', roles: ['qa-engineer'], executionId: 'qa-session' };
const head = 'a'.repeat(40);
const qaKind = 'verification_manifest';
const qaNode = 'verify-head';
const envelope = (kind, { id, version }) => ({ kind, id, version });

function submitted(namespace, kind, payload, status = 'completed') {
  const record = { artifacts: [envelope(kind, payload)], output: { [namespace]: { [kind]: payload } } };
  return { ...structuredClone(record), status, attempts: [{ ...record, actor }] };
}

function guardrails(payload, role) {
  const check = { status: 'unaffected', finding: 'No change to the boundary', evidenceRef: 'review' };
  return [{ kind: 'engineering-guardrails', subjectRefs: [{ artifactId: payload.id, version: payload.version }],
    principles: [], noneReason: 'Verify existing behavior', cleanArchitecture: check, ddd: check,
    ...(role === 'security-engineer' && { securityAudit: { mode: 'reference', referenceRevision: cloudflareAuditRevision, evidenceRef: 'audit' } }) }];
}

for (const [name, namespace, candidate] of [
  ['ADLC', 'adlcProductMethods', adlcCandidate], ['Creative', 'creativeArtifacts', creativeCandidate],
]) {
  test(name + ' resolves only the unambiguous last revision of the latest attempt', () => {
    const first = { id: 'report', version: '1' }, second = { ...first, version: '2' };
    const state = submitted(namespace, 'report', first);
    const run = { nodeStates: { source: state } };
    const latest = state.attempts[0];
    for (const record of [state, latest]) record.artifacts.push(envelope('report', second));
    assert.equal(candidate(run, first), null);
    assert.equal(candidate(run, second), null);
    latest.output[namespace].report = second;
    assert.equal(candidate(run, second), null);
    state.output[namespace].report = second;
    assert.equal(candidate(run, first), null);
    assert.deepEqual(candidate(run, { artifactId: second.id, version: second.version }), second);
    assert.equal(candidate(run, { ...second, artifactId: 'another-id' }), null);
    for (const record of [state, latest]) {
      record.artifacts.push({ kind: 'other-kind', artifactId: second.id, version: second.version });
      record.output[namespace]['other-kind'] = second;
    }
    assert.equal(candidate(run, second), null);
    assert.deepEqual(candidate(run, { ...second, kind: 'other-kind' }), second);
    run.nodeStates.another = structuredClone(state);
    assert.equal(candidate(run, { ...second, kind: 'report' }), null);
    assert.deepEqual(candidate(run, { ...second, nodeId: 'source', kind: 'report' }), second);
    delete run.nodeStates.another;
    state.attempts.push({ artifacts: [], output: {} });
    assert.equal(candidate(run, second), null);
  });
}

test('Creative audit can read a retained envelope without attributing a later revision to it', () => {
  const first = { id: 'design', version: '1' }, second = { ...first, version: '2' };
  const state = submitted('creativeArtifacts', 'design', second);
  state.attempts[0].artifacts.unshift(envelope('design', first));
  const run = { graph: { nodes: [{ id: 'designer' }] }, nodeStates: { designer: state } };
  const lineage = createArtifactLineage(run);
  assert.deepEqual(lineage.exactRecord(first).item, envelope('design', first));
  assert.equal(lineage.exactRecord(first).payload, null);
  state.attempts.unshift(submitted('creativeArtifacts', 'design', first).attempts[0]);
  assert.deepEqual(lineage.exactRecord(first).payload, first);
  assert.equal(creativeCandidate(run, first), null);
  assert.deepEqual(lineage.latest('designer', 'design'), second);
});

function fixture(version) {
  const graph = pack.graphs.find(item => item.id === 'verification' && item.version === version);
  const scope = { expectedScenarios: ['BDD-1'], dimensions: [] };
  const run = { id: 'verification-run', packId: 'adlc', graph,
    input: { pr_head: { repository: 'example/repo', pullNumber: 2, headSha: head }, verification_scope: scope },
    nodeStates: Object.fromEntries(graph.nodes.map(node => [node.id, { status: 'pending', attempts: [], artifacts: [] }])) };
  const plan = { id: 'plan', version: '1', outcome: 'MODERNIZE', headSha: head, baseBranch: 'main',
    baseSha: head, mergeBaseSha: head, intent: 'Preserve callers', rationale: 'Change remains applicable',
    evidenceRefs: ['git-history'], riskProbe: { applicable: false, reason: 'No affected callers' } };
  function save(node, kind, payload) {
    const role = graph.nodes.find(item => item.id === node).role;
    const state = submitted('adlcProductMethods', kind, payload);
    if (['principal-engineer', 'security-engineer'].includes(role)) {
      state.attempts[0].actor = { ...actor, id: role, roles: [role], executionId: role + '-session' };
      state.attempts[0].evidence = guardrails(payload, role);
    }
    run.nodeStates[node] = state;
  }
  if (version === '0.1.11') save('modernize', 'modernize_report', plan);
  const api = createAdlcHostApi({ engine: { getRun: async () => run, submitNode: args => args, recordSelfReview: args => args },
    resolveActor: ({ claimedActor }) => claimedActor, runValidationDigest: () => 'snapshot' });
  const manifest = { id: 'qa-report', version: '1', checkoutSha: head, ...scope,
    results: [{ scenarioId: 'BDD-1', dimensions: {}, result: 'pass', evidenceRefs: ['receipt'], environment: 'CI' }] };
  const recover = (decisions = []) => api.validateRun({ run, decisions });
  const submit = payload => api.submitNode({ runId: run.id, nodeId: qaNode, actor,
    artifacts: [envelope(qaKind, payload)], payloads: { [qaKind]: payload } });
  const revise = payload => api.recordSelfReview({ runId: run.id, nodeId: qaNode, actor, artifactVersion: payload.version,
    revisedArtifact: envelope(qaKind, payload), revisedPayload: payload });
  return { run, save, recover, submit, revise, manifest, plan };
}

for (const version of ['0.1.10', '0.1.11']) {
  test('verification@' + version + ' validates Security and PE evidence against the same head during recovery', async () => {
    const { save, recover } = fixture(version);
    const kind = 'head_security_review', peKind = 'pr_reviews';
    const review = { status: 'not-run', findings: [] };
    const security = { id: 'security', version: '1', headSha: head, review };
    const axis = { conclusion: 'Reviewed', evidenceRefs: ['review'] };
    const report = { id: 'pe', version: '1', headSha: head,
      reviews: Object.fromEntries(['security-review', 'deep-review', 'edge-cases', 'interrogate', 'council'].map(key => [key, review])),
      assessments: { standards: axis, spec: axis } };
    save('security-review', kind, security);
    save('review-head', peKind, report);
    assert.deepEqual((await recover()).issues, []);
    save('security-review', kind, { ...security, headSha: 'b'.repeat(40) });
    assert.deepEqual((await recover()).validatedSubjectRefs.filter(item => [kind, peKind].includes(item.kind)), []);
    save('security-review', kind, security);
    save('review-head', peKind, { ...report, reviews: { ...report.reviews, 'security-review': { ...review, note: 'PE edit' } } });
    assert.match((await recover()).issues[0].message, /independent security review/);
    save('review-head', peKind, { ...report, assessments: {} });
    assert.equal((await recover()).valid, version === '0.1.10');
  });
}

test('verification@0.1.11 rejects a QA compatibility receipt bound to an earlier plan on all three paths', async () => {
  const { save, recover, submit, revise, manifest, plan } = fixture('0.1.11');
  const probe = { applicable: true, assumption: 'Old caller still works', caller: 'v1', expected: 'success', checkName: 'compat' };
  const proof = { planRef: { id: plan.id, version: '1' }, headSha: head, result: 'pass', callerVersion: 'v1',
    procedure: 'Run v1 caller', observed: 'success', environment: 'CI', receiptRef: 'receipt', checkName: probe.checkName };
  const report = { ...manifest, regressionCheck: 'regression', compatibilityProof: proof };
  save('modernize', 'modernize_report', { ...plan, riskProbe: probe });
  await submit(report);
  save(qaNode, qaKind, report);
  assert.deepEqual((await recover()).issues, []);
  save('modernize', 'modernize_report', { ...plan, version: '2', riskProbe: probe });
  assert.match((await recover()).issues[0].message, /current plan/);
  await assert.rejects(submit(report), /current plan/);
  await assert.rejects(revise({ ...report, version: '2' }), /current plan/);
});

test('a QA revision needs fresh acceptance and G5 evidence, while older decisions remain in the audit', async () => {
  const { run, recover, save, manifest } = fixture('0.1.10');
  save(qaNode, qaKind, { ...manifest, regressionCheck: 'regression', version: '2' });
  const decisions = [];
  for (const [nodeId, kind] of [['acceptance-gate', qaKind], ['g5', 'merge_evidence']]) {
    const old = { id: nodeId + '-old', runId: run.id, nodeId, outcome: 'accept', status: 'decided',
      actor: { kind: 'human', id: 'owner', roles: ['human-owner'] }, evidence: [{ kind,
      subjectRefs: [{ artifactId: manifest.id, version: '1' }, { artifactId: 'pr:example/repo#2', version: head }] }] };
    const state = run.nodeStates[nodeId];
    Object.assign(state, { status: 'completed', outcome: old.outcome, attempts: [{ decisionId: old.id }] });
    decisions.push(old);
    assert.equal((await recover(decisions)).valid, false);
    const fresh = structuredClone(old);
    fresh.id = nodeId + '-new';
    fresh.evidence[0].subjectRefs[0].version = '2';
    state.attempts.push({ decisionId: fresh.id });
    decisions.push(fresh);
    assert.deepEqual((await recover(decisions)).issues, []);
  }
});

for (const version of ['0.1.10', '0.1.11']) {
  test('verification@' + version + ' applies the same QA evidence contract on submit, revision and recovery', async () => {
    const { run, recover, submit, revise, manifest } = fixture(version);
    assert.deepEqual((await recover()).issues, []);
    await assert.rejects(submit(manifest), /Full regression check required/);
    const valid = { ...manifest, regressionCheck: 'regression' };
    await submit(valid);
    run.nodeStates[qaNode] = submitted('adlcProductMethods', qaKind, manifest, 'awaiting_self_review');
    await assert.rejects(revise({ ...manifest, version: '2' }), /Full regression check required/);
    const invalid = await recover();
    assert.equal(invalid.valid, false);
    assert.equal(invalid.validatedSubjectRefs.some(ref => ref.id === manifest.id), false);
    const issue = invalid.issues.find(item => item.path.includes(qaNode));
    assert.match(issue.message, /qa-report@1/);
    assert.match(issue.message, /regressionCheck/);
    const repaired = { ...valid, version: '2' };
    await revise(repaired);
    run.nodeStates[qaNode] = submitted('adlcProductMethods', qaKind, repaired);
    const recovered = await recover();
    assert.deepEqual(recovered.issues, []);
    assert.deepEqual(recovered.validatedSubjectRefs.filter(ref => ref.kind === qaKind), [envelope(qaKind, repaired)]);
    for (const change of [
      { checkoutSha: 'b'.repeat(40) }, { expectedScenarios: ['BDD-1', 'BDD-2'] },
      { dimensions: [{ name: 'engine', values: ['A'] }], results: repaired.results.map(row => ({ ...row, dimensions: { engine: 'A' } })) },
    ]) {
      const wrong = { ...repaired, ...change, version: '3' };
      await assert.rejects(submit(wrong), /exact head and approved scope/);
      await assert.rejects(revise(wrong), /exact head and approved scope/);
      run.nodeStates[qaNode] = submitted('adlcProductMethods', qaKind, wrong);
      assert.match((await recover()).issues[0].message, /exact head and approved scope/);
      run.nodeStates[qaNode] = submitted('adlcProductMethods', qaKind, repaired);
    }
  });
}

test('verification@0.1.9 can recover evidence submitted before regressionCheck was required', async () => {
  const { run, recover, submit, manifest } = fixture('0.1.9');
  await submit(manifest);
  run.nodeStates[qaNode] = submitted('adlcProductMethods', qaKind, manifest);
  assert.deepEqual((await recover()).issues, []);
});

for (const version of ['0.1.8', '0.1.9', '0.1.10', '0.1.11']) {
  test('verification@' + version + ' rejects a failed acceptance even with the correct subject', async () => {
    const { run, save, recover, manifest } = fixture(version);
    const nodeId = 'acceptance-gate';
    const failed = { ...manifest, regressionCheck: 'regression', results: manifest.results.map(row => ({ ...row, result: 'fail' })) };
    save(qaNode, qaKind, failed);
    const decision = { id: 'acceptance', runId: run.id, nodeId, status: 'decided', outcome: 'accept',
      evidence: [{ kind: qaKind, subjectRefs: [{ artifactId: failed.id, version: failed.version }] }] };
    run.nodeStates[nodeId] = { status: 'completed', outcome: 'accept', attempts: [{ decisionId: decision.id }] };
    assert.ok((await recover([decision])).issues.some(issue => issue.code === 'decision-route-invalid'));
    save(qaNode, qaKind, { ...failed, checkoutSha: 'b'.repeat(40) });
    assert.equal((await recover([decision])).validatedSubjectRefs.some(ref => ref.kind === qaKind), false);
  });
}

test('assisted G5 requires each current reviewer to be independent of the PR author on approval and recovery', async () => {
  const { run, save, recover, manifest } = fixture('0.1.10');
  run.mode = 'assisted';
  run.input.projectId = 'project';
  run.input.contract_pins = ['product', 'technical'].map(section => ({ section, contractId: 'C1', commit: head }));
  const snapshot = { authorAgentId: 'author', headSha: head, upToDate: true, checksPassed: true,
    currentPins: run.input.contract_pins, prPins: run.input.contract_pins, changes: [{ path: 'src/app.mjs', status: 'modified' }], dependencyChanges: [] };
  const api = createAdlcHostApi({ engine: { getRun: async () => run, decideNode: args => args },
    services: { inspectImplementationPull: async () => snapshot, getProjectConfig: async () => ({ automationMode: 'assisted' }) },
    resolveActor: ({ claimedActor }) => claimedActor, runValidationDigest: () => 'snapshot' });
  const review = { status: 'completed', findings: [] };
  const reviews = Object.fromEntries(['security-review', 'deep-review', 'edge-cases', 'interrogate', 'council'].map(key => [key, review]));
  save('security-review', 'head_security_review', { id: 'security', version: '1', headSha: head, review });
  save('review-head', 'pr_reviews', { id: 'pe', version: '1', headSha: head, reviews });
  save(qaNode, qaKind, { ...manifest, regressionCheck: 'regression' });
  const risk = { riskLevel: 'low', neverAutoMerge: [], authorAgentId: snapshot.authorAgentId, evidenceComplete: true };
  save('prepare-g5', 'merge_context', { id: 'risk', version: '1', ...risk, risk, modelRisk: 'low' });
  const decision = { id: 'merge', nodeId: 'g5', runId: run.id, status: 'decided', outcome: 'accept',
    actor: { kind: 'agent', id: 'cto', roles: ['cto-caio'], executionId: 'cto-session' },
    evidence: [{ kind: 'merge_evidence', subjectRefs: [{ artifactId: manifest.id, version: manifest.version },
      { artifactId: 'pr:example/repo#2', version: head }] }] };
  run.nodeStates.g5 = { status: 'completed', outcome: 'accept', attempts: [{ decisionId: decision.id }] };
  await api.decideNode(decision);
  const routeIssues = async () => (await recover([decision])).issues.filter(issue => issue.path === 'decisions.merge.outcome');
  assert.deepEqual(await routeIssues(), []);
  for (const node of ['security-review', 'review-head', qaNode]) {
    const attempt = run.nodeStates[node].attempts.at(-1);
    const reviewer = attempt.actor;
    for (const patch of [{ id: snapshot.authorAgentId }, { kind: 'human' }, { executionId: '' }]) {
      attempt.actor = { ...reviewer, ...patch };
      await assert.rejects(api.decideNode(decision), /independent of the PR author/);
      assert.match((await routeIssues())[0]?.message, /independent of the PR author/);
    }
    attempt.actor = reviewer;
  }
  const approver = decision.actor;
  for (const patch of [{ id: snapshot.authorAgentId }, { roles: ['qa-engineer'] }]) {
    decision.actor = { ...approver, ...patch };
    await assert.rejects(api.decideNode(decision), /requires a human owner/);
    assert.match((await routeIssues())[0]?.message, /ineligible/);
  }
});
