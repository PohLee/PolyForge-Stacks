import test from 'node:test';
import assert from 'node:assert/strict';
import { driverPolicy, driverEnabled, enabled } from '../runtime/delivery-policy.mjs';
import { coordinate, delivery, driveWorkflow } from '../runtime/delivery.mjs';

const sha = 'c'.repeat(40);
const pass = job => ({ id: job.id, status: 'done', headSha: job.headSha ?? sha });

test('driverPolicy covers all supported workflow versions and keeps enabled scoped to implementation', () => {
  const supported = [
    ['implementation', '0.1.16', true, true, true, 'implementation-gate'],
    ['implementation', '0.1.17', true, true, true, 'implementation-gate'],
    ['verification', '0.1.12', false, false, true, 'g5'],
    ['verification', '0.1.13', false, false, true, 'g5'],
    ['bug-fast-lane', '0.1.1', false, false, true, 'implementation-gate'],
    ['bug-fast-lane', '0.1.2', false, false, true, 'implementation-gate'],
    ['requirements-baseline', '0.1.4', false, false, false, 'requirements-gate'],
    ['requirements-baseline', '0.1.5', false, false, false, 'requirements-gate'],
    ['small-change', '0.2.1', false, false, false, 'pilot-acceptance'],
    ['small-change', '0.2.2', false, false, false, 'pilot-acceptance'],
  ];

  for (const [graphId, graphVersion, isImpl, ticketDag, ciProbe, acceptanceGate] of supported) {
    const state = { graphId, graphVersion };
    const policy = driverPolicy(state);
    assert.ok(policy, `expected policy for ${graphId}@${graphVersion}`);
    assert.equal(policy.kind, graphId);
    assert.equal(policy.ticketDag, ticketDag);
    assert.equal(policy.ciProbe, ciProbe);
    assert.equal(policy.acceptanceGate, acceptanceGate);
    assert.equal(policy.freshSessionPerNode, true);
    assert.equal(driverEnabled(state), true);
    assert.equal(enabled(state), isImpl, `enabled() mismatch for ${graphId}@${graphVersion}`);
  }

  for (const unsupported of [
    null,
    {},
    { graphId: 'implementation', graphVersion: '0.2.0' },
    { graphId: 'verification', graphVersion: '0.1.11' },
    { graphId: 'bug-fast-lane', graphVersion: '0.1.0' },
    { graphId: 'requirements-baseline', graphVersion: '0.1.3' },
    { graphId: 'small-change', graphVersion: '0.2.0' },
    { graphId: 'custom-flow', graphVersion: '1.0.0' },
  ]) {
    assert.equal(driverPolicy(unsupported), null);
    assert.equal(driverEnabled(unsupported), false);
    assert.equal(enabled(unsupported), false);
  }
});

test('coordinate handles non-implementation policies and generic mode', async () => {
  // verification@0.1.13 triggers CI probe from inputs.pr_head and freshSession dispatch.
  const verifyState = {
    runId: 'V1',
    revision: 1,
    project: '.',
    graphId: 'verification',
    graphVersion: '0.1.13',
    inputs: { pr_head: { headSha: sha } },
    events: [],
    completed: {},
    artifacts: {},
  };
  const verifyView = { action: 'inspect', revision: 1, routes: [{ action: 'dispatch', nodeId: 'review-head' }] };
  const sent = [];
  const verifyRes = await coordinate(verifyState, verifyView, job => { sent.push(job); return pass(job); });
  assert.deepEqual(verifyRes.jobs.map(j => j.phase), ['ci', 'dispatch']);
  assert.equal(sent.find(j => j.phase === 'dispatch').freshSession, true);

  // requirements-baseline@0.1.5 does not probe CI.
  const reqState = {
    runId: 'R1',
    revision: 1,
    project: '.',
    graphId: 'requirements-baseline',
    graphVersion: '0.1.5',
    events: [],
    completed: {},
    artifacts: {},
  };
  const reqView = { action: 'inspect', revision: 1, routes: [{ action: 'dispatch', nodeId: 'draft-requirements' }] };
  const reqRes = await coordinate(reqState, reqView);
  assert.deepEqual(reqRes.jobs.map(j => j.phase), ['dispatch']);

  // Unsupported graph rejects without generic option, succeeds with generic: true.
  const customState = { runId: 'C1', revision: 1, project: '.', graphId: 'custom', graphVersion: '1.0.0', completed: {}, artifacts: {} };
  const customView = { action: 'inspect', revision: 1, routes: [{ action: 'dispatch', nodeId: 'step-a' }] };
  await assert.rejects(coordinate(customState, customView), /portable/);
  const genericRes = await coordinate(customState, customView, null, { generic: true });
  assert.deepEqual(genericRes.jobs.map(j => j.nodeId), ['step-a']);
});

