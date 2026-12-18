import { sign as nodeSign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as f from './helpers/grooming-fixture.mjs';
import { appendLedger, recordLedgerEvents } from '../runtime/grooming-host.mjs';
import { lintCi } from '../runtime/grooming-automation.mjs';
import {
  emptyLedger, appendLedgerEvent, foldLedger, groomingDigest, isPreventionActive, prBindingKey,
} from '../shared/adlc/runtime/grooming.mjs';
import {
  preparePreventionEvent, preventionSigningMessage, verifyPreventionRecord, checkPreventionExemption,
  patternScanAdapter, commandScanAdapter, validateRule,
} from '../runtime/grooming-prevention.mjs';

const projectId = 'shop';
const repository = 'org/shop';
const RULE = 'no-legacy-fetch-all';
const HOUR = 3_600_000;
const NOW = Date.now();
const at = hoursAgo => new Date(NOW - hoursAgo * HOUR).toISOString();
const now = at(0);

const ruleJson = (method = 'fetchAll') => JSON.stringify({ kind: 'polyforge-pattern-rule', version: 1, ruleId: RULE, message: 'Use fetchPage', forbidCall: { module: 'legacy-sdk', method } }, null, 2) + '\n';
const samples = {
  bad: "import legacy from 'legacy-sdk';\nexport function load(id) {\n  return legacy.fetchAll(id);\n}\n",
  lookalike: 'class Cache { fetchAll() { return []; } }\nconst legacy = new Cache();\nexport const items = () => legacy.fetchAll();\n',
  shim: "// legacy.fetchAll() was removed\nimport legacy from 'legacy-sdk';\nexport const note = 'legacy.fetchAll(is gone)';\nexport const load = id => legacy.fetchPage(id);\n",
};
const repoFiles = {
  'rules/no-legacy-fetch-all.json': ruleJson(),
  '.polyforge/lint.json': '{"rules":["rules/no-legacy-fetch-all.json"],"autofix":false}\n',
  '.github/workflows/prevention.yml': 'name: prevention\non: pull_request\njobs:\n  lint:\n    runs-on: ubuntu-latest\n    steps:\n      - run: node scan.mjs\n',
  'fixtures/bad.mjs': samples.bad, 'fixtures/lookalike.mjs': samples.lookalike, 'fixtures/shim.mjs': samples.shim,
};
const roles = { 'rules/no-legacy-fetch-all.json': 'rule', '.polyforge/lint.json': 'config', '.github/workflows/prevention.yml': 'ci',
  'fixtures/bad.mjs': 'fixture', 'fixtures/lookalike.mjs': 'fixture', 'fixtures/shim.mjs': 'fixture' };

function git(project, ...args) {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...args], { cwd: project, encoding: 'utf8' }).trim();
}
function writeAll(project, files) {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(project, name)), { recursive: true });
    writeFileSync(join(project, name), content);
  }
}
const commit = (project, message) => { git(project, 'add', '-A', '--', '.'); git(project, 'reset', '-q', '--', 'trust.json'); git(project, 'commit', '-q', '-m', message); return git(project, 'rev-parse', 'HEAD'); };

