import test from 'node:test';
import assert from 'node:assert/strict';
import { gitFacts, verifyCleanSync } from '../runtime/git-facts.mjs';
import {
  checkObservation, collectClaims, HostEvidenceError, mergeClaims, observationContext, observeContractPins, observedRequirement,
  observePullRequest, verifierId,
} from '../runtime/host-observation.mjs';
import { createGhRepositoryAdapter, normalizeChecks, normalizePull, RepositoryAdapterError, resolveBranchWriter, resolveRepositoryAdapter } from '../runtime/repository-adapter.mjs';
import {
  claim, clearEscalation, decideDisposition, failureKey, impactOf, maxRaceLosses, maxRepairAttempts, recordFailure, recordRaceLoss,
  refreshStore, release, scopeDigest, successorRunId, verifySyncChain,
} from '../runtime/main-drift.mjs';
import { driftRepo, repository } from './helpers/drift-repo.mjs';

const at = (minutes = 0) => new Date(Date.UTC(2026, 0, 1, 0, minutes));

test('Git facts decide ancestry, completeness and deterministic integration from the object database', t => {
  const repo = driftRepo(t);
  const head = repo.pull();
  const target = repo.advance('Docs', { 'docs/guide.md': 'guide\n' });
  const git = gitFacts(repo.project);
  assert.equal(git.commit(head), head);
  assert.equal(git.commit('0'.repeat(40)), null);
  assert.equal(git.isAncestor(repo.pin, head), true);
  assert.equal(git.isAncestor(target, head), false);
  assert.deepEqual(git.changes(repo.pin, target).map(row => [row.status, row.path]), [['A', 'docs/guide.md']]);
  assert.deepEqual(git.changes(repo.pin, head).map(row => row.path), ['src/feature.mjs']);
  const clean = git.mergeTree(head, target);
  assert.equal(clean.clean, true);
  assert.match(clean.tree, /^[a-f0-9]{40}$/);
  assert.equal(git.repository(), null, 'a local bare origin is not a GitHub repository');
});

test('a conflict is reported with its paths and never as a clean tree', t => {
  const repo = driftRepo(t);
  const head = repo.pull({ 'src/app.mjs': 'export const a = 1;\nexport const b = 20;\nexport const c = 3;\n' });
  const target = repo.advance('Main edit', { 'src/app.mjs': 'export const a = 1;\nexport const b = 30;\nexport const c = 3;\n' });
  const merge = gitFacts(repo.project).mergeTree(head, target);
  assert.equal(merge.clean, false);
  assert.deepEqual(merge.conflicts, ['src/app.mjs']);
});

test('only the exact clean integration of the authorized head is a synchronization', t => {
  const repo = driftRepo(t);
  const head = repo.pull();
  const target = repo.advance('Docs', { 'docs/guide.md': 'guide\n' });
  const git = gitFacts(repo.project);
  const sync = (extra = '') => {
    repo.git('checkout', '-q', '-B', 'sync' + extra, head);
    repo.git('merge', '-q', '--no-ff', '-m', 'Merge main', target);
    return repo.rev('HEAD');
  };
  const good = sync();
  const proof = verifyCleanSync(git, { previousHead: head, head: good, targetTip: target });
  assert.equal(proof.ok, true);
  assert.deepEqual(proof.parents, [head, target]);

  repo.put('src/sneaky.mjs', 'export const sneaky = 1;\n');
  repo.git('add', 'src/sneaky.mjs');
  repo.git('commit', '-q', '--amend', '--no-edit');
  const edited = verifyCleanSync(git, { previousHead: head, head: repo.rev('HEAD'), targetTip: target });
  assert.equal(edited.ok, false);
  assert.equal(edited.code, 'extra-edits');

  repo.git('checkout', '-q', '-B', 'plain', head);
  const added = repo.commit('Ordinary follow-up', { 'src/more.mjs': 'export const more = 1;\n' });
  assert.equal(verifyCleanSync(git, { previousHead: head, head: added, targetTip: target }).code, 'unexpected-parents');

  repo.git('checkout', '-q', '-B', 'reverse', target);
  repo.git('merge', '-q', '--no-ff', '-m', 'Merge pr into main', head);
  assert.equal(verifyCleanSync(git, { previousHead: head, head: repo.rev('HEAD'), targetTip: target }).code, 'unexpected-parents',
    'the authorized head must be the first parent');
});

