import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { canonical } from '../shared/adlc/scheduling/canonical.mjs';
import { runStorage } from './project-path.mjs';
import { withRunLocks } from './run-files.mjs';
import { verifyCleanSync } from './git-facts.mjs';

// Decisions and durable bookkeeping for a moving target branch. Nothing in this
// module reaches the network. The refresh coordinator supplies observed facts.

export const maxRepairAttempts = 2;       // automatic attempts per distinct failure
export const maxRaceLosses = 3;           // lost races before the integration owner is asked
export const leaseMs = 10 * 60 * 1000;    // one active refresh per PR, fenced by epoch
export const backoffBaseMs = 60 * 1000;
export const backoffCapMs = 60 * 60 * 1000;
export const pendingWriteWindowMs = 5 * 60 * 1000;

const sha = value => createHash('sha256').update(value).digest('hex');

// ---------------------------------------------------------------- disposition

const terminalHolds = new Map([
  ['verification-held', 'The run was held or declined; a new commit does not lift an explicit hold'],
  ['pr-closed', 'The PR was closed in this run'],
  ['pr-rework', 'The run returned the work for rework; rework starts a new candidate'],
  ['review-escalation', 'The review was escalated; the escalation owner decides'],
  ['implementation-merge-requested', 'A merge was requested; reconcile its receipt before any new attempt'],
]);

/**
 * One disposition for the current state of a PR run. Stops, ownership and
 * unknown remote effects are checked before any freshness question.
 */
export function decideDisposition({ state, live, pins }) {
  const subject = state.inputs?.pr_head;
  const hold = (code, reason, extra) => ({ disposition: 'hold-reconcile', code, reason, next: { role: 'run-owner', action: 'reconcile' }, ...extra });
  if (state.supersededBy) return hold('superseded', 'This run was replaced by ' + state.supersededBy.runId, { successorRunId: state.supersededBy.runId });
  if (state.handoff) return hold('frozen', 'The run is frozen for a handoff');
  const end = state.ends?.find(item => terminalHolds.has(item.nodeId));
  if (end) return hold(end.nodeId, terminalHolds.get(end.nodeId));
  if (!live) return { disposition: 'refresh-evidence', code: 'not-observed', reason: 'The live PR has not been observed', next: { role: 'run-owner', action: 'observe' } };
  if (live.pull.merged || live.pull.state !== 'open')
    return hold(live.pull.merged ? 'merged' : 'closed', live.pull.merged ? 'The PR is merged' : 'The PR is closed', { mergeCommitSha: live.pull.mergeCommitSha ?? undefined });
  if (live.pull.headSha !== subject?.headSha)
    return { disposition: 'replace-candidate', code: 'head-changed', reason: 'The PR head changed after this run started',
      next: { role: 'principal-engineer', action: 'verify-new-head' },
      difference: { from: subject?.headSha, to: live.pull.headSha } };
  if (pins && !pins.current)
    return { disposition: 'reopen-decision', code: 'contracts-changed', reason: 'A pinned contract changed after the plan was approved',
      next: { role: 'contract-owner', action: 'reopen-plan' },
      difference: { contracts: pins.rows.filter(row => !row.current).map(({ contractId, section, reason }) => ({ contractId, section, reason })) } };
  if (!live.upToDate)
    return { disposition: 'replace-candidate', code: 'main-advanced', reason: `${live.pull.baseRef} advanced past this head`,
      next: { role: 'principal-engineer', action: 'synchronize' },
      difference: { target: live.target.sha, head: live.pull.headSha } };
  if (live.checks.state !== 'passing')
    return { disposition: 'refresh-evidence', code: 'checks-' + live.checks.state, reason: 'Required checks are ' + live.checks.state,
      next: { role: 'principal-engineer', action: 'restore-checks' }, difference: { failing: live.checks.failing, pending: live.checks.pending } };
  return { disposition: 'current', code: 'current', reason: 'The PR head is current against the target', next: { role: 'run-owner', action: 'continue' } };
}

// --------------------------------------------------------------------- impact