/** A temp git project with the rule delivered, a trust file and a ledger with the approved delivery. */
function scenario(t, { files = repoFiles, ruleId = RULE } = {}) {
  const env = f.groomingProject(t);
  const { project, keys } = env;
  git(project, 'init', '-q');
  writeAll(project, files);
  const installCommit = commit(project, 'install the lint rule');
  const signDoc = (kind, who, body) => {
    const doc = { ...body, keyId: who };
    return { ...doc, signature: nodeSign(null, Buffer.from(preventionSigningMessage(project, kind, doc)), keys[who]).toString('base64') };
  };
  let ledger = emptyLedger({ projectId, repository });
  const push = event => { ledger = appendLedgerEvent(ledger, { at: now, ...event }).ledger; };
  push({ type: 'handoff', eventId: 'handoff:src-1', workRef: 'src-1', record: { batchId: 'B-lint', destination: 'maintenance-change', starterRole: 'human-owner', workItem: 'WORK-1',
    prevention: { rules: [{ patternId: 'legacy-fetch-all', ruleId }], proposalsDigest: groomingDigest('prevention_proposals'),
      humanPeReviewRequired: false, risk: 'medium', decisions: [{ subjectDigest: groomingDigest('subject'), expiresAt: at(-24) }] } } });
  push({ type: 'pr-binding', eventId: 'pr:7', record: { repository, pullNumber: 7, workRef: 'src-1' } });
  const prepare = (event, when = now) => preparePreventionEvent(project, ledger, { type: 'prevention-status', ruleId, ...event }, when);
  const record = (event, when) => { const prepared = prepare(event, when); ledger = appendLedgerEvent(ledger, prepared).ledger; return prepared; };
  const state = () => foldLedger(ledger).prevention[ruleId];
  const base = (generation = 1, prev = null) => ({ projectId, repository, ruleId, generation, prev });

  const proposal = (overrides = {}, who = 'le') => signDoc('prevention-proposal', who, {
    kind: 'prevention-proposal', version: 1, projectId, repository, ruleId, generation: 1, patternId: 'legacy-fetch-all', findingIds: ['H-04', 'H-05', 'H-06'],
    standardRef: 'standards/sdk-migration.md#fetch-page', ruleKind: 'generated-rule', risk: 'medium', humanPeReviewRequired: false, executionId: 'le-run-1',
    preparedAt: at(5), proposalsDigest: groomingDigest('prevention_proposals'), scanner: { adapter: 'polyforge-pattern-scan' },
    ci: { checkName: 'prevention / lint', branch: 'main' }, exemptions: { requireOwner: true, requireExpiry: true, maxDays: 30 },
    rollback: { viable: true, owner: 'lead-engineer', steps: ['Revert the install commit', 'Remove the required check'] },
    files: Object.entries(files).map(([path, content]) => ({ path, role: roles[path], digest: groomingDigest(content) })),
    samples: {
      violating: [{ id: 'bad', path: 'fixtures/bad.mjs', content: files['fixtures/bad.mjs'], expect: [{ ruleId, line: 3 }] }],
      correct: [{ id: 'lookalike', path: 'fixtures/lookalike.mjs', content: files['fixtures/lookalike.mjs'] }, { id: 'shim', path: 'fixtures/shim.mjs', content: files['fixtures/shim.mjs'] }],
    }, ...overrides,
  });
  const approval = (prop, overrides = {}, who = 'pe', generation = 1, prev = null) => signDoc('prevention-approval', who, {
    kind: 'prevention-approval', version: 1, ...base(generation, prev), proposalDigest: groomingDigest(prop), patternId: prop.patternId, decision: 'approve',
    batchId: 'B-lint', approvalSubjectDigest: groomingDigest('subject'), peRisk: 'medium', executionId: 'pe-run-1', reviewedAt: at(4), ...overrides,
  });
  const proposalFiles = Object.entries(files).map(([path, content]) => ({ path, digest: groomingDigest(content) }));
  const install = (prop, prev, overrides = {}, generation = 1, who = 'observer') => signDoc('prevention-install', who, {
    kind: 'prevention-install', version: 1, ...base(generation, prev), proposalDigest: groomingDigest(prop), workRef: 'src-1', pullNumber: 7, mergeCommitSha: installCommit, merged: true,
    mergedAt: at(3), observedAt: at(3), evidenceRef: 'provider:pull/7', files: proposalFiles, installedBy: { id: 'le2', executionId: 'le2-run-1' }, ...overrides,
  });
  const ci = (prev, overrides = {}, generation = 1, tag = 'a') => signDoc('prevention-ci', 'observer', {
    kind: 'prevention-ci', version: 1, ...base(generation, prev), installCommitSha: installCommit, checkName: 'prevention / lint', evidenceRef: 'ci:' + tag, observedAt: at(2),
    protection: { branch: 'main', requiredChecks: ['prevention / lint'], enforceAdmins: true, bypassActors: [] },
    runs: {
      block: { runId: 'run-block-' + tag, headSha: 'c'.repeat(40), conclusion: 'failure', mergeBlocked: true, diagnostics: [{ ruleId, path: 'fixtures/bad.mjs', line: 3 }] },
      pass: { runId: 'run-pass-' + tag, headSha: 'd'.repeat(40), conclusion: 'success', mergeBlocked: false, diagnostics: [] },
      exempt: { runId: 'run-exempt-' + tag, headSha: 'e'.repeat(40), conclusion: 'success', exemptionId: 'EX-1', owner: 'lead-engineer', grantedAt: at(2), expiresAt: new Date(NOW + 10 * 24 * HOUR).toISOString() },
      rollback: { runId: 'run-rollback-' + tag, headSha: 'f'.repeat(40), conclusion: 'success', revertedCommitSha: installCommit },
    }, ...overrides,
  });
  const scan = (prev, overrides = {}, generation = 1, tag = 'a') => signDoc('prevention-scan', 'observer', {
    kind: 'prevention-scan', version: 1, ...base(generation, prev), installCommitSha: installCommit, adapter: { id: 'polyforge-pattern-scan' },
    ruleConfigDigest: groomingDigest(files['rules/no-legacy-fetch-all.json']), evidenceRef: 'scan:' + tag, observedAt: at(1.7),
    results: { violating: [{ id: 'bad', diagnostics: [{ ruleId, path: 'fixtures/bad.mjs', line: 3 }] }], correct: [{ id: 'lookalike', diagnostics: [] }, { id: 'shim', diagnostics: [] }] },
    baseline: { scope: ['src'], filesScanned: 12, unexpected: 0, evidenceRef: 'baseline:' + tag }, ...overrides,
  });
  const checks = Object.fromEntries(['approved', 'installed', 'ciBlocks', 'violationHit', 'correctClean', 'exemptionControl', 'rollbackControl'].map(k => [k, true]));
  const acceptance = (prev, overrides = {}, who = 'pe2', generation = 1) => signDoc('prevention-acceptance', who, {
    kind: 'prevention-acceptance', version: 1, ...base(generation, prev), installCommitSha: installCommit, ruleConfigDigest: groomingDigest(files['rules/no-legacy-fetch-all.json']),
    checks, executionId: 'pe2-run-1', evidenceRef: 'review:accept', reviewedAt: at(1), ...overrides,
  });
  const disposition = (action, prev, overrides = {}, who = 'pe2', generation = 1) => signDoc('prevention-disposition', who, {
    kind: 'prevention-disposition', version: 1, ...base(generation, prev), action, reason: 'false positives in generated code', owner: 'lead-engineer', evidenceRef: 'review:' + action,
    executionId: 'pe2-run-2', reviewedAt: at(0.5), revertRef: 'revert:abc', revisitCondition: 'after the generator is excluded', ...overrides,
  });
  const digestOf = () => state().chainDigest;

  /** Drive a rule to a stage by recording each verified transition. */
  function advance(stage, opts = {}) {
    const prop = opts.proposal ?? proposal();
    record({ transition: 'approve', evidence: { proposal: prop, approval: approval(prop, opts.approval) } });
    if (stage === 'approved') return prop;
    record({ transition: 'install', evidence: { install: install(prop, digestOf()) } });
    if (stage === 'installed') return prop;
    record({ transition: 'ci-verify', evidence: { ci: ci(digestOf()) } });
    if (stage === 'ci-verified') return prop;
    record({ transition: 'validate', evidence: { scan: scan(digestOf()) } });
    if (stage === 'validated') return prop;
    record({ transition: 'accept', evidence: { acceptance: acceptance(digestOf()) } });
    return prop;
  }
  return { ...env, files, installCommit, ruleId, proposal, approval, install, ci, scan, acceptance, disposition, prepare, record, state, advance, digestOf, signDoc, push,
    get ledger() { return ledger; }, set ledger(value) { ledger = value; } };
}

