import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { isGitObjectId } from '../shared/adlc-creative-team/contracts/git-object-id.mjs';

// Read-only repository facts for a personal harness run, and an optional,
// separately configured branch writer. The reader can only issue GET requests.
// The writer can only ask the provider to merge the target into the PR branch
// when the expected old head still matches. Nothing here can force-push, merge a
// PR or change a ref directly.

export const repositoryAdapterVersion = 1;

export class RepositoryAdapterError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RepositoryAdapterError';
    this.code = code;
  }
}

const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const repositoryPattern = /^[\w.-]+\/[\w.-]+$/;
const failingConclusions = new Set(['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure', 'stale']);
const passingConclusions = new Set(['success', 'neutral', 'skipped']);

function subject({ repository, pullNumber }) {
  if (!repositoryPattern.test(repository ?? '') || (pullNumber !== undefined && !(Number.isSafeInteger(pullNumber) && pullNumber > 0)))
    throw new RepositoryAdapterError('invalid-subject', 'Expected a GitHub repository and positive PR number');
  return { repository, pullNumber };
}

export function normalizePull(json, { repository, pullNumber }) {
  const head = json?.head, base = json?.base;
  if (!isGitObjectId(head?.sha) || !nonempty(base?.ref) || !['open', 'closed'].includes(json?.state) || json?.number !== pullNumber)
    throw new RepositoryAdapterError('invalid-response', 'The repository returned an unexpected PR record');
  return {
    repository, pullNumber, state: json.state, merged: json.merged === true,
    mergeCommitSha: isGitObjectId(json.merge_commit_sha) && json.merged === true ? json.merge_commit_sha : null,
    draft: json.draft === true,
    headSha: head.sha, headRef: head.ref ?? null, headRepository: head.repo?.full_name ?? null,
    baseRef: base.ref, baseSha: isGitObjectId(base.sha) ? base.sha : null, baseRepository: base.repo?.full_name ?? repository,
    mergeable: typeof json.mergeable === 'boolean' ? json.mergeable : null,
    changedFiles: Number.isSafeInteger(json.changed_files) ? json.changed_files : null,
    updatedAt: json.updated_at ?? null,
  };
}

/** Combine check runs and commit statuses into one conservative result. */
export function normalizeChecks(runs, statuses) {
  const failing = [], pending = [];
  let total = 0;
  for (const run of runs ?? []) {
    total++;
    if (run.status !== 'completed') pending.push(run.name);
    else if (failingConclusions.has(run.conclusion)) failing.push(run.name);
    else if (!passingConclusions.has(run.conclusion)) failing.push(run.name);
  }
  for (const status of statuses?.statuses ?? []) {
    total++;
    if (status.state === 'pending') pending.push(status.context);
    else if (status.state !== 'success') failing.push(status.context);
  }
  const state = failing.length ? 'failing' : pending.length ? 'pending' : total ? 'passing' : 'none';
  return { state, total, failing: failing.sort(), pending: pending.sort() };
}

// Only the operator can declare advisory contexts. Unknown checks stay blocking.
export function classifyChecks(runs, statuses, policy) {
  const { required, advisory } = policy;
  if (![required, advisory].every(list => Array.isArray(list) && list.every(nonempty)) ||
      !required.length || new Set([...required, ...advisory]).size !== required.length + advisory.length)
    throw new RepositoryAdapterError('invalid-policy', 'Expected distinct required and advisory checks');
  const group = optional => normalizeChecks(runs.filter(r => advisory.includes(r.name) === optional),
    { statuses: statuses.filter(s => advisory.includes(s.context) === optional) });
  const blocking = group(false);
  const names = new Set([...runs.map(r => r.name), ...statuses.map(s => s.context)]);
  const missing = required.filter(name => !names.has(name));
  blocking.pending.push(...missing);
  if (missing.length && !blocking.failing.length) blocking.state = 'pending';
  return { ...blocking, missing, advisory: group(true) };
}

