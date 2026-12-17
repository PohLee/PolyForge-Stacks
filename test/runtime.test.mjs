import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  decisionSigningMessage,
  attestationSigningMessage,
  start,
  next,
  hook,
  status,
  submit,
  review,
  decide,
  freezeForHandoff,
  recover,
} from '../runtime/engine.mjs';
import { verifyFrozenRedTests } from '../runtime/frozen-red-tests.mjs';
import { selfReviewRounds, supervisorEvidence } from './review-evidence-fixture.mjs';

function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), 'polyforge-runtime-'));
  const release = path.join(dir, 'release'),
    project = path.join(dir, 'project');
  mkdirSync(path.join(release, 'dist', 'portable', 'example'), { recursive: true });
  mkdirSync(project, { recursive: true });
  const graph = {
    id: 'sample',
    version: '1',
    start: 'work',
    nodes: [
      { id: 'work', type: 'task', produces: ['result'], review: { maxSelfReviews: 2 } },
      {
        id: 'gate',
        type: 'decision',
        decisionType: 'approve',
        outcomes: ['accept', 'hold'],
        requiredInputs: ['result'],
      },
      { id: 'done', type: 'end', output: 'accepted' },
      { id: 'held', type: 'end', output: 'held' },
    ],
    edges: [
      { from: 'work', to: 'gate' },
      { from: 'gate', to: 'done', when: 'accept' },
      { from: 'gate', to: 'held', when: 'hold' },
    ],
  };
  const definition = {
    id: 'example',
    version: '1',
    graphs: [graph],
    decisionRules: [
      {
        type: 'approve',
        mode: 'manual',
        allowedKinds: ['human'],
        allowedRoles: ['human-owner'],
        requiresHuman: true,
        requiredEvidence: ['result'],
      },
    ],
  };
  writeFileSync(
    path.join(release, 'dist', 'portable', 'example', 'definition.json'),
    JSON.stringify(definition),
  );
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  mkdirSync(path.join(project, '.polyforge'), { recursive: true });
  process.env.POLYFORGE_AUTHORITY = path.join(dir, 'trust.json');
  writeFileSync(
    process.env.POLYFORGE_AUTHORITY,
    JSON.stringify({
      project,
      keys: [
        {
          id: 'owner',
          kind: 'human',
          roles: ['human-owner'],
          publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
        },
      ],
    }),
  );
  const opts = { project, releaseRoot: release, runId: 'run' };
  return { dir, release, project, graph, definition, privateKey, opts };
}

