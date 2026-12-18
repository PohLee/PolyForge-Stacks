import { sign } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as f from './helpers/grooming-fixture.mjs';
import * as d from './helpers/grooming-delivery-fixture.mjs';
import { foldLedger } from '../shared/adlc/runtime/grooming.mjs';
import { inspectRun, recordLedgerEvents, recordPeReviewReceipt, standaloneClosureSigningMessage, standaloneMergeSigningMessage } from '../runtime/grooming-host.mjs';

const repository = 'org/shop';
const projectId = 'shop';
const findingId = 'H-10';
const pull = { repository, pullNumber: 7, headSha: f.HEAD };
const now = () => new Date().toISOString();

function standaloneVerification(t) {
  const env = d.deliver(t, { destination: 'maintenance-change' });
  const m = env.runner('standalone');
  m.start('maintenance-change', { grooming_handoff: env.handoff });
  const contract = d.maintenanceContract(env.handoff, { applicability: { kind: 'standalone-maintenance', version: 1,
    productContracts: 'none', technicalContracts: 'none', visibility: 'private', behaviorChange: 'none', rationale: 'Unused private helper' } });
  m.submit('prepare-maintenance', 'le', { maintenance_contract: f.art(contract) });
  const inventory = commitSha => ({ kind: 'contract-inventory', version: 1, projectId, repository, commitSha, observedAt: now(), complete: true,
    sections: ['product', 'technical'], sources: ['contract registry', 'repository contract index'], product: [], technical: [] });
  const baseline = inventory(f.BASE);
  const contractDigest = f.groomingDigest(contract);
  m.decide('admit-maintenance', 'pe', 'admit', ['maintenance_contract'], { contractDigest, standalone: { kind: 'standalone-maintenance-admission',
    version: 1, applicabilityDigest: f.groomingDigest(baseline) } }, { claims: { standaloneMaintenance: { contractInventory: baseline } } });
  const admission = f.lastDecision(env.project, 'standalone', 'admit-maintenance');
  const candidate = { ...pull, admissionReceipt: admission.id, contractDigest, changedPaths: ['src/upload/format.mjs'], checks: [{ id: 'replay', result: 'pass' }] };
  const claims = () => ({ standaloneMaintenance: { contractInventory: inventory(f.BASE), change: { kind: 'maintenance-change-observation', version: 1,
    ...pull, mergeBaseSha: f.BASE, targetSha: f.BASE, changedPaths: candidate.changedPaths, visibility: 'private', behaviorChange: 'none',
    contractImpact: { product: 'none', technical: 'none' }, inventory: inventory(pull.headSha), evidenceRefs: ['committed diff'], observedAt: now() } } });
  m.submit('implement-maintenance', 'le', { maintenance_candidate: f.art(candidate) }, undefined, claims());
  const { maintenance_admission_receipt: receipt, standalone_maintenance_admission: standalone } = m.inspect();
  const v = d.verificationRun(env, 'verify-standalone', { pull, receipt, scenarios: ['AC-1', 'replay'], startClaims: claims(),
    extraInputs: { contract_pins: [], standalone_maintenance_admission: standalone } });
  v.start();
  d.verifyToG5(v, pull);
  m.decide('verify-maintenance', 'le', 'verification-requested', ['maintenance_contract'], { verificationRunRef: v.opts.runId });
  recordPeReviewReceipt(env.project, d.peReceipt(env, 'pe2', pull));
  const live = () => ({ ...d.live(v, pull), ...d.groomingObservation(pull.headSha), ...claims() });
  d.g5(v, pull, live());
  return { ...env, v, complete: () => d.mergeRequest(v, pull, live()) };
}

const signed = (env, who, message, body) => ({ ...body, signature: sign(null, Buffer.from(message(env.project, body)), env.keys[who]).toString('base64') });
const mergeReceipt = (env, subject, overrides = {}, signer = 'observer') => signed(env, signer, standaloneMergeSigningMessage, {
  ...subject, keyId: signer, merged: true, mergeCommitSha: 'd'.repeat(40), mergedAt: now(), observedAt: now(), evidenceRef: 'provider:pull/7', ...overrides,
});
function closure(env, receipt, overrides = {}, who = 'pe2') {
  const reviewedAt = now();
  return signed(env, who, standaloneClosureSigningMessage, {
    kind: 'standalone-maintenance-closure', version: 1, projectId, repository, findingId, mergeReceiptDigest: f.groomingDigest(receipt),
    deliveredRevision: receipt.mergeCommitSha, verificationRef: env.v.opts.runId, verifiedBy: { id: who, kind: f.people[who].kind, roles: ['principal-engineer'] },
    executionId: 'post-merge-review', reviewedAt, originalCheck: 'pass', originalCheckRef: 'post-merge:original', regressions: 'pass',
    regressionsRef: 'post-merge:ci', compatibility: 'pass', compatibilityRef: 'post-merge:compat', workaroundStillPrimary: false,
    observationWindowElapsed: true, observationWindow: { status: 'elapsed', endedAt: reviewedAt, evidenceRef: 'post-merge:observation' }, ...overrides,
  });
}
const delivery = record => ({ type: 'delivery', findingId, record });
const close = (closure, id = findingId) => ({ type: 'finding-status', findingId: id, status: 'closed', closure });
const record = (env, ...events) => recordLedgerEvents(env.project, { projectId, repository, expectedRevision: f.ledgerOf(env.project).revision, events });

