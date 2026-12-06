import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateWorkflowInput, mappedOutputs, childInputs } from '../runtime/composition.mjs';
import { selfReviewRounds, supervisorEvidence } from './review-evidence-fixture.mjs';

const definition = JSON.parse(
  readFileSync(new URL('../dist/portable/adlc/definition.json', import.meta.url)),
);
const graph = (id, version) => definition.graphs.find((item) => item.id === id && item.version === version);
const parent = graph('architecture-review-composed', '1.0.13');
const child = graph('system-architecture-workflow', '1.0.1');
const input = { system_id: 'orders', architecture_brief: 'Define bounded write access.' };
const baseline = {
  systemId: 'orders',
  summary: 'Ownership',
  diagram: 'client -> service',
  implementationStatus: 'proposed',
  invariants: [
    {
      id: 'INV-1',
      rule: 'Service owns writes',
      enforcement: 'Access control',
      proof: 'Integration test',
      status: 'active',
    },
  ],
};

test('contracted architecture validates business input and wraps mapped child inputs', () => {
  assert.doesNotThrow(() => validateWorkflowInput(parent, { workflowInput: input }));
  assert.throws(() => validateWorkflowInput(parent, input), /workflowInput/);
  assert.throws(() => childInputs(child, { ...input, owner: 'forged' }), /not allowed/);
  assert.throws(() => childInputs(child, { system_id: 'orders' }), /architecture_brief/);
  assert.deepEqual(childInputs(child, input), { workflowInput: input });
  assert.equal(mappedOutputs({}, {}), null);
});

test('real architecture workflow projects only a completed selected node', () => {
  const state = {
    inputs: { workflowInput: input },
    completed: { 'architecture-baseline': { outcome: null }, 'architecture-gate': { outcome: 'accept' } },
    artifacts: { architecture_baseline: { nodeId: 'architecture-baseline', version: '1', value: baseline } },
  };
  assert.deepEqual(mappedOutputs(child, state), { architectureBaseline: baseline });
  const parentState = {
    inputs: { workflowInput: input },
    completed: { 'architecture-review': { outcome: null, output: mappedOutputs(child, state) } },
    artifacts: {},
  };
  assert.deepEqual(mappedOutputs(parent, parentState), { architectureBaseline: baseline });
  delete state.completed['architecture-baseline'];
  assert.throws(() => mappedOutputs(child, state), /not completed/);
  assert.throws(
    () =>
      mappedOutputs(parent, {
        ...parentState,
        completed: { 'architecture-review': { output: { wrong: true } } },
      }),
    /missing/,
  );
});

test('output mapping cannot use a node outside the selected branch', () => {
  const branched = {
    id: 'x',
    version: '1',
    start: 'gate',
    workflowContract: {
      version: 1,
      inputSchema: { type: 'object' },
      outputSchema: { type: 'object', properties: { x: { type: 'string' } }, required: ['x'] },
      outputMapping: { x: { source: 'node', nodeId: 'no', path: [] } },
    },
    nodes: [
      { id: 'gate', type: 'decision' },
      { id: 'yes', type: 'task' },
      { id: 'no', type: 'task' },
    ],
    edges: [
      { from: 'gate', to: 'yes', when: 'yes' },
      { from: 'gate', to: 'no', when: 'no' },
    ],
  };
  assert.throws(
    () =>
      mappedOutputs(branched, {
        inputs: { workflowInput: {} },
        completed: { gate: { outcome: 'yes' }, no: { output: 'stale' } },
        artifacts: {},
      }),
    /selected branch/,
  );
});

