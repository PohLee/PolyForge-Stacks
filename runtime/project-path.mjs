import { realpathSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export function projectPath(project = process.cwd()) {
  const resolved = path.resolve(project);
  if (process.platform !== 'win32') return resolved;
  try {
    return realpathSync.native(resolved);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return resolved;
  }
}

export function sameProjectPath(project, recorded) {
  if (typeof project !== 'string' || typeof recorded !== 'string') return false;
  if (project === recorded) return true;
  return process.platform === 'win32' && path.isAbsolute(project) && path.isAbsolute(recorded) &&
    path.relative(project, recorded) === '' && projectPath(project) === projectPath(recorded);
}

// Git reports a path relative to the supplied working directory when appropriate.
// For a linked worktree the common directory is the main repository's .git.
export function commonRoot(project = process.cwd()) {
  const cwd = projectPath(project);
  const common = execFileSync('git', ['rev-parse', '--git-common-dir'], {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  return projectPath(path.dirname(path.resolve(cwd, common)));
}

export function isUnlockedWorktree(project) {
  const git = (...args) => execFileSync('git', args, {
    cwd: project, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    const [dir, common, top] = git('rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir', '--show-toplevel').split('\n');
    if (sameProjectPath(dir, common)) return false;
    const records = git('worktree', 'list', '--porcelain', '-z').split('\0\0');
    return records.some(record => {
      const [entry, ...fields] = record.split('\0');
      return sameProjectPath(entry.slice('worktree '.length), top) &&
        !fields.some(field => field === 'locked' || field.startsWith('locked '));
    });
  } catch {
    // Git metadata is optional for portable runs.
    return false;
  }
}
