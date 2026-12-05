import test from 'node:test';
import assert from 'node:assert/strict';
import { pack, createAdlcHostApi } from '../shared/adlc/index.mjs';
import { blocksAcceptance, checkAttemptGuardrails, checkGuardrails, cloudflareAuditRevision, principleIdsFrom } from '../shared/adlc/runtime/engineering-principles.mjs';
import { retrospectiveSources } from '../shared/adlc/target-technical-graphs.mjs';

const ids = principleIdsFrom(pack.skills['engineering-principles']);
const pe = { kind: 'agent', id: 'pe', roles: ['principal-engineer'], executionId: 'pe-run' };
const security = { kind: 'agent', id: 'security', roles: ['security-engineer'], executionId: 'sec-run' };
const head = 'b'.repeat(40);
const audit = { mode: 'reference', referenceRevision: cloudflareAuditRevision, evidenceRef: 'coverage@fixed-head' };
const ref = { id: 'report', version: '1', kind: 'head_security_review' };
function evidence(artifact = ref) {
  return { kind: 'engineering-guardrails', subjectRefs: [{ artifactId: artifact.id, version: artifact.version }],
    principles: [{ id: 'principle-boundary-discipline', decision: 'Translate identity claims at the adapter.', evidenceRef: 'auth-adapter:17' }],
    cleanArchitecture: { status: 'met', finding: 'The use case owns the identity port.', evidenceRef: 'policy:10' },
    ddd: { status: 'unaffected', finding: 'Ordering retains its existing cancellation policy.', evidenceRef: 'INV-ORD-8' } };
}

function harness(graphId, version, input) {
  const graph = pack.graphs.find(g => g.id === graphId && g.version === version);
  const run = { id: 'run', packId: 'adlc', packVersion: pack.version, graph, input,
    nodeStates: Object.fromEntries(graph.nodes.map(n => [n.id, { status: 'pending', artifacts: [], attempts: [] }])) };
  const engine = {
    getRun: async () => run,
    submitNode: async args => {
      const state = run.nodeStates[args.nodeId];
      Object.assign(state, { status: 'completed', output: args.output, artifacts: args.artifacts, attempts: [args] });
      return state;
    },
    decideNode: async args => args
  };
  return { run, api: createAdlcHostApi({ engine, resolveActor: ({ claimedActor }) => claimedActor, runValidationDigest: () => 'digest' }) };
}

test('all technical roles discover the principles; Security, PE and both CTO roles can use the pinned audit skill', () => {
  const expectedIds = 'attack-the-premise boundary-discipline build-the-lever encode-lessons-in-structure exhaust-the-design-space experience-first explain-the-number fix-root-causes foundational-thinking guard-the-context-window laziness-protocol make-operations-idempotent migrate-callers-then-delete-legacy-apis minimize-reader-load model-the-domain never-block-on-the-human outcome-oriented-execution prove-it-works redesign-from-first-principles separate-before-serializing-shared-state sequence-verifiable-units subtract-before-you-add test-behavior-not-implementation type-system-discipline'.split(' ').map(slug => 'principle-' + slug);
  assert.deepEqual([...ids].sort(), expectedIds);
  for (const role of ['cto', 'cto-caio', 'principal-engineer', 'lead-engineer', 'qa-engineer', 'security-engineer']) {
    assert.ok(pack.roles[role].skills.includes('engineering-principles'));
    assert.match(pack.roles[role].documents.instruction, /engineering-principles/);
  }
  for (const role of ['cto', 'cto-caio', 'principal-engineer', 'security-engineer']) {
    assert.ok(pack.roles[role].skills.includes('security-audit'));
    assert.ok(pack.roles[role].capabilityRequirements.includes('source-code-read'));
    assert.match(pack.roles[role].documents.instruction, /security-audit/);
  }
  assert.ok(pack.skills['security-audit'].content.includes(cloudflareAuditRevision));
});