test('driveWorkflow steps through nodes with fresh sessions and stops at human gates', async () => {
  const initialState = { runId: 'DW1', graphId: 'verification', graphVersion: '0.1.13', revision: 1, active: ['step-1'], ends: [] };
  const views = [
    { action: 'inspect', revision: 1, routes: [{ action: 'dispatch', nodeId: 'step-1' }] },
    { action: 'inspect', revision: 2, routes: [{ action: 'review', nodeId: 'step-2' }] },
    { action: 'inspect', revision: 3, routes: [{ action: 'wait-human', nodeId: 'g5', owner: 'human-owner' }] },
  ];
  const seen = [];
  const result = await driveWorkflow(initialState, views[0], {
    runNode: async ({ step, state, freshSession }) => {
      seen.push({ nodeId: step.nodeId, action: step.action, freshSession, revision: state.revision });
      const idx = seen.length;
      return { state: { ...state, revision: idx + 1, active: views[idx].routes.map(r => r.nodeId) }, view: views[idx] };
    },
  });

  assert.equal(result.status, 'waiting_human');
  assert.equal(result.reason, 'wait-human');
  assert.equal(result.pendingHuman[0].nodeId, 'g5');
  assert.deepEqual(seen, [
    { nodeId: 'step-1', action: 'dispatch', freshSession: true, revision: 1 },
    { nodeId: 'step-2', action: 'review', freshSession: true, revision: 2 },
  ]);
});

test('driveWorkflow stops at terminal end state, pendingHuman flag, and maxSteps', async () => {
  // Terminal end state after one step.
  const endResult = await driveWorkflow(
    { runId: 'DW2', revision: 1, active: ['a'], ends: [] },
    { action: 'inspect', revision: 1, routes: [{ action: 'dispatch', nodeId: 'a' }] },
    {
      runNode: async ({ state, freshSession }) => {
        assert.equal(freshSession, true);
        return { state: { ...state, revision: 2, active: [], ends: [{ nodeId: 'done', output: 'ok' }] }, view: { action: 'ended', revision: 2, routes: [] } };
      },
    },
  );
  assert.equal(endResult.status, 'ended');
  assert.equal(endResult.steps.length, 1);

  // View pendingHuman flag stops immediately without invoking runNode.
  let called = false;
  const pendingResult = await driveWorkflow(
    { runId: 'DW3', revision: 1 },
    { action: 'inspect', pendingHuman: true, revision: 1, routes: [{ action: 'dispatch', nodeId: 'a' }] },
    { runNode: async () => { called = true; } },
  );
  assert.equal(pendingResult.status, 'waiting_human');
  assert.equal(called, false);

  // maxSteps safety bound prevents runaway loops.
  let count = 0;
  const capped = await driveWorkflow(
    { runId: 'DW4', revision: 1, active: ['loop'], ends: [] },
    { action: 'inspect', revision: 1, routes: [{ action: 'dispatch', nodeId: 'loop' }] },
    {
      maxSteps: 3,
      runNode: async ({ state }) => {
        count += 1;
        return { state: { ...state, revision: count + 1 }, view: { action: 'inspect', revision: count + 1, routes: [{ action: 'dispatch', nodeId: 'loop' }] } };
      },
    },
  );
  assert.equal(capped.status, 'max-steps');
  assert.equal(count, 3);

  // Preview mode without runNode returns ready + nextStep.
  const preview = await driveWorkflow(
    { runId: 'DW5', revision: 1, active: ['a'], ends: [] },
    { action: 'inspect', revision: 1, routes: [{ action: 'dispatch', nodeId: 'a' }] },
  );
  assert.equal(preview.status, 'ready');
  assert.equal(preview.nextStep.nodeId, 'a');
});

test('driveWorkflow uses options.inspect when runNode does not return a view', async () => {
  let stepCount = 0;
  const result = await driveWorkflow(
    { runId: 'DW6', revision: 1, active: ['a'], ends: [] },
    { action: 'inspect', revision: 1, routes: [{ action: 'dispatch', nodeId: 'a' }] },
    {
      runNode: async ({ freshSession }) => {
        assert.equal(freshSession, true);
        stepCount += 1;
        return { ok: true };
      },
      inspect: async (state) => ({
        state: { ...state, revision: 2, active: [], ends: [{ nodeId: 'end', output: 'ok' }] },
        view: { action: 'ended', revision: 2, routes: [] },
      }),
    },
  );
  assert.equal(result.status, 'ended');
  assert.equal(stepCount, 1);
});

