// Real Portable engine runs of verification@0.1.12 carrying grooming work. Every decision is
// signed by a trust-file key, every observation by the project evidence attestor for that exact
// checkpoint, and every PE review receipt by a principal-engineer key. Nothing here calls the
// domain hook directly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as f from './helpers/grooming-fixture.mjs';
import * as d from './helpers/grooming-delivery-fixture.mjs';
import { foldLedger } from '../shared/adlc/runtime/grooming.mjs';
import { evaluations, recordPeReviewReceipt, resyncRun } from '../runtime/grooming-host.mjs';

const pull = { repository: 'org/shop', pullNumber: 7, headSha: f.HEAD };
const ended = result => result.ends.map(e => e.nodeId);

const applicability = { kind: 'standalone-maintenance', version: 1, productContracts: 'none', technicalContracts: 'none',
  visibility: 'private', behaviorChange: 'none', rationale: 'Unused private format helper' };
const inventory = (commitSha, extra = {}) => ({ kind: 'contract-inventory', version: 1, projectId: 'shop',
  repository: pull.repository, commitSha, observedAt: d.issued(), complete: true, sections: ['product', 'technical'],
  sources: ['project contract registry', 'repository contract index'], product: [], technical: [], ...extra });
const inventoryClaims = contractInventory => ({ standaloneMaintenance: { contractInventory } });

function admitStandalone(m, contract, observed, reviewed = observed) {
  return m.decide('admit-maintenance', 'pe', 'admit', ['maintenance_contract'], { contractDigest: f.groomingDigest(contract),
    standalone: { kind: 'standalone-maintenance-admission', version: 1, applicabilityDigest: f.groomingDigest(reviewed) } },
  observed && { claims: inventoryClaims(observed) });
}

function standaloneChange({ repository, pullNumber, headSha, changedPaths }, baselineSha, extra = {}) {
  return { kind: 'maintenance-change-observation', version: 1, repository, pullNumber, headSha, mergeBaseSha: baselineSha, targetSha: baselineSha,
    changedPaths, visibility: 'private', behaviorChange: 'none', contractImpact: { product: 'none', technical: 'none' },
    inventory: inventory(headSha), evidenceRefs: ['committed diff', 'dependency and behavior review'], observedAt: d.issued(), ...extra };
}

test('verification without grooming work keeps its ordinary path to the merge request', t => {
  const env = f.groomingProject(t);
  const other = { repository: 'org/shop', pullNumber: 9, headSha: 'e'.repeat(40) };
  const v = d.verificationRun(env, 'plain', { pull: other, handoff: null });
  v.start();
  d.verifyToG5(v, other);
  // G5 and the merge request need only the ordinary attested claims.
  d.g5(v, other, d.live(v, other));
  assert.deepEqual(ended(d.mergeRequest(v, other, d.live(v, other))), ['implementation-merge-requested']);
  assert.deepEqual(f.ledgerOf(env.project).events, []);
});

