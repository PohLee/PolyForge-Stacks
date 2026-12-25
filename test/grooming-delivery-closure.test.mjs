// Delivery receipts and PE closure on every provable grooming repair route, driven through the
// real Portable engine: contracted maintenance, ordinary verification and standalone maintenance
// (the last is covered by grooming-closure.test.mjs). Every merge receipt is signed by the project
// evidence attestor and every closure by an independent principal-engineer key; nothing here
// calls a host-internal function to fake a fact. The merge provider is simulated.
import { readFileSync, writeFileSync } from 'node:fs';
import { sign } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as f from './helpers/grooming-fixture.mjs';
import * as d from './helpers/grooming-delivery-fixture.mjs';
import { appendLedgerEvent, checkClosure, emptyLedger, foldLedger } from '../shared/adlc/runtime/grooming.mjs';
import { appendLedger, inspectRun, recordLedgerEvents, recordPeReviewReceipt, deliveryMergeSigningMessage, findingClosureSigningMessage } from '../runtime/grooming-host.mjs';
import { checkGroupReceipts, deliveryRoute, unprovenRoute } from '../runtime/grooming-closure.mjs';

const repository = 'org/shop';
const projectId = 'shop';
const findingId = 'H-10';
const pull = { repository, pullNumber: 7, headSha: f.HEAD };
const now = () => new Date().toISOString();
const key = { projectId, repository };

// The closure logic does not depend on the assurance level, so these runs use the host's local
// trial mode, exactly as an operator would opt in through the protected trust file.
function groomingEnv(t) {
  const env = f.groomingProject(t);
  const file = join(env.project, 'trust.json');
  const trust = JSON.parse(readFileSync(file, 'utf8'));
  trust.groomingAssurance = 'experimental';
  writeFileSync(file, JSON.stringify(trust));
  return env;
}
const deliver = (t, options = {}) => d.deliver(t, { env: groomingEnv(t), ...options });

/** A real verification run, ordinary (older pinned 0.1.12) or maintenance-admitted (current), completed up to its merge request. */
function completeVerification(t, route, { mode = 'assisted' } = {}) {
  const env = deliver(t, { mode, destination: route === 'verification' ? 'verification' : 'maintenance-change' });
  let receipt; let maintenance;
  if (route === 'maintenance-contracted') {
    ({ m: maintenance } = d.maintenanceToCandidate(env, { pull }));
    receipt = maintenance.inspect().maintenance_admission_receipt;
  }
  const v = d.verificationRun(env, 'verify-' + route, { pull, receipt, scenarios: receipt ? ['AC-1', 'replay'] : ['AC-1'],
    ...(route === 'verification' && { graphVersion: '0.1.12' }) });
  v.start();
  d.verifyToG5(v, pull);
  if (maintenance) maintenance.decide('verify-maintenance', 'le', 'verification-requested', ['maintenance_contract'], { verificationRunRef: v.opts.runId });
  recordPeReviewReceipt(env.project, d.peReceipt(env, mode === 'manual' ? 'hpe' : 'pe2', pull));
  const live = () => ({ ...d.live(v, pull), ...d.groomingObservation(pull.headSha) });
  d.g5(v, pull, live());
  d.mergeRequest(v, pull, live());
  return { ...env, v, maintenance };
}