test('a chain of clean synchronizations verifies back to the original authorized head', t => {
  const repo = driftRepo(t);
  const origin = repo.pull();
  const first = repo.advance('One', { 'docs/one.md': '1\n' });
  repo.git('checkout', '-q', '-B', 'sync', origin);
  repo.git('merge', '-q', '--no-ff', '-m', 'Merge one', first);
  const mid = repo.rev('HEAD');
  const second = repo.advance('Two', { 'docs/two.md': '2\n' });
  repo.git('checkout', '-q', 'sync');
  repo.git('merge', '-q', '--no-ff', '-m', 'Merge two', second);
  const end = repo.rev('HEAD');
  const git = gitFacts(repo.project);
  const chain = verifySyncChain(git, { originHead: origin, head: end, targetTip: second });
  assert.equal(chain.ok, true);
  assert.deepEqual(chain.hops.map(hop => hop.previousHead), [origin, mid]);
  assert.equal(verifySyncChain(git, { originHead: origin, head: origin, targetTip: second }).ok, false);
  assert.equal(verifySyncChain(git, { originHead: mid, head: end, targetTip: second }).ok, true);
});

test('impact is informational and never lowers the checks to run', t => {
  const repo = driftRepo(t);
  const head = repo.pull();
  const git = gitFacts(repo.project);
  const check = (files, extra = {}) => {
    const target = repo.advance('Change', files);
    return impactOf({ git, head, target, ...extra });
  };
  const harmless = check({ 'docs/guide.md': 'guide\n' });
  assert.equal(harmless.classification, 'no-declared-overlap');
  assert.equal(harmless.requiredChecks, 'all');
  assert.equal(harmless.complete, true);
  const declared = check({ 'src/other.mjs': 'x\n' }, { declared: ['src'] });
  assert.equal(declared.classification, 'declared-overlap');
  assert.equal(check({ 'package-lock.json': '{}\n' }).classification, 'dependency-sensitive');
  assert.equal(check({ 'src/feature.mjs': 'export const feature = false;\n' }).classification, 'overlap');
  assert.equal(check({ 'docs/x.md': 'x\n' }, { pullChangedFiles: 9 }).classification, 'unknown');
  for (const result of [harmless, declared]) assert.equal(result.requiredChecks, 'all');
});

const state = (extra = {}) => ({ runId: 'run', inputs: { pr_head: { repository, pullNumber: 7, headSha: 'a'.repeat(40) } }, ends: [], ...extra });
const live = (extra = {}) => ({ pull: { state: 'open', merged: false, headSha: 'a'.repeat(40), baseRef: 'main', mergeCommitSha: null, ...extra.pull },
  target: { sha: 'b'.repeat(40) }, upToDate: true, checks: { state: 'passing', failing: [], pending: [] }, ...extra, pull: { state: 'open', merged: false,
    headSha: 'a'.repeat(40), baseRef: 'main', mergeCommitSha: null, ...extra.pull } });

test('one disposition: stops and unknown remote effects come before freshness', () => {
  const dispose = (s, l, pins) => decideDisposition({ state: s, live: l, pins });
  assert.equal(dispose(state(), live()).disposition, 'current');
  assert.equal(dispose(state({ supersededBy: { runId: 'next' } }), live({ upToDate: false })).code, 'superseded');
  assert.equal(dispose(state({ handoff: { transferId: 'x' } }), live({ upToDate: false })).code, 'frozen');
  for (const nodeId of ['verification-held', 'implementation-merge-requested', 'pr-closed']) {
    const result = dispose(state({ ends: [{ nodeId }] }), live({ upToDate: false }));
    assert.equal(result.disposition, 'hold-reconcile', nodeId);
  }
  assert.equal(dispose(state(), live({ pull: { merged: true, state: 'closed' } })).code, 'merged');
  assert.equal(dispose(state(), live({ pull: { headSha: 'c'.repeat(40) } })).code, 'head-changed');
  assert.equal(dispose(state(), live({ upToDate: false })).code, 'main-advanced');
  assert.equal(dispose(state(), live({ upToDate: false })).disposition, 'replace-candidate');
  const reopened = dispose(state(), live(), { current: false, rows: [{ contractId: 'C', section: 'product', current: false, reason: 'section-changed' }] });
  assert.equal(reopened.disposition, 'reopen-decision');
  assert.equal(reopened.next.role, 'contract-owner');
  const checks = dispose(state(), live({ checks: { state: 'failing', failing: ['ci'], pending: [] } }));
  assert.equal(checks.disposition, 'refresh-evidence');
  assert.equal(checks.next.role, 'principal-engineer', 'a failing check is engineering work, not an owner question');
});

