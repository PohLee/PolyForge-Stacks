import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyStackSource } from '../index.mjs';
import { read } from '../scripts/contract.mjs';
import { checkSeat } from '../runtime/seats.mjs';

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
test('selected bundles cannot depend on local research or another portable catalog', () => {
  const { stacks } = JSON.parse(read('dist/portable/manifest.json'));
  for (const [id, stack] of Object.entries(stacks))
    for (const path of Object.keys(stack.files)) {
      assert(!path.startsWith('shared/adlc/docs/'));
      if (path.startsWith('dist/portable/')) assert(path.startsWith('dist/portable/' + id + '/'));
    }
});
