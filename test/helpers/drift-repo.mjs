import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// A real Git history with a bare origin, a published contract and a PR branch.
// Provider answers come from `facts`, so a test controls only what GitHub would say.
export const repository = 'owner/repo';
export const contractId = 'PRC-000000000001';
const folder = '2026/12/26120811_feat-orders_' + contractId;

export function driftRepo(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'polyforge-drift-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const origin = path.join(dir, 'origin.git');
  const project = path.join(dir, 'project');
  mkdirSync(origin);
  mkdirSync(project);
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.longpaths=true', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  git(project, 'init', '-q', '-b', 'main');
  for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['core.autocrlf', 'false'], ['commit.gpgsign', 'false']])
    git(project, 'config', key, value);
  const put = (file, text) => {
    const target = path.join(project, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
  };
  const commit = (message, files = {}) => {
    for (const [file, text] of Object.entries(files)) put(file, text);
    git(project, 'add', '-A', '--', '.', ':!.polyforge');
    git(project, 'commit', '-q', '-m', message);
    return git(project, 'rev-parse', 'HEAD');
  };
  const index = [{ contractId, folder, status: 'active' }];
  const pin = commit('Publish contract', {
    'knowledge/contracts/INDEX.json': JSON.stringify(index),
    ['knowledge/contracts/' + folder + '/product/spec.md']: '# Orders\n',
    ['knowledge/contracts/' + folder + '/technical/design.md']: '# Design\n',
    'src/app.mjs': 'export const a = 1;\nexport const b = 2;\nexport const c = 3;\n',
    'README.md': 'readme\n',
  });
  git(project, 'remote', 'add', 'origin', origin);
  git(project, 'push', '-q', 'origin', 'main');
  git(project, 'fetch', '-q', 'origin');
  git(project, 'remote', 'set-head', 'origin', 'main');
  const rev = ref => git(project, 'rev-parse', ref);
  const facts = { head: undefined, target: pin, open: true, merged: false, checks: 'passing', changedFiles: null };
  const api = {
    dir, project, origin, pin, git: (...args) => git(project, ...args), commit, rev, facts, put,
    /** Create the PR branch from the pin and return its head. */
    pull(files = { 'src/feature.mjs': 'export const feature = true;\n' }) {
      git(project, 'checkout', '-q', '-b', 'pr', pin);
      facts.head = commit('Add feature', files);
      git(project, 'checkout', '-q', 'main');
      return facts.head;
    },
    /** Land commits on main and publish them. */
    advance(message, files) {
      git(project, 'checkout', '-q', 'main');
      const sha = commit(message, files);
      git(project, 'push', '-q', 'origin', 'main');
      git(project, 'fetch', '-q', 'origin');
      facts.target = sha;
      return sha;
    },
    adapter: {
      name: 'fake-repository', version: 1, readOnly: true,
      pull: ({ pullNumber }) => ({ repository, pullNumber, state: facts.open ? 'open' : 'closed', merged: facts.merged,
        mergeCommitSha: facts.merged ? facts.mergeCommit : null, draft: false, headSha: facts.head, headRef: 'pr', headRepository: repository,
        baseRef: 'main', baseSha: null, baseRepository: repository, mergeable: true, changedFiles: facts.changedFiles, updatedAt: null }),
      branch: ({ branch }) => ({ repository, branch, sha: facts.target, protected: true }),
      checks: ({ sha }) => ({ repository, sha, state: facts.checks, total: 1, failing: facts.checks === 'failing' ? ['ci'] : [], pending: [] }),
    },
    /** Behaves like the provider's update-branch: merge the target into the head when the expected head matches. */
    writer(script = {}) {
      const calls = [];
      return {
        name: 'fake-writer', version: 1, calls,
        updateBranch(input) {
          calls.push(input);
          const next = script.next?.shift?.() ?? script.status ?? 'accepted';
          if (next !== 'accepted') return { status: next };
          if (input.expectedHeadSha !== facts.head) return { status: 'head-changed' };
          if (script.silent) return { status: 'accepted' };
          const worktree = path.join(dir, 'wt-' + calls.length);
          git(project, 'worktree', 'add', '-q', '--detach', worktree, facts.head);
          try {
            git(worktree, 'merge', '-q', '--no-ff', '-m', 'Merge main into pr', facts.target);
            if (script.extra) { writeFileSync(path.join(worktree, 'extra.txt'), 'x\n'); git(worktree, 'add', 'extra.txt'); git(worktree, 'commit', '-q', '--amend', '--no-edit'); }
            facts.head = git(worktree, 'rev-parse', 'HEAD');
          } finally { git(project, 'worktree', 'remove', '--force', worktree); }
          return { status: 'accepted' };
        },
      };
    },
    pins: sha => [{ contractId, section: 'product', commit: sha }, { contractId, section: 'technical', commit: sha }],
    folder: 'knowledge/contracts/' + folder,
  };
  return api;
}