const signed = (env, who, message, body) => ({ ...body, signature: sign(null, Buffer.from(message(env.project, body)), env.keys[who]).toString('base64') });
const mergeReceipt = (env, subject, overrides = {}, signer = 'observer') => signed(env, signer, deliveryMergeSigningMessage, {
  ...subject, keyId: signer, merged: true, mergedHeadSha: subject.headSha, mergeCommitSha: 'd'.repeat(40), mergedAt: now(), observedAt: now(),
  evidenceRef: 'provider:pull/7', ...overrides,
});
function closure(env, receipts, overrides = {}, who = 'pe2') {
  const reviewedAt = now();
  const last = receipts.at(-1);
  return signed(env, who, findingClosureSigningMessage, {
    kind: 'grooming-finding-closure', version: 1, projectId, repository, findingId, mergeReceiptDigests: receipts.map(r => f.groomingDigest(r)),
    deliveredRevision: last.mergeCommitSha, verificationRef: last.verificationRunId,
    verifiedBy: { id: who, kind: f.people[who].kind, roles: ['principal-engineer'] }, executionId: 'post-merge-review', reviewedAt,
    originalCheck: 'pass', originalCheckRef: 'post-merge:original', regressions: 'pass', regressionsRef: 'post-merge:ci',
    compatibility: 'pass', compatibilityRef: 'post-merge:compat', workaroundStillPrimary: false, observationWindowElapsed: true,
    observationWindow: { status: 'elapsed', startedAt: last.mergedAt, endedAt: reviewedAt, evidenceRef: 'post-merge:observation' }, ...overrides,
  });
}
const delivery = record => ({ type: 'delivery', findingId, record });
const close = (value, id = findingId) => ({ type: 'finding-status', findingId: id, status: 'closed', closure: value });
const record = (env, ...events) => recordLedgerEvents(env.project, { ...key, expectedRevision: f.ledgerOf(env.project).revision, events });
const status = env => foldLedger(f.ledgerOf(env.project)).findings[findingId].status;

