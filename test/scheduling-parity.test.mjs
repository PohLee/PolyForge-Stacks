import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeForCompare } from '../shared/adlc/scheduling/canonical.mjs';

test('trace normalization aliases host identities without hiding outcomes', () => {
  const first = [{ entryId: 'one', state: 'running' }, { entryId: 'one', state: 'released' }];
  const second = [{ entryId: 'two', state: 'running' }, { entryId: 'two', state: 'released' }];
  assert.deepEqual(normalizeForCompare(first), normalizeForCompare(second));
  second[1].state = 'unknown';
  assert.notDeepEqual(normalizeForCompare(first), normalizeForCompare(second));
});

test('release records require exactly two passing, matching host traces per scenario', async () => {
  const { aggregateSchedulingRelease } = await import('../scripts/scheduling-release-record.mjs');
  const digest = 'sha256:' + 'a'.repeat(64);
  const records = Array.from({ length: 27 }, (_, i) => ['portable', 'graph'].map(host => ({
    scenario: `F${String(i + 1).padStart(2, '0')}`, host, stacksCommit: 'commit',
    definitionDigest: digest, hostBuild: 'build', capabilities: {}, observed: 'pass',
    rawEvidence: 'evidence', normalizedTraceDigest: digest,
  }))).flat();
  assert.equal(aggregateSchedulingRelease(records).status, 'blocked', 'plain JSON is not live-host proof');
  assert.equal(aggregateSchedulingRelease(records.slice(1)).status, 'blocked');
  assert.equal(aggregateSchedulingRelease([...records, records[0]]).status, 'blocked');
  const divergent = structuredClone(records);
  divergent[1].normalizedTraceDigest = 'sha256:' + 'b'.repeat(64);
  assert.ok(aggregateSchedulingRelease(divergent).mismatches.some(item => item.reason === 'host_mismatch'));
  const mixed = structuredClone(records);
  mixed[2].stacksCommit = mixed[3].stacksCommit = 'other-commit';
  assert.ok(aggregateSchedulingRelease(mixed).mismatches.some(item => item.reason === 'mixed_release'));
});