test('personal technical review and decision use the assigned roles and actual executions', (t) => {
  const previous = process.env.POLYFORGE_AUTHORITY;
  const previousThread = process.env.CODEX_THREAD_ID;
  const previousT3Thread = process.env.T3CODE_THREAD_ID;
  const f = fixture();
  delete process.env.POLYFORGE_AUTHORITY;
  process.env.CODEX_THREAD_ID = 'test-author-thread';
  process.env.T3CODE_THREAD_ID = 'test-author-t3-thread';
  t.after(() => {
    if (previous === undefined) delete process.env.POLYFORGE_AUTHORITY;
    else process.env.POLYFORGE_AUTHORITY = previous;
    if (previousThread === undefined) delete process.env.CODEX_THREAD_ID;
    else process.env.CODEX_THREAD_ID = previousThread;
    if (previousT3Thread === undefined) delete process.env.T3CODE_THREAD_ID;
    else process.env.T3CODE_THREAD_ID = previousT3Thread;
    rmSync(f.dir, { recursive: true, force: true });
  });
  f.graph.nodes[0].review = { decisionType: 'independent-review', supervisorRole: 'principal-engineer', maxSelfReviews: 2 };
  f.graph.nodes[1].role = 'product-owner';
  f.definition.decisionRules = [
    { type: 'independent-review', mode: 'manual', allowedKinds: ['agent'], allowedRoles: ['principal-engineer'], requiredEvidence: ['review-report'] },
    { type: 'approve', mode: 'manual', allowedKinds: ['agent'], allowedRoles: ['principal-engineer', 'product-owner'], requiredEvidence: ['result'] },
  ];
  writeFileSync(path.join(f.release, 'dist/portable/example/definition.json'), JSON.stringify(f.definition));
  start({ ...f.opts, stack: 'example', graphId: 'sample', mode: 'manual' });
  assert.equal(next(f.opts).instructions[0].harnessAgentRole, undefined);
  const artifacts = { result: { version: '1', value: { ok: true } } };
  submit(f.opts, { nodeId: 'work', actor: 'author', session: 'a', artifacts, selfReviews: selfReviewRounds(f.opts, 'work', artifacts) });
  assert.deepEqual(hook(f.opts).routes, [{ nodeId: 'work', action: 'review', role: 'principal-engineer' }]);
  const proposal = { nodeId: 'work', actor: 'reviewer', session: 'b', isolationEvidence: 'separate execution',
    rationale: 'Checked the result', outcome: 'approve', evidence: supervisorEvidence(f.opts, 'work') };
  assert.throws(() => review(f.opts, { ...proposal, actor: 'author' }), /distinct actor/);
  assert.throws(() => review(f.opts, { ...proposal, session: 'a' }), /distinct actor/);
  assert.throws(() => review(f.opts, proposal), /different harness execution/);
  delete process.env.CODEX_THREAD_ID;
  assert.throws(() => review(f.opts, proposal), /different harness execution/);
  process.env.T3CODE_THREAD_ID = 'test-reviewer-t3-thread';
  process.env.CODEX_THREAD_ID = 'test-reviewer-thread';
  assert.throws(() => review(f.opts, { ...proposal, evidence: [] }), /review-report/);
  review(f.opts, proposal);
  assert.deepEqual(hook(f.opts).routes, [{ nodeId: 'gate', action: 'decide', role: 'product-owner' }]);
  const decision = { nodeId: 'gate', actor: 'operator-agent', session: 'c', outcome: 'accept', rationale: 'Ready', evidence: ['result'] };
  assert.throws(() => decide(f.opts, { ...decision, actor: 'local-owner' }), /actual agent/);
  assert.throws(() => decide(f.opts, { ...decision, session: '' }), /session/);
  assert.throws(() => decide(f.opts, { ...decision, role: 'principal-engineer' }), /assigns the product-owner/);
  const done = decide(f.opts, decision);
  assert.equal(done.ends[0].output, 'accepted');
  const recovered = recover(f.opts);
  for (const [record, actor, session, role] of [[recovered.reviews[0], 'reviewer', 'b', 'principal-engineer'],
    [recovered.decisions[0], 'operator-agent', 'c', 'product-owner']]) {
    assert.equal(record.actor, actor);
    assert.equal(record.session, session);
    assert.equal(record.kind, 'agent');
    assert.deepEqual(record.roles, [role]);
    assert.equal(record.authority.method, 'harness-agent');
  }
  const file = path.join(f.project, '.polyforge/local/runs/run.json');
  const { checksum, ...state } = JSON.parse(readFileSync(file, 'utf8'));
  state.reviews[0].roles = ['product-owner'];
  writeFileSync(file, JSON.stringify({ ...state, checksum: createHash('sha256').update(JSON.stringify(state)).digest('hex') }));
  assert.throws(() => recover(f.opts), /supervisor role no longer verifies/);
  state.reviews[0].roles = ['principal-engineer'];
  state.decisions[0].session = 'different-execution';
  writeFileSync(file, JSON.stringify({ ...state, checksum: createHash('sha256').update(JSON.stringify(state)).digest('hex') }));
  assert.throws(() => recover(f.opts), /no longer verifies/);
});