test('a maintenance cleanup reaches verification@0.1.12 only with the receipt rebuilt from its admitted run, then G5 and the merge request', t => {
  const env = d.deliver(t, { destination: 'maintenance-change' });
  const { m, candidate } = d.maintenanceToCandidate(env, { pull });
  const maintenance = f.readLocalRun(env.project, 'maint');
  const admission = f.lastDecision(env.project, 'maint', 'admit-maintenance');
  const receipt = { kind: 'maintenance-admission-receipt', version: 1, receiptId: 'maint:' + admission.id, maintenanceRunId: 'maint',
    admissionDecisionId: admission.id, contractDigest: candidate.contractDigest, handoffId: env.handoff.id, handoffDigest: f.groomingDigest(env.handoff),
    headSha: pull.headSha, repository: pull.repository, pullNumber: pull.pullNumber, acceptanceIds: ['AC-1'], regressionChecks: ['replay'], risk: 'low' };
  assert.equal(maintenance.active[0], 'verify-maintenance');
  const scenarios = ['AC-1', 'replay'];
  const start = (runId, options = {}) => d.verificationRun(env, runId, { pull, receipt, scenarios, ...options }).start();

  // The receipt must equal the one rebuilt from the maintenance run, for the exact candidate.
  assert.throws(() => start('widened', { receipt: { ...receipt, acceptanceIds: [] } }), /does not match the admitted maintenance run/);
  assert.throws(() => start('forged', { receipt: { ...receipt, maintenanceRunId: 'source' } }), /grooming_maintenance_unverified/);
  assert.throws(() => start('other-head', { pull: { ...pull, headSha: 'c'.repeat(40) } }), /admitted maintenance candidate head/);
  assert.throws(() => start('narrow', { scenarios: ['AC-1'] }), /every admitted acceptance ID and regression check: replay/);
  // Without the receipt, the maintenance handoff is not a verification handoff; without the
  // handoff, the candidate's pull request is already bound to grooming work.
  assert.throws(() => start('no-receipt', { receipt: undefined }), /grooming_handoff_destination/);
  assert.throws(() => start('no-handoff', { receipt: undefined, handoff: null }), /grooming_handoff_required/);

  const v = d.verificationRun(env, 'verify-m', { pull, receipt, scenarios });
  v.start();
  const admissions = foldLedger(f.ledgerOf(env.project)).admissions;
  assert.equal(admissions[receipt.receiptId].verificationRunId, 'verify-m');
  // One admission feeds one verification run.
  assert.throws(() => start('second'), /grooming_maintenance_admitted/);

  d.verifyToG5(v, pull);
  const observed = { ...d.live(v, pull), ...d.groomingObservation(pull.headSha) };
  recordPeReviewReceipt(env.project, d.peReceipt(env, 'pe2', pull));
  // G5 waits until verify-maintenance names this verification run.
  assert.throws(() => d.g5(v, pull, observed), /grooming_maintenance_unrouted/);
  assert.throws(() => m.decide('verify-maintenance', 'le', 'verification-requested', ['maintenance_contract'], { verificationRunRef: 'widened' }), /grooming_maintenance_unverified/);
  assert.deepEqual(ended(m.decide('verify-maintenance', 'le', 'verification-requested', ['maintenance_contract'], { verificationRunRef: 'verify-m' })),
    ['maintenance-verification-requested']);

  // Ordinary G5 rules still apply: the owner signs, and the attestor observes this exact head.
  assert.throws(() => d.g5(v, pull, { ...observed, headSha: 'c'.repeat(40) }), /exact attested head/);
  assert.throws(() => v.decide('g5', 'cto', 'accept', ['merge_evidence', 'verification_manifest'], { claims: observed,
    supportingEvidence: { merge_evidence: { ref: 'verify-head/verification_manifest' } } }), /exact G5 decision by the human owner/);
  assert.throws(() => d.g5(v, pull, d.live(v, pull)), /evidence attestor must sign/);
  assert.throws(() => d.g5(v, pull, { ...d.live(v, pull), ...d.groomingObservation(pull.headSha, { evidence: { flagChanged: true } }) }), /reopen-finding/);
  assert.throws(() => d.g5(v, pull, { ...d.live(v, pull), ...d.groomingObservation(pull.headSha, { risk: 'medium' }) }), /Risk rose to medium/);
  assert.equal(d.g5(v, pull, observed).active[0], 'request-merge');

  // The merge request never reuses the G5 observation, and observes the same head again.
  assert.throws(() => d.mergeRequest(v, pull, d.live(v, pull)), /merge request needs its own observation/);
  // Not even when the merge request carries no attestation of its own: the G5 record's signed
  // claims are never read in its place.
  assert.throws(() => d.mergeRequest(v, pull, undefined), /merge request needs its own observation/);
  assert.throws(() => d.mergeRequest(v, pull, { ...d.live(v, pull), ...d.groomingObservation('c'.repeat(40)) }), /Verified risk evidence for this head/);
  assert.throws(() => d.mergeRequest(v, pull, { ...d.live(v, pull), ...d.groomingObservation(pull.headSha, { evidence: { newCallers: ['billing'] } }) }), /reopen-finding/);
  assert.deepEqual(ended(d.mergeRequest(v, pull, { ...d.live(v, pull), ...d.groomingObservation(pull.headSha) })), ['implementation-merge-requested']);

  // The ledger records the maintenance run, the verification run and one binding of the PR.
  const ledger = foldLedger(f.ledgerOf(env.project));
  const receipts = Object.values(ledger.handoffs).flatMap(h => h.receipts).map(r => [r.runId, r.graphId]);
  assert.deepEqual(receipts, [['maint', 'maintenance-change'], ['verify-m', 'verification']]);
  assert.equal(ledger.prBindings['org/shop#7'].handoffId, env.handoff.id);
  // Repairing the ledger from the checkpoints appends nothing new.
  for (const runId of ['maint', 'verify-m']) assert.deepEqual(resyncRun(env.project, runId).flatMap(r => r.appended), []);
});