for (const route of ['verification', 'maintenance-contracted']) {
  test(`${route}: delivery and closure rest on the signed merge of the exact head and an independent PE`, t => {
    const env = completeVerification(t, route);
    const inspected = inspectRun(env.project, env.v.opts.runId);
    const subject = inspected.delivery_receipt_subject;
    assert.equal(inspected.delivery_route, route);
    assert.equal(subject.kind, 'grooming-delivery-merge-receipt');
    assert.equal(inspected.standalone_merge_receipt_subject, undefined);
    assert.equal(subject.headSha, f.HEAD);
    assert.equal(subject.admissionReceiptId, route === 'verification' ? null : 'maint:' + f.lastDecision(env.project, 'maint', 'admit-maintenance').id);
    const receipt = mergeReceipt(env, subject);

    // Nothing closes by status, by a claim, or by the shape of the old closure.
    for (const bad of ['fixed', 'verified', 'delivered', 'done'])
      assert.throws(() => record(env, { type: 'finding-status', findingId, status: bad }), /recognized hold or reopening status/);
    assert.throws(() => record(env, close({ deliveredRevision: 'd'.repeat(40), verificationRef: env.v.opts.runId, originalCheck: 'pass', regressions: 'pass',
      verifiedBy: { id: 'pe2', roles: ['principal-engineer'] } })), /signed closure evidence/);
    assert.throws(() => record(env, delivery({ mergeCommitSha: 'd'.repeat(40), merged: true })), /signed merge receipt/);
    assert.throws(() => record(env, delivery({ ...receipt, signature: undefined })), /trusted project evidence attestor/);
    assert.throws(() => record(env, delivery(mergeReceipt(env, subject, {}, 'owner'))), /trusted project evidence attestor/);
    assert.throws(() => record(env, close(closure(env, [{ ...receipt, mergeCommitSha: 'e'.repeat(40) }]))), /recorded merge receipt for this finding/);

    // The receipt must be the one the host derives, and the provider must have merged this head.
    for (const [field, value] of [['headSha', f.BASE], ['handoffDigest', 'sha256:' + '0'.repeat(64)], ['route', 'maintenance-standalone'], ['peReceiptDigest', 'sha256:' + '1'.repeat(64)],
      ['contractPinsDigest', 'sha256:' + '2'.repeat(64)], ['findingIds', ['H-99']], ['verificationRunId', 'other'], ['manifestDigest', 'wrong']])
      assert.throws(() => record(env, delivery(mergeReceipt(env, { ...subject, [field]: value }))), /./, field);
    assert.throws(() => record(env, delivery(mergeReceipt(env, subject, { mergedHeadSha: f.BASE }))), /exact verified head/);
    assert.throws(() => record(env, delivery(mergeReceipt(env, subject, { mergedHeadSha: undefined }))), /exact verified head/);
    assert.throws(() => record(env, delivery(mergeReceipt(env, subject, { merged: false }))), /actual merged PR/);
    assert.throws(() => record(env, delivery(mergeReceipt(env, subject, { mergeCommitSha: 'short' }))), /actual merged PR/);
    assert.throws(() => record(env, delivery(mergeReceipt(env, subject, { mergedAt: d.issued(10) }))), /predates the completed Verification request/);
    assert.throws(() => record(env, { ...delivery(receipt), findingId: 'H-11' }), /only to its approved finding/);
    assert.equal(f.ledgerOf(env.project).events.some(e => e.type === 'delivery'), false);

    // Delivery is idempotent. Closure waits for it and cannot be signed by an author of the work.
    assert.equal(record(env, delivery(receipt)).appended.length, 1);
    assert.deepEqual(record(env, delivery(receipt)).appended, []);
    assert.equal(status(env), 'confirmed');
    for (const [who, overrides] of [['pe', {}], ['rogue', {}], ['pe2', { executionId: f.lastDecision(env.project, env.v.opts.runId, 'g5').session }]])
      assert.throws(() => record(env, close(closure(env, [receipt], overrides, who))), /independent authorized principal-engineer/, who);
    assert.throws(() => record(env, close({ ...closure(env, [receipt]), regressionsRef: 'tampered' })), /independent authorized principal-engineer/);
    for (const overrides of [{ compatibility: 'unknown' }, { regressions: 'fail' }, { originalCheck: 'unknown' }, { workaroundStillPrimary: undefined },
      { observationWindowElapsed: false }, { deliveredRevision: 'e'.repeat(40) }, { compatibilityRef: 'post-merge:ci' }])
      assert.throws(() => record(env, close(closure(env, [receipt], overrides))), /./, JSON.stringify(overrides));
    const future = new Date(Date.now() + 3_600_000).toISOString();
    assert.throws(() => record(env, close(closure(env, [receipt], { observationWindow: { status: 'elapsed', startedAt: receipt.mergedAt, endedAt: future, evidenceRef: 'future' } }))),
      /passing recheck, regression, compatibility and observation evidence/);
    assert.throws(() => record(env, close(closure(env, [receipt], { observationWindow: { status: 'elapsed', endedAt: now(), evidenceRef: 'no start' } }))),
      /observation window starts at or after the last merge/);
    assert.throws(() => record(env, close(closure(env, [receipt], { mergeReceiptDigests: [f.groomingDigest(receipt), f.groomingDigest(receipt)] }))), /digest of each recorded delivery receipt/);
    assert.equal(status(env), 'confirmed');

    const signedClosure = closure(env, [receipt]);
    assert.equal(record(env, close(signedClosure)).appended.length, 1);
    assert.equal(status(env), 'closed');
    assert.deepEqual(record(env, delivery(receipt), close(signedClosure)).appended, []);
    // A closed finding takes no hold status and no second delivery.
    assert.throws(() => record(env, { type: 'finding-status', findingId, status: 'deferred', reason: 'later' }), /Reopen a closed finding/);
    assert.throws(() => record(env, { type: 'finding-status', findingId, status: 'reopened' }), /Record why the finding is reopened/);
    assert.throws(() => record(env, delivery(mergeReceipt(env, subject, { mergeCommitSha: 'e'.repeat(40) }))), /./);

    // A failed rollout reopens the finding. The old closure is a no-op; the old merge cannot close it again.
    assert.equal(record(env, { type: 'finding-status', findingId, status: 'reopened', reason: 'rollout failed' }).appended.length, 1);
    assert.equal(status(env), 'reopened');
    assert.deepEqual(record(env, close(signedClosure)).appended, []);
    assert.equal(status(env), 'reopened');
    assert.throws(() => record(env, close(closure(env, [receipt], { executionId: 'second-review' }))), /reopened finding needs a new verified delivery/);
    assert.equal(status(env), 'reopened');
  });
}

