import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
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
  // Only a conventional .git directory has a checkout as its parent. Sibling
  // bare repositories and separate Git directories must never share a store.
  const root = path.basename(directory) === '.git' ? path.dirname(directory) : directory;
  return { root: projectPath(root), linked: path.resolve(cwd, git) !== directory,
    legacyParent: root === directory ? path.dirname(directory) : undefined };
}

export const localIgnoreContent = '*\n!.gitignore\n';
export const worktreeKey = project => createHash('sha256').update(project).digest('hex');

// A project may be a package inside a checkout. Stop at the nearest repository,
// including a nested main checkout or a submodule. Plain directories need no Git.
function hasGitFile(cwd) {
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    const marker = path.join(dir, '.git');
    if (process.permission && !process.permission.has('fs.read', marker)) return false;
    const stat = statSync(marker, { throwIfNoEntry: false });
    if (stat) return stat.isFile();
    if (path.dirname(dir) === dir) return false;
  }
}

function ensurePrivateStore(shared) {
  mkdirSync(shared, { recursive: true });
  const ignore = path.join(shared, '.gitignore');
  try { writeFileSync(ignore, localIgnoreContent, { flag: 'wx' }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (!lstatSync(ignore).isFile() ||
        readFileSync(ignore, 'utf8').replaceAll('\r\n', '\n').trimEnd() !== localIgnoreContent.trimEnd())
      throw Error('Existing local .gitignore does not ignore runtime files: ' + ignore);
  }
}

export function runStorage(project, { create = false } = {}) {
  const cwd = projectPath(project);
  const local = path.join(cwd, '.polyforge/local');
  // A linked checkout has a gitfile. A submodule can also have one, but
  // its Git directory and common directory are the same.
  let primary = local;
  if (hasGitFile(cwd)) {
    const { root, linked, legacyParent } = gitDirectories(cwd);
    if (linked) {
      const key = worktreeKey(cwd);
      if (legacyParent && lstatSync(path.join(legacyParent, '.polyforge/local/worktrees', key), { throwIfNoEntry: false }))
        throw Error('Legacy shared worktree store found for ' + key + '. Verify its repository and migrate it to ' + root + ' before continuing.');
      const shared = path.join(root, '.polyforge/local');
      if (create) ensurePrivateStore(shared);
      primary = path.join(shared, 'worktrees', key);
    }
  }
  const roots = primary === local ? [local] : [primary, local];
  return {
    primary,
    roots,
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