test('a held maintenance run admits no verification', t => {
  const env = d.deliver(t, { destination: 'maintenance-change' });
  const m = env.runner('maint-return');
  m.start('maintenance-change', { grooming_handoff: env.handoff });
  const contract = d.maintenanceContract(env.handoff);
  m.submit('prepare-maintenance', 'le', { maintenance_contract: f.art(contract) });
  assert.deepEqual(ended(m.decide('admit-maintenance', 'pe', 'hold', ['maintenance_contract'])), ['maintenance-held']);
  const receipt = { kind: 'maintenance-admission-receipt', maintenanceRunId: 'maint-return' };
  assert.throws(() => d.verificationRun(env, 'verify-held', { pull, receipt, scenarios: ['AC-1', 'replay'] }).start(), /grooming_maintenance_inactive/);
});

test('standalone maintenance uses signed inventories, independent PE admission and observed scope through exact G5 and the merge request', t => {
  const env = d.deliver(t, { destination: 'maintenance-change' });
  const m = env.runner('standalone');
  m.start('maintenance-change', { grooming_handoff: env.handoff });
  const contract = d.maintenanceContract(env.handoff, { applicability });
  assert.throws(() => m.submit('prepare-maintenance', 'le', { maintenance_contract: f.art({ ...contract, changeKind: 'compatible-api-replacement' }) }),
    /standalone_maintenance_not_applicable/);
  m.submit('prepare-maintenance', 'le', { maintenance_contract: f.art(contract) });

  const baseline = inventory(f.BASE);
  const admit = (observed, reviewed) => admitStandalone(m, contract, observed, reviewed);
  assert.throws(() => admit(undefined, baseline), /standalone_maintenance_evidence_missing/);
  assert.throws(() => admit({ ...baseline, complete: false }), /standalone_maintenance_evidence_incomplete/);
  assert.throws(() => admit({ ...baseline, product: [{ contractId: 'checkout' }] }), /standalone_maintenance_not_applicable.*checkout/);
  assert.throws(() => admit(baseline, { ...baseline, sources: ['other registry'] }), /approve the standalone path for the observed contract inventory/);
  admit(baseline);

  const admission = f.lastDecision(env.project, 'standalone', 'admit-maintenance');
  const candidate = { ...pull, admissionReceipt: admission.id, contractDigest: f.groomingDigest(contract),
    changedPaths: ['src/upload/format.mjs'], checks: [{ id: 'replay', result: 'pass' }] };
  const claims = (extra, target) => ({ standaloneMaintenance: { contractInventory: inventory(f.BASE, target), change: standaloneChange(candidate, f.BASE, extra) } });
  const implement = (observed, recorded = candidate) =>
    m.submit('implement-maintenance', 'le', { maintenance_candidate: f.art(recorded) }, undefined, observed);
  assert.throws(() => m.submit('implement-maintenance', 'le', { maintenance_candidate: f.art(candidate) }, 'session-pe-admit-maintenance', claims()),
    /Maintenance admission must be independent/);
  assert.throws(() => implement(undefined), /standalone_maintenance_evidence_missing/);
  assert.throws(() => implement(claims({ changedPaths: ['src/upload/other.mjs'] })), /recorded diff differs from the observed diff/);
  assert.throws(() => implement(claims(), { ...candidate, changedPaths: ['src/upload/public/api.mjs'] }), /Scope expansion/);
  assert.throws(() => implement(claims({ behaviorChange: 'changed' })), /standalone_maintenance_not_applicable.*behavior change/);
  assert.throws(() => implement(claims({ visibility: 'public' })), /standalone_maintenance_not_applicable.*private/);
  assert.throws(() => implement(claims({ contractImpact: { product: 'none', technical: 'changed' } })), /standalone_maintenance_not_applicable.*contract impact/);
  implement(claims());

  const { maintenance_admission_receipt: receipt, standalone_maintenance_admission: standalone } = m.inspect();
  assert.equal(standalone.admissionDecisionId, admission.id);
  assert.equal(standalone.contractDigest, candidate.contractDigest);
  const verification = (id, options = {}) => d.verificationRun(env, id, { pull, receipt, scenarios: ['AC-1', 'replay'], startClaims: claims(),
    extraInputs: { contract_pins: [], standalone_maintenance_admission: standalone }, ...options });
  assert.throws(() => verification('missing-marker', { extraInputs: { contract_pins: [] } }).start(), /standalone_maintenance_admission must be a versioned/);
  assert.throws(() => verification('forged-marker', { extraInputs: { contract_pins: [],
    standalone_maintenance_admission: { ...standalone, changedPaths: [] } } }).start(), /does not match the admitted maintenance run/);
  assert.throws(() => verification('with-pins', { extraInputs: { standalone_maintenance_admission: standalone } }).start(), /requires empty contract_pins/);
  assert.throws(() => verification('missing-start-inventory', { startClaims: {} }).start(), /standalone_maintenance_evidence_missing/);
  assert.throws(() => verification('contract-appeared', { startClaims: claims({ inventory: inventory(pull.headSha, { technical: ['shop'] }) }) }).start(),
    /standalone_maintenance_not_applicable/);

  const v = verification('verify-standalone');
  v.start();
  d.verifyToG5(v, pull);
  m.decide('verify-maintenance', 'le', 'verification-requested', ['maintenance_contract'], { verificationRunRef: v.opts.runId });
  recordPeReviewReceipt(env.project, d.peReceipt(env, 'pe2', pull));
  const live = { ...d.live(v, pull), ...d.groomingObservation(pull.headSha) };
  assert.throws(() => d.g5(v, pull, live), /standalone_maintenance_evidence_missing/);
  assert.throws(() => d.g5(v, pull, { ...live, ...claims({ targetSha: 'e'.repeat(40) }) }), /current target and candidate merge base/);
  assert.throws(() => d.g5(v, pull, { ...live, ...claims({ observedAt: d.issued(25 * 60) }) }), /standalone_maintenance_evidence_stale/);
  assert.equal(d.g5(v, pull, { ...live, ...claims() }).active[0], 'request-merge');
  assert.throws(() => d.mergeRequest(v, pull, live), /standalone_maintenance_evidence_missing/);
  assert.throws(() => d.mergeRequest(v, pull, { ...live, ...claims({}, { product: ['shop'] }) }), /standalone_maintenance_not_applicable/);
  assert.deepEqual(ended(d.mergeRequest(v, pull, { ...live, ...claims() })), ['implementation-merge-requested']);
  assert.deepEqual(v.state().artifacts.implementation_merge_request.value.contract_pins, []);
});