test('refresh bookkeeping: one active refresh, fenced epochs, backoff and a bounded repair budget', t => {
  let clock = at();
  const now = () => clock;
  const store = refreshStore(driftRepo(t).project, { now });
  const subject = { repository, pullNumber: 7 };
  const head = 'a'.repeat(40), target = 'b'.repeat(40);
  const first = store.update(subject, (record, log) => claim(record, log, { now, runId: 'r1', headSha: head, targetSha: target }));
  assert.equal(first.ok, true);
  const second = store.update(subject, (record, log) => claim(record, log, { now, runId: 'r2', headSha: head, targetSha: target }));
  assert.deepEqual([second.ok, second.reason], [false, 'in-progress'], 'one active refresh per PR');
  const moved = store.update(subject, (record, log) => claim(record, log, { now, runId: 'r1', headSha: head, targetSha: 'f'.repeat(40) }));
  assert.equal(moved.reason, 'in-progress');
  clock = at(11);
  const taken = store.update(subject, (record, log) => claim(record, log, { now, runId: 'r2', headSha: head, targetSha: target }));
  assert.equal(taken.ok, true, 'an expired lease can be taken over');
  assert.equal(taken.token.epoch, first.token.epoch + 1);
  const stale = store.update(subject, (record, log) => release(record, log, first.token, { event: 'late' }));
  assert.equal(stale, false, 'a writer holding an old epoch changes nothing');

  const key = failureKey({ repository, pullNumber: 7, kind: 'conflict', paths: ['src/app.mjs'] });
  const seen = store.update(subject, (record, log) => recordFailure(record, log, taken.token, { key, kind: 'conflict', headSha: head, at: now() }));
  assert.deepEqual([seen.attempts, seen.escalated], [0, false], 'first sight spends nothing');
  const again = store.update(subject, (record, log) => recordFailure(record, log, taken.token, { key, kind: 'conflict', headSha: head, at: now() }));
  assert.equal(again.attempts, 0, 'the same failure on the same head is one observation');
  const blocked = store.update(subject, (record, log) => claim(record, log, { now, runId: 'r3', headSha: head, targetSha: target }));
  assert.equal(blocked.reason, 'backoff');
  clock = at(30);
  const spend = (headSha, spendFlag = true) => store.update(subject, (record, log) =>
    recordFailure(record, log, { epoch: 0, generation: 0 }, { key, kind: 'conflict', headSha, at: now(), spend: spendFlag }));
  assert.equal(spend('c'.repeat(40)).attempts, 1);
  assert.equal(spend('c'.repeat(40)).attempts, 1, 'a repeated report of one failed repair is not a second attempt');
  const last = spend('d'.repeat(40));
  assert.equal(last.attempts, maxRepairAttempts);
  assert.equal(last.escalated, true);
  const closed = store.update(subject, (record, log) => claim(record, log, { now, runId: 'r4', headSha: head, targetSha: target }));
  assert.equal(closed.reason, 'escalated', 'identical attempts stop at the limit');
  assert.equal(closed.escalation.owner, 'integration-owner');
  assert.throws(() => store.update(subject, (record, log) => clearEscalation(record, log, { reason: ' ', at: now() })), /reason/);
  store.update(subject, (record, log) => clearEscalation(record, log, { reason: 'Owner fixed the generator', at: now(), by: 'local-owner', confirmationDigest: 'a'.repeat(64) }));
  const reopened = store.update(subject, (record, log) => claim(record, log, { now, runId: 'r5', headSha: head, targetSha: target }));
  assert.equal(reopened.ok, true);
});

