import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, sign } from 'node:crypto';
import {
  decisionSigningMessage,
  start,
  status,
  submit,
  review,
  decide,
  freezeForHandoff,
  recover,
} from '../runtime/engine.mjs';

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
test('durable task, independent review, signed decision, and freeze', async () => {
  const f = fixture();
  try {
    start({ ...f.opts, stack: 'example', graphId: 'sample', mode: 'manual', inputs: {} });
    const task = {
      nodeId: 'work',
      actor: 'author',
      session: 'session-a',
      artifacts: { result: { version: 'v1', value: { ok: true } } },
    };
    submit(f.opts, task);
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
    const data = { nodeId: 'gate', actor: 'owner', outcome: 'accept', rationale: 'ok', evidence: ['result'] };
    assert.throws(() => decide(f.opts, data), /signature/);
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
    const parent = startChild(f.opts, 'child');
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