const localContractBlock = detail => new RegExp('standalone_maintenance_not_applicable: This project has contracts: ' + RegExp.escape(detail) + '\\.');

const pinnedRuns = [
  { name: 'product', pins: [d.contractPins[0]], start: (env, runId, pins) => env.runner(runId).start('technical-design',
    { contract_pins: pins, versioned_requirement: { id: 'REQ-1', version: '1' } }) },
  { name: 'product and technical', pins: d.contractPins, start: (env, runId) => d.verificationRun(env, runId,
    { pull: { ...pull, pullNumber: 9 }, handoff: null }).start() },
];

for (const { name, pins, start } of pinnedRuns) {
  test(`local ${name} contract pins block standalone admission with a signed empty inventory`, t => {
    const env = d.deliver(t, { destination: 'maintenance-change' });
    const m = env.runner('standalone');
    m.start('maintenance-change', { grooming_handoff: env.handoff });
    const contract = d.maintenanceContract(env.handoff, { applicability });
    m.submit('prepare-maintenance', 'le', { maintenance_contract: f.art(contract) });

    start(env, 'contracted', pins);
    assert.deepEqual(f.readLocalRun(env.project, 'contracted').inputs.contract_pins, pins);

    assert.throws(() => admitStandalone(m, contract, inventory(contract.baselineSha)),
      localContractBlock(`run contracted pins ${pins.map(pin => `${pin.contractId}/${pin.section}`).join(', ')}`));
    assert.deepEqual(f.readLocalRun(env.project, m.opts.runId).active, ['admit-maintenance']);
  });
}