test('the Portable ledger verifies the entire rule chain and CI checks the installed files', t => {
  const s = scenario(t);
  s.advance('accepted');
  const key = { projectId, repository };
  appendLedger(s.project, key, s.ledger.events.filter(e => e.type !== 'prevention-status'), 0);
  const events = s.ledger.events.filter(e => e.type === 'prevention-status')
    .map(e => ({ type: e.type, ruleId: e.ruleId, transition: e.record.transition, evidence: e.record.evidence }));
  const submit = (...events) => recordLedgerEvents(s.project, { ...key, expectedRevision: f.ledgerOf(s.project).revision, events });
  assert.throws(() => submit({ type: 'prevention-status', ruleId: RULE, record: { status: 'active' } }), /bare prevention/);
  const exemption = { type: 'exemption', eventId: 'grant', exemptionId: 'grant', at: now,
    record: { owner: 'le', fingerprint: 'old', ruleId: RULE, grantedAt: now, expiresAt: at(-24) } };
  assert.throws(() => submit(exemption), /installation was verified/);
  assert.equal(submit(...events, exemption).appended.length, 6);
  assert.deepEqual(submit(...events).appended, []);
  assert.throws(() => submit({ ...exemption, eventId: 'too-long', record: { ...exemption.record, expiresAt: at(-24 * 31) } }), /30 days/);
  const scan = (kind, ruleIds) => lintCi(s.project, { ...key, scan: kind, ruleIds,
    expectedRevision: f.ledgerOf(s.project).revision, headSha: git(s.project, 'rev-parse', 'HEAD'),
    baseSha: s.installCommit, violations: [], baseViolations: [] });
  for (const kind of ['pr', 'full']) assert.throws(() => scan(kind, ['other']), /include active rules/);
  assert.equal(scan('partial', ['other']).scan, 'partial');
  assert.equal(scan('full', [RULE]).blocked, false);
  writeFileSync(join(s.project, '.polyforge/lint.json'), '{}\n');
  commit(s.project, 'Remove enforcement');
  assert.throws(() => scan('pr', [RULE]), /Recheck installed rule/);
});

test('a matching batch cannot substitute a different approved rule or review mode', t => {
  for (const change of [{ rules: [] }, { humanPeReviewRequired: true }, { risk: 'high' }, { proposalsDigest: groomingDigest('other') }]) {
    const s = scenario(t);
    const prop = s.advance('approved');
    Object.assign(s.ledger.events[0].record.prevention, change);
    assert.throws(() => s.prepare({ transition: 'install', evidence: { install: s.install(prop, s.digestOf()) } }), /verified handoff/);
  }
});