test('a manual grooming origin closes only with a human PE; an agent PE cannot sign the closure', t => {
  const env = completeVerification(t, 'verification', { mode: 'manual' });
  const { delivery_receipt_subject: subject } = inspectRun(env.project, env.v.opts.runId);
  const receipt = mergeReceipt(env, subject);
  record(env, delivery(receipt));
  assert.throws(() => record(env, close(closure(env, [receipt], {}, 'pe2'))), /independent authorized principal-engineer/);
  assert.equal(status(env), 'confirmed');
  record(env, close(closure(env, [receipt], {}, 'hpe')));
  assert.equal(status(env), 'closed');
});

test('a handoff to a graph whose delivery Portable cannot follow holds, and no claim closes it', t => {
  const env = deliver(t, { destination: 'bug-fast-lane' });
  const routes = inspectRun(env.project, 'source').deliveryRoutes;
  assert.deepEqual(routes.map(r => [r.destination, r.provable]), [['bug-fast-lane', false]]);
  assert.match(routes[0].hold, /no provable delivery chain/);
  const claimed = { kind: 'grooming-delivery-merge-receipt', version: 1, projectId, repository, findingIds: [findingId], verificationRunId: 'source', ...pull,
    keyId: 'observer', merged: true, mergedHeadSha: pull.headSha, mergeCommitSha: 'd'.repeat(40), mergedAt: now(), observedAt: now(), evidenceRef: 'claim' };
  const receipt = signed(env, 'observer', deliveryMergeSigningMessage, claimed);
  assert.throws(() => record(env, delivery(receipt)), /completed local verification merge request/);
  const reviewedAt = now();
  const claim = closure(env, [receipt]);
  assert.throws(() => record(env, close(claim)), /grooming_delivery_route_unproven.*no provable delivery chain/);
  assert.throws(() => record(env, { type: 'finding-status', findingId, status: 'fixed' }), /recognized hold or reopening status/);
  assert.equal(status(env), 'confirmed');
  assert.equal(reviewedAt <= now(), true);
  assert.throws(() => deliveryRoute({ destination: 'implementation' }), /grooming_delivery_route_unproven/);
  assert.equal(unprovenRoute('request-triage').blocker.remedy, 'hold');
});

test('a plain verification run for a finding without a verification handoff delivers nothing', t => {
  const env = deliver(t, { destination: 'maintenance-change' });
  const other = { repository, pullNumber: 9, headSha: 'e'.repeat(40) };
  const v = d.verificationRun(env, 'plain', { pull: other, handoff: null });
  v.start();
  d.verifyToG5(v, other);
  d.g5(v, other, d.live(v, other));
  d.mergeRequest(v, other, d.live(v, other));
  assert.throws(() => inspectRun(env.project, 'plain'), /Not a codebase-grooming run/);
  const guessed = { kind: 'grooming-delivery-merge-receipt', version: 1, projectId, repository, findingIds: [findingId], verificationRunId: 'plain', ...other,
    keyId: 'observer', merged: true, mergedHeadSha: other.headSha, mergeCommitSha: 'd'.repeat(40), mergedAt: now(), observedAt: now(), evidenceRef: 'claim' };
  assert.throws(() => record(env, delivery(signed(env, 'observer', deliveryMergeSigningMessage, guessed))), /completed local verification merge request that carries its grooming handoff/);
});

// ---- Shared ledger rules -----------------------------------------------------------------------

const digest = n => 'sha256:' + String(n).repeat(64).slice(0, 64);
const confirmed = (overrides = {}) => ({ type: 'finding-recorded', eventId: 'f', at: now(), findingId, record: { runId: 'r', status: 'confirmed', category: 'defect',
  decision: { by: 'decision-1', reason: 'traced' }, ...overrides } });
const receiptRecord = (overrides = {}) => ({ kind: 'grooming-delivery-merge-receipt', verificationRunId: 'v', mergeCommitSha: 'd'.repeat(40),
  mergedAt: '2026-01-01T00:00:00.000Z', observedAt: '2026-01-01T00:01:00.000Z', ...overrides });