test('new target commits supersede stale work without spending the repair budget, and races escalate', t => {
  let clock = at();
  const now = () => clock;
  const later = minutes => { clock = new Date(clock.getTime() + minutes * 60_000); };
  const store = refreshStore(driftRepo(t).project, { now });
  const subject = { repository, pullNumber: 9 };
  const head = 'a'.repeat(40);
  const key = failureKey({ repository, pullNumber: 9, kind: 'conflict', paths: ['x'] });
  for (const target of ['1', '2', '3', '4'].map(c => c.repeat(40))) {
    later(90);
    const claimed = store.update(subject, (record, log) => claim(record, log, { now, runId: 'r', headSha: head, targetSha: target }));
    assert.equal(claimed.ok, true);
    const result = store.update(subject, (record, log) => recordFailure(record, log, claimed.token, { key, kind: 'conflict', headSha: head, at: now() }));
    assert.equal(result.attempts, 0);
  }
  assert.equal(store.peek(subject).escalation, null);
  let outcome;
  for (let i = 0; i < maxRaceLosses; i++) {
    later(90);
    const claimed = store.update(subject, (record, log) => claim(record, log, { now, runId: 'r', headSha: head, targetSha: String(i + 5).repeat(40) }));
    outcome = store.update(subject, (record, log) => recordRaceLoss(record, log, claimed.token, { headSha: head, at: now() }));
  }
  assert.equal(outcome.escalated, true);
  assert.equal(store.peek(subject).escalation.code, 'refresh-starved');
  assert.equal(store.peek(subject).history.length <= 50, true);
});

test('a successor identity is stable per predecessor, head, base and scope', () => {
  const state = { graphId: 'verification', graphVersion: '0.1.12', inputs: { contract_pins: [{ contractId: 'C', section: 'product', commit: 'a'.repeat(40) }],
    verification_scope: { id: 's', version: '1', expectedScenarios: ['BDD-1'], dimensions: [] } } };
  const scope = scopeDigest(state);
  const id = successorRunId({ predecessorRunId: 'p', headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40), scope, kind: 'sync' });
  assert.equal(id, successorRunId({ predecessorRunId: 'p', headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40), scope, kind: 'sync' }));
  assert.notEqual(id, successorRunId({ predecessorRunId: 'p', headSha: 'a'.repeat(40), baseSha: 'c'.repeat(40), scope, kind: 'sync' }));
  assert.notEqual(id, successorRunId({ predecessorRunId: 'p', headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40), scope, kind: 'repair' }));
  assert.notEqual(scope, scopeDigest({ ...state, inputs: { ...state.inputs, verification_scope: { ...state.inputs.verification_scope, expectedScenarios: ['BDD-2'] } } }));
});

test('observation records bind source, subject, capture, expiry and verifier, and detect tampering', t => {
  const repo = driftRepo(t);
  const head = repo.pull();
  let clock = at();
  const ctx = observationContext({ project: repo.project, hostFacts: { repository: repo.adapter, now: () => clock, fetch: false } });
  const observed = observePullRequest(ctx, { repository, pullNumber: 7, headSha: head });
  assert.equal(observed.upToDate, true);
  assert.deepEqual(observed.records.map(record => record.kind), ['repository-pull', 'repository-branch', 'repository-checks', 'git-ancestry']);
  for (const record of observed.records) {
    assert.equal(record.verifier, verifierId);
    assert.equal(record.version, 1);
    assert.equal(record.capturedAt, at().toISOString());
    assert.ok(record.source.type && record.subject && record.digest);
    assert.equal(checkObservation(record, { now: at(5) }).ok, true);
  }
  const [record] = observed.records;
  assert.equal(checkObservation(record, { now: at(11) }).reason, 'expired');
  assert.equal(checkObservation({ ...record, facts: { ...record.facts, headSha: 'f'.repeat(40) } }, { now: at(1) }).reason, 'digest-mismatch');
  assert.equal(checkObservation({ ...record, verifier: 'other@9' }, { now: at(1) }).reason, 'unsupported-verifier');
  assert.equal(checkObservation(undefined).reason, 'missing');
});