test('a rule becomes active only after every verified stage, and replays change nothing', t => {
  const s = scenario(t);
  const prop = s.advance('validated');
  assert.equal(s.state().status, 'validated');
  assert.equal(s.state().active, false);
  assert.equal(isPreventionActive(s.state()), false);
  assert.equal(verifyPreventionRecord(s.project, s.ledger, s.ruleId, now).active, false);
  const accepted = s.record({ transition: 'accept', evidence: { acceptance: s.acceptance(s.digestOf()) } });
  assert.equal(accepted.record.to, 'active');
  assert.equal(isPreventionActive(s.state()), true);
  assert.equal(s.state().history.map(h => h.status).join('>'), 'approved>installed>ci-verified>validated>active');
  assert.deepEqual(verifyPreventionRecord(s.project, s.ledger, s.ruleId, now), { active: true, reasons: [] });
  assert.equal(s.state().proposalDigest, groomingDigest(prop));
  // The same evidence again returns the stored event; appending it is a no-op.
  const before = s.ledger.revision;
  const replay = s.prepare({ transition: 'accept', evidence: { acceptance: s.acceptance(s.state().history.at(-2).digest) } }, at(-1));
  assert.equal(replay.eventId, accepted.eventId);
  assert.equal(appendLedgerEvent(s.ledger, replay).appended, false);
  assert.equal(s.ledger.revision, before);
});

test('bare statuses cannot activate a rule and legacy records stay readable but unverified', t => {
  const s = scenario(t);
  for (const event of [{ record: { status: 'active' } }, { status: 'active' }, { transition: 'accept' }, { transition: 'accept', evidence: { status: 'active' } }])
    assert.throws(() => s.prepare(event), /bare prevention status|follow|document|Missing/);
  assert.throws(() => s.prepare({ record: { status: 'active' } }), /bare prevention status/);
  // A legacy ledger event written by an older host.
  const readLegacy = event => {
    assert.throws(() => s.push(event), /verified lifecycle evidence/);
    const revision = s.ledger.revision + 1;
    s.ledger = { ...s.ledger, revision, events: [...s.ledger.events, { ...event, revision, at: now }] };
  };
  readLegacy({ type: 'prevention-status', eventId: 'legacy-1', ruleId: 'old-rule', record: { status: 'active', ruleRef: 'eslint:old' } });
  const legacy = foldLedger(s.ledger).prevention['old-rule'];
  assert.equal(legacy.status, 'active');
  assert.equal(legacy.legacy, true);
  assert.equal(legacy.verified, false);
  assert.equal(legacy.active, false);
  assert.equal(isPreventionActive(legacy), false);
  assert.equal(verifyPreventionRecord(s.project, s.ledger, 'old-rule', now).active, false);
  // A legacy-format write after verified evidence cannot change the verified rule.
  s.advance('approved');
  readLegacy({ type: 'prevention-status', eventId: 'legacy-2', ruleId: s.ruleId, record: { status: 'active' } });
  assert.equal(s.state().status, 'approved');
  assert.equal(s.state().active, false);
  assert.equal(s.state().legacyIgnored, 1);
});

test('the proposal and approval must be signed, bound together and independent', t => {
  const s = scenario(t);
  const prop = s.proposal();
  const go = (p, a) => s.prepare({ transition: 'approve', evidence: { proposal: p, approval: a } });
  assert.throws(() => go(prop, s.approval(prop, {}, 'le')), /trusted principal-engineer/);
  assert.throws(() => go(prop, s.approval(prop, { proposalDigest: groomingDigest('other') })), /exact proposal/);
  assert.throws(() => go({ ...prop, risk: 'low' }, s.approval(prop)), /valid signature|exact proposal/);
  assert.throws(() => go(s.proposal({}, 'pe'), s.approval(s.proposal({}, 'pe'))), /trusted lead-engineer/);
  assert.throws(() => go(prop, s.approval(prop, { executionId: 'le-run-1' })), /independent of the proposer/);
  const old = s.proposal({ preparedAt: at(24 * 16) });
  assert.throws(() => go(old, s.approval(old, { reviewedAt: at(24 * 15) })), /expired/);
  assert.throws(() => go(prop, s.approval(prop, { reviewedAt: at(-2) })), /future/);
  assert.throws(() => go(s.proposal({ autofix: true }), s.approval(s.proposal({ autofix: true }))), /autofix/);
  assert.throws(() => go(s.proposal({ rollback: { viable: false, owner: 'x', steps: ['a'] } }), s.approval(prop)), /rollback/);
  assert.throws(() => go(s.proposal({ files: prop.files.filter(x => x.role !== 'ci') }), s.approval(prop)), /ci file/);
  const tampered = s.proposal({ samples: { ...prop.samples, correct: [{ id: 'lookalike', path: 'fixtures/lookalike.mjs', content: 'noop\n' }] } });
  assert.throws(() => go(tampered, s.approval(tampered)), /same content/);
  const agentOnly = s.proposal({ risk: 'high' });
  assert.throws(() => go(agentOnly, s.approval(agentOnly, { peRisk: 'high' })), /human principal-engineer/);
  go(agentOnly, s.approval(agentOnly, { peRisk: 'high' }, 'hpe', 1, null));
  s.record({ transition: 'approve', evidence: { proposal: agentOnly, approval: s.approval(agentOnly, { peRisk: 'high' }, 'hpe') } });
  assert.equal(s.state().humanRequired, true);
});