const closureRecord = (receipt, overrides = {}) => ({ kind: 'grooming-finding-closure', version: 1, findingId, mergeReceiptDigests: [f.groomingDigest(receipt)],
  deliveredRevision: receipt.mergeCommitSha, verificationRef: 'v', verifiedBy: { id: 'pe', kind: 'human', roles: ['principal-engineer'] }, executionId: 'review',
  reviewedAt: '2026-01-02T00:00:00.000Z', originalCheck: 'pass', originalCheckRef: 'a', regressions: 'pass', regressionsRef: 'b', compatibility: 'pass',
  compatibilityRef: 'c', workaroundStillPrimary: false, observationWindowElapsed: true,
  observationWindow: { status: 'elapsed', startedAt: '2026-01-01T00:02:00.000Z', endedAt: '2026-01-01T12:00:00.000Z', evidenceRef: 'w' }, ...overrides });
const withEvents = (...events) => events.reduce((ledger, event) => appendLedgerEvent(ledger, event).ledger, emptyLedger(key));
const ledgerWith = (receipt, findingOverrides) => withEvents(confirmed(findingOverrides),
  { type: 'delivery', eventId: 'd', at: '2026-01-01T00:01:00.000Z', findingId, record: receipt });
const closeEvent = value => ({ type: 'finding-status', eventId: 'c', at: '2026-01-02T00:00:00.000Z', findingId, status: 'closed', closure: value });

test('shared ledger writes accept only a signed delivery and a closure that cites it', () => {
  const receipt = receiptRecord();
  const ledger = ledgerWith(receipt);
  const good = closureRecord(receipt);
  assert.equal(foldLedger(appendLedgerEvent(ledger, closeEvent(good)).ledger).findings[findingId].status, 'closed');
  const refused = [
    [{ ...good, kind: undefined }, /Closure evidence: use a versioned/],
    [{ ...good, version: 2 }, /use a versioned/],
    [{ ...good, deliveredRevision: 'abc' }, /merge commit SHA/],
    [{ ...good, deliveredRevision: 'e'.repeat(40) }, /last merged receipt/],
    [{ ...good, mergeReceiptDigests: [digest(3)] }, /every cited delivery receipt must be recorded/],
    [{ ...good, mergeReceiptDigests: [] }, /digest of each delivery receipt/],
    [{ ...good, reviewedAt: '2099-01-01T00:00:00.000Z' }, /lies in the future/],
    [{ ...good, reviewedAt: '2026-01-01T00:00:30.000Z', observationWindow: { status: 'elapsed', endedAt: '2026-01-01T00:00:20.000Z', evidenceRef: 'w' } }, /predates the merge observation/],
    [{ ...good, compatibility: 'unknown' }, /each pass with their own evidence reference/],
    [{ ...good, compatibilityRef: 'a' }, /distinct evidence/],
    [{ ...good, executionId: undefined }, /own execution ID/],
    [{ ...good, verifiedBy: { id: 'pe', kind: 'attestor', roles: ['principal-engineer'] } }, /single-role principal-engineer/],
    [{ ...good, workaroundStillPrimary: undefined }, /no workaround is still primary/],
    [{ ...good, observationWindow: { status: 'elapsed', endedAt: '2026-01-01T12:00:00.000Z' } }, /status and evidence/],
    [{ ...good, observationWindow: { status: 'elapsed', endedAt: '2025-12-31T23:00:00.000Z', evidenceRef: 'w' } }, /ended before the merge/],
    [{ ...good, findingId: 'H-11' }, /different finding/],
  ];
  for (const [value, pattern] of refused) assert.throws(() => appendLedgerEvent(ledger, closeEvent(value)), pattern, JSON.stringify(value).slice(0, 80));
  // Self-reported status and claims are never accepted as new writes.
  for (const status of ['fixed', 'verified', 'delivered'])
    assert.throws(() => appendLedgerEvent(ledger, { type: 'finding-status', eventId: 'x', at: now(), findingId, status }), /names its finding and one of/);
  assert.throws(() => appendLedgerEvent(ledger, closeEvent(undefined)), /delivered revision/);
  assert.throws(() => appendLedgerEvent(ledger, { type: 'closure', eventId: 'x', at: now(), findingId }), /finding-status closed event/);
  assert.throws(() => appendLedgerEvent(ledger, { type: 'delivery', eventId: 'x', at: now(), findingId, record: { merged: true } }), /signed delivery merge receipt/);
  assert.throws(() => appendLedgerEvent(ledger, { type: 'delivery', eventId: 'x', at: now(), record: receipt }), /names its finding/);
  assert.throws(() => appendLedgerEvent(withEvents(), { type: 'finding-status', eventId: 'x', at: now(), findingId, status: 'deferred' }), /no recorded grooming finding/);
  assert.throws(() => appendLedgerEvent(ledger, { type: 'finding-status', eventId: 'x', at: now(), findingId, status: 'reopened' }), /Only a closed finding can be reopened/);
  for (const status of ['deferred', 'rejected', 'returned', 'unresolved'])
    assert.throws(() => appendLedgerEvent(appendLedgerEvent(ledger, { type: 'finding-status', eventId: status, at: now(), findingId, status }).ledger, closeEvent(good)), /cannot be marked fixed/);
});