test('contract pins are published and current only when committed files say so', t => {
  const repo = driftRepo(t);
  repo.pull();
  const ctx = observationContext({ project: repo.project, hostFacts: { repository: repo.adapter, fetch: false } });
  const tip = { sha: repo.rev('main'), ref: 'main', source: { type: 'git-ref' } };
  const pins = repo.pins(repo.pin);
  const fresh = observeContractPins(ctx, pins, tip);
  assert.deepEqual([fresh.published, fresh.current], [true, true]);
  const later = repo.advance('Unrelated', { 'docs/x.md': 'x\n' });
  assert.equal(observeContractPins(ctx, pins, { ...tip, sha: later }).current, true, 'an unrelated commit leaves the pin current');
  const changed = repo.advance('Technical change', { [repo.folder + '/technical/design.md']: '# Design v2\n' });
  const result = observeContractPins(ctx, pins, { ...tip, sha: changed });
  assert.equal(result.current, false);
  assert.deepEqual(result.rows.map(row => [row.section, row.current, row.reason]), [['product', true, undefined], ['technical', false, 'section-changed']]);
  repo.git('checkout', '-q', '-b', 'side', repo.pin);
  const unmerged = repo.commit('Unmerged contract edit', { [repo.folder + '/product/spec.md']: '# Orders v2\n' });
  repo.git('checkout', '-q', 'main');
  const row = observeContractPins(ctx, [{ ...pins[0], commit: unmerged }], tip).rows[0];
  assert.deepEqual([row.published, row.current, row.reason], [false, false, 'not-merged']);
  assert.throws(() => observeContractPins(ctx, [{ ...pins[0], contractId: 'PRC-999999999999' }], tip),
    error => error instanceof HostEvidenceError && error.blocker.code === 'contract-index-unavailable' && error.blocker.operator === 'contract owner');
});

test('observed claims merge with agent claims but never yield to a contradicting one', () => {
  const observedClaims = { currentPull: true, headSha: 'a'.repeat(40), pullSnapshot: { headSha: 'a'.repeat(40), upToDate: true, checksPassed: true } };
  assert.deepEqual(mergeClaims({ reviewIndependence: true, pullSnapshot: { authorAgentId: 'dev' } }, observedClaims), {
    reviewIndependence: true, currentPull: true, headSha: 'a'.repeat(40),
    pullSnapshot: { authorAgentId: 'dev', headSha: 'a'.repeat(40), upToDate: true, checksPassed: true } });
  assert.deepEqual(mergeClaims({ currentPull: true }, observedClaims).currentPull, true);
  assert.throws(() => mergeClaims({ currentPull: false }, observedClaims), /conflicts with the host observation/);
  assert.throws(() => mergeClaims({ headSha: 'b'.repeat(40) }, observedClaims), /headSha/);
  assert.throws(() => mergeClaims({ pullSnapshot: { checksPassed: false } }, observedClaims), /pullSnapshot\.checksPassed/);
});

test('observed steps are exact and exclude the legacy exemptions', () => {
  const verification = version => ({ id: 'verification', version });
  assert.deepEqual(observedRequirement(verification('0.1.12'), 'g5', 'decide').claims, ['currentContracts', 'currentPull', 'headSha', 'pullSnapshot']);
  assert.equal(observedRequirement(verification('0.1.12'), 'g5', 'submit'), null);
  assert.equal(observedRequirement(verification('0.1.7'), 'acceptance-gate', 'decide'), null, 'version 0.1.7 acceptance needs no attested head');
  assert.ok(observedRequirement(verification('0.1.12'), 'request-merge', 'submit').upToDate);
  assert.equal(observedRequirement(verification('0.1.12'), 'acceptance-gate', 'decide').upToDate, undefined,
    'an earlier gate does not fail merely because the target moved');
  assert.equal(observedRequirement({ id: 'code-delivery', version: '0.1.0' }, 'collect-delivery-evidence', 'submit'), null);
  assert.ok(observedRequirement({ id: 'code-delivery', version: '0.1.1' }, 'collect-delivery-evidence', 'submit'));
  assert.equal(observedRequirement({ id: 'implementation', version: '0.1.14' }, 'g5', 'decide'), null);
});

