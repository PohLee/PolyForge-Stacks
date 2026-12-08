import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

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
  const docs = [[prd, '# Approved PRD\n'], [bdd, 'Localized acceptance example: \u4e2d\u6587\n']];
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
      files: docs.map(([path, bytes]) => ({ path, section: 'product', digest: digest(bytes) })) };
    write(root + '/' + folder + '/contract.lock.json', json(lock));
  }

  const approved = commit('Record owner-reviewed contracts');
  const run = (sha, ...args) => spawnSync(process.execPath, [cli, 'import-baseline', '--commit', sha, ...args],
    { cwd: project, encoding: 'utf8', windowsHide: true });
  const pins = contracts.map(({ contractId }) => ({ contractId, section: 'product', commit: approved }));
  const first = run(approved);
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual(JSON.parse(first.stdout), { baseline: { id: baseline.id, revisionId: '1', commit: approved }, contract_pins: pins });
  assert.match(run(approved.slice(0, 40)).stderr, /exact commit/);
  assert.match(run(approved, '--contract', 'unknown').stderr, /Unknown baseline contract/);

  const firstFolder = root + '/' + contracts[0].folder;
  write(firstFolder + '/' + prd, '# Unreviewed change\n');
  const changed = commit('Change a locked file');
  assert.match(run(changed).stderr, /Baseline digest mismatch.*prd\.md/);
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