test('install needs the authorized delivery, the actual commit and a signed observation', t => {
  const s = scenario(t);
  const prop = s.advance('approved');
  const go = doc => s.prepare({ transition: 'install', evidence: { install: doc } });
  const prev = s.digestOf();
  assert.throws(() => go(s.install(prop, prev, {}, 1, 'pe')), /evidence-attestor/);
  assert.throws(() => go(s.install(prop, prev, { workRef: 'src-9' })), /approved delivery handoff/);
  assert.throws(() => go(s.install(prop, prev, { pullNumber: 8 })), /not bound to the approved delivery/);
  assert.throws(() => go(s.install(prop, prev, { merged: false })), /actual merged/);
  assert.throws(() => go(s.install(prop, prev, { mergeCommitSha: 'a'.repeat(40) })), /does not exist/);
  assert.throws(() => go(s.install(prop, prev, { files: prop.files.slice(1) })), /exactly the approved/);
  assert.throws(() => go(s.install(prop, 'sha256:' + '0'.repeat(64))), /lifecycle position/);
  assert.throws(() => go(s.install(prop, prev, { installedBy: { id: 'pe', executionId: 'x' } })), /approving PE/);
  assert.throws(() => go(s.install(prop, prev, { mergedAt: at(9), observedAt: at(9) })), /predates/);
  // A commit that does not contain the approved rule file is not the installation.
  writeAll(s.project, { 'rules/no-legacy-fetch-all.json': ruleJson('somethingElse') });
  const other = commit(s.project, 'unrelated');
  assert.throws(() => go(s.install(prop, prev, { mergeCommitSha: other })), /does not contain/);
  writeAll(s.project, { 'rules/no-legacy-fetch-all.json': repoFiles['rules/no-legacy-fetch-all.json'] });
  commit(s.project, 'restore');
  s.record({ transition: 'install', evidence: { install: s.install(prop, prev) } });
  assert.equal(s.state().status, 'installed');
});

test('stages cannot be skipped, and CI must really block with the check required for everyone', t => {
  const s = scenario(t);
  const prop = s.advance('approved');
  const jump = (transition, evidence) => assert.throws(() => s.prepare({ transition, evidence }), /cannot follow|Missing verified/);
  jump('accept', { acceptance: s.acceptance(s.digestOf()) });
  jump('validate', { scan: s.scan(s.digestOf()) });
  jump('ci-verify', { ci: s.ci(s.digestOf()) });
  s.record({ transition: 'install', evidence: { install: s.install(prop, s.digestOf()) } });
  const go = doc => s.prepare({ transition: 'ci-verify', evidence: { ci: doc } });
  const prev = s.digestOf();
  const runs = s.ci(prev).runs;
  assert.throws(() => go(s.ci(prev, { protection: { branch: 'main', requiredChecks: [], enforceAdmins: true, bypassActors: [] } })), /required on main/);
  assert.throws(() => go(s.ci(prev, { protection: { branch: 'main', requiredChecks: ['prevention / lint'], enforceAdmins: false, bypassActors: [] } })), /required on main/);
  assert.throws(() => go(s.ci(prev, { protection: { branch: 'main', requiredChecks: ['prevention / lint'], enforceAdmins: true, bypassActors: ['admin'] } })), /required on main/);
  assert.throws(() => go(s.ci(prev, { runs: { ...runs, block: { ...runs.block, conclusion: 'success' } } })), /fail and block/);
  assert.throws(() => go(s.ci(prev, { runs: { ...runs, block: { ...runs.block, mergeBlocked: false } } })), /fail and block/);
  assert.throws(() => go(s.ci(prev, { runs: { ...runs, block: { ...runs.block, diagnostics: [] } } })), /expected diagnostics/);
  assert.throws(() => go(s.ci(prev, { runs: { ...runs, pass: { ...runs.pass, diagnostics: [{ ruleId: s.ruleId }] } } })), /correct samples/);
  assert.throws(() => go(s.ci(prev, { runs: { ...runs, exempt: { ...runs.exempt, expiresAt: new Date(NOW + 90 * 24 * HOUR).toISOString() } } })), /within 30 days/);
  assert.throws(() => go(s.ci(prev, { runs: { ...runs, rollback: { ...runs.rollback, revertedCommitSha: 'a'.repeat(40) } } })), /rollback rehearsal/);
  assert.throws(() => go(s.ci(prev, { runs: { ...runs, pass: { ...runs.pass, runId: runs.block.runId } } })), /own run/);
  assert.throws(() => go(s.ci(prev, { installCommitSha: 'a'.repeat(40) })), /another commit/);
  s.record({ transition: 'ci-verify', evidence: { ci: s.ci(prev) } });
  assert.equal(s.state().status, 'ci-verified');
});

