import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { selfReviewRounds, supervisorEvidence } from './review-evidence-fixture.mjs';

const cli = fileURLToPath(new URL('../runtime/cli.mjs', import.meta.url));
const digest = value => createHash('sha256').update(value).digest('hex');
const json = value => JSON.stringify(value) + '\n';

test('imports every reviewed product contract from the exact committed baseline', t => {
  const project = mkdtempSync(join(tmpdir(), 'polyforge-baseline-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: project, encoding: 'utf8', windowsHide: true }).trim();
  const write = (relative, value) => {
    const path = join(project, relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, value);
  };
  const commit = message => {
    git('add', '.');
    git('-c', 'user.name=Owner', '-c', 'user.email=owner@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '--quiet', '--object-format=sha256');
  git('config', 'core.autocrlf', 'false');
  const root = 'knowledge/contracts';
  const contracts = ['orders', 'billing'].map((slug, i) => {
    const contractId = 'PRC-00000000000' + (i + 1);
    return { contractId, folder: '2026/12/26120811_feat-' + slug + '_' + contractId, status: 'active' };
  });
  const sourcePath = 'knowledge/intents/owner.md';
  const source = 'Owner reviewed both contracts.\n';
  write(sourcePath, source);
  const prd = 'product/service/prd.md';
  const bdd = 'product/service/bdd.md';
  const spec = 'technical/service/spec.md';
  const docs = [[prd, '# Approved PRD\n'], [bdd, 'Localized acceptance example: \u4e2d\u6587\n'], [spec, '# Approved spec\n']];
  const files = contracts.flatMap(({ folder }) => docs.map(([path, bytes]) => {
    const relative = root + '/' + folder + '/' + path;
    write(relative, bytes);
    return { path: relative, sha256: digest(bytes) };
  }));
  const shared = root + '/2026/12/CONVENTIONS.md';
  write(shared, '# Shared contract conventions\n');
  files.push({ path: shared, sha256: digest('# Shared contract conventions\n') });
  const baseline = { kind: 'initial-project-baseline', id: 'owner-baseline', revisionId: '1', review: source.trim(),
    sources: [{ path: sourcePath, sha256: digest(source) }], contracts, files };
  write(root + '/initial-baseline.json', json(baseline));
  write(root + '/INDEX.json', json(contracts));
  for (const { contractId, folder } of contracts) {
    const lock = { contractId, epic: folder.split('_')[1], backlogItemRef: 'owner:' + contractId, supersedes: null,
      approvalManifest: { id: baseline.id, revisionId: baseline.revisionId, digest: digest(json(baseline)) },
      files: docs.map(([path, bytes]) => ({ path, section: path.split('/')[0], digest: digest(bytes) })) };
    write(root + '/' + folder + '/contract.lock.json', json(lock));
  }

  const approved = commit('Record owner-reviewed contracts');
  const env = { ...process.env };
  for (const key of ['POLYFORGE_AUTHORITY', 'PAPERCLIP_RUN_ID', 'PAPERCLIP_TASK_ID']) delete env[key];
  const invoke = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: project, env, encoding: 'utf8', windowsHide: true });
  const run = (sha, ...args) => invoke('import-baseline', '--commit', sha, ...args);
  const pins = contracts.map(({ contractId }) => ({ contractId, section: 'product', commit: approved }));
  const first = run(approved);
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual(JSON.parse(first.stdout), { baseline: { id: baseline.id, revisionId: '1', commit: approved }, contract_pins: pins });
  assert.match(run(approved.slice(0, 40)).stderr, /exact commit/);
  assert.match(run(approved, '--contract', 'unknown').stderr, /Unknown baseline contract/);

  const firstFolder = root + '/' + contracts[0].folder;
  const start = (inputs, id, graph = 'implementation', mode = 'manual') => {
    const file = join(project, '.git', id + '.json');
    writeFileSync(file, json(inputs));
    return invoke('start', '--stack', 'adlc', '--graph', graph, '--mode', mode, '--inputs', file, '--run', id);
  };
  const implementation = run(approved, '--contract', pins[0].contractId, '--for', 'implementation');
  assert.equal(implementation.status, 0, implementation.stderr);
  const inputs = JSON.parse(implementation.stdout);
  assert.deepEqual(inputs.contract_pins, [pins[0], { ...pins[0], section: 'technical' }]);
  const { initial_contract_baseline, ...publicationInputs } = inputs;
  const { source: _source, ...formalReceipt } = inputs.contract_merge_receipt;
  assert.match(start({ ...publicationInputs, contract_merge_receipt: formalReceipt }, 'normal-publication').stderr, /locally attested/);
  assert.match(start(publicationInputs, 'stripped-provenance').stderr, /verified local manual implementation/);
  assert.match(start(inputs, 'wrong-workflow', 'technical-design').stderr, /local manual implementation/);
  assert.match(start(inputs, 'assisted', 'implementation', 'assisted').stderr, /local manual implementation/);
  const forged = { ...inputs, initial_contract_baseline: { ...initial_contract_baseline, digest: '0'.repeat(64) } };
  assert.match(start(forged, 'forged').stderr, /do not match the reviewed baseline/);
  assert(!existsSync(join(project, '.polyforge/local/runs/forged.json')));
  assert.match(start({ ...inputs, feature: 'billing' }, 'wrong-feature').stderr, /do not match the reviewed baseline/);

  // A later, unrelated change must not prevent implementation of this approved contract.
  write('README.md', '# Unrelated project update\n');
  const current = commit('Advance the project');
  const admitted = start(inputs, 'implementation');
  assert.equal(admitted.status, 0, admitted.stderr);
  const checkpoint = JSON.parse(admitted.stdout);
  assert.equal(checkpoint.graphVersion, '0.1.11');
  assert.deepEqual(checkpoint.active, ['inspect-spike']);
  assert.equal(checkpoint.initialContractBaseline.digest, initial_contract_baseline.digest);

  const opts = { project, runId: 'implementation' };
  const transition = (command, data) => {
    const file = join(project, '.git', command + '.json');
    writeFileSync(file, json(data));
    const runTransition = () => invoke(command, '--run', opts.runId, '--data', file);
    let result = runTransition();
    assert.equal(result.status, 0, result.stderr);
    const pending = JSON.parse(result.stdout);
    if (pending.status === 'awaiting-confirmation') {
      const [executable, ...confirm] = pending.terminal.confirm;
      const receipt = spawnSync(executable, confirm, { cwd: project, env, encoding: 'utf8', windowsHide: true });
      assert.equal(receipt.status, 0, receipt.stderr);
      result = runTransition();
      assert.equal(result.status, 0, result.stderr);
    }
    return JSON.parse(result.stdout);
  };
  const nodeId = 'inspect-spike';
  const artifacts = { spike_plan: { version: '1', value: { required: false } } };
  transition('submit', { nodeId, artifacts, actor: 'fixture-pe', session: 'fixture-author',
    selfReviews: selfReviewRounds(opts, nodeId, artifacts) });
  transition('review', { nodeId, session: 'fixture-review',
    isolationEvidence: 'separate fixture execution', outcome: 'approve',
    rationale: 'Reviewed the spike decision against the pinned spec.', evidence: supervisorEvidence(opts, nodeId) });
  const planned = transition('decide', { nodeId: 'spike-route', actor: 'fixture-pe', session: 'fixture-decision',
    outcome: 'skip', rationale: 'The specification is ready for ticket planning.', evidence: ['routing_evidence'],
    supportingEvidence: { routing_evidence: { ref: 'implementation/inspect-spike/spike_plan' } } });
  assert.deepEqual(planned.active, ['plan-tickets']);
  const next = invoke('next', '--run', opts.runId);
  assert.equal(next.status, 0, next.stderr);
  assert.match(JSON.parse(next.stdout).instructions[0].purpose, /Assign each ticket to a local developer/);

  write(firstFolder + '/' + spec, '# Uncommitted change\n');
  assert.match(start(inputs, 'dirty').stderr, /baseline drift/);
  assert.match(invoke('next', '--run', 'implementation').stderr, /baseline drift/);
  assert.match(invoke('recover', '--run', 'implementation').stderr, /baseline drift/);
  git('restore', '--', firstFolder + '/' + spec);
  assert.equal(invoke('next', '--run', 'implementation').status, 0);
  git('update-index', '--assume-unchanged', '--', firstFolder + '/' + spec);
  write(firstFolder + '/' + spec, '# Hidden uncommitted change\n');
  assert.match(invoke('hook', '--run', 'implementation').stderr, /baseline drift/);
  git('update-index', '--no-assume-unchanged', '--', firstFolder + '/' + spec);
  git('restore', '--', firstFolder + '/' + spec);

  write(root + '/INDEX.json', json(contracts.map((entry, i) => i ? entry : { ...entry, status: 'withdrawn' })));
  commit('Withdraw the orders contract');
  assert.match(start(inputs, 'withdrawn').stderr, /no longer active/);
  git('checkout', '--quiet', '--detach', current);

  write(firstFolder + '/' + prd, '# Unreviewed change\n');
  const changed = commit('Change a locked file');
  assert.match(run(changed).stderr, /Baseline digest mismatch.*prd\.md/);
  assert.match(start(inputs, 'changed').stderr, /baseline drift/);
  write(firstFolder + '/' + prd, docs[0][1]);
  write(firstFolder + '/product/unlocked.md', '# Extra file\n');
  assert.match(run(commit('Add a file outside the lock')).stderr, /Lock file list differs/);
  const stillApproved = run(approved, '--contract', pins[0].contractId);
  assert.equal(stillApproved.status, 0, stillApproved.stderr);
  assert.deepEqual(JSON.parse(stillApproved.stdout), {
    baseline: { id: baseline.id, revisionId: '1', commit: approved },
    contract_pins: pins.slice(0, 1),
    feature: 'orders',
    versioned_requirement: { id: pins[0].contractId, version: approved },
  });
});
