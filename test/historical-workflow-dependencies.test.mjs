import test from 'node:test';
import assert from 'node:assert/strict';
import { packs } from '../index.mjs';
import { validate, hash, mapping } from '../scripts/contract.mjs';
import { historicalWorkflowDependencies } from '../shared/adlc/historical-workflow-dependencies.mjs';

const pin = historicalWorkflowDependencies[0];
const resign = pack => {
  const { release, ...body } = pack;
  pack.release = { ...release, digest: 'sha256:' + hash(body) };
};

test('the published dependency is pinned to its baseline release and graph bytes', () => {
  assert.deepEqual(pin, {
    parentPackId: 'adlc', parentGraphId: 'architecture-review-composed', parentGraphVersion: '1.0.13',
    parentGraphDigest: 'sha256:11a4afb51caed0f1e763994868055e7f97a04e4dd5403678205ae96ae67356bd',
    nodeId: 'architecture-review', packId: 'adlc', packVersion: '1.0.4',
    releaseDigest: 'sha256:ff551498e871552d6de90965514411f3ed6f073bfc12ca930c71a9f0caad75e1',
    adapterPackDigest: 'sha256:b40c161e354f7afa0ed14f3131b458f4ae642e41672c68b222b7af064c5383fc',
    graphId: 'system-architecture-workflow', graphVersion: '1.0.1',
    graphDigest: 'sha256:7b4f4d464b3a4d867f08e333f6a4921b621b411100ba65d7179596cfa4c60fd4'
  });
  const adlc = packs.find(p => p.id === 'adlc');
  const parent = adlc.graphs.find(g => g.id === pin.parentGraphId && g.version === pin.parentGraphVersion);
  assert.equal('sha256:' + hash(parent), pin.parentGraphDigest);
  assert.match(adlc.runtimeRequirements.historicalWorkflowDependency, new RegExp(pin.releaseDigest));
  assert.doesNotThrow(() => validate([adlc], { adlc: mapping.adlc }));
});

test('unrecognized historical children and altered published parent graphs are rejected', () => {
  for (const mutate of [
    n => { n.workflow.packVersion = '1.0.3'; },
    n => { n.workflow.packVersion = '1.1.0'; },
    n => { n.workflow.graphVersion = '1.0.2'; },
    n => { n.inputMapping.system_id.path = ['other']; }
  ]) {
    const changed = structuredClone(packs);
    const adlc = changed.find(p => p.id === 'adlc');
    const parent = adlc.graphs.find(g => g.id === pin.parentGraphId && g.version === pin.parentGraphVersion);
    mutate(parent.nodes.find(n => n.id === pin.nodeId));
    resign(adlc);
    assert.throws(() => validate([adlc], { adlc: mapping.adlc }), /Unresolved child adlc\/architecture-review-composed@1.0.13/);
  }
});
