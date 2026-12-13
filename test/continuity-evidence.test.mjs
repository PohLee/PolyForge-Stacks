import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyArchive, archiveReceipt, mayCleanup, projectAllowlisted, isolateOpinion, requireExact, reuseAcrossSha, analyzeImpact, selectReviewMode, canPromoteReview, classifyAmendment, verifyGenerated, invalidate } from '../shared/adlc/continuity/evidence.mjs';
const s1 = { type: 'sha', ref: '1', version: '1', digest: '1' }, s2 = { ...s1, ref: '2', digest: '2' };
test('R04 archive requires verified bytes before cleanup', () => {
  const manifest = { archiveId: 'a', runRef: 'r', sha: 's', files: [{ path: 'f', size: 1, sha256: 'd' }] };
  const bad = verifyArchive(manifest, { runRef: 'r', sha: 's', f: { readable: true, size: 1, sha256: 'wrong' } });
  assert.equal(bad.ok, false); assert.throws(() => archiveReceipt(manifest, bad));
  const good = verifyArchive(manifest, { runRef: 'r', sha: 's', f: { readable: true, size: 1, sha256: 'd' } });
  const receipt = archiveReceipt(manifest, good).body;
  assert.equal(mayCleanup('f', 'd', receipt, { clean: true, untracked: false }), true);
  assert.equal(mayCleanup('f', 'd', receipt, { clean: true, untracked: true }), false);
});
test('R05 allowlist drops renamed nested fields and isolates leaked opinions', () => {
  const result = projectAllowlisted('candidate_output', { subject: s1, innocent: 'secret', artifacts: [{ ref: 'a', digest: 'd', nested: 'secret' }] }, 'blind');
  assert.equal(JSON.stringify(result.view).includes('secret'), false); assert.deepEqual(result.withheld, ['/innocent', '/artifacts/0/nested']);
  assert.equal(projectAllowlisted('finding', { seat: 'a', description: 'secret' }, 'differential', 'b').view, null);
  assert.equal(isolateOpinion({ opinionId: 'o', sessionId: 's', executionIdentity: 'i' }, 'leak', 'p', { sessionId: 's2', executionIdentity: 'i2', packetDigest: 'p2' }).length, 2);
});
test('R06 exact evidence, impact, invalidation and reuse fail closed', () => {
  const old = { evidenceId: 'e', kind: 'review', subject: s1, validity: 'valid' };
  assert.equal(requireExact({ kind: 'review', subject: s2, exactOnly: true }, [old]).ok, false);
  assert.equal(requireExact({ kind: 'review', subject: s1, exactOnly: true }, [{ ...old, reusedFromSha: 'x' }]).ok, false);
  assert.equal(reuseAcrossSha({}, old, {}, 0).reasonCode, 'reuse_disabled');
  const evidence = [old];
  assert.notDeepEqual(analyzeImpact({ change: { files: [{ path: 'x', blob: 'b' }], complete: true }, map: { x: 'local' }, evidence }), analyzeImpact({ change: { files: [{ path: 'x', blob: 'b' }], complete: true }, map: { x: 'public' }, evidence }));
  assert.equal(invalidate({ evidence: { e: old, child: { evidenceId: 'child', dependsOn: ['e'] } } }, { scope: ['e'], reasonCode: 'change', byEventId: 'x' }).length, 2);
});
test('R07 missing generated consumer and unrelated drift block', () => {
  const state = { entries: [{ source: 'permissions', owner: 'a', consumers: ['schema'] }] };
  assert.deepEqual(verifyGenerated(state, {}).reasonCode, 'generated_output_missing');
  assert.equal(verifyGenerated(state, { schema: { digest: 'x', secondDigest: 'x', expectedDigest: 'x', unaffected: true, baseDigest: 'y' } }).status, 'drift');
});
test('R10 review modes, current verdicts and independent closure', () => {
  assert.equal(selectReviewMode({ change: { localOnly: true, membersUnchanged: true, baseUnchanged: true, waveUnchanged: false, complete: true }, history: { allArchived: true }, impact: [] }).mode, 'blind-full');
  assert.equal(selectReviewMode({ change: { localOnly: true, membersUnchanged: true, baseUnchanged: true, waveUnchanged: true, complete: true }, history: { allArchived: true }, impact: [{ decision: 'reuse' }] }).mode, 'differential');
  const seats = ['a', 'b', 'c'].map(id => ({ id, mode: id === 'a' ? 'replacement' : 'differential', bindingDigest: id }));
  const verdicts = seats.map(s => ({ seat: s.id, mode: s.mode, bindingDigest: s.bindingDigest, verdict: 'pass', subject: s2 }));
  const input = { seats, verdicts, subject: s2, findings: [{ status: 'closed', closureCheckedBy: 'lead' }], leadId: 'lead' };
  assert.equal(canPromoteReview(input), true); assert.equal(canPromoteReview({ ...input, verdicts: verdicts.slice(1) }), false);
  assert.equal(canPromoteReview({ ...input, subject: s1 }), false);
  assert.equal(classifyAmendment({ scope: 'a' }, { scope: 'b' }), 'formal');
});