const contractIndex = 'knowledge/contracts/INDEX.json';

function temporaryGitProject(t) {
  const env = f.groomingProject(t);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args],
    { cwd: env.project, encoding: 'utf8' }).trim();
  git('init', '-q');
  const commitIndex = () => {
    const indexPath = join(env.project, contractIndex);
    mkdirSync(dirname(indexPath), { recursive: true });
    writeFileSync(indexPath, '{}\n');
    git('add', '--', contractIndex);
    git('commit', '-q', '-m', 'Record the contract index');
    return git('rev-parse', 'HEAD');
  };
  return { env, git, commitIndex };
}

test('a committed contract index at the audit baseline blocks standalone maintenance preparation', t => {
  const { env, git, commitIndex } = temporaryGitProject(t);
  const baselineSha = commitIndex();
  git('rm', '-q', '--', contractIndex);
  git('commit', '-q', '-m', 'Remove the contract index from the current tree');

  const { handoff } = d.deliver(t, { env, baselineSha, destination: 'maintenance-change' });
  const m = env.runner('standalone');
  m.start('maintenance-change', { grooming_handoff: handoff });
  const contract = d.maintenanceContract(handoff, { baselineSha, applicability });
  assert.throws(() => m.submit('prepare-maintenance', 'le', { maintenance_contract: f.art(contract) }, undefined, inventoryClaims(inventory(baselineSha))),
    localContractBlock(`${contractIndex} is committed at ${baselineSha} in ${pull.repository}`));
  assert.deepEqual(f.readLocalRun(env.project, m.opts.runId).active, ['prepare-maintenance']);
});

test('a committed contract index at the PR head blocks standalone implementation with a signed empty inventory', t => {
  const { env, git, commitIndex } = temporaryGitProject(t);
  git('commit', '-q', '--allow-empty', '-m', 'Baseline without a contract index');
  const baselineSha = git('rev-parse', 'HEAD');
  const { handoff } = d.deliver(t, { env, baselineSha, destination: 'maintenance-change' });
  const m = env.runner('standalone');
  m.start('maintenance-change', { grooming_handoff: handoff });
  const contract = d.maintenanceContract(handoff, { baselineSha, applicability, allowedPaths: [contractIndex] });
  m.submit('prepare-maintenance', 'le', { maintenance_contract: f.art(contract) });
  const baseline = inventory(baselineSha);
  admitStandalone(m, contract, baseline);
  const admission = f.lastDecision(env.project, m.opts.runId, 'admit-maintenance');

  const headSha = commitIndex();
  // The index can only be found in the commit, since it is absent from the working tree.
  unlinkSync(join(env.project, contractIndex));
  const candidate = { ...pull, headSha, admissionReceipt: admission.id, contractDigest: f.groomingDigest(contract),
    changedPaths: [contractIndex], checks: [{ id: 'replay', result: 'pass' }] };
  const claims = { standaloneMaintenance: { contractInventory: baseline, change: standaloneChange(candidate, baselineSha) } };
  assert.throws(() => m.submit('implement-maintenance', 'le', { maintenance_candidate: f.art(candidate) }, undefined, claims),
    localContractBlock(`${contractIndex} is committed at ${headSha} in ${pull.repository}`));
  assert.deepEqual(f.readLocalRun(env.project, m.opts.runId).active, ['implement-maintenance']);
});