function classify(stderr, status) {
  const text = String(stderr);
  if (/HTTP 401|authentication|gh auth login|not logged in/i.test(text)) return ['unauthenticated', 'The GitHub CLI is not authenticated'];
  if (/HTTP 403|rate limit/i.test(text)) return [/rate limit/i.test(text) ? 'rate-limited' : 'forbidden', 'The repository refused the read: ' + text.trim().slice(0, 200)];
  if (/HTTP 404/i.test(text)) return ['not-found', 'The repository, PR or branch was not found or is not visible'];
  return ['failed', 'The repository request failed (' + status + '): ' + text.trim().slice(0, 200)];
}

function gh(project, method, endpoint, body, run = spawnSync) {
  const result = run('gh', ['api', '--hostname', 'github.com', '-H', 'Accept: application/vnd.github+json', '--method', method,
    endpoint, ...(body ? ['--input', '-'] : [])], {
    cwd: project, input: body ? JSON.stringify(body) : undefined, encoding: 'utf8', timeout: 30_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true,
  });
  if (result.error?.code === 'ENOENT') throw new RepositoryAdapterError('adapter-unavailable', 'The GitHub CLI (gh) is not installed');
  if (result.error) throw new RepositoryAdapterError('failed', 'The GitHub CLI failed: ' + result.error.message);
  if (result.status !== 0) {
    const [code, message] = classify(result.stderr, result.status);
    const error = new RepositoryAdapterError(code, message);
    error.httpStatus = /HTTP (\d{3})/.exec(String(result.stderr))?.[1];
    throw error;
  }
  try { return result.stdout.trim() ? JSON.parse(result.stdout) : {}; }
  catch { throw new RepositoryAdapterError('invalid-response', 'The repository returned malformed JSON'); }
}