test('guardrails bind decisions and architecture checks to the submitted revision', () => {
  const check = patch => checkGuardrails([{ ...evidence(), ...patch }], [ref], 'principal-engineer', ids);
  assert.throws(() => check({ principles: [{ id: 'principle-fiction' }] }), /principle IDs/);
  assert.throws(() => check({ principles: [] }), /noneReason/);
  check({ principles: [], noneReason: 'Archiving the existing receipt only.' });
  assert.throws(() => check({ subjectRefs: [{ artifactId: ref.id, version: '0' }] }), /exact submitted/);
  assert.throws(() => check({ ddd: {} }), /DDD/);
  const bad = { ...evidence(), ddd: { ...evidence().ddd, status: 'violation' } };
  assert.throws(() => checkGuardrails([bad], [{ ...ref, kind: 'technical_specs' }], 'principal-engineer', ids), /Rework/);
  const revised = { ...ref, version: '2' };
  const state = { artifacts: [revised], attempts: [{ artifacts: [ref, revised], evidence: [bad],
    selfReviews: [{ artifactVersion: '2', evidence: [evidence(revised)] }] }] };
  checkAttemptGuardrails(state, 'principal-engineer', ids);
  assert.equal(blocksAcceptance(state), false);
  state.attempts[0].selfReviews[0].evidence = [evidence(ref)];
  assert.throws(() => checkAttemptGuardrails(state, 'principal-engineer', ids), /exact submitted/);
});

test('independent security review requires the pinned audit; a recorded violation holds the fixed PR', async () => {
  const { run, api } = harness('verification', '0.1.10', { projectId: 'test', pr_head: { headSha: head } });
  const submit = guard => api.submitNode({ runId: run.id, nodeId: 'security-review', actor: security,
    artifacts: [ref], payloads: { head_security_review: { ...ref, headSha: head, review: { status: 'completed', findings: [] } } },
    evidence: [guard] });
  await assert.rejects(submit(evidence()), /Cloudflare/);
  await assert.rejects(submit({ ...evidence(), securityAudit: { ...audit, referenceRevision: 'other' } }), /Cloudflare/);
  await assert.rejects(submit({ ...evidence(), securityAudit: { ...audit, mode: 'host-assisted' } }), /execution reference/);
  const issue = { ...evidence(), cleanArchitecture: { status: 'violation', finding: 'The domain depends on the web session.', evidenceRef: 'ordering:27' }, securityAudit: audit };
  await submit(issue);
  for (const [nodeId, outcome] of [['review-route', 'pass'], ['g5', 'accept']]) {
    await assert.rejects(api.decideNode({ runId: run.id, nodeId, outcome, actor: nodeId === 'g5' ? { id: 'owner', kind: 'human', roles: ['human-owner'], executionId: null } : pe }), /guardrail violation/);
  }
  assert.deepEqual((await api.validateRun({ run, decisions: [] })).issues, []);
  run.nodeStates['security-review'].attempts[0].evidence = [];
  assert.ok((await api.validateRun({ run, decisions: [] })).issues.some(x => x.code === 'engineering-guardrails-invalid'));
});

test('retro accepts evidence-backed add, modify, narrow and remove proposals and routes them to the owner', async () => {
  const frozen = Object.fromEntries(retrospectiveSources.map(source => [source, []]));
  frozen.review_findings.push('Two reviews applied the rule to a pure copy change.');
  const { api, run } = harness('retro-correct', '0.1.1', { retro_evidence: frozen });
  const artifact = { id: 'retro', version: '1', kind: 'retro_report' };
  const base = { id: 'P1', scope: 'engineering-principle', principleId: 'principle-prove-it-works',
    trigger: 'User-visible behavior changes', proposal: 'Narrow the trigger to changed behavior.',
    expectedEffect: 'Avoid irrelevant review work.', evidenceRefs: [{ source: 'review_findings', index: 0 }] };
  const submit = (corrections) => api.submitNode({ runId: run.id, nodeId: 'write-retro-report', actor: pe,
    artifacts: [artifact], evidence: [evidence(artifact)], payloads: { retro_report: { ...artifact, summary: 'Reviewed the triggers.', corrections } } });
  const route = outcome => api.decideNode({ runId: run.id, nodeId: 'retro-route', outcome, actor: pe });
  for (const action of ['modify', 'narrow', 'remove', 'add']) {
    const principleId = action === 'add' ? 'principle-new-example' : base.principleId;
    await submit([{ ...base, principleId, action }]);
    await route('owner');
    await assert.rejects(route('correct'), /validated technical evidence/);
    await assert.rejects(route('close'), /validated technical evidence/);
  }
  await assert.rejects(submit([{ ...base, action: 'add' }]), /valid action/);
  await assert.rejects(submit([{ ...base, action: 'remove', principleId: 'principle-unknown' }]), /valid action/);
  await assert.rejects(submit([{ ...base, action: 'modify', evidenceRefs: [{ source: 'review_findings', index: 3 }] }]), /frozen retro evidence/);
  await assert.rejects(api.decideNode({ runId: run.id, nodeId: 'retro-governance', outcome: 'acknowledge', actor: pe }), /human owner/);
  await submit([]);
  await route('close');
});