test('standalone delivery and independent PE closure use the actual merge receipt and are replay-safe', t => {
  const env = standaloneVerification(t);
  env.complete();
  const { standalone_merge_receipt_subject: subject } = inspectRun(env.project, env.v.opts.runId);
  const receipt = mergeReceipt(env, subject);
  assert.throws(() => record(env, close(closure(env, receipt))), /needs the recorded merge receipt/);
  const events = [delivery(receipt), close(closure(env, receipt))];
  assert.equal(record(env, ...events).appended.length, 2);
  const ledger = f.ledgerOf(env.project);
  assert.deepEqual(ledger.events.at(-2).record, receipt);
  assert.equal(foldLedger(ledger).findings[findingId].status, 'closed');
  assert.deepEqual(record(env, ...events).appended, []);
});

test('a signed merge claim cannot stand in for a completed or actually merged Verification request', t => {
  const env = standaloneVerification(t);
  const guessed = { kind: 'standalone-maintenance-merge-receipt', version: 1, projectId, findingId, ...pull, verificationRunId: env.v.opts.runId };
  assert.throws(() => record(env, delivery(mergeReceipt(env, guessed))), /completed local verification merge request/);
  env.complete();
  const { standalone_merge_receipt_subject: subject } = inspectRun(env.project, env.v.opts.runId);
  assert.throws(() => record(env, delivery(mergeReceipt(env, subject, { merged: false }))), /actual merged PR/);
  assert.throws(() => record(env, delivery(mergeReceipt(env, subject, { mergedAt: d.issued(10) }))), /predates the completed Verification request/);
  for (const tampered of [{ decisionId: 'wrong' }, { manifestDigest: 'wrong' }, { headSha: f.BASE }, { findingId: 'H-11' }])
    assert.throws(() => record(env, delivery(mergeReceipt(env, subject, tampered))), /must match the approved finding/);
});

test('standalone findings reject untrusted or tampered evidence, alternate statuses and receipt reuse', t => {
  const env = standaloneVerification(t);
  env.complete();
  const { standalone_merge_receipt_subject: subject } = inspectRun(env.project, env.v.opts.runId);
  const receipt = mergeReceipt(env, subject);
  assert.throws(() => record(env, delivery({ ...receipt, mergeCommitSha: f.BASE })), /trusted project evidence attestor/);
  assert.throws(() => record(env, delivery(mergeReceipt(env, subject, {}, 'owner'))), /trusted project evidence attestor/);
  assert.throws(() => record(env, { ...delivery(receipt), findingId: 'H-11' }), /only to its approved finding/);
  assert.throws(() => record(env, delivery({ mergeCommitSha: receipt.mergeCommitSha })), /signed merge receipt/);
  assert.throws(() => record(env, { ...close({}), status: 'fixed' }), /recognized hold or reopening status/);
  assert.throws(() => record(env, close({}, [findingId])), /needs a findingId/);
  assert.throws(() => record(env, close({ verifiedBy: { id: 'pe2', roles: ['principal-engineer'] } })), /signed closure evidence/);
  assert.throws(() => record(env, delivery(receipt), close(closure(env, receipt, {}, 'rogue'))), /independent authorized principal-engineer/);
  assert.equal(f.ledgerOf(env.project).events.some(e => e.type === 'delivery'), false);
  record(env, delivery(receipt));
  assert.throws(() => record(env, close(closure(env, receipt, {}, 'pe'))), /independent authorized principal-engineer/);
  assert.throws(() => record(env, close(closure(env, receipt, { executionId: f.lastDecision(env.project, env.v.opts.runId, 'g5').session }))),
    /independent authorized principal-engineer/);
  assert.throws(() => record(env, close({ ...closure(env, receipt), regressionsRef: 'tampered' })), /independent authorized principal-engineer/);
  assert.throws(() => record(env, close(closure(env, receipt, { findingId: 'H-11' }), 'H-11')), /recorded merge receipt for this finding/);
  assert.throws(() => record(env, close(closure(env, receipt, { compatibility: 'unknown' }))), /passing recheck, regression, compatibility and observation evidence/);
  const future = new Date(Date.now() + 3_600_000).toISOString();
  assert.throws(() => record(env, close(closure(env, receipt, { observationWindow: { status: 'elapsed', endedAt: future, evidenceRef: 'future' } }))),
    /passing recheck, regression, compatibility and observation evidence/);
  assert.equal(foldLedger(f.ledgerOf(env.project)).findings[findingId].status, 'confirmed');
});
