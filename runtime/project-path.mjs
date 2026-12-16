import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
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
  return gitDirectories(cwd).root;
}

function gitDirectories(cwd) {
  const [git, common] = execFileSync('git', ['rev-parse', '--git-dir', '--git-common-dir'], {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim().split(/\r?\n/);
  const directory = path.resolve(cwd, common);
  return { root: projectPath(path.dirname(directory)), linked: path.resolve(cwd, git) !== directory };
}

export const localIgnoreContent = '*\n!.gitignore\n';

export function runStorage(project, { create = false } = {}) {
  const cwd = projectPath(project);
  const local = path.join(cwd, '.polyforge/local');
  // A linked checkout has a gitfile. A submodule can also have one, but
  // its Git directory and common directory are the same.
  let primary = local;
  if (statSync(path.join(cwd, '.git'), { throwIfNoEntry: false })?.isFile()) {
    const { root, linked } = gitDirectories(cwd);
    if (linked) {
      const shared = path.join(root, '.polyforge/local');
      if (create) {
        mkdirSync(shared, { recursive: true });
        try { writeFileSync(path.join(shared, '.gitignore'), localIgnoreContent, { flag: 'wx' }); }
        catch (error) { if (error.code !== 'EEXIST') throw error; }
      }
      primary = path.join(shared, 'worktrees', createHash('sha256').update(cwd).digest('hex'));
    }
  }
  const roots = primary === local ? [local] : [primary, local];
  return {
    primary,
    locate(...parts) {
      const file = path.join(primary, ...parts);
      if (primary === local || statSync(file, { throwIfNoEntry: false })) return file;
      const legacy = path.join(local, ...parts);
      return statSync(legacy, { throwIfNoEntry: false }) ? legacy : file;
    },
    entries(folder) {
      const files = new Map();
      for (const root of roots) {
        const directory = path.join(root, folder);
        try {
          for (const entry of readdirSync(directory, { withFileTypes: true }))
            if (!files.has(entry.name)) files.set(entry.name, entry);
        } catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      return [...files.values()].filter(entry => entry.isFile()).map(entry => entry.name);
    },
  };
}