test('ordinary verification still needs contract pins when no standalone maintenance run admitted it', t => {
  const env = f.groomingProject(t);
  assert.throws(() => d.verificationRun(env, 'no-pins', { pull, handoff: null, extraInputs: { contract_pins: [] } }).start(),
    /Expected contract_pins with contract IDs/);
  assert.throws(() => d.verificationRun(env, 'standalone-without-handoff', { pull, handoff: null,
    extraInputs: { contract_pins: [], standalone_maintenance_admission: { kind: 'standalone-maintenance-admission', version: 1 } } }).start(),
    /standalone_maintenance_admission needs its grooming_handoff/);
});

test('an approval that expires after G5 blocks the merge request; stale or changed evidence blocks G5', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-18T09:00:00Z') });
  const env = d.deliver(t, { destination: 'verification' });
  const v = d.verificationRun(env, 'verify-exp', { pull });
  v.start();
  d.verifyToG5(v, pull);
  recordPeReviewReceipt(env.project, d.peReceipt(env, 'pe2', pull));
  const stale = d.groomingObservation(pull.headSha);
  stale.groomingRevalidation.externalEvidence.observedAt = d.issued(25 * 60);
  assert.throws(() => d.g5(v, pull, { ...d.live(v, pull), ...stale }), /recorded hold/);
  d.g5(v, pull, { ...d.live(v, pull), ...d.groomingObservation(pull.headSha) });
  // Fifteen days later the remedy approval has expired. Resuming the run refuses the merge.
  t.mock.timers.tick(15 * 86_400_000);
  assert.throws(() => d.mergeRequest(v, pull, { ...d.live(v, pull), ...d.groomingObservation(pull.headSha) }), /grooming_approval_stale.*expired/);
});

test('a manual grooming origin needs a human PE receipt for the exact head at G5', t => {
  const env = d.deliver(t, { destination: 'verification', mode: 'manual' });
  const v = d.verificationRun(env, 'verify-manual', { pull });
  v.start();
  d.verifyToG5(v, pull);
  const observed = { ...d.live(v, pull), ...d.groomingObservation(pull.headSha) };
  assert.throws(() => recordPeReviewReceipt(env.project, d.peReceipt(env, 'pe2', pull)), /fresh human PE review/);
  recordPeReviewReceipt(env.project, d.peReceipt(env, 'hpe', { ...pull, headSha: 'c'.repeat(40) }));
  assert.throws(() => d.g5(v, pull, observed), /grooming_human_pe_receipt_missing/);
  recordPeReviewReceipt(env.project, d.peReceipt(env, 'hpe', pull));
  d.g5(v, pull, observed);
  assert.deepEqual(ended(d.mergeRequest(v, pull, observed)), ['implementation-merge-requested']);
});

const second = { repository: 'org/shop', pullNumber: 8, headSha: 'f'.repeat(40) };
const stage = (memberId, index, pr, extra = {}) => ({ memberId, stage: index, repository: pr.repository, pullNumber: pr.pullNumber, headSha: pr.headSha,
  compatibilityCheck: 'compat:' + memberId, rollbackRehearsal: 'rehearsal:' + memberId, ...extra });
const groupObservation = (overrides = {}) => ({ groupId: 'G-1', groupRevision: '1', groupPlanRef: 'plan:G-1', groupRisk: 'low', groupRevalidated: true,
  priorMergeUnknown: false, failures: [], receipts: [], stages: [stage('H-10', 1, pull), stage('H-11', 2, second)], ...overrides });