test('validation hits the violating sample, spares correct code and is re-run by the host', t => {
  const s = scenario(t);
  const prop = s.advance('ci-verified');
  const prev = s.digestOf();
  const go = doc => s.prepare({ transition: 'validate', evidence: { scan: doc } });
  const good = s.scan(prev).results;
  assert.throws(() => go(s.scan(prev, { results: { ...good, violating: [{ id: 'bad', diagnostics: [] }] } })), /must hit violating sample bad/);
  assert.throws(() => go(s.scan(prev, { results: { ...good, violating: [{ id: 'bad', diagnostics: [...good.violating[0].diagnostics, { ruleId: s.ruleId, path: 'fixtures/bad.mjs', line: 9 }] }] } })), /exactly the expected/);
  assert.throws(() => go(s.scan(prev, { results: { ...good, correct: [{ id: 'lookalike', diagnostics: [{ ruleId: s.ruleId, path: 'fixtures/lookalike.mjs', line: 3 }] }, good.correct[1]] } })), /must not flag/);
  assert.throws(() => go(s.scan(prev, { baseline: { scope: ['src'], filesScanned: 12, unexpected: 2, evidenceRef: 'b' } })), /unexpected match/);
  assert.throws(() => go(s.scan(prev, { ruleConfigDigest: groomingDigest('other') })), /another commit, scanner or rule/);
  assert.throws(() => go({ ...s.scan(prev), baseline: { scope: ['src'], filesScanned: 12, unexpected: 0, evidenceRef: 'baseline:z' } }), /valid signature/);
  s.record({ transition: 'validate', evidence: { scan: s.scan(prev) } });
  assert.equal(s.state().hostRerun, true);
  assert.ok(prop);
});

test('an attestor cannot vouch for a rule that does not actually flag the violation', t => {
  // The installed rule forbids another method, so the host's own run of the violating sample finds nothing.
  const wrong = { ...repoFiles, 'rules/no-legacy-fetch-all.json': ruleJson('fetchEverything') };
  const s = scenario(t, { files: wrong });
  s.advance('ci-verified');
  assert.throws(() => s.prepare({ transition: 'validate', evidence: { scan: s.scan(s.digestOf()) } }), /does not hit the violating samples/);
  assert.equal(s.state().status, 'ci-verified');
  assert.equal(s.state().active, false);
});

test('acceptance is an independent PE signature over the verified chain', t => {
  const s = scenario(t);
  s.advance('validated');
  const prev = s.digestOf();
  const go = doc => s.prepare({ transition: 'accept', evidence: { acceptance: doc } });
  assert.throws(() => go(s.acceptance(prev, {}, 'le')), /trusted principal-engineer/);
  assert.throws(() => go(s.acceptance(prev, {}, 'observer')), /trusted principal-engineer/);
  assert.throws(() => go(s.acceptance(prev, { executionId: 'pe-run-1' })), /independent of the proposer/);
  assert.throws(() => go(s.acceptance(prev, { executionId: 'le2-run-1' })), /independent of the proposer/);
  assert.throws(() => go(s.acceptance(prev, { checks: { ...s.acceptance(prev).checks, rollbackControl: false } })), /confirm each control/);
  assert.throws(() => go(s.acceptance(prev, { checks: { approved: true } })), /confirm each control/);
  assert.throws(() => go(s.acceptance(prev, { ruleConfigDigest: groomingDigest('other') })), /installed commit and rule configuration/);
  assert.throws(() => go(s.acceptance('sha256:' + '1'.repeat(64))), /lifecycle position/);
  // The proposer cannot accept their own rule even when they also hold the PE role.
  assert.throws(() => go(s.acceptance(prev, {}, 'le2')), /trusted principal-engineer/);
  s.record({ transition: 'accept', evidence: { acceptance: s.acceptance(prev) } });
  assert.equal(s.state().acceptedBy, 'pe2');
});

test('a rule removed after installation cannot be accepted and is no longer active', t => {
  const s = scenario(t);
  s.advance('validated');
  rmSync(join(s.project, 'rules/no-legacy-fetch-all.json'));
  commit(s.project, 'drop the rule');
  assert.throws(() => s.prepare({ transition: 'accept', evidence: { acceptance: s.acceptance(s.digestOf()) } }), /disappeared after the rule was installed/);

  const t2 = scenario(t);
  t2.advance('validated');
  t2.record({ transition: 'accept', evidence: { acceptance: t2.acceptance(t2.digestOf()) } });
  assert.equal(verifyPreventionRecord(t2.project, t2.ledger, t2.ruleId, now).active, true);
  writeFileSync(join(t2.project, '.polyforge/lint.json'), '{"rules":[]}\n');
  commit(t2.project, 'disable the rule locally');
  const after = verifyPreventionRecord(t2.project, t2.ledger, t2.ruleId, now);
  assert.equal(after.active, false);
  assert.match(after.reasons.join('\n'), /changed or disappeared/);
  // Re-verification also notices tampered evidence and an expired approval.
  assert.match(verifyPreventionRecord(t2.project, t2.ledger, t2.ruleId, at(-24 * 20)).reasons.join('\n'), /approval expired/);
});

