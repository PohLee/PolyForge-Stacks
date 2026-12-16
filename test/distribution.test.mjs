import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyStackSource } from '../index.mjs';
import { read } from '../scripts/contract.mjs';
import { checkSeat } from '../runtime/seats.mjs';
import { pack } from '../shared/adlc/index.mjs';

test('both standalone Core contracts reject unreviewed upstream changes', async () => {
  const coreEvidence = read('shared/adlc/evidence-contracts.mjs'),
    coreWorkflow = read('shared/workflow-contracts.mjs');
  await verifyStackSource({ coreEvidence, coreWorkflow });
  await assert.rejects(verifyStackSource({ coreEvidence: coreEvidence + 'x' }), /evidence contract drift/);
  await assert.rejects(verifyStackSource({ coreWorkflow: coreWorkflow + 'x' }), /workflow contract drift/);
});
test('the local seat planner prefers eligible distinct vendors, then verified family or version', () => {
  const nodes = ['a', 'b', 'c'].map((id) => ({ id, seat: { name: 'council-' + id, distinctVendor: true } }));
  const model = (agentId, vendor, family, version) => ({
    agentId,
    vendor,
    model: family + version,
    identity: { family, version },
    seats: nodes.map((n) => n.seat.name),
  });
  const models = [
    model('a', 'one', 'astra', '6.2'),
    model('b', 'one', 'astra', '6'),
    model('c', 'one', 'sol', '6.2'),
  ];
  const choose = (inventory, i) =>
    checkSeat(
      { graph: { nodes }, state: {} },
      nodes[i],
      { actor: models[i].agentId, model: models[i].model, session: 'separate', isolationEvidence: 'log' },
      { models: inventory },
    );
  assert.equal(choose(models, 1).diversity, 'family-or-version');
  assert.throws(
    () => choose([...models, model('d', 'two', 'x', '1'), model('e', 'three', 'y', '1')], 1),
    /separate execution/,
  );
  assert.throws(() => choose(models.slice(0, 2), 0), /No verified/);
});
test('the local arena keeps committed authors when a fourth independent seat disappears', () => {
  const graph = pack.graphs.find(g => g.id === 'requirements-baseline' && g.version === '0.1.4');
  const state = { assignments: {} };
  const models = ['one', 'two', 'one', 'two'].map((vendor, i) => ({
    agentId: 'agent-' + i, vendor, model: 'model-' + i, identity: { family: 'family-' + i },
    seats: ['candidate-a', 'candidate-b', 'judge'],
  }));
  const choose = name => checkSeat({ graph, state }, graph.nodes.find(n => n.id === name), null, { models });
  for (const id of ['candidate-a', 'candidate-b']) {
    const seat = choose(id);
    assert.equal(seat.reviewTier, 'dual');
    state.assignments[id] = { seat };
  }
  models.pop();
  assert.equal(choose('judge').reviewTier, 'P3');
  assert.throws(() => choose('judge-peer'), /No verified/);
  state.assignments = {};
  assert.equal(choose('judge').reviewTier, 'P2');
});

for (const name of ['goldfish', 'implementation-goldfish']) {
  test(name + ' prefers a separate vendor, with verified model fallback unless strict', () => {
    const graph = pack.graphs.find(g => g.nodes.some(n => n.seat?.name === name && n.seat.preferVendorOutside));
    const reviewer = graph.nodes.find(n => n.seat?.name === name);
    const [author] = reviewer.seat.preferVendorOutside;
    const models = [author, name].map((seat, i) => ({ agentId: seat, model: 'm' + i, vendor: 'one',
      identity: { family: 'model', version: String(i) }, seats: [seat] }));
    const choose = strictReviewVendors => checkSeat({ graph, state: {} }, reviewer, null, { models, strictReviewVendors });
    assert.equal(choose().diversity, 'family-or-version');
    assert.throws(() => choose(true), /No verified/);
    models[1].identity.version = '0';
    assert.throws(() => choose(), /No verified/);
    models.push({ ...models[1], vendor: 'two', agentId: 'outside' });
    assert.equal(choose().agentId, 'outside');
  });
}

test('selected bundles cannot depend on local research or another portable catalog', () => {
  const { stacks } = JSON.parse(read('dist/portable/manifest.json'));
  for (const [id, stack] of Object.entries(stacks))
    for (const path of Object.keys(stack.files)) {
      assert(!path.startsWith('shared/adlc/docs/'));
      if (path.startsWith('dist/portable/')) assert(path.startsWith('dist/portable/' + id + '/'));
    }
});