test('a workaround closes only with proof that its cause is fixed and the bypass removed', () => {
  const receipt = receiptRecord();
  const ledger = ledgerWith(receipt, { category: 'workaround' });
  const good = closureRecord(receipt);
  assert.throws(() => appendLedgerEvent(ledger, closeEvent(good)), /bypass was removed/);
  assert.throws(() => appendLedgerEvent(ledger, closeEvent(closureRecord(receipt, { workaround: { removed: true, replacementVerified: false, evidenceRef: 'w' } }))), /bypass was removed/);
  const proven = closureRecord(receipt, { workaround: { removed: true, replacementVerified: true, evidenceRef: 'removal diff' } });
  assert.equal(foldLedger(appendLedgerEvent(ledger, closeEvent(proven)).ledger).findings[findingId].status, 'closed');
});

test('an old receipt cannot close a reopened finding, and a reopened finding needs a delivery after the reopening', () => {
  const receipt = receiptRecord();
  const closed = appendLedgerEvent(ledgerWith(receipt), closeEvent(closureRecord(receipt))).ledger;
  const reopened = appendLedgerEvent(closed, { type: 'finding-status', eventId: 'r', at: '2026-01-03T00:00:00.000Z', findingId, status: 'reopened' }).ledger;
  const second = closureRecord(receipt, { executionId: 'second', reviewedAt: '2026-01-04T00:00:00.000Z' });
  assert.throws(() => appendLedgerEvent(reopened, { ...closeEvent(second), eventId: 'c2', at: '2026-01-04T00:00:00.000Z' }), /reopened finding needs a new verified delivery/);
  const fresh = receiptRecord({ verificationRunId: 'v2', mergeCommitSha: 'f'.repeat(40), mergedAt: '2026-01-03T01:00:00.000Z', observedAt: '2026-01-03T01:01:00.000Z' });
  const redelivered = appendLedgerEvent(reopened, { type: 'delivery', eventId: 'd2', at: '2026-01-03T01:01:00.000Z', findingId, record: fresh }).ledger;
  const again = closureRecord(fresh, { verificationRef: 'v2', reviewedAt: '2026-01-04T00:00:00.000Z',
    observationWindow: { status: 'elapsed', startedAt: '2026-01-03T01:02:00.000Z', endedAt: '2026-01-04T00:00:00.000Z', evidenceRef: 'w2' } });
  assert.equal(foldLedger(appendLedgerEvent(redelivered, { ...closeEvent(again), eventId: 'c3', at: '2026-01-04T00:00:00.000Z' }).ledger).findings[findingId].status, 'closed');
});