test('rollback, decline and defer need a PE signature; a new generation cannot reuse old evidence', t => {
  const s = scenario(t);
  const prop = s.advance('accepted');
  assert.equal(s.state().status, 'active');
  const roll = (doc) => s.prepare({ transition: 'rollback', evidence: { disposition: doc } });
  assert.throws(() => roll(s.disposition('rollback', s.digestOf(), {}, 'le')), /trusted principal-engineer/);
  assert.throws(() => roll(s.disposition('rollback', s.digestOf(), { revertRef: '' })), /names the revert/);
  assert.throws(() => roll(s.disposition('decline', s.digestOf())), /action, reason/);
  const oldAccept = s.state().history.at(-1);
  s.record({ transition: 'rollback', evidence: { disposition: s.disposition('rollback', s.digestOf()) } });
  assert.equal(s.state().status, 'rolled-back');
  assert.equal(s.state().active, false);
  assert.equal(isPreventionActive(s.state()), false);
  assert.equal(verifyPreventionRecord(s.project, s.ledger, s.ruleId, now).active, false);
  // The old chain cannot be replayed into the next generation, nor can reused CI runs, merges or reports.
  const prev = s.digestOf();
  assert.throws(() => s.prepare({ transition: 'accept', evidence: { acceptance: s.acceptance(oldAccept.digest) } }), /cannot follow/);
  const prop2 = s.proposal({ generation: 2 });
  const second = { proposal: prop2, approval: s.approval(prop2, { reviewedAt: at(0.9) }, 'pe', 2, prev) };
  s.record({ transition: 'approve', evidence: second });
  assert.equal(s.state().generation, 2);
  assert.equal(s.state().previousGenerations.length, 1);
  assert.throws(() => s.prepare({ transition: 'install', evidence: { install: s.install(prop2, s.digestOf(), { mergedAt: at(0.8), observedAt: at(0.8) }, 2) } }), /already used by the ledger/);
  assert.throws(() => s.prepare({ transition: 'install', evidence: { install: s.install(prop, s.digestOf(), {}, 1) } }), /another project, repository, rule or generation|lifecycle/);
  // Decline and defer record their revisit condition.
  const d = scenario(t);
  assert.throws(() => d.prepare({ transition: 'defer', evidence: { disposition: d.disposition('defer', null, { revisitCondition: '' }) } }), /revisiting/);
  d.record({ transition: 'defer', evidence: { disposition: d.disposition('defer', null) } });
  assert.equal(d.state().status, 'deferred');
  assert.equal(d.state().active, false);
});

test('evidence from one rule cannot be reused for another rule', t => {
  const s = scenario(t);
  s.advance('ci-verified');
  // A second rule in the same ledger replays the first rule's CI observation.
  const other = 'other-rule';
  const prop = s.proposal();
  const otherProposal = s.signDoc('prevention-proposal', 'le', { ...prop, ruleId: other, signature: undefined });
  const approval = s.signDoc('prevention-approval', 'pe', { kind: 'prevention-approval', version: 1, projectId, repository, ruleId: other, generation: 1, prev: null,
    proposalDigest: groomingDigest(otherProposal), patternId: otherProposal.patternId, decision: 'approve', batchId: 'B-lint', approvalSubjectDigest: groomingDigest('subject'),
    peRisk: 'medium', executionId: 'pe-run-9', reviewedAt: at(4) });
  const prepared = preparePreventionEvent(s.project, s.ledger, { type: 'prevention-status', ruleId: other, transition: 'approve', evidence: { proposal: otherProposal, approval } }, now);
  s.ledger = appendLedgerEvent(s.ledger, prepared).ledger;
  const stolen = s.ledger.events.find(e => e.record?.transition === 'install').record.evidence.install;
  assert.throws(() => preparePreventionEvent(s.project, s.ledger, { type: 'prevention-status', ruleId: other, transition: 'install', evidence: { install: stolen } }, now), /another project, repository, rule or generation/);
});

test('exemptions need an owner and an expiry within the approved maximum', t => {
  const s = scenario(t);
  assert.throws(() => checkPreventionExemption(s.ledger, { ruleId: s.ruleId, owner: 'lead-engineer', grantedAt: at(0), expiresAt: at(-24) }), /installation was verified/);
  s.advance('installed');
  const ok = { ruleId: s.ruleId, owner: 'lead-engineer', grantedAt: at(0), expiresAt: new Date(NOW + 10 * 24 * HOUR).toISOString() };
  assert.equal(checkPreventionExemption(s.ledger, ok), true);
  assert.throws(() => checkPreventionExemption(s.ledger, { ...ok, expiresAt: new Date(NOW + 90 * 24 * HOUR).toISOString() }), /within 30 days/);
  assert.throws(() => checkPreventionExemption(s.ledger, { ...ok, owner: '' }), /needs an owner/);
});

