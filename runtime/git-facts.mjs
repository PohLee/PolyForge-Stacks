import { spawnSync } from 'node:child_process';
import { isGitObjectId } from '../shared/adlc-creative-team/contracts/git-object-id.mjs';

// Trusted local Git facts. Every answer comes from the object database of the
// project, never from a caller-supplied value. Commands are read-only except for
// `ensure`, which may fetch objects, and `mergeTree`, which stores unreferenced
// tree objects. Neither moves a ref or touches the working tree.

export class GitFactsError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'GitFactsError';
    this.code = code;
  }
}

const maxBuffer = 256 * 1024 * 1024;
const githubOrigin = /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)\/?(?:\.git)?$/i;

export function gitFacts(project, { timeout = 20_000, remote = 'origin' } = {}) {
  const run = (args, { input, ok = [0], limit = timeout } = {}) => {
    const result = spawnSync('git', ['--no-replace-objects', '--literal-pathspecs', ...args], {
      cwd: project, input, timeout: limit, maxBuffer, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    if (result.error) {
      throw new GitFactsError(result.error.code === 'ETIMEDOUT' ? 'git-timeout' : 'git-unavailable',
        'Git cannot be run in the project: ' + result.error.message);
    }
    if (!ok.includes(result.status))
      throw new GitFactsError('git-failed', 'git ' + args[0] + ' failed: ' + result.stderr.toString('utf8').trim());
    return { status: result.status, stdout: result.stdout };
  };
  const text = (args, options) => run(args, options).stdout.toString('utf8').trim();
  const commitOf = id => {
    if (!isGitObjectId(id)) return null;
    const { status, stdout } = run(['rev-parse', '--verify', '--quiet', id + '^{commit}'], { ok: [0, 1] });
    const sha = status === 0 ? stdout.toString('ascii').trim() : null;
    return sha === id ? sha : null;
  };
  const facts = {
    project,
    run,
    /** The full commit ID when the object exists locally, otherwise null. */
    commit: commitOf,
    has: id => commitOf(id) !== null,
    /** Fetch missing commits from the remote. Returns the IDs that are still missing. */
    ensure(ids, { fetch = true } = {}) {
      let missing = [...new Set(ids)].filter(id => !commitOf(id));
      if (missing.length && fetch) {
        try {
          run(['fetch', '--no-tags', '--quiet', '--no-write-fetch-head', remote, ...missing], { limit: 90_000 });
        } catch {
          // A missing remote, credential or object is reported by the caller as an evidence blocker.
        }
        missing = missing.filter(id => !commitOf(id));
      }
      return missing;
    },
    isAncestor(ancestor, descendant) {
      if (!commitOf(ancestor) || !commitOf(descendant)) throw new GitFactsError('commit-missing', 'A commit is not available locally');
      return run(['merge-base', '--is-ancestor', ancestor, descendant], { ok: [0, 1] }).status === 0;
    },
    mergeBase(a, b) {
      const { status, stdout } = run(['merge-base', a, b], { ok: [0, 1] });
      return status === 0 ? stdout.toString('ascii').trim() : null;
    },
    parents(id) {
      return text(['rev-list', '--parents', '-n', '1', id]).split(/\s+/).slice(1);
    },
    tree(id) {
      return text(['rev-parse', '--verify', id + '^{tree}']);
    },
    /** The OID of the tree or blob at a path, or null when the path is absent. */
    entry(commit, path) {
      const { status, stdout } = run(['rev-parse', '--verify', '--quiet', commit + ':' + path], { ok: [0, 1] });
      return status === 0 ? stdout.toString('ascii').trim() : null;
    },
    read(commit, path) {
      const { status, stdout } = run(['cat-file', 'blob', commit + ':' + path], { ok: [0, 128] });
      return status === 0 ? stdout : null;
    },
    /** Complete name-status change set. Renames are reported as a deletion plus an addition. */
    changes(from, to) {
      const parts = run(['diff', '--no-ext-diff', '--no-relative', '--no-renames', '--name-status', '-z', from, to, '--'])
        .stdout.toString('utf8').split('\0');
      const rows = [];
      for (let i = 0; i + 1 < parts.length; i += 2) rows.push({ status: parts[i], path: parts[i + 1] });
      return rows;
    },
    /** Deterministic merge of two commits. Writes only unreferenced objects. */
    mergeTree(a, b) {
      let out;
      try {
        out = run(['merge-tree', '--write-tree', '--name-only', '-z', '--no-messages', a, b], { ok: [0, 1] });
      } catch (error) {
        if (error instanceof GitFactsError && error.code === 'git-failed')
          throw new GitFactsError('merge-tree-unsupported', 'Deterministic merge needs Git 2.38 or newer: ' + error.message);
        throw error;
      }
      const tokens = out.stdout.toString('utf8').split('\0');
      const conflicts = [];
      for (const token of tokens.slice(1)) {
        if (token === '') break;
        conflicts.push(token);
      }
      return { clean: out.status === 0, tree: tokens[0], conflicts: [...new Set(conflicts)].sort() };
    },
    /** `owner/name` for a GitHub origin, or null. */
    repository() {
      const { status, stdout } = run(['remote', 'get-url', remote], { ok: [0, 2, 128] });
      const url = status === 0 ? stdout.toString('utf8').trim() : '';
      const name = githubOrigin.exec(url)?.[1];
      return name && !name.split('/').some(part => ['.', '..'].includes(part)) ? name : null;
    },
    /** The remote tracking ref of the default branch, with the commit it names. */
    defaultTarget() {
      const candidates = [];
      const { status, stdout } = run(['symbolic-ref', '--quiet', 'refs/remotes/' + remote + '/HEAD'], { ok: [0, 1, 128] });
      if (status === 0) candidates.push(stdout.toString('utf8').trim());
      candidates.push(...['main', 'master'].map(name => 'refs/remotes/' + remote + '/' + name));
      for (const ref of candidates) {
        const found = run(['rev-parse', '--verify', '--quiet', ref + '^{commit}'], { ok: [0, 1] });
        if (found.status === 0) return { ref, sha: found.stdout.toString('ascii').trim() };
      }
      return null;
    },
    remoteRef(branch) {
      const found = run(['rev-parse', '--verify', '--quiet', 'refs/remotes/' + remote + '/' + branch + '^{commit}'], { ok: [0, 1] });
      return found.status === 0 ? found.stdout.toString('ascii').trim() : null;
    },
  };
  return facts;
}

/**
 * Check that `head` is exactly the clean integration of `previousHead` and a target
 * commit: two parents in the order previousHead, target, the target in the target
 * branch history, and the deterministic merge tree with no further edits.
 */
export function verifyCleanSync(git, { previousHead, head, targetTip }) {
  const reasons = [];
  for (const id of [previousHead, head, targetTip])
    if (!git.has(id)) throw new GitFactsError('commit-missing', 'Commit ' + id + ' is not available locally');
  const parents = git.parents(head);
  if (parents.length !== 2 || parents[0] !== previousHead)
    return { ok: false, code: 'unexpected-parents', reasons: ['The new head must merge a target commit into the authorized head and nothing else'], parents };
  const baseSha = parents[1];
  if (baseSha === previousHead || git.isAncestor(baseSha, previousHead))
    return { ok: false, code: 'not-a-sync', reasons: ['The merged commit was already part of the authorized head'], parents, baseSha };
  if (!git.isAncestor(baseSha, targetTip))
    return { ok: false, code: 'base-not-on-target', reasons: ['The merged commit is not in the target branch history'], parents, baseSha };
  const expected = git.mergeTree(previousHead, baseSha);
  if (!expected.clean)
    return { ok: false, code: 'integration-not-clean', reasons: ['The target does not merge cleanly into the authorized head'], parents, baseSha, conflicts: expected.conflicts };
  const tree = git.tree(head);
  if (tree !== expected.tree)
    reasons.push('The new head contains edits beyond the deterministic integration');
  return reasons.length
    ? { ok: false, code: 'extra-edits', reasons, parents, baseSha, expectedTree: expected.tree, tree }
    : { ok: true, parents, baseSha, tree, targetTip };
}