const sensitive = [
  /(^|\/)(package(-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|npm-shrinkwrap\.json|Cargo\.(toml|lock)|go\.(mod|sum)|Gemfile(\.lock)?|poetry\.lock|requirements[^/]*\.txt|pyproject\.toml)$/,
  /(^|\/)\.github\/(workflows|actions)\//, /(^|\/)(migrations?|schema|db)\//i, /(^|\/)(Dockerfile|docker-compose[^/]*|Makefile|tsconfig[^/]*\.json)$/,
  /(^|\/)(\.env[^/]*|config|settings)[^/]*\.(json|ya?ml|toml|mjs|js)$/i, /(^|\/)knowledge\/contracts\//,
];

/**
 * Informational impact of target changes on a PR. It never lowers the checks to
 * run: a successor always repeats every mandatory check. `no-declared-overlap`
 * means only that no declared path intersects, not that the change is harmless.
 */
export function impactOf({ git, head, target, declared = [], pullChangedFiles = null }) {
  const base = git.mergeBase(head, target);
  if (!base) return { classification: 'unknown', complete: false, requiredChecks: 'all', reasons: ['No merge base between the PR head and the target'] };
  const targetChanges = git.changes(base, target);
  const prChanges = git.changes(base, head);
  const prPaths = new Set(prChanges.map(row => row.path));
  const targetPaths = targetChanges.map(row => row.path);
  const overlapping = targetPaths.filter(file => prPaths.has(file));
  const declaredHits = targetPaths.filter(file => declared.some(item => file === item || file.startsWith(item.replace(/\/?$/, '/'))));
  const sensitiveHits = targetPaths.filter(file => sensitive.some(rule => rule.test(file)));
  const reasons = [];
  if (pullChangedFiles !== null && pullChangedFiles !== prChanges.length)
    reasons.push(`The repository reports ${pullChangedFiles} changed files but Git found ${prChanges.length}`);
  const classification = reasons.length ? 'unknown' : overlapping.length ? 'overlap' : sensitiveHits.length ? 'dependency-sensitive'
    : declaredHits.length ? 'declared-overlap' : 'no-declared-overlap';
  return { classification, complete: true, requiredChecks: 'all', mergeBase: base, targetChangeCount: targetChanges.length,
    prChangeCount: prChanges.length, overlappingPaths: overlapping, declaredPaths: declaredHits, sensitivePaths: sensitiveHits, reasons };
}

/** Walk first parents from head to the original authorized head. Every hop must be a clean sync. */
export function verifySyncChain(git, { originHead, head, targetTip, limit = 25 }) {
  const hops = [];
  let current = head;
  while (current !== originHead) {
    if (hops.length >= limit) return { ok: false, code: 'chain-too-long', reasons: ['The sync chain is longer than ' + limit + ' commits'], hops };
    const parents = git.parents(current);
    const previous = parents[0];
    if (!previous || parents.length !== 2) return { ok: false, code: 'chain-broken', reasons: ['A commit in the chain is not a synchronization merge'], hops };
    const hop = verifyCleanSync(git, { previousHead: previous, head: current, targetTip });
    if (!hop.ok) return { ...hop, hops };
    hops.push({ head: current, previousHead: previous, baseSha: hop.baseSha, tree: hop.tree });
    current = previous;
  }
  if (!hops.length) return { ok: false, code: 'not-a-sync', reasons: ['The head is the authorized head'], hops };
  return { ok: true, hops: hops.reverse(), baseSha: hops.at(-1).baseSha, tree: hops.at(-1).tree };
}

// --------------------------------------------------------------------- scopes

export const scopeDigest = state => 'sha256:' + sha(canonical({
  graph: [state.graphId, state.graphVersion], pins: state.inputs?.contract_pins ?? [], scope: state.inputs?.verification_scope ?? null,
}));

/** One successor per predecessor, new head, target base and scope. Safe to retry. */
export const successorRunId = ({ predecessorRunId, headSha, baseSha, scope, kind }) =>
  'refresh-' + sha(canonical({ predecessorRunId, headSha, baseSha, scope, kind })).slice(0, 32);

export const failureKey = ({ repository, pullNumber, kind, paths = [] }) =>
  sha(canonical({ repository: repository.toLowerCase(), pullNumber, kind, paths: [...paths].sort() })).slice(0, 24);

// ---------------------------------------------------------------------- store

const empty = (project, repository, pullNumber, key) => ({
  schemaVersion: 1, key, project, repository, pullNumber, epoch: 0, generation: 0, attempts: {}, raceLosses: 0,
  escalation: null, active: null, nextAttemptAt: null, pendingWrite: null, history: [],
});
const checksum = body => sha(JSON.stringify(body));

export function refreshStore(project, { now = () => new Date() } = {}) {
  const storage = runStorage(project, { create: true });
  const file = key => path.join(storage.primary, 'refresh', key + '.json');
  const read = (key, repository, pullNumber) => {
    const target = file(key);
    if (!existsSync(target)) return empty(project, repository, pullNumber, key);
    const { checksum: stored, ...body } = JSON.parse(readFileSync(target, 'utf8'));
    if (stored !== checksum(body)) throw new Error('Refresh record checksum mismatch. Restore a verified backup.');
    return body;
  };
  const write = record => {
    const { checksum: _drop, ...body } = record;
    const target = file(record.key);
    mkdirSync(path.dirname(target), { recursive: true });
    const tmp = target + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(tmp, JSON.stringify({ ...body, checksum: checksum(body) }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      renameSync(tmp, target);
    } finally { if (existsSync(tmp)) unlinkSync(tmp); }
  };
  const locked = (key, fn) => withRunLocks(storage.roots, 'refresh-' + key, fn);
  const log = (record, entry) => {
    record.history = [...record.history, { at: now().toISOString(), generation: record.generation, ...entry }].slice(-50);
  };
  return {
    key: ({ repository, pullNumber, operation = 'sync' }) => sha(project + '\0' + repository.toLowerCase() + '\0' + pullNumber + '\0' + operation).slice(0, 32),
    /** Read-modify-write under the per-PR lock. The callback mutates and may return a value. */
    update(subject, fn) {
      const key = this.key(subject);
      return locked(key, () => {
        const record = read(key, subject.repository, subject.pullNumber);
        const result = fn(record, log);
        write(record);
        return result;
      });
    },
    peek(subject) { return read(this.key(subject), subject.repository, subject.pullNumber); },
  };
}

const backoff = count => Math.min(backoffCapMs, backoffBaseMs * 2 ** Math.max(0, count - 1));

/** Take the single active refresh for a PR, or explain why none can start. */
export function claim(record, log, { now, runId, headSha, targetSha, leaseTtl = leaseMs }) {
  const at = now();
  if (record.escalation)
    return { ok: false, reason: 'escalated', escalation: record.escalation };
  if (record.active && Date.parse(record.active.expiresAt) > at.getTime() && record.active.runId !== runId)
    return { ok: false, reason: 'in-progress', active: record.active };
  if (record.active && Date.parse(record.active.expiresAt) > at.getTime() && record.active.runId === runId && record.active.headSha === headSha &&
      record.active.targetSha === targetSha)
    return { ok: false, reason: 'in-progress', active: record.active };
  if (record.nextAttemptAt && Date.parse(record.nextAttemptAt) > at.getTime())
    return { ok: false, reason: 'backoff', retryAt: record.nextAttemptAt };
  if (record.active) log(record, { event: 'lease-expired', runId: record.active.runId });
  record.epoch += 1;
  record.generation += 1;
  record.active = { generation: record.generation, epoch: record.epoch, runId, headSha, targetSha,
    claimedAt: at.toISOString(), expiresAt: new Date(at.getTime() + leaseTtl).toISOString() };
  log(record, { event: 'claimed', runId, headSha, targetSha });
  return { ok: true, token: { epoch: record.epoch, generation: record.generation } };
}

/** A writer holding an old epoch must not change anything. */
export function holdsLease(record, token) {
  return record.active?.epoch === token.epoch && record.active.generation === token.generation;
}

export function release(record, log, token, entry) {
  if (!holdsLease(record, token)) return false;
  record.active = null;
  log(record, entry);
  return true;
}

/**
 * Record a failure. First sight of a failure spends nothing: it routes the work to
 * the assigned engineer. Each failed repair (`spend`) on a new head spends one of
 * the automatic attempts. The same failure on the same head is one observation.
 * A new target commit supersedes without spending. At the limit the integration
 * owner is asked, once, and nothing retries until that owner resumes the PR.
 */
export function recordFailure(record, log, token, { key, kind, headSha, detail, at, spend = false }) {
  const previous = record.attempts[key];
  const count = (previous?.count ?? 0) + (spend && previous?.lastHead !== headSha ? 1 : 0);
  record.attempts[key] = { count, lastHead: headSha, kind, lastAt: at.toISOString() };
  record.active = holdsLease(record, token) ? null : record.active;
  if (count >= maxRepairAttempts) {
    record.escalation = { code: 'repair-budget-exhausted', owner: 'integration-owner', failureKey: key, kind, headSha, since: at.toISOString(),
      detail, resumeWhen: 'The integration owner records a resume with a reason after the cause is addressed' };
    record.nextAttemptAt = null;
  } else if (!previous || previous.lastHead !== headSha) record.nextAttemptAt = new Date(at.getTime() + backoff(Math.max(1, count))).toISOString();
  log(record, { event: 'failure', failureKey: key, kind, headSha, attempts: count, detail });
  return { attempts: count, escalated: !!record.escalation, retryAt: record.nextAttemptAt };
}

/** A race loss is not a repair attempt. Persistent starvation reaches the integration owner. */
export function recordRaceLoss(record, log, token, { headSha, at }) {
  record.raceLosses += 1;
  record.active = holdsLease(record, token) ? null : record.active;
  record.nextAttemptAt = new Date(at.getTime() + backoff(record.raceLosses)).toISOString();
  if (record.raceLosses >= maxRaceLosses)
    record.escalation = { code: 'refresh-starved', owner: 'integration-owner', headSha, since: at.toISOString(),
      detail: `The PR branch changed under ${record.raceLosses} automatic updates`, resumeWhen: 'The integration owner records a resume after the branch is quiet' };
  log(record, { event: 'race-lost', headSha, losses: record.raceLosses });
  return { losses: record.raceLosses, escalated: !!record.escalation, retryAt: record.nextAttemptAt };
}

export function clearEscalation(record, log, { reason, at, by = 'integration-owner' }) {
  if (typeof reason !== 'string' || !reason.trim()) throw new Error('Resuming an escalated refresh requires a reason');
  if (!record.escalation) return false;
  const key = record.escalation.failureKey;
  if (key) delete record.attempts[key];
  record.raceLosses = 0;
  record.nextAttemptAt = null;
  log(record, { event: 'resumed', by, reason: reason.trim(), previous: record.escalation.code, at: at.toISOString() });
  record.escalation = null;
  return true;
}