test('the built-in scanner flags the real call and spares lookalikes, comments and strings', () => {
  const rule = ruleJson();
  const scan = (path, content) => patternScanAdapter.scan(rule, [{ path, content }]);
  assert.deepEqual(scan('a.mjs', samples.bad).map(d => d.line), [3]);
  assert.deepEqual(scan('a.mjs', samples.lookalike), []);
  assert.deepEqual(scan('a.mjs', samples.shim), []);
  assert.deepEqual(scan('a.mjs', "const l = require('legacy-sdk');\nl.fetchAll();\nl .\n fetchAll (1);\n").map(d => d.line), [2, 3]);
  assert.deepEqual(scan('a.mjs', "import { fetchAll as grab, other } from 'legacy-sdk';\ngrab(1);\nother();\nobj.grab(2);\n").map(d => d.line), [2]);
  assert.deepEqual(scan('a.mjs', "const { fetchAll } = require('legacy-sdk');\nfetchAll();\n").map(d => d.line), [2]);
  assert.deepEqual(scan('a.mjs', "import * as sdk from 'legacy-sdk';\nconst x = `${1}`; /* sdk.fetchAll() */ sdk.fetchAll();\n").map(d => d.line), [2]);
  assert.deepEqual(scan('a.mjs', "import legacy from 'another-sdk';\nlegacy.fetchAll();\n"), []);
  assert.deepEqual(scan('a.txt', samples.bad), []);
  assert.throws(() => patternScanAdapter.parseRule('{"kind":"x"}'), /pattern rule needs/);
  const report = validateRule({ adapter: patternScanAdapter, ruleText: rule,
    violating: [{ id: 'bad', path: 'bad.mjs', content: samples.bad, expect: [{ ruleId: RULE, line: 3 }] }],
    correct: [{ id: 'l', path: 'l.mjs', content: samples.lookalike }, { id: 's', path: 's.mjs', content: samples.shim }] });
  assert.equal(report.passed, true);
  const missed = validateRule({ adapter: patternScanAdapter, ruleText: ruleJson('other'),
    violating: [{ id: 'bad', path: 'bad.mjs', content: samples.bad, expect: [{ ruleId: RULE, line: 3 }] }], correct: [{ id: 'l', path: 'l.mjs', content: samples.lookalike }] });
  assert.equal(missed.passed, false);
  assert.equal(missed.violating[0].hit, false);
  const noisy = validateRule({ adapter: patternScanAdapter, ruleText: rule,
    violating: [{ id: 'bad', path: 'bad.mjs', content: samples.bad, expect: [{ ruleId: RULE, line: 3 }] }], correct: [{ id: 'b', path: 'b.mjs', content: samples.bad }] });
  assert.equal(noisy.passed, false);
});

test('an external linter command validates the same rule in a temporary project', t => {
  const env = f.groomingProject(t);
  // A real, runnable external "linter": a Node script that prints JSON diagnostics and exits 1 when it finds any.
  const script = join(env.project, 'mini-lint.mjs');
  const miniLint = () => {
    const [rulePath, ...files] = process.argv.slice(2);
    const rule = JSON.parse(readFileSync(rulePath, 'utf8'));
    const out = [];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      if (!source.includes("'" + rule.forbidCall.module + "'")) continue;
      source.split('\n').forEach((text, i) => {
        const code = text.replace(/\/\/.*$/, '').replace(/(['"`]).*?\1/g, '');
        if (new RegExp('\\blegacy\\.' + rule.forbidCall.method + '\\(').test(code)) out.push({ ruleId: rule.ruleId, path: file, line: i + 1 });
      });
    }
    console.log(JSON.stringify(out));
    process.exit(out.length ? 1 : 0);
  };
  writeFileSync(script, "import { readFileSync } from 'node:fs';\n(" + miniLint.toString() + ')();\n');
  const adapter = commandScanAdapter({ id: 'mini-lint', command: process.execPath, args: ({ rule, files }) => [script, rule, ...files], parse: stdout => JSON.parse(stdout) });
  const report = validateRule({ adapter, ruleText: ruleJson(),
    violating: [{ id: 'bad', path: 'fixtures/bad.mjs', content: samples.bad, expect: [{ ruleId: RULE, line: 3 }] }],
    correct: [{ id: 'l', path: 'fixtures/l.mjs', content: samples.lookalike }, { id: 's', path: 'fixtures/s.mjs', content: samples.shim }] });
  assert.equal(report.passed, true, JSON.stringify(report));
  assert.equal(report.violating[0].diagnostics[0].path, 'fixtures/bad.mjs');
  assert.throws(() => commandScanAdapter({ id: 'x' }), /needs id, command/);
});