test('next reads current project memory for the run feature before dispatch', () => {
  const f = fixture();
  try {
    const writeNote = (relative, content) => {
      const file = path.join(f.project, relative);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, content);
    };
    const decision = 'knowledge/intents/orders/decision.md';
    const contract = 'knowledge/contracts/2026/11/26112607_feat-orders_PRC-687256771405/product/acceptance.feature';
    const legacyContract = 'knowledge/contract/2026/11/26112607_feat-orders_PRC-687256771405/product/acceptance.feature';
    const oldFolder = 'knowledge/contracts/2026/11/261126_orders_13/orders-service/spec.md';
    writeNote(decision, 'ORD-12 v2');
    writeNote(contract, 'Feature: Approved checkout behavior');
    writeNote(legacyContract, 'Feature: Existing checkout behavior');
    writeNote(oldFolder, 'Existing orders specification');
    writeNote('knowledge/contracts/2026/11/261126_orders_admin_14/epic.md', 'Separate orders admin contract');
    writeNote('knowledge/contract/2026/11/26112607_feat-billing_PRC-687256771405/product/acceptance.feature', 'Feature: Billing');
    writeNote('knowledge/intents/orders-admin/decision.md', 'Separate orders task');
    writeNote('knowledge/intents/billing/decision.md', 'Billing baseline');
    writeNote('knowledge/intents/README.md', 'Shared project guidance');
    const sibling = path.join(f.dir, 'sibling-project');
    mkdirSync(sibling);
    writeFileSync(path.join(sibling, 'other-project.md'), 'Other project baseline');
    symlinkSync(sibling, path.join(f.project, 'knowledge/intents/orders/linked-project'), 'junction');

    const run = { ...f.opts, stack: 'example', graphId: 'sample', mode: 'manual' };
    start({ ...run, inputs: { workflowInput: { feature: 'Orders' } } });
    assert.equal(status(f.opts).projectMemory, undefined);
    const checkpoint = status(f.opts);
    const memory = next(f.opts).projectMemory;
    assert.equal(memory.feature, 'Orders');
    assert.deepEqual(memory.sources.map((source) => source.path), [decision, legacyContract, oldFolder, contract, 'knowledge/intents/README.md']);
    assert.deepEqual(memory.sources[0], {
      path: decision,
      content: 'ORD-12 v2',
      digest: `sha256:${createHash('sha256').update('ORD-12 v2').digest('hex')}`,
      truncated: false,
    });
    assert.equal(memory.incomplete, false);

    writeNote(decision, 'ORD-12 v3');
    const updated = next(f.opts).projectMemory.sources[0];
    assert.equal(updated.content, 'ORD-12 v3');
    assert.notEqual(updated.digest, memory.sources[0].digest);
    assert.deepEqual(status(f.opts), checkpoint);

    const unscoped = { ...run, runId: 'unscoped' };
    start(unscoped);
    assert.deepEqual(next(unscoped).projectMemory.sources.map((source) => source.path), ['knowledge/intents/README.md']);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('next marks bounded memory excerpts without giving them a full-file digest', () => {
  const f = fixture();
  try {
    const dir = path.join(f.project, 'knowledge/contract');
    const character = '\u754c';
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 5; i++) writeFileSync(path.join(dir, `note-${i}.md`), character.repeat(2000));
    start({ ...f.opts, stack: 'example', graphId: 'sample', mode: 'manual' });
    const memory = next(f.opts).projectMemory;
    assert.equal(memory.incomplete, true);
    assert.equal(memory.sources.length, 4);
    assert(memory.sources.every((source) => source.truncated && source.digest === null && source.content === character.repeat(1365)));
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('durable task, independent review, signed decision, and freeze', async () => {
  const f = fixture();
  try {
    start({ ...f.opts, stack: 'example', graphId: 'sample', mode: 'manual', inputs: {} });
    assert.deepEqual(hook(f.opts).routes, [{ nodeId: 'work', action: 'dispatch' }]);
    const task = {
      nodeId: 'work',
      actor: 'author',
      session: 'session-a',
      artifacts: { result: { version: 'v1', value: { ok: true } } },
    };
    submit(f.opts, task);
    assert.deepEqual(hook(f.opts).routes, [{ nodeId: 'work', action: 'review' }]);
    assert.throws(() => submit(f.opts, task), /awaiting review/);
    assert.throws(
      () =>
        review(f.opts, {
          nodeId: 'work',
          actor: 'author',
          session: 'session-b',
          outcome: 'approve',
          rationale: 'ok',
          isolationEvidence: 'record',
        }),
      /distinct actor/,
    );
    review(f.opts, {
      nodeId: 'work',
      actor: 'reviewer',
      session: 'session-b',
      outcome: 'approve',
      rationale: 'ok',
      isolationEvidence: 'record',
    });
    assert.deepEqual(hook(f.opts).routes, [{ nodeId: 'gate', action: 'wait-human' }]);
    const data = { nodeId: 'gate', actor: 'owner', outcome: 'accept', rationale: 'ok', evidence: ['result'] };
    assert.throws(() => decide(f.opts, data), /signature/);
    const configuredAuthority = process.env.POLYFORGE_AUTHORITY;
    try {
      delete process.env.POLYFORGE_AUTHORITY;
      assert.throws(() => decide(f.opts, { ...data, actor: 'local-owner' }), /signature/);
    } finally {
      process.env.POLYFORGE_AUTHORITY = configuredAuthority;
    }
    const state = status(f.opts);
    const message = decisionSigningMessage(f.opts, data);
    data.authority = {
      keyId: 'owner',
      signature: sign(null, Buffer.from(message), f.privateKey).toString('base64'),
    };
    assert.throws(() => decide(f.opts, { ...data, artifacts: {} }), /cannot supply/);
    decide(f.opts, data);
    assert.equal(status(f.opts).ends[0].output, 'accepted');
    await freezeForHandoff({ ...f.opts, transferId: 'transfer' });
    await freezeForHandoff({ ...f.opts, transferId: 'transfer' });
    assert.throws(() => recover(f.opts), /frozen/);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});
test('changed release fails closed', () => {
  const f = fixture();
  try {
    start({ ...f.opts, stack: 'example', graphId: 'sample', mode: 'manual', inputs: {} });
    writeFileSync(
      path.join(f.release, 'dist', 'portable', 'example', 'definition.json'),
      JSON.stringify({ ...f.definition, version: '2' }),
    );
    assert.throws(() => status(f.opts), /changed/);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('conditional branch join waits for selected branches only', () => {
  const f = fixture();
  try {
    const graph = {
      id: 'branch',
      version: '1',
      start: 'fork',
      nodes: [
        { id: 'fork', type: 'task', produces: [] },
        { id: 'a', type: 'task', produces: [] },
        { id: 'b', type: 'task', produces: [] },
        { id: 'join', type: 'join', mode: 'all' },
        { id: 'end', type: 'end', output: 'done' },
      ],
      edges: [
        { from: 'fork', to: 'a' },
        { from: 'fork', to: 'b' },
        { from: 'a', to: 'join' },
        { from: 'b', to: 'join' },
        { from: 'join', to: 'end' },
      ],
    };
    f.definition.graphs.push(graph);
    writeFileSync(
      path.join(f.release, 'dist', 'portable', 'example', 'definition.json'),
      JSON.stringify(f.definition),
    );
    start({ ...f.opts, stack: 'example', graphId: 'branch', mode: 'manual', inputs: {} });
    const task = (id) => ({ nodeId: id, actor: 'agent', session: 's', artifacts: {} });
    submit(f.opts, task('fork'));
    submit(f.opts, task('a'));
    assert.deepEqual(status(f.opts).active.sort(), ['b', 'join']);
    submit(f.opts, task('b'));
    assert.equal(status(f.opts).ends[0].output, 'done');
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('child execution pins version, waits, then collects an approved terminal output', async () => {
  const f = fixture();
  try {
    const { startChild, collectChild } = await import('../runtime/engine.mjs');
    f.definition.graphs.push({
      id: 'parent',
      version: '1',
      start: 'child',
      nodes: [
        {
          id: 'child',
          type: 'workflow',
          workflow: {
            packId: 'example',
            packVersion: '1',
            graphId: 'system-architecture-workflow',
            graphVersion: '1.0.1',
          },
          inputMapping: { x: { source: 'input', path: ['x'] } },
        },
        { id: 'end', type: 'end', output: 'done' },
      ],
      edges: [{ from: 'child', to: 'end' }],
    });
    f.definition.graphs.push({
      id: 'system-architecture-workflow',
      version: '1.0.1',
      start: 'task',
      nodes: [
        { id: 'task', type: 'task', produces: ['out'] },
        { id: 'success', type: 'end', output: 'architecture_acceptance' },
      ],
      edges: [{ from: 'task', to: 'success' }],
    });
    writeFileSync(
      path.join(f.release, 'dist', 'portable', 'example', 'definition.json'),
      JSON.stringify(f.definition),
    );
    start({ ...f.opts, stack: 'example', graphId: 'parent', mode: 'manual', inputs: { x: 'v' } });
    assert.deepEqual(hook(f.opts).routes, [{ nodeId: 'child', action: 'child-start' }]);
    const parent = startChild(f.opts, 'child');
    assert.deepEqual(hook(f.opts).routes, [{ nodeId: 'child', action: 'inspect-child', childRunId: parent.children.child }]);
    assert.throws(() => collectChild(f.opts, 'child'), /terminal/);
    const child = { ...f.opts, runId: parent.children.child };
    submit(child, {
      nodeId: 'task',
      actor: 'a',
      session: 's',
      artifacts: { out: { version: '1', value: 'done' } },
    });
    const done = collectChild(f.opts, 'child');
    assert.equal(done.ends[0].output, 'done');
    assert.throws(() => recover(child), /frozen/);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('implicit rework is bounded across recovery and signatures cannot be replayed', (t) => {
  const f = fixture();
  t.after(() => rmSync(f.dir, { recursive: true, force: true }));
  const gate = f.graph.nodes[1];
  Object.assign(gate, { outcomes: ['accept', 'rework'], reworkTarget: 'work', maxReworks: 1 });
  f.graph.edges[1].when = ['accept', 'hold'];
  writeFileSync(
    path.join(f.release, 'dist', 'portable', 'example', 'definition.json'),
    JSON.stringify(f.definition),
  );
  start({ ...f.opts, stack: 'example', graphId: 'sample', mode: 'manual' });
  function work(version) {
    submit(f.opts, {
      nodeId: 'work',
      actor: 'a',
      session: 'a',
      artifacts: { result: { version, value: { version } } },
    });
    review(f.opts, {
      nodeId: 'work',
      actor: 'b',
      session: 'b',
      outcome: 'approve',
      rationale: 'read revision',
      isolationEvidence: 'log',
    });
  }
  function signGate(outcome) {
    const data = { nodeId: 'gate', actor: 'owner', outcome, rationale: 'reviewed', evidence: ['result'] };
    return {
      ...data,
      authority: {
        keyId: 'owner',
        signature: sign(null, Buffer.from(decisionSigningMessage(f.opts, data)), f.privateKey).toString(
          'base64',
        ),
      },
    };
  }
  work('1');
  const old = signGate('accept');
  decide(f.opts, signGate('rework'));
  assert.equal(status(f.opts).artifacts.result, undefined);
  assert.equal(status(f.opts).decisions.at(-1).subjects.result.version, '1');
  recover(f.opts);
  work('2');
  assert.throws(() => decide(f.opts, old), /signature/);
  assert.throws(() => decide(f.opts, signGate('rework')), /limit/);
  const done = decide(f.opts, signGate('accept'));
  assert.equal(done.ends[0].output, 'accepted');
  assert.equal(done.artifactHistory.length, 2);
});

test('hook waits for a human after a signed escalation in an agent-enabled mode', (t) => {
  const f = fixture();
  t.after(() => rmSync(f.dir, { recursive: true, force: true }));
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const trustPath = process.env.POLYFORGE_AUTHORITY;
  const trust = JSON.parse(readFileSync(trustPath, 'utf8'));
  trust.keys.push({ id: 'agent', kind: 'agent', roles: ['reviewer'],
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }) });
  writeFileSync(trustPath, JSON.stringify(trust));
  f.graph.nodes[1].outcomes.push('human');
  f.definition.decisionRules.push({ type: 'approve', mode: 'assisted',
    allowedKinds: ['agent', 'human'], allowedRoles: ['reviewer', 'human-owner'], requiredEvidence: ['result'] });
  writeFileSync(path.join(f.release, 'dist', 'portable', 'example', 'definition.json'), JSON.stringify(f.definition));
  start({ ...f.opts, stack: 'example', graphId: 'sample', mode: 'assisted' });
  submit(f.opts, { nodeId: 'work', actor: 'author', session: 'author-session',
    artifacts: { result: { version: '1', value: 'draft' } } });
  review(f.opts, { nodeId: 'work', actor: 'reviewer', session: 'review-session', outcome: 'approve',
    rationale: 'Reviewed the draft', isolationEvidence: 'separate session' });
  const signed = (actor, outcome, key) => {
    const choice = { nodeId: 'gate', actor, outcome, rationale: 'Reviewed evidence', evidence: ['result'] };
    return { ...choice, authority: { keyId: actor,
      signature: sign(null, Buffer.from(decisionSigningMessage(f.opts, choice)), key).toString('base64') } };
  };
  assert.deepEqual(hook(f.opts).routes, [{ nodeId: 'gate', action: 'decide' }]);
  decide(f.opts, signed('agent', 'human', privateKey));
  assert.deepEqual(hook(f.opts).routes, [{ nodeId: 'gate', action: 'wait-human' }]);
  assert.throws(() => decide(f.opts, signed('agent', 'accept', privateKey)), /requires a human/);
  assert.equal(decide(f.opts, signed('owner', 'accept', f.privateKey)).ends[0].output, 'accepted');
});

for (const rework of ['gate', 'legacy gate', 'supervisor']) {
  test(`${rework} rework retains submission attestations on their producing attempt`, (t) => {
    const f = fixture();
    t.after(() => rmSync(f.dir, { recursive: true, force: true }));
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const trustPath = process.env.POLYFORGE_AUTHORITY;
    const trust = JSON.parse(readFileSync(trustPath, 'utf8'));
    trust.keys.push({ id: 'observer', kind: 'attestor', roles: ['evidence-attestor'],
      publicKey: publicKey.export({ type: 'spki', format: 'pem' }) });
    writeFileSync(trustPath, JSON.stringify(trust));
    Object.assign(f.graph.nodes[1], { outcomes: ['accept', 'rework'], reworkTarget: 'work', maxReworks: 1 });
    writeFileSync(path.join(f.release, 'dist', 'portable', 'example', 'definition.json'), JSON.stringify(f.definition));
    start({ ...f.opts, stack: 'example', graphId: 'sample', mode: 'manual' });
    const work = (attempt, outcome = 'approve') => {
      const data = { nodeId: 'work', actor: 'author', session: 'author-session',
        artifacts: { result: { version: String(attempt), value: { version: String(attempt), note: 'Reviewed content' } } },
        attestation: { keyId: 'observer', claims: { observed: attempt } },
      };
      const signedMessage = attestationSigningMessage(f.opts, data);
      data.attestation.signature = sign(null, Buffer.from(signedMessage), privateKey).toString('base64');
      submit(f.opts, data);
      review(f.opts, { nodeId: 'work', actor: 'reviewer', session: 'review-session',
        outcome, rationale: 'Reviewed version', isolationEvidence: 'separate session' });
      return { nodeId: 'work', attempt, attestation: data.attestation, signedMessage };
    };
    const first = work(1, rework === 'supervisor' ? 'rework' : 'approve');
    assert.deepEqual(status(f.opts).submissionAttestations, [first]);
    if (rework === 'legacy gate') {
      const file = path.join(f.project, '.polyforge/local/runs', f.opts.runId + '.json');
      const { checksum, submissionAttestations, ...saved } = JSON.parse(readFileSync(file, 'utf8'));
      delete saved.assignments.work.attempt;
      writeFileSync(file, JSON.stringify({ ...saved, checksum: createHash('sha256').update(JSON.stringify(saved)).digest('hex') }));
      delete first.signedMessage;
    }
    if (rework !== 'supervisor') {
      const data = { nodeId: 'gate', actor: 'owner', outcome: 'rework', rationale: 'Revise the result', evidence: ['result'] };
      decide(f.opts, { ...data, authority: { keyId: 'owner',
        signature: sign(null, Buffer.from(decisionSigningMessage(f.opts, data)), f.privateKey).toString('base64') } });
      assert.equal(status(f.opts).assignments.work, undefined);
    }
    assert.deepEqual(status(f.opts).submissionAttestations, [first]);
    recover(f.opts);
    const second = work(2);
    const retained = status(f.opts).submissionAttestations;
    assert.deepEqual(retained, [first, second]);
    for (const record of retained.filter((entry) => entry.signedMessage)) {
      assert.ok(verify(null, Buffer.from(record.signedMessage), publicKey, Buffer.from(record.attestation.signature, 'base64')));
      const message = JSON.parse(record.signedMessage);
      assert.equal(message.attempt, record.attempt);
      assert.equal(message.submission.result.version, String(record.attempt));
    }
  });
}

for (const objectFormat of ['sha1', 'sha256']) test(`portable defect evidence binds the submitted PR in ${objectFormat} Git`, t => {
  const f = fixture();
  t.after(() => rmSync(f.dir, { recursive: true, force: true }));
  const trustPath = process.env.POLYFORGE_AUTHORITY;
  const trust = JSON.parse(readFileSync(trustPath));
  const observer = generateKeyPairSync('ed25519');
  trust.keys.push({ id: 'observer', kind: 'attestor', roles: ['evidence-attestor'],
    publicKey: observer.publicKey.export({ type: 'spki', format: 'pem' }) });
  writeFileSync(trustPath, JSON.stringify(trust));
  // Exercise the real submit / signing / status entry points using only the three evidence-producing tasks.
  const graph = { id: 'bug-fast-lane', version: '0.1.1', start: 'defect-red-check',
    nodes: [
      { id: 'defect-red-check', type: 'task', produces: ['red_test_commit'] },
      { id: 'fix-defect', type: 'task', produces: ['defect_fix_proof'] },
      { id: 'integrate-candidate', type: 'task', produces: ['implementation_pr'], review: { maxSelfReviews: 2 } },
      { id: 'end', type: 'end', output: 'complete' },
    ], edges: [
      { from: 'defect-red-check', to: 'fix-defect' }, { from: 'fix-defect', to: 'integrate-candidate' },
      { from: 'integrate-candidate', to: 'end' },
    ] };
  writeFileSync(path.join(f.release, 'dist', 'portable', 'example', 'definition.json'),
    JSON.stringify({ ...f.definition, id: 'adlc', graphs: [graph] }));
  const git = (...args) => execFileSync('git', args, { cwd: f.project, encoding: 'utf8' }).trim();
  git('init', '--quiet', `--object-format=${objectFormat}`);
  git('config', '--local', 'core.autocrlf', 'false');
  writeFileSync(path.join(f.project, 'export.test.js'), 'throw new Error("red");\n');
  git('add', '--', 'export.test.js');
  const commit = (message) => {
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  const redCommit = commit('Record red test');
  writeFileSync(path.join(f.project, 'export.test.js'), 'throw new Error("different test");\n');
  git('add', '--', 'export.test.js');
  const changedTestHead = commit('Change the test');
  git('restore', '--source', redCommit, '--', 'export.test.js');
  writeFileSync(path.join(f.project, 'export.js'), 'export const rows = [];\n');
  git('add', '--', 'export.test.js', 'export.js');
  const headSha = commit('Preserve the red test in the candidate');
  const checkName = 'defect', testPaths = ['export.test.js'], bddId = 'AC-26';
  const report = { acceptanceId: bddId, caseId: 'export.large', assertion: 'all rows exported', executed: true, checkName };
  const makeTask = (nodeId, kind, value) => ({ nodeId, actor: 'developer', session: nodeId,
    artifacts: { [kind]: { version: 'v1', value } } });
  for (const scenario of ['regular', 'signed', 'changed-test', 'edited-checkout', 'different-case', 'oversize-id', 'other-role']) {
    trust.keys.at(-1).roles = scenario === 'other-role' ? ['other'] : ['evidence-attestor'];
    writeFileSync(trustPath, JSON.stringify(trust));
    const opts = { ...f.opts, runId: scenario };
    start({ ...opts, stack: 'example', graphId: graph.id, mode: 'manual' });
    submit(opts, makeTask('defect-red-check', 'red_test_commit', { redCommit, checkName, testPaths }));
    const paths = scenario === 'changed-test' ? { testPaths: ['other.js'], changedPaths: testPaths }
      : { testPaths, changedPaths: ['export.js'] };
    const ids = scenario === 'oversize-id' ? { bddId: 'a'.repeat(513), defectAcceptanceId: bddId } : { bddId };
    const fix = makeTask('fix-defect', 'defect_fix_proof', { redCommit, ...ids, ...paths });
    if (scenario === 'changed-test') {
      assert.throws(() => submit(opts, fix), /recorded red test/);
      continue;
    }
    if (scenario === 'edited-checkout') {
      writeFileSync(path.join(f.project, testPaths[0]), 'throw new Error("different red check");\n');
      assert.throws(() => submit(opts, fix), /frozen red test/);
      git('restore', '--', testPaths[0]);
      continue;
    }
    submit(opts, fix);
    const data = makeTask('integrate-candidate', 'implementation_pr', { repository: 'team/app', pullNumber: 2, headSha });
    if (scenario === 'regular') {
      for (const [candidate, expected] of [[changedTestHead, /PR head changed a frozen red test/],
        ['b'.repeat(headSha.length), /Cannot verify frozen red test files at the PR head/],
        [headSha.slice(0, -1), /exact PR head commit/],
        ...(objectFormat === 'sha256' ? [[headSha.slice(0, 40), /exact PR head commit/]] : [])]) {
        const submitted = makeTask(data.nodeId, 'implementation_pr', { ...data.artifacts.implementation_pr.value, headSha: candidate });
        assert.throws(() => submit(opts, submitted), expected);
        assert.equal(status(opts).artifacts.implementation_pr, undefined);
      }
    }
    if (scenario !== 'regular') {
      data.attestation = { keyId: 'observer', claims: { defectCaseReports: {
        red: { ...report, headSha: redCommit, result: 'failed' }, green: { ...report, headSha, result: 'passed' } } } };
      if (scenario === 'different-case') data.attestation.claims.defectCaseReports.green.caseId = 'other';
      data.attestation.signature = sign(null, Buffer.from(attestationSigningMessage(opts, data)), observer.privateKey).toString('base64');
      const tampered = structuredClone(data);
      tampered.attestation.claims.defectCaseReports.red.assertion = 'other';
      assert.throws(() => submit(opts, tampered), /Invalid submission attestation/);
    }
    submit(opts, data);
    const view = status(opts).defectCaseReview;
    if (['regular', 'other-role'].includes(scenario)) assert.equal(view, undefined);
    else {
      assert.equal(view.advisory, true);
      assert.equal(view.source, 'local-attestor');
      assert.equal(view.acceptanceId, scenario === 'oversize-id' ? undefined : bddId);
      assert.equal(view.status, scenario === 'signed' ? 'matched' : 'unverified');
      if (scenario === 'signed') {
        assert.equal(view.assertion, report.assertion);
        const [observation] = status(opts).submissionAttestations;
        assert.equal(observation.attempt, 1);
        review(opts, { nodeId: data.nodeId, actor: 'reviewer', session: 'other-session', outcome: 'rework',
          isolationEvidence: 'fresh review', rationale: 'Revise the candidate' });
        assert.equal(status(opts).defectCaseReview, undefined);
        const retry = makeTask(data.nodeId, 'implementation_pr', { repository: 'team/app', pullNumber: 2, headSha });
        retry.artifacts.implementation_pr.version = 'v2';
        submit(opts, retry);
        assert.equal(status(opts).defectCaseReview, undefined);
        assert.deepEqual(status(opts).submissionAttestations, [observation]);
      }
    }
  }
});

test('frozen red test paths require regular Git files', (t) => {
  const project = mkdtempSync(path.join(tmpdir(), 'polyforge-git-test-mode-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: project, encoding: 'utf8' }).trim();
  git('init', '--quiet');
  // An explicit index entry keeps the fixture independent of Windows symlink privileges.
  writeFileSync(path.join(project, 'link-target'), 'fixture.test.js');
  const target = git('hash-object', '-w', 'link-target');
  git('update-index', '--add', '--cacheinfo', `120000,${target},linked.test.js`);
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false',
    'commit', '-qm', 'Record fixture file modes');
  const proof = { redCommit: git('rev-parse', 'HEAD'), testPaths: ['linked.test.js'] };
  assert.throws(() => verifyFrozenRedTests(project, proof, proof), /tracked regular files/);
});

test('frozen runs expose no instructions to the local dispatcher', async (t) => {
  const f = fixture();
  t.after(() => rmSync(f.dir, { recursive: true, force: true }));
  start({ ...f.opts, stack: 'example', graphId: 'sample', mode: 'manual' });
  await freezeForHandoff({ ...f.opts, transferId: 'transfer' });
  assert.equal(hook(f.opts).action, 'frozen');
  assert.deepEqual(hook(f.opts).routes, []);
  assert.deepEqual(next(f.opts).instructions, []);
});

test('a Paperclip assignment cannot mutate an existing local run', (t) => {
  const f = fixture();
  t.after(() => rmSync(f.dir, { recursive: true, force: true }));
  start({ ...f.opts, stack: 'example', graphId: 'sample', mode: 'manual' });
  process.env.PAPERCLIP_RUN_ID = 'assigned';
  try {
    assert.throws(() => recover(f.opts), /Paperclip/);
  } finally {
    delete process.env.PAPERCLIP_RUN_ID;
  }
});

test('new harness risk gates require impact and bind it to the confirmation', t => {
  const prior = process.env.POLYFORGE_AUTHORITY;
  const f = fixture();
  delete process.env.POLYFORGE_AUTHORITY;
  t.after(() => {
    if (prior === undefined) delete process.env.POLYFORGE_AUTHORITY;
    else process.env.POLYFORGE_AUTHORITY = prior;
    rmSync(f.dir, { recursive: true, force: true });
  });
  f.graph.start = 'authorize-tech-debt';
  f.graph.nodes.shift();
  f.graph.nodes[0].id = 'authorize-tech-debt';
  f.graph.nodes[0].requiredInputs = [];
  f.graph.edges.shift();
  for (const edge of f.graph.edges) edge.from = 'authorize-tech-debt';
  f.definition.decisionRules[0].requiredEvidence = [];
  writeFileSync(path.join(f.release, 'dist/portable/example/definition.json'), JSON.stringify(f.definition));
  start({ ...f.opts, stack: 'example', graphId: 'sample', mode: 'manual' });
  const proposal = { nodeId: 'authorize-tech-debt', outcome: 'accept', rationale: 'Review merge risk', evidence: [] };
  assert.throws(() => decide(f.opts, proposal), /Risk brief/);
  const item = {
  id: 'T1', risk: 'Contact details may appear in events', impact: 'Unintended disclosure',
  affected: 'Customers whose contacts are edited', safeguards: 'Event field allowlist',
  evidence: 'Privacy test report #42', residualRisk: 'Historical events were not checked',
  approveEffect: 'Omit the separate regression check', declineEffect: 'Revise the test plan',
  recommendation: 'Keep the check', rationale: 'Historical coverage is missing',
  approver: 'Lead engineer', whyAsked: 'The plan assigns this review to you', started: false,
};
  const offer = risk_brief => decide(f.opts, { ...proposal, supportingEvidence: { risk_brief } });
  const first = offer(item);
  assert.match(first.riskSummary, /Unintended disclosure/);
  assert.notEqual(first.confirm, offer({ ...item, impact: 'Incorrect access' }).confirm);
  assert.deepEqual(status(f.opts).active, ['authorize-tech-debt']);
});
