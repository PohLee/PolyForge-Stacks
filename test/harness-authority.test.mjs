import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pack } from '../shared/adlc/index.mjs';
import { readPendingConfirmation, recordConfirmation } from '../install/harness-hook.mjs';
import { decide, hook, next, recover, review, reviewBrief, start, status, submit } from '../runtime/engine.mjs';
import { selfReviewRounds, supervisorEvidence } from './review-evidence-fixture.mjs';

// Personal harness runs have no operator trust file. Every authority they need comes
// from the local owner's chat confirmation or from the declared agent execution.
function personalRun(t, { id = 'example', graph, decisionRules = [] }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'polyforge-harness-'));
  const project = path.join(dir, 'project'), release = path.join(dir, 'release');
  mkdirSync(project, { recursive: true });
  mkdirSync(path.join(release, 'dist', 'portable', 'example'), { recursive: true });
  writeFileSync(path.join(release, 'dist', 'portable', 'example', 'definition.json'),
    JSON.stringify({ id, version: '1', graphs: [graph], decisionRules }));
  const previous = process.env.POLYFORGE_AUTHORITY;
  delete process.env.POLYFORGE_AUTHORITY;
  t.after(() => {
    if (previous === undefined) delete process.env.POLYFORGE_AUTHORITY;
    else process.env.POLYFORGE_AUTHORITY = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  const opts = { project, releaseRoot: release, runId: 'personal' };
  const begin = (extra = {}) => start({ ...opts, stack: 'example', graphId: graph.id, mode: 'manual', ...extra });
  return { dir, project, release, opts, begin };
}

function confirm(project, pending) {
  assert.equal(pending.status, 'awaiting-confirmation');
  const code = pending.confirm.split(' ').at(-1);
  recordConfirmation(readPendingConfirmation(project, code), 'confirm');
}

const gate = (extra = {}) => ({
  id: 'sample', version: '1', start: 'g4',
  nodes: [
    { id: 'g4', type: 'decision', decisionType: 'approve', outcomes: ['accept', 'hold'], ...extra },
    { id: 'done', type: 'end', output: 'accepted' }, { id: 'held', type: 'end', output: 'held' },
  ],
  edges: [{ from: 'g4', to: 'done', when: 'accept' }, { from: 'g4', to: 'held', when: 'hold' }],
});
const ownerRule = { type: 'approve', mode: 'manual', allowedKinds: ['human'], allowedRoles: ['human-owner'], requiresHuman: true };
const agentRule = { type: 'approve', mode: 'manual', allowedKinds: ['agent'], allowedRoles: ['cto-caio'], requiresHuman: false };
const g4Claims = { method: 'harness', claims: { currentContracts: true, reviewIndependence: true } };

for (const mode of ['assisted', 'autonomous']) {
  test(`${mode} harness decisions and owner confirmations survive recovery without a trust file`, t => {
    const graph = gate({ role: 'cto-caio' });
    graph.nodes.splice(1, 0, { id: 'acceptance', type: 'decision', decisionType: 'owner-acceptance', outcomes: ['accept'] });
    graph.edges[0].to = 'acceptance';
    graph.edges.push({ from: 'acceptance', to: 'done', when: 'accept' });
    const run = personalRun(t, { graph, decisionRules: [
      { ...agentRule, mode }, { ...ownerRule, type: 'owner-acceptance', mode },
    ] });
    run.begin({ mode });
    const proposal = { outcome: 'accept', rationale: 'Checked', evidence: [] };
    const technical = { ...proposal, nodeId: 'g4', actor: 'cto', session: 'cto-session', attestation: g4Claims };
    confirm(run.project, decide(run.opts, technical));
    assert.deepEqual(decide(run.opts, technical).active, ['acceptance']);
    const acceptance = { ...proposal, nodeId: 'acceptance' };
    confirm(run.project, decide(run.opts, acceptance));
    assert.deepEqual(decide(run.opts, acceptance).active, []);
    const recovered = recover(run.opts);
    assert.equal(recovered.mode, mode);
    assert.deepEqual(recovered.decisions.map(decision => decision.authority.method), ['harness-agent', 'harness']);
  });
}

test('owner confirmation recognizes a Windows junction for the same physical project', { skip: process.platform !== 'win32' }, t => {
  const run = personalRun(t, { graph: gate(), decisionRules: [ownerRule] });
  run.begin();
  const proposal = { nodeId: 'g4', actor: 'local-owner', session: 'owner-chat', outcome: 'accept', rationale: 'Owner accepts the exact candidate', evidence: [], attestation: g4Claims };
  const pending = decide(run.opts, proposal);
  assert.equal(pending.status, 'awaiting-confirmation');
  const alias = path.join(run.dir, 'alias');
  symlinkSync(run.project, alias, 'junction');
  const code = pending.confirm.split(' ').at(-1);
  assert.ok(readPendingConfirmation(alias, code));
});

test('the local owner reviews a CTO prioritization without a trust file', t => {
  const source = pack.graphs.find(g => g.id === 'architecture-improvement' && g.version === '0.1.0')
    .nodes.find(n => n.id === 'prioritize-tech-debt');
  const node = { ...source, produces: ['result'], requiredInputs: [], decisionTraceRequired: false };
  const graph = { id: 'architecture-improvement', version: '1', start: node.id,
    nodes: [node, { id: 'end', type: 'end', output: 'done' }], edges: [{ from: node.id, to: 'end' }] };
  const run = personalRun(t, { id: 'adlc', graph,
    decisionRules: pack.decisionRules.filter(r => r.type === 'review-disposition') });
  assert.equal(run.begin().approvalMode, 'harness');
  const artifacts = { result: { version: '1', value: { ok: true } } };
  submit(run.opts, { nodeId: node.id, actor: 'chief', session: 'chief-session', artifacts,
    selfReviews: selfReviewRounds(run.opts, node.id, artifacts) });
  const proposal = { nodeId: node.id, session: 'owner-chat', outcome: 'approve', rationale: 'Ranking reviewed',
    isolationEvidence: 'owner reviewed in chat', evidence: supervisorEvidence(run.opts, node.id) };
  confirm(run.project, review(run.opts, proposal));
  const state = review(run.opts, proposal);
  assert.ok(state.completed[node.id]);
  assert.equal(state.reviews.at(-1).authority.method, 'harness');
  assert.doesNotThrow(() => recover(run.opts));
});

test('a confirmed owner decision carries its observed claims', t => {
  const run = personalRun(t, { graph: gate(), decisionRules: [ownerRule] });
  run.begin();
  const base = { nodeId: 'g4', outcome: 'accept', rationale: 'Checked', evidence: [] };
  assert.throws(() => decide(run.opts, base), /locally attested current contracts/);
  const proposal = { ...base, attestation: g4Claims };
  const pending = decide(run.opts, proposal);
  assert.deepEqual(pending.proposal.attestation, g4Claims);
  confirm(run.project, pending);
  const state = decide(run.opts, proposal);
  assert.equal(state.completed.g4.outcome, 'accept');
  const [decision] = state.decisions;
  assert.equal(decision.attestationVerified, true);
  assert.deepEqual(decision.attestorRoles, ['evidence-attestor']);
  assert.doesNotThrow(() => recover(run.opts));
});

test('an agent decision asks the owner to confirm its claims separately', t => {
  const run = personalRun(t, { graph: gate({ role: 'cto-caio' }), decisionRules: [agentRule] });
  run.begin();
  const proposal = { nodeId: 'g4', actor: 'cto', session: 'cto-session', outcome: 'accept', rationale: 'Checked',
    evidence: [], attestation: g4Claims };
  const pending = decide(run.opts, proposal);
  assert.equal(pending.proposal.purpose, 'polyforge-harness-attestation-v1');
  assert.deepEqual(pending.proposal.claims, g4Claims.claims);
  assert.match(pending.confirm, /^polyforge confirm [0-9a-f]{20}$/);
  confirm(run.project, pending);
  const changed = decide(run.opts, { ...proposal, attestation: { ...g4Claims, claims: { ...g4Claims.claims, extra: 1 } } });
  assert.equal(changed.status, 'awaiting-confirmation', 'changed claims need a new confirmation');
  const state = decide(run.opts, proposal);
  assert.equal(state.completed.g4.outcome, 'accept');
  assert.match(state.decisions[0].attestationConfirmation, /^[0-9a-f]{64}$/);
});

test('a personal start confirms its claims before creating the run', t => {
  const run = personalRun(t, { graph: gate(), decisionRules: [ownerRule] });
  const attestation = { method: 'harness', claims: { currentContracts: true } };
  const pending = run.begin({ attestation });
  assert.equal(pending.proposal.purpose, 'polyforge-harness-attestation-v1');
  assert(!existsSync(path.join(run.project, '.polyforge', 'local', 'runs', 'personal.json')));
  confirm(run.project, pending);
  const state = run.begin({ attestation });
  assert.equal(state.startAttestation.method, 'harness');
  assert.match(state.startAttestation.confirmation, /^[0-9a-f]{64}$/);
  assert.throws(() => run.begin({ attestation: { method: 'harness', claims: {} } }), /non-empty claims/);
});

test('signed runs reject harness claims', t => {
  const run = personalRun(t, { graph: gate(), decisionRules: [{ ...ownerRule, mode: 'assisted' }] });
  process.env.POLYFORGE_AUTHORITY = path.join(run.dir, 'trust.json');
  writeFileSync(process.env.POLYFORGE_AUTHORITY, JSON.stringify({ project: run.project, keys: [],
    starter: { id: 'owner', roles: ['human-owner'], modes: ['assisted'] } }));
  assert.throws(() => run.begin({ mode: 'assisted', attestation: g4Claims }), /personal harness run/);
});

test('personal model seats record the declared execution and keep vendor diversity', t => {
  const graph = {
    id: 'seated', version: '1', start: 'draft',
    nodes: [
      { id: 'draft', type: 'task', produces: ['spec'], seat: { name: 'spec-author' } },
      { id: 'read', type: 'task', produces: ['reading'], requiredInputs: ['spec'],
        seat: { name: 'goldfish', judgeVendorNotIn: ['spec-author'] } },
      { id: 'end', type: 'end', output: 'done' },
    ],
    edges: [{ from: 'draft', to: 'read' }, { from: 'read', to: 'end' }],
  };
  const run = personalRun(t, { graph });
  run.begin();
  const draft = { nodeId: 'draft', actor: 'author', session: 'a', isolationEvidence: 'own session', artifacts: { spec: { version: '1', value: { ok: true } } } };
  assert.throws(() => submit(run.opts, draft), /model and vendor/);
  const state = submit(run.opts, { ...draft, model: 'model-a', vendor: 'Vendor A' });
  assert.equal(state.assignments.draft.seat.declared, true);
  assert.equal(state.assignments.draft.seat.vendor, 'Vendor A');
  const read = { nodeId: 'read', actor: 'reader', session: 'b', isolationEvidence: 'fresh session',
    artifacts: { reading: { version: '1', value: { ok: true } } }, model: 'model-b' };
  assert.throws(() => submit(run.opts, { ...read, vendor: 'vendor a' }), /No verified independent team/);
  assert.equal(submit(run.opts, { ...read, vendor: 'Vendor B' }).completed.read.outcome, null);
});

test('a personal arena blinds both judges, reverses order, and combines disagreement for the PM', t => {
  const source = pack.graphs.find(g => g.id === 'requirements-baseline' && g.version === '0.1.4');
  const seats = ['candidate-a', 'candidate-b', 'judge', 'judge-peer'];
  const nodes = source.nodes.filter(node => seats.includes(node.id));
  const graph = { id: 'arena', version: '1', start: 'scope', nodes: [
    { id: 'scope', type: 'task', produces: ['product_scope'] }, ...nodes,
    { id: 'draft-requirements', type: 'task', produces: ['spec'] },
  ], edges: [{ from: 'scope', to: 'candidate-a' }, ...source.edges.filter(e => seats.includes(e.from))] };
  const run = personalRun(t, { graph });
  const reviewModels = seats.map((name, i) => ({ agentId: 'private-' + i, vendor: 'vendor-' + i % 2,
    model: 'private-model-' + i, identity: { family: 'family-' + i }, seats: [i === 3 ? 'judge' : name] }));
  run.begin({ inputs: { reviewModels } });
  submit(run.opts, { nodeId: 'scope', actor: 'pm', session: 'pm-run',
    artifacts: { product_scope: { version: '1', value: { rubric: ['risk','fit','scope'] } } } });
  function work(i, value) {
    const model = reviewModels[i], node = nodes.find(n => n.id === seats[i]);
    return submit(run.opts, { nodeId: node.id, actor: model.agentId, session: 'secret-session-' + i,
      vendor: model.vendor, model: model.model, isolationEvidence: 'own context',
      artifacts: { [node.produces[0]]: { version: '1', value } } });
  }
  work(0, { text: 'First proposal', author: 'hidden' });
  assert.doesNotMatch(JSON.stringify(next(run.opts)), /First proposal/);
  work(1, { text: 'Other proposal' });
  const first = next(run.opts);
  assert.doesNotMatch(JSON.stringify(first), /private-|secret-|hidden|vendor-/);
  const ballot = { left: { scores: [8,9,8], feedback: 'Clear plan' }, right: { scores: [6,6,6], feedback: 'Check risks' } };
  assert.throws(() => work(2, { left: ballot.left }), /integer score/);
  assert.deepEqual(work(2, ballot).active, ['judge-peer']);
  const peer = reviewBrief(run.opts, 'judge-peer');
  assert.equal(first.packet.left, peer.packet.right);
  assert.equal(first.packet.right, peer.packet.left);
  assert.deepEqual(status(run.opts), peer);
  assert.doesNotMatch(JSON.stringify([peer, hook(run.opts)]), /private-[012]|secret-|hidden|vendor-|Clear plan|Check risks/);
  const result = work(3, ballot);
  assert.deepEqual(result.active, ['draft-requirements']);
  assert.equal(result.arenaFeedback.needsPmDecision, true);
  assert.equal(result.arenaFeedback.disagreement, true);
  assert.equal(result.arenaFeedback.drafts.draft_b.total, 43);
});

test('an owner-reviewed submission confirms its claims in the same review', t => {
  const graph = {
    id: 'publishing', version: '1', start: 'publish',
    nodes: [
      { id: 'publish', type: 'task', produces: ['request'],
        review: { decisionType: 'owner-review', supervisorRole: 'principal-engineer', maxSelfReviews: 2 } },
      { id: 'end', type: 'end', output: 'done' },
    ],
    edges: [{ from: 'publish', to: 'end' }],
  };
  const run = personalRun(t, { graph, decisionRules: [{ type: 'owner-review', mode: 'manual', allowedKinds: ['human'],
    allowedRoles: ['human-owner'], requiresHuman: true, requiredEvidence: ['artifact_version'] }] });
  run.begin();
  const claims = { currentContracts: true, publicationReady: true };
  const artifacts = { request: { version: '1', value: { ok: true } } };
  const submitted = submit(run.opts, { nodeId: 'publish', actor: 'author', session: 'a', artifacts,
    attestation: { method: 'harness', claims }, selfReviews: selfReviewRounds(run.opts, 'publish', artifacts) });
  assert.equal(submitted.status, undefined, 'the submission waits for the owner review, not a separate confirmation');
  assert.deepEqual(submitted.pendingReview.publish.harnessClaims, claims);
  const proposal = { nodeId: 'publish', session: 'owner-chat', outcome: 'approve', rationale: 'Checked',
    isolationEvidence: 'owner reviewed in chat', evidence: supervisorEvidence(run.opts, 'publish'),
    confirmsClaims: { forged: true } };
  const pending = review(run.opts, proposal);
  assert.deepEqual(pending.proposal.confirmsClaims, claims, 'the runtime shows the submitted claims, not the caller');
  confirm(run.project, pending);
  const state = review(run.opts, proposal);
  assert.ok(state.completed.publish);
  assert.equal(state.submissionAttestations.at(-1).confirmation, state.reviews.at(-1).authority.digest);
  assert.doesNotThrow(() => recover(run.opts));
});
