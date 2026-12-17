import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { manageStorage } from '../install/storage.mjs';
import { commonRoot, runStorage, worktreeKey } from '../runtime/project-path.mjs';
import { execFileSync } from 'node:child_process';
import { withRunLocks } from '../runtime/run-files.mjs';
import { worktree } from './helpers/worktree.mjs';

test('sibling bare repositories use distinct storage roots', t => {
  const { main } = worktree(t);
  const roots = ['a.git', 'b.git'].map(name => {
    const repo = path.join(main, name), project = repo + '-checkout';
    execFileSync('git', ['clone', '-q', '--bare', main, repo]);
    execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '--detach', project, 'HEAD']);
    assert.equal(commonRoot(project), repo);
    assert.equal(commonRoot(repo), repo);
    return runStorage(project).primary;
  });
  assert.notEqual(path.dirname(roots[0]), path.dirname(roots[1]));
});

test('Git removes a linked worktree with release paths beyond MAX_PATH', t => {
  const { project, git } = worktree(t);
  const nested = path.join(project, '.agents', 'polyforge', 'releases', 'a'.repeat(64),
    'shared', 'b'.repeat(96), 'c'.repeat(96));
  mkdirSync(nested, { recursive: true });
  writeFileSync(path.join(nested, 'guide.md'), 'fixture');
  git('worktree', 'remove', '--force', project);
  assert.equal(existsSync(project), false);
});

function fixture(t) {
  const repo = worktree(t);
  const storage = (...args) => manageStorage(args, () => repo.main, () => {});
  function checkpoint(project, runId, extra = {}) {
    const dir = path.join(repo.shared(project), 'runs');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, runId + '.json');
    const state = { project, schemaVersion: 1, runId, active: [], ends: [{ output: 'done' }], ...extra };
    const checksum = createHash('sha256').update(JSON.stringify(state)).digest('hex');
    writeFileSync(file, JSON.stringify({ ...state, checksum }));
    return file;
  }
  return { ...repo, storage, checkpoint };
}

test('prune rejects duplicate IDs, invalid selectors, damaged or locked checkpoints', t => {
  const { project, add, storage, checkpoint } = fixture(t);
  const other = path.resolve(project, '../other');
  add(other);
  const file = checkpoint(project, 'one');
  const second = checkpoint(other, 'one');
  const prune = (...args) => storage('prune', '--run', 'one', ...args);
  assert.equal(prune('--dry-run').length, 2);
  assert.throws(() => prune(), /Ambiguous/);
  assert.throws(() => prune('--key', '../'), /Invalid worktree key/);
  assert.throws(() => prune('--run', 'two'), /Duplicate/);
  assert.throws(() => storage('prune', '--run', '../one'), /Invalid run ID/);
  const key = worktreeKey(project);
  const { roots } = runStorage(project);
  withRunLocks(roots, 'one', () => {
    assert.ok(roots.every(dir => existsSync(path.join(dir, 'runs/one.json.lock'))));
    assert.throws(() => prune('--key', key), /locked/);
  });
  writeFileSync(file, '{}');
  assert.throws(() => prune('--key', key), /checksum mismatch/);
  assert.equal(readFileSync(file, 'utf8'), '{}');
  prune('--key', worktreeKey(other));
  assert.equal(existsSync(second), false);
  assert.equal(existsSync(file), true);
});

test('a missing unfinished project requires explicit abandonment and no active writer', t => {
  const { project, git, storage, checkpoint, shared } = fixture(t);
  const file = checkpoint(project, 'lost', { active: ['task'], ends: [] });
  const prune = (...args) => storage('prune', '--run', 'lost', ...args);
  assert.throws(() => prune('--abandoned'), /not complete/);
  git('worktree', 'remove', '--force', project);
  assert.throws(() => prune(), /Requires --abandoned/);
  writeFileSync(file + '.lock', '');
  assert.throws(() => prune('--abandoned'), /locked/);
  unlinkSync(file + '.lock');
  assert.equal(prune('--dry-run', '--abandoned')[0].files.length, 1);
  assert.equal(existsSync(file), true);
  prune('--abandoned');
  assert.equal(existsSync(shared(project)), false);
  assert.equal(existsSync(project), false);
});

test('prune protects approval sources and refuses redirected confirmation directories', t => {
  const { project, storage, checkpoint, shared, main } = fixture(t);
  const source = checkpoint(project, 'source', { decisions: [{ id: 'approved' }] });
  checkpoint(project, 'consumer', { inputs: { architecture_context: { decisionId: 'approved' } } });
  assert.throws(() => storage('prune', '--run', 'source'), /Referenced/);
  storage('prune', '--run', 'consumer');
  symlinkSync(main, path.join(shared(project), 'confirmations'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => storage('prune', '--run', 'source'), /Expected storage directory/);
  assert.equal(existsSync(source), true);
});
