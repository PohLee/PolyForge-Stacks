import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { pack } from '../shared/adlc/index.mjs';
test('scheduled implementation adds an approval gate and continuation', () => {
  const graph = pack.graphs.find(g => g.id === 'implementation' && g.version === '0.2.0');
  const continuation = pack.graphs.find(g => g.id === 'implementation-continue' && g.version === '0.1.0');
  assert.equal(graph.compatibility.requiredCapabilities['delivery-scheduling'], '^1.0.0');
  assert.deepEqual(graph.nodes.find(n => n.id === 'schedule-gate').outcomes, ['approve', 'rework', 'infeasible']);
  assert.equal(continuation.start, 'resume-checkpoint');
});
