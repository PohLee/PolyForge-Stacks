import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function worktree(t) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'polyforge-worktree-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const main = join(dir, 'main');
  const project = join(dir, 'linked');
  mkdirSync(main);
  // Installed release paths can exceed MAX_PATH under the Windows runner's temp directory.
  const flags = process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : [];
  const git = (...args) => execFileSync('git', [...flags, ...args], { cwd: main, stdio: 'pipe' });
  git('init', '-q');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'Initial');
  const add = (target = project) => git('worktree', 'add', '--detach', target, 'HEAD');
  add();
  const shared = target => join(main, '.polyforge/local/worktrees', createHash('sha256').update(target).digest('hex'));
  return { main, project, shared, git, add };
}