test('real architecture composition advances through signed supervisor and owner gates', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { createHash, generateKeyPairSync, sign } = await import('node:crypto');
  const engine = await import('../runtime/engine.mjs');
  const project = mkdtempSync(path.join(tmpdir(), 'polyforge-composed-'));
  const prior = process.env.POLYFORGE_AUTHORITY;
  try {
    const keys = generateKeyPairSync('ed25519');
    const trustFile = path.join(project, 'owner-trust.json');
    writeFileSync(
      trustFile,
      JSON.stringify({
        project,
        starter: { id: 'operator', roles: ['human-owner'], modes: ['manual'] },
        keys: [
          {
            id: 'owner',
            kind: 'human',
            roles: ['human-owner'],
            publicKey: keys.publicKey.export({ type: 'spki', format: 'pem' }),
          },
        ],
      }),
    );
    process.env.POLYFORGE_AUTHORITY = trustFile;
    const hash = (data) => createHash('sha256').update(data).digest('hex');
    const definitionFile = 'dist/portable/adlc/definition.json';
    const retainedDefinition = JSON.stringify(definition) + '\n';
    const manifest = JSON.stringify({ [definitionFile]: hash(retainedDefinition) }, null, 2) + '\n';
    const store = path.join(project, '.agents', 'polyforge');
    const releaseId = hash(manifest);
    const releaseRoot = path.join(store, 'releases', releaseId);
    mkdirSync(path.dirname(path.join(releaseRoot, definitionFile)), { recursive: true });
    mkdirSync(path.join(store, 'release-manifests'), { recursive: true });
    writeFileSync(path.join(releaseRoot, definitionFile), retainedDefinition);
    writeFileSync(path.join(store, 'release-manifests', releaseId + '.json'), manifest);
    const opts = { project, runId: 'parent', releaseRoot };
    engine.start({
      ...opts,
      stack: 'adlc',
      graphId: parent.id,
      graphVersion: parent.version,
      mode: 'manual',
      inputs: { workflowInput: input },
    });
    const parentState = engine.startChild(opts, 'architecture-review');
    const childOpts = { project, releaseRoot, runId: parentState.children['architecture-review'] };
    assert.throws(() => engine.collectChild(opts, 'architecture-review'), /terminal/);
    const artifacts = {
      architecture_baseline: { version: '1', ref: { id: 'baseline', version: '1' }, value: baseline },
    };
    engine.submit(childOpts, {
      nodeId: 'architecture-baseline',
      actor: 'architect',
      session: 'work',
      artifacts,
      selfReviews: selfReviewRounds(childOpts, 'architecture-baseline', artifacts),
    });
    const review = {
      nodeId: 'architecture-baseline',
      actor: 'owner',
      session: 'review',
      outcome: 'approve',
      rationale: 'Reviewed independently',
      isolationEvidence: 'session evidence',
      evidence: supervisorEvidence(childOpts, 'architecture-baseline'),
    };
    review.authority = {
      keyId: 'owner',
      signature: sign(
        null,
        Buffer.from(engine.decisionSigningMessage(childOpts, review)),
        keys.privateKey,
      ).toString('base64'),
    };
    engine.review(childOpts, review);
    const decision = {
      nodeId: 'architecture-gate',
      actor: 'owner',
      outcome: 'accept',
      rationale: 'Accepted baseline',
      evidence: ['architecture_baseline', 'architecture_review'],
      supportingEvidence: { architecture_review: { ref: 'review-record' } },
    };
    assert.throws(() => engine.decide(childOpts, decision), /signature/);
    decision.authority = {
      keyId: 'owner',
      signature: sign(
        null,
        Buffer.from(engine.decisionSigningMessage(childOpts, decision)),
        keys.privateKey,
      ).toString('base64'),
    };
    const accepted = engine.decide(childOpts, decision);
    assert.deepEqual(accepted.workflowOutput, { architectureBaseline: baseline });
    const previous = {
      runId: childOpts.runId, decisionId: accepted.decisions.at(-1).id, systemId: 'orders',
      baseline: { artifactId: 'baseline', version: '1' },
    };
    const revision = { project, runId: 'revision' };
    engine.start({
      ...revision, stack: 'adlc', graphId: 'system-architecture', mode: 'manual',
      inputs: { ...input, previous_architecture: previous },
    });
    const submitRevision = (invariants) => {
      const artifacts = { architecture_baseline: { version: '2', value: { ...baseline, id: 'baseline', invariants } } };
      return engine.submit(revision, {
        nodeId: 'architecture-baseline', actor: 'architect', session: 'new-work', artifacts,
        selfReviews: selfReviewRounds(revision, 'architecture-baseline', artifacts),
      });
    };
    assert.throws(() => submitRevision([{ ...baseline.invariants[0], id: 'INV-new' }]), /Preserve invariant/);
    assert.ok(submitRevision(baseline.invariants).pendingReview['architecture-baseline']);
    assert.throws(() => engine.start({
      ...revision, runId: 'wrong-approval', stack: 'adlc', graphId: 'system-architecture', mode: 'manual',
      inputs: { ...input, previous_architecture: { ...previous, baseline: { ...previous.baseline, version: '0' } } },
    }), /does not cover this baseline version/);
    const result = engine.collectChild(opts, 'architecture-review');
    assert.deepEqual(result.workflowOutput, { architectureBaseline: baseline });
  } finally {
    if (prior === undefined) delete process.env.POLYFORGE_AUTHORITY;
    else process.env.POLYFORGE_AUTHORITY = prior;
    rmSync(project, { recursive: true, force: true });
  }
});

test(
  'optional parity with the Core workflow contract module',
  { skip: !process.env.POLYFORGE_CORE_WORKFLOW_CONTRACTS },
  async () => {
    const { pathToFileURL } = await import('node:url');
    const core = await import(pathToFileURL(process.env.POLYFORGE_CORE_WORKFLOW_CONTRACTS).href);
    for (const candidate of [input, { ...input, unexpected: true }, { system_id: 'orders' }]) {
      let portable = true,
        upstream = true;
      try {
        validateWorkflowInput(child, { workflowInput: candidate });
      } catch {
        portable = false;
      }
      try {
        core.validateWorkflowInput(child, candidate);
      } catch {
        upstream = false;
      }
      assert.equal(portable, upstream);
    }
    const state = {
      inputs: { workflowInput: input },
      completed: { 'architecture-baseline': { outcome: null }, 'architecture-gate': { outcome: 'accept' } },
      artifacts: {
        architecture_baseline: { nodeId: 'architecture-baseline', version: '1', value: baseline },
      },
    };
    const nodeStates = {
      'architecture-baseline': { status: 'completed', output: baseline },
      'architecture-gate': { status: 'completed', outcome: 'accept' },
    };
    assert.deepEqual(
      mappedOutputs(child, state),
      core.projectWorkflowOutput({ graph: child, input: state.inputs, nodeStates }),
    );
  },
);
