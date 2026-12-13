import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { pack } from '../shared/adlc/index.mjs';
test('scheduled implementation adds an approval gate and continuation', () => {
  const graph = pack.graphs.find(g => g.id === 'implementation' && g.version === '0.2.0');
  const continuation = pack.graphs.find(g => g.id === 'implementation-continue' && g.version === '0.1.0');
  assert.equal(graph.compatibility.requiredCapabilities['delivery-scheduling'], '^1.0.0');
  assert.deepEqual(graph.nodes.find(n => n.id === 'schedule-gate').outcomes, ['approve', 'rework', 'infeasible']);
  assert.equal(continuation.start, 'resume-checkpoint');
  const baseline = pack.graphs.find(g => g.id === 'implementation' && g.version === '0.1.14');
  for (const id of ['assess-spike-readiness', 'receive-pe-return', 'receive-product-return', 'council-a', 'council-b', 'council-c', 'code-council-join', 'publish-code-council'])
    assert.deepEqual(graph.nodes.find(n => n.id === id), baseline.nodes.find(n => n.id === id), id);
  for (const id of ['council-a', 'council-b', 'council-c', 'code-council-join', 'publish-code-council'])
    assert.deepEqual(continuation.nodes.find(n => n.id === id), baseline.nodes.find(n => n.id === id), id);
  assert.ok(continuation.edges.some(e => e.from === 'publish-code-council' && e.to === 'implementation-gate'));
  assert.equal(pack.policies.deliveryScheduling.kernel, '1.1.0');
});