test('a missing capability is a blocker naming what is missing and who can supply it', t => {
  const repo = driftRepo(t);
  const head = repo.pull();
  const blocked = (hostFacts, expected) => {
    const ctx = observationContext({ project: repo.project, hostFacts: { fetch: false, ...hostFacts }, env: hostFacts.env ?? {} });
    assert.throws(() => observePullRequest(ctx, { repository, pullNumber: 7, headSha: head }), error => {
      assert.ok(error instanceof HostEvidenceError);
      assert.equal(error.blocker.code, expected);
      assert.ok(error.blocker.capability && error.blocker.operator && error.blocker.resume);
      assert.match(error.message, /^evidence_blocked: /);
      return true;
    });
  };
  blocked({ env: { POLYFORGE_REPOSITORY_ADAPTER: 'none' } }, 'repository-adapter-not-configured');
  blocked({ env: { POLYFORGE_REPOSITORY_ADAPTER: 'bogus' } }, 'repository-invalid-config');
  const refuse = code => ({ ...repo.adapter, pull() { throw new RepositoryAdapterError(code, 'refused'); } });
  blocked({ repository: refuse('unauthenticated') }, 'repository-unauthenticated');
  blocked({ repository: refuse('forbidden') }, 'repository-forbidden');
  const missingCommits = driftRepo(t);
  missingCommits.pull();
  missingCommits.facts.head = 'e'.repeat(40);
  const ctx = observationContext({ project: missingCommits.project, hostFacts: { repository: missingCommits.adapter, fetch: false } });
  assert.throws(() => observePullRequest(ctx, { repository, pullNumber: 7, headSha: missingCommits.facts.head }),
    error => error.blocker?.code === 'commits-unavailable');
});

test('verification and merge submission recheck the live target, readiness and compatibility basis', t => {
  const repo = driftRepo(t);
  const headSha = repo.pull();
  const pr = { repository, pullNumber: 7, headSha };
  const state = { inputs: { contract_pins: repo.pins(repo.pin), pr_head: pr }, artifacts: {} };
  const read = (patch = {}, node = 'request-merge') => {
    const adapter = { ...repo.adapter, pull: input => ({ ...repo.adapter.pull(input), ...patch }) };
    const ctx = observationContext({ project: repo.project, hostFacts: { repository: adapter } });
    return collectClaims(ctx, state, { id: 'verification', version: '0.1.12' }, node, node === 'g5' ? 'decide' : 'submit');
  };
  assert.equal(read({}, 'g5').claims.pullSnapshot.checksPassed, true);
  for (const checks of ['failing', 'pending', 'none']) {
    repo.facts.checks = checks;
    assert.throws(() => read(), /merge-not-ready/);
  }
  repo.facts.checks = 'passing';
  assert.throws(() => read({ draft: true }), /merge-not-ready/);
  assert.throws(() => read({ baseRef: 'release' }), /target-mismatch/);
  assert.throws(() => read({ baseRef: 'release' }, 'g5'), /target-mismatch/);
  state.artifacts.modernize_report = { value: { headSha, baseBranch: 'main', baseSha: headSha, mergeBaseSha: headSha } };
  assert.throws(() => read(), /basis-changed/);
});

