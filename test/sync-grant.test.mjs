import { test } from 'node:test';
import assert from 'node:assert/strict';
import { syncSubject, syncGrant, reconcileSync } from '../shared/adlc/continuity/sync-grant.mjs';
import { verificationPolicy } from '../shared/adlc/runtime/technical-workflow.mjs';

const id = n => n.toString(16).padStart(40, '0');
const risk = { riskLevel: 'low', authorAgentId: 'developer', evidenceComplete: true, neverAutoMerge: [] };
function subject(n, override = {}) {
  const headSha = id(100+n);
  return syncSubject({ project: 'store', pull: { repository: 'Org/Shop', pullNumber: 5, headSha },
    base: id(n), pins: [{ contractId: 'orders', commit: id(55) }], scope: { expectedScenarios: ['export'] },
    policy: 'v1', manifest: { id: 'qa', version: String(n), checkoutSha: headSha }, risk, exception: false, ...override });
}
const original = subject(0), issuer = 'owner', sourceRun = 'source';
const grant = syncGrant({ issuer, sourceRun, subject: original, issuedAt: 10, expiresAt: 500 });
const request = { original, issuer, sourceRun, grant, now: 100, revoked: false, stopped: false,
  effect: 'absent', current: subject(1), checks: 'pass', chain: [step(1)] };
function step(n) {
  return { previousHead: id(99+n), previousBase: id(n-1), head: id(100+n), base: id(n),
    clean: true, complete: true, unaffected: true };
}
test('ten target updates keep one grant, bind fresh evidence and reconcile a lost response', () => {
  const chain = [], attempts = new Set();
  for (let n=1; n<=10; n++) {
    chain.push(step(n));
    const result = reconcileSync({ ...request, chain, current: subject(n) });
    assert.equal(result.action, 'authorize');
    assert.equal(result.grantId, grant.id);
    attempts.add(result.execution);
  }
  assert.equal(attempts.size, 10);
  for (const effect of ['unknown','pending','confirmed'])
    assert.equal(reconcileSync({ ...request, chain, current: subject(10), effect }).action, 'hold');
});
test('grant cannot be replayed for a changed action, scope, policy, owner or candidate', () => {
  for (const diff of [{ issuer: 'other' }, { now: 500 }, { revoked: true }, { stopped: true },
    { current: subject(1, { policy: 'v2' }) }, { current: subject(1, { project: 'other' }) },
    { current: original }, { manifestChanged: true }, { checks: 'pending' },
    { grant: { ...grant, expiresAt: 501 } }, { grant: { ...grant, action: 'release' } },
    { chain: [] }, { chain: [step(2)] }, { chain: [{...step(1), unaffected:false}] },
    { chain: [{...step(1), clean:false}] }, { chain: [{...step(1), complete:false}] }])
    assert.notEqual(reconcileSync({ ...request, ...diff }).action, 'authorize');
  for (const diff of [{ exception:true }, { risk:{...risk,riskLevel:'medium'} }, { risk:{...risk,neverAutoMerge:['migration']} }])
    assert.throws(() => subject(1,diff));
});
test('verification patches inherit mandatory review and compatibility checks', () => {
  const policy = version => verificationPolicy({ id:'verification',version });
  assert.deepEqual(policy('0.1.13'), { automationCeiling:true, independentReview:true, compatibilityProof:true });
  assert.equal(policy('0.1.9').independentReview,false);
  assert.equal(policy('0.1.10').compatibilityProof,false);
  for(const version of ['0.2.0','0.1.12-beta','0.1.012','bad']) assert.throws(()=>policy(version));
});