test('ledgers written before signed closure stay readable, but old-shape closures are not new writes', () => {
  // Hand-built stored events, as an older host wrote them: a closed status with a self-reported closure.
  const legacy = { deliveredRevision: 'abc', verificationRef: 'run', verifiedBy: { id: 'pe', roles: ['principal-engineer'] }, originalCheck: 'pass', regressions: 'pass' };
  const events = [{ ...confirmed(), revision: 1 },
    { type: 'delivery', eventId: 'd', at: now(), findingId, record: { anything: 'self-reported' }, revision: 2 },
    { type: 'finding-status', eventId: 'c', at: now(), findingId, status: 'closed', closure: legacy, revision: 3 },
    { type: 'finding-status', eventId: 'o', at: now(), findingId: 'H-2', status: 'fixed', revision: 4 }];
  const stored = { ...emptyLedger(key), revision: events.length, events };
  const state = foldLedger(stored);
  assert.equal(state.findings[findingId].status, 'closed');
  assert.equal(state.findings['H-2'].status, 'fixed');
  // Only folding history may apply the old rule. Current validation is strict by default.
  assert.throws(() => checkClosure(legacy, {}), /use a versioned/);
  assert.throws(() => checkClosure(legacy, { status: 'confirmed' }, { strict: true, ledger: stored, findingId, now: now() }), /use a versioned/);
  assert.throws(() => appendLedgerEvent(stored, { ...closeEvent(legacy), eventId: 'again' }), /Reopen|use a versioned|Only/);
  // Replaying a stored event is still a no-op.
  assert.equal(appendLedgerEvent(stored, { ...events[2], at: '2030-01-01T00:00:00.000Z' }).appended, false);
  // The legacy and current closure kinds both fold; a current-kind closure is held to the strong facts when folded.
  assert.throws(() => foldLedger({ ...stored, events: [...events.slice(0, 2), { ...events[2], closure: { ...legacy, kind: 'grooming-finding-closure', version: 1 } }, events[3]] }), /Closure evidence/);
});

test('a delivery group closes only when every approved member merged in stage order and the end state was verified', () => {
  const handoff = { revision: 'r1', delivery: { groupRevision: 'r1', deliveryGroupMembers: [{ memberId: 'a', repository, stage: 1 }, { memberId: 'b', repository, stage: 2 }] } };
  const receipt = (memberId, mergedAt, overrides = {}) => ({ memberId, repository, groupRevision: 'r1', mergedAt, ...overrides });
  const first = receipt('a', '2026-01-01T00:00:00.000Z');
  const second = receipt('b', '2026-01-01T01:00:00.000Z');
  const end = { verified: true, evidenceRef: 'e2e', verifiedAt: '2026-01-01T02:00:00.000Z' };
  const value = { reviewedAt: '2026-01-01T03:00:00.000Z', groupEndToEnd: end };
  assert.doesNotThrow(() => checkGroupReceipts([first, second], handoff, value));
  assert.throws(() => checkGroupReceipts([first], handoff, value), /every approved member merged, in stage order/);
  assert.throws(() => checkGroupReceipts([second, first], handoff, value), /every approved member merged, in stage order/);
  assert.throws(() => checkGroupReceipts([first, receipt('b', '2025-12-31T00:00:00.000Z')], handoff, value), /out of stage order/);
  assert.throws(() => checkGroupReceipts([first, { ...second, groupRevision: 'r0' }], handoff, value), /approved group revision/);
  assert.throws(() => checkGroupReceipts([first, second], handoff, { ...value, groupEndToEnd: undefined }), /end-to-end verification/);
  assert.throws(() => checkGroupReceipts([first, second], handoff, { ...value, groupEndToEnd: { ...end, verifiedAt: '2026-01-01T00:30:00.000Z' } }), /end-to-end verification/);
  assert.throws(() => checkGroupReceipts([first, second], handoff, { ...value, groupEndToEnd: { ...end, verified: false } }), /end-to-end verification/);
});

test('an appended ledger write path refuses a stored self-reported delivery through the host', t => {
  const env = deliver(t, { destination: 'verification' });
  // The host's own appends (group failures) stay valid; a self-reported record does not.
  assert.throws(() => appendLedger(env.project, key, [{ type: 'delivery', eventId: 'claim', at: now(), findingId, record: { merged: true } }]), /signed delivery merge receipt/);
  assert.equal(f.ledgerOf(env.project).events.some(e => e.type === 'delivery'), false);
});