export function createGhRepositoryAdapter(project, { run, checkPolicy } = {}) {
  const get = endpoint => gh(project, 'GET', endpoint, undefined, run);
  return {
    name: 'github-cli', version: repositoryAdapterVersion, readOnly: true,
    pull(input) {
      const { repository, pullNumber } = subject(input);
      return normalizePull(get(`repos/${repository}/pulls/${pullNumber}`), { repository, pullNumber });
    },
    branch({ repository, branch }) {
      subject({ repository });
      if (!nonempty(branch) || /[\s?#]/.test(branch)) throw new RepositoryAdapterError('invalid-subject', 'Invalid branch name');
      const json = get(`repos/${repository}/branches/${branch.split('/').map(encodeURIComponent).join('/')}`);
      if (!isGitObjectId(json?.commit?.sha)) throw new RepositoryAdapterError('invalid-response', 'The repository returned an unexpected branch record');
      return { repository, branch, sha: json.commit.sha, protected: json.protected === true };
    },
    checks({ repository, sha, branch }) {
      subject({ repository });
      if (!isGitObjectId(sha)) throw new RepositoryAdapterError('invalid-subject', 'Expected a commit ID');
      const pages = (endpoint, field, identity) => {
        const rows = [], seen = new Set();
        let total, combined;
        for (let page = 1; page <= 10; page++) {
          const result = get(`repos/${repository}/commits/${sha}/${endpoint}?per_page=100&page=${page}`);
          total ??= result.total_count;
          combined ??= result.state;
          if (!Number.isSafeInteger(total) || total !== result.total_count || !Array.isArray(result[field]) ||
              (endpoint === 'status' && (result.sha !== sha || combined !== result.state)))
            break;
          for (const row of result[field]) {
            const key = row[identity];
            if (key == null || seen.has(key))
              throw new RepositoryAdapterError('incomplete', 'The check list changed during pagination');
            seen.add(key);
            rows.push(row);
          }
          if (rows.length === total) return { rows, combined };
          if (!result[field].length || rows.length > total) break;
        }
        throw new RepositoryAdapterError('incomplete', 'The provider did not return a complete, consistent check list');
      };
      const runs = pages('check-runs', 'check_runs', 'id');
      const { rows: statuses, combined } = pages('status', 'statuses', 'context');
      const checks = normalizeChecks(runs.rows, { statuses });
      if (statuses.length && combined !== 'success' && checks.state === 'passing')
        throw new RepositoryAdapterError('incomplete', 'The combined commit status does not agree with the listed checks');
      const policy = branch && checkPolicy?.({ repository: repository.toLowerCase(), branch, sha });
      if (!policy) return { repository, sha, ...checks };
      if (!Array.isArray(policy.protectedChecks) || !policy.protectedChecks.every(nonempty))
        throw new RepositoryAdapterError('invalid-policy', 'Trusted host must supply protected checks');
      const classified = classifyChecks(runs.rows, statuses, policy);
      if (policy.protectedChecks.some(name => !policy.required.includes(name)))
        throw new RepositoryAdapterError('invalid-policy', 'All protected checks must be required');
      return { repository, sha, ...classified, policy };
    },
  };
}

/**
 * An adapter for any other source. The executable receives one JSON request on
 * stdin and prints one JSON answer. The runtime validates the answer shape, so a
 * misbehaving adapter can only produce a blocker, never an accepted fact.
 */
export function createCommandRepositoryAdapter(command, project, { run = spawnSync } = {}) {
  if (!path.isAbsolute(command)) throw new RepositoryAdapterError('invalid-config', 'The repository adapter command must be an absolute path');
  const call = request => {
    const result = run(command, [], { cwd: project, input: JSON.stringify({ version: repositoryAdapterVersion, readOnly: true, ...request }),
      encoding: 'utf8', timeout: 60_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
    if (result.error || result.status !== 0)
      throw new RepositoryAdapterError('failed', 'The repository adapter command failed' + (result.error ? ': ' + result.error.message : ''));
    try { return JSON.parse(result.stdout); }
    catch { throw new RepositoryAdapterError('invalid-response', 'The repository adapter returned malformed JSON'); }
  };
  return {
    name: 'command', version: repositoryAdapterVersion, readOnly: true,
    pull(input) {
      const { repository, pullNumber } = subject(input);
      const answer = call({ op: 'pull', repository, pullNumber });
      if (!isGitObjectId(answer?.headSha) || !nonempty(answer.baseRef) || !['open', 'closed'].includes(answer.state))
        throw new RepositoryAdapterError('invalid-response', 'The repository adapter returned an unexpected PR record');
      return { repository, pullNumber, state: answer.state, merged: answer.merged === true,
        mergeCommitSha: isGitObjectId(answer.mergeCommitSha) && answer.merged === true ? answer.mergeCommitSha : null,
        draft: answer.draft === true, headSha: answer.headSha, headRef: answer.headRef ?? null, headRepository: answer.headRepository ?? null,
        baseRef: answer.baseRef, baseSha: isGitObjectId(answer.baseSha) ? answer.baseSha : null, baseRepository: answer.baseRepository ?? repository,
        mergeable: typeof answer.mergeable === 'boolean' ? answer.mergeable : null, changedFiles: Number.isSafeInteger(answer.changedFiles) ? answer.changedFiles : null,
        updatedAt: answer.updatedAt ?? null };
    },
    branch({ repository, branch }) {
      subject({ repository });
      const answer = call({ op: 'branch', repository, branch });
      if (!isGitObjectId(answer?.sha)) throw new RepositoryAdapterError('invalid-response', 'The repository adapter returned an unexpected branch record');
      return { repository, branch, sha: answer.sha, protected: answer.protected === true };
    },
    checks({ repository, sha }) {
      subject({ repository });
      const answer = call({ op: 'checks', repository, sha });
      if (!['passing', 'failing', 'pending', 'none'].includes(answer?.state))
        throw new RepositoryAdapterError('invalid-response', 'The repository adapter returned an unexpected check record');
      return { repository, sha, state: answer.state, total: Number.isSafeInteger(answer.total) ? answer.total : 0,
        failing: Array.isArray(answer.failing) ? answer.failing : [], pending: Array.isArray(answer.pending) ? answer.pending : [] };
    },
  };
}

/**
 * Resolve the read-only adapter. Supplying an adapter object is for hosts and tests.
 * POLYFORGE_REPOSITORY_ADAPTER selects `gh` (the default), `none`, or `command`
 * with POLYFORGE_REPOSITORY_COMMAND set to an absolute executable path.
 */
export function resolveRepositoryAdapter(project, { adapter, checkPolicy, env = process.env } = {}) {
  if (adapter) {
    for (const method of ['pull', 'branch', 'checks'])
      if (typeof adapter[method] !== 'function') throw new RepositoryAdapterError('invalid-config', 'A repository adapter needs pull, branch and checks');
    if (adapter.readOnly !== true) throw new RepositoryAdapterError('invalid-config', 'A repository adapter for observations must be read-only');
    return adapter;
  }
  const kind = env.POLYFORGE_REPOSITORY_ADAPTER ?? 'gh';
  if (kind === 'none') return null;
  if (kind === 'gh') return createGhRepositoryAdapter(project,{ checkPolicy });
  if (kind === 'command') {
    if (!env.POLYFORGE_REPOSITORY_COMMAND) throw new RepositoryAdapterError('invalid-config', 'Set POLYFORGE_REPOSITORY_COMMAND to an absolute executable path');
    return createCommandRepositoryAdapter(env.POLYFORGE_REPOSITORY_COMMAND, project);
  }
  throw new RepositoryAdapterError('invalid-config', 'POLYFORGE_REPOSITORY_ADAPTER must be gh, command or none');
}

/**
 * The only write path. It asks the provider to merge the target branch into the
 * PR branch while the expected head still matches. It is never enabled implicitly.
 */
export function createGhBranchWriter(project, { run } = {}) {
  return {
    name: 'github-update-branch', version: repositoryAdapterVersion,
    updateBranch(input) {
      const { repository, pullNumber } = subject(input);
      if (!isGitObjectId(input.expectedHeadSha)) throw new RepositoryAdapterError('invalid-subject', 'An exact expected head is required');
      try {
        gh(project, 'PUT', `repos/${repository}/pulls/${pullNumber}/update-branch`, { expected_head_sha: input.expectedHeadSha }, run);
        return { status: 'accepted' };
      } catch (error) {
        if (error.httpStatus === '422') return { status: 'head-changed', message: error.message };
        if (error.httpStatus === '409') return { status: 'conflict', message: error.message };
        throw error;
      }
    },
  };
}

export function createCommandBranchWriter(command, project, { run = spawnSync } = {}) {
  if (!path.isAbsolute(command)) throw new RepositoryAdapterError('invalid-config', 'The branch writer command must be an absolute path');
  return {
    name: 'command', version: repositoryAdapterVersion,
    updateBranch(input) {
      const { repository, pullNumber } = subject(input);
      if (!isGitObjectId(input.expectedHeadSha)) throw new RepositoryAdapterError('invalid-subject', 'An exact expected head is required');
      const result = run(command, [], { cwd: project, encoding: 'utf8', timeout: 120_000, windowsHide: true,
        input: JSON.stringify({ version: repositoryAdapterVersion, op: 'update-branch', repository, pullNumber, expectedHeadSha: input.expectedHeadSha, force: false }) });
      if (result.error || result.status !== 0) throw new RepositoryAdapterError('failed', 'The branch writer command failed');
      let answer;
      try { answer = JSON.parse(result.stdout); } catch { throw new RepositoryAdapterError('invalid-response', 'The branch writer returned malformed JSON'); }
      if (!['accepted', 'head-changed', 'conflict', 'forbidden'].includes(answer?.status))
        throw new RepositoryAdapterError('invalid-response', 'The branch writer returned an unexpected status');
      return { status: answer.status, message: answer.message };
    },
  };
}

/** The branch writer must be named explicitly. Returns null when none is configured. */
export function resolveBranchWriter(project, { writer, env = process.env } = {}) {
  if (writer) {
    if (typeof writer.updateBranch !== 'function') throw new RepositoryAdapterError('invalid-config', 'A branch writer needs updateBranch');
    return writer;
  }
  const kind = env.POLYFORGE_BRANCH_WRITER;
  if (!kind || kind === 'none') return null;
  if (kind === 'gh') return createGhBranchWriter(project);
  if (kind === 'command') {
    if (!env.POLYFORGE_BRANCH_WRITER_COMMAND) throw new RepositoryAdapterError('invalid-config', 'Set POLYFORGE_BRANCH_WRITER_COMMAND to an absolute executable path');
    return createCommandBranchWriter(env.POLYFORGE_BRANCH_WRITER_COMMAND, project);
  }
  throw new RepositoryAdapterError('invalid-config', 'POLYFORGE_BRANCH_WRITER must be gh, command or none');
}