test('delivery requires independently verified decision and QA identifiers as well as current pins', t => {
  const repo = driftRepo(t);
  const headSha = repo.pull();
  repo.git('merge', '--ff-only', headSha);
  Object.assign(repo.facts, { open: false, merged: true, mergeCommit: headSha, target: headSha });
  const ctx = observationContext({ project: repo.project, hostFacts: { repository: repo.adapter } });
  const request = { repository, pullNumber: 7, headSha, decisionId: 'approved', manifest: { id: 'qa', revisionId: '1' } };
  const state = { inputs: { contract_pins: repo.pins(repo.pin), implementation_merge_request: request } };
  const receipt = { repository, pullNumber: 7, headSha, decisionId: 'approved', manifestId: 'qa', revisionId: '1', mergeCommitSha: headSha };
  const read = proof => collectClaims(ctx, state, { id: 'code-delivery', version: '0.1.1' }, 'collect-delivery-evidence', 'submit', proof);
  assert.throws(() => read(), /receipt-binding-missing/);
  assert.throws(() => read({ ...receipt, revisionId: '2' }), /receipt-binding-missing/);
  assert.equal(read(receipt).claims.mergeReceiptVerified, true);
  repo.advance('New contract', { [repo.folder + '/technical/design.md']: 'v2' });
  assert.throws(() => read(receipt), /contracts-changed/);
});

test('an environment-selected executable cannot attest to repository facts', () => {
  const ctx = observationContext({ project: process.cwd(), env: { POLYFORGE_REPOSITORY_ADAPTER: 'command',
    POLYFORGE_REPOSITORY_COMMAND: process.execPath } });
  assert.throws(() => ctx.adapter('live PR'), /untrusted-observer/);
});

test('GitHub status pagination cannot hide a failure beyond the first page', () => {
  const sha = 'a'.repeat(40);
  const run = (_, args) => {
    const url = args.at(-1);
    const reply = url.includes('check-runs') ? { check_runs: [], total_count: 0 }
      : { sha, total_count: 101, state: 'failure', statuses: url.endsWith('page=1')
        ? Array.from({ length: 100 }, (_, i) => ({ context: String(i), state: 'success' }))
        : [{ context: 'late', state: 'failure' }] };
    return { status: 0, stdout: JSON.stringify(reply) };
  };
  const result = createGhRepositoryAdapter('.', { run }).checks({ repository, sha });
  assert.deepEqual([result.state, result.total, result.failing], ['failing', 101, ['late']]);
});

test('adapters normalize provider answers conservatively', () => {
  const pull = normalizePull({ number: 7, state: 'open', merged: false, head: { sha: 'a'.repeat(40), ref: 'pr', repo: { full_name: repository } },
    base: { ref: 'main', sha: 'b'.repeat(40), repo: { full_name: repository } }, changed_files: 3, mergeable: null }, { repository, pullNumber: 7 });
  assert.deepEqual([pull.headSha, pull.baseRef, pull.merged, pull.mergeCommitSha, pull.changedFiles], ['a'.repeat(40), 'main', false, null, 3]);
  assert.throws(() => normalizePull({ number: 8, state: 'open', head: { sha: 'a'.repeat(40) }, base: { ref: 'main' } }, { repository, pullNumber: 7 }), /unexpected PR/);
  assert.equal(normalizeChecks([], { statuses: [] }).state, 'none', 'no checks is not a pass');
  assert.equal(normalizeChecks([{ name: 'a', status: 'completed', conclusion: 'success' }, { name: 'b', status: 'completed', conclusion: 'skipped' }], {}).state, 'passing');
  assert.equal(normalizeChecks([{ name: 'a', status: 'in_progress' }], {}).state, 'pending');
  assert.deepEqual(normalizeChecks([{ name: 'a', status: 'completed', conclusion: 'failure' }, { name: 'b', status: 'completed', conclusion: 'weird' }], { statuses: [{ context: 'c', state: 'error' }] }).failing, ['a', 'b', 'c']);
  assert.equal(resolveBranchWriter('.', { env: {} }), null, 'no writer is enabled implicitly');
  assert.equal(resolveRepositoryAdapter('.', { env: { POLYFORGE_REPOSITORY_ADAPTER: 'none' } }), null);
  assert.throws(() => resolveRepositoryAdapter('.', { adapter: { pull() {}, branch() {}, checks() {} } }), /read-only/);
  assert.throws(() => resolveBranchWriter('.', { env: { POLYFORGE_BRANCH_WRITER: 'command' } }), /POLYFORGE_BRANCH_WRITER_COMMAND/);
});

test('collecting claims for an unobserved step returns nothing', () => {
  assert.equal(collectClaims({}, {}, { id: 'verification', version: '0.1.12' }, 'modernize', 'submit'), null);
});