const merged = { memberId: 'H-10', repository: pull.repository, pullNumber: pull.pullNumber, groupRevision: '1', status: 'merged', mergeSha: '1'.repeat(40),
  intermediateVerified: true, verificationRef: 'intermediate:H-10' };

test('group inspection gives recovery in reverse stage order regardless of the plan array order', () => {
  const { stages } = groupObservation();
  const result = evaluations.group({ plan: { groupId: 'G-1', stages: [...stages].reverse() }, failures: [{ memberId: 'H-11' }] });
  assert.equal(result.action, 'recover');
  assert.deepEqual(result.recoveryOrder, ['H-11', 'H-10']);
});

test('group inspection holds for skipped stages and unknown merge results', () => {
  const plan = groupObservation();
  for (const receipts of [[{ ...merged, memberId: 'H-11' }], [{ ...merged, status: 'unknown' }]]) {
    assert.equal(evaluations.group({ plan, receipts, groupRevalidated: true }).action, 'hold-reconcile');
  }
  assert.equal(evaluations.group({ plan, priorMergeUnknown: true, groupRevalidated: true }).action, 'hold-reconcile');
});

test('an ordered group merges stage by stage on signed group observations and stops for good on an attested failure', t => {
  const env = d.deliver(t, { destination: 'verification', group: true, pulls: [7, 8] });
  const first = d.verificationRun(env, 'stage-1', { pull });
  const next = d.verificationRun(env, 'stage-2', { pull: second });
  first.start();
  next.start();
  for (const [v, pr] of [[first, pull], [next, second]]) {
    d.verifyToG5(v, pr);
    recordPeReviewReceipt(env.project, d.peReceipt(env, 'pe2', pr));
  }
  const at = (v, pr, group) => ({ ...d.live(v, pr), ...d.groomingObservation(pr.headSha, { group }) });

  // Without a signed observation of the whole group, or with an incomplete one, the stage blocks.
  assert.throws(() => d.g5(first, pull, at(first, pull)), /grooming_group_observation_missing/);
  assert.throws(() => d.g5(first, pull, at(first, pull, groupObservation({ groupRevalidated: false }))), /revalidate-group/);
  assert.throws(() => d.g5(first, pull, at(first, pull, groupObservation({ stages: [stage('H-10', 1, pull, { rollbackRehearsal: undefined }), stage('H-11', 2, second)] }))),
    /needs rollbackRehearsal/);
  assert.throws(() => d.g5(first, pull, at(first, pull, groupObservation({ priorMergeUnknown: true }))), /uncertain merge result/);
  // The second stage cannot go first.
  assert.throws(() => d.g5(next, second, at(next, second, groupObservation())), /not the next authorized delivery stage/);

  d.g5(first, pull, at(first, pull, groupObservation()));
  assert.throws(() => d.mergeRequest(first, pull, d.live(first, pull)), /merge request needs its own observation/);
  assert.deepEqual(ended(d.mergeRequest(first, pull, at(first, pull, groupObservation()))), ['implementation-merge-requested']);

  // The next stage needs the first merge and its verified intermediate state.
  assert.throws(() => d.g5(next, second, at(next, second, groupObservation({ receipts: [{ ...merged, intermediateVerified: false }] }))),
    /intermediate verification is missing/);
  d.g5(next, second, at(next, second, groupObservation({ receipts: [merged] })));
  // A failure attested before the merge write stops the group and is recorded once.
  assert.throws(() => d.mergeRequest(next, second, at(next, second, groupObservation({ receipts: [merged], failures: [{ memberId: 'H-10', reason: 'consumer error rate' }] }))),
    /grooming_group_failed.*recovery in order H-11, H-10/);
  const failures = f.ledgerOf(env.project).events.filter(e => e.record?.kind === 'group-failure');
  assert.deepEqual(failures.map(e => e.findingId), ['H-10', 'H-11']);
  // A later clean observation cannot clear it. Resuming needs fresh group review.
  assert.throws(() => d.mergeRequest(next, second, at(next, second, groupObservation({ receipts: [merged] }))), /grooming_group_failed.*fresh group review/);
});