test('delivery respects policy acceptance gates across workflows and supports generic mode', async () => {
  const runs = [{ runId: 'V1' }, { runId: 'B1', dependsOn: ['V1'] }];
  const read = ({ runId }) => {
    if (runId === 'V1') {
      return {
        state: {
          runId: 'V1', revision: 2, project: '.', graphId: 'verification', graphVersion: '0.1.13',
          completed: { g5: { outcome: 'accept' } }, events: [], artifacts: {},
        },
        view: { action: 'ended', revision: 2, routes: [] },
      };
    }
    return {
      state: {
        runId: 'B1', revision: 1, project: '.', graphId: 'bug-fast-lane', graphVersion: '0.1.2',
        completed: {}, events: [], artifacts: {},
      },
      view: { action: 'inspect', revision: 1, routes: [{ action: 'dispatch', nodeId: 'triage-bug' }] },
    };
  };
  const sent = [];
  const results = await delivery({ runs }, { apply: 'yes' }, read, job => { sent.push(job); return pass(job); });
  assert.equal(results[0].action, 'ended');
  assert.equal(results[1].action, 'inspect');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].nodeId, 'triage-bug');

  const genericResults = await delivery(
    { runs: [{ runId: 'G1' }] },
    { apply: 'yes', generic: true },
    () => ({
      state: { runId: 'G1', revision: 1, project: '.', graphId: 'custom', graphVersion: '1.0.0', completed: {}, artifacts: {} },
      view: { action: 'inspect', revision: 1, routes: [{ action: 'dispatch', nodeId: 'do-work' }] },
    }),
    job => pass(job),
  );
  assert.equal(genericResults[0].jobs[0].nodeId, 'do-work');
  assert.equal(genericResults[0].jobs[0].status, 'done');
});

test('a generic upstream releases its dependent only on a declared successful terminal', async () => {
  const upstream = output => ({ runId }) => runId === 'D1'
    ? { state: { runId, revision: 2, project: '.', graphId: 'product-discovery', graphVersion: '0.2.4',
          ends: [{ nodeId: 'end', output }], completed: {}, artifacts: {} }, view: { action: 'ended', revision: 2, routes: [] } }
    : { state: { runId, revision: 1, project: '.', graphId: 'custom', graphVersion: '1.0.0', completed: {}, artifacts: {} },
        view: { action: 'inspect', revision: 1, routes: [{ action: 'dispatch', nodeId: 'do-work' }] } };
  const next = async (output, successOutputs) => (await delivery(
    { runs: [{ runId: 'D1', successOutputs }, { runId: 'B1', dependsOn: ['D1'] }] },
    { generic: true }, upstream(output), pass))[1].action;
  assert.equal(await next('accepted_intent', ['accepted_intent']), 'inspect');
  assert.equal(await next('request_needs_info', ['accepted_intent']), 'wait-dependency');
  assert.equal(await next('accepted_intent', undefined), 'wait-dependency');
});

test('generic delivery keeps ticking while a worker is still running', async () => {
  let reads = 0;
  await delivery({ runs: [{ runId: 'G1' }] }, { apply: 'yes', generic: true, ticks: 2 }, () => {
    reads += 1;
    return { state: { runId: 'G1', revision: 1, project: '.', graphId: 'custom', graphVersion: '1.0.0', completed: {}, artifacts: {} },
      view: { action: 'inspect', revision: 1, routes: [{ action: 'dispatch', nodeId: 'do-work' }] } };
  }, job => ({ id: job.id, status: 'running' }));
  assert.equal(reads, 2);
});

test('generic delivery starts a dependent released during the same pass', async () => {
  let done = false;
  const sent = [];
  const read = ({ runId }) => runId === 'D1'
    ? { state: { runId, revision: done ? 2 : 1, project: '.', graphId: 'custom', graphVersion: '1.0.0', completed: {}, artifacts: {},
          ends: done ? [{ nodeId: 'end', output: 'ok' }] : [] },
        view: done ? { action: 'ended', revision: 2, routes: [] } : { action: 'inspect', revision: 1, routes: [{ action: 'dispatch', nodeId: 'first' }] } }
    : { state: { runId, revision: 1, project: '.', graphId: 'custom', graphVersion: '1.0.0', completed: {}, artifacts: {} },
        view: { action: 'inspect', revision: 1, routes: [{ action: 'dispatch', nodeId: 'second' }] } };
  await delivery({ runs: [{ runId: 'D1', successOutputs: ['ok'] }, { runId: 'B1', dependsOn: ['D1'] }] },
    { apply: 'yes', generic: true, ticks: 2 }, read, job => {
      sent.push(job.nodeId);
      if (job.runId === 'D1') done = true;
      return pass(job);
    });
  assert.deepEqual(sent, ['first', 'second']);
});
