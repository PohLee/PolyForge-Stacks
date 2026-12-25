import { ownerCopy } from './owner-language.mjs';
import { buildStatusNotice, renderApprovalBrief } from './approval-brief.mjs';
import { createHash } from 'node:crypto';
import { readCheckpoint, startRefreshSuccessor, withRefreshSource } from './engine.mjs';
import { confirmation, localOwner } from './harness-confirmation.mjs';
import { gitFacts } from './git-facts.mjs';
import { refreshQueueHead, verificationQueueBlock } from './merge-queue.mjs';
import { RepositoryAdapterError, resolveBranchWriter } from './repository-adapter.mjs';
import {
  HostEvidenceError, observationContext, observeContractPins, observePullRequest,
} from './host-observation.mjs';
import {
  claim, clearEscalation, decideDisposition, failureKey, holdsLease, impactOf, pendingWriteWindowMs, recordFailure,
  recordRaceLoss, refreshStore, release, verifySyncChain,
} from './main-drift.mjs';

// Coordinated response to a moving target branch for one personal verification run.
// Each invocation observes first, so a lost branch-update response is reconciled
// before any new write, and a bursty target collapses into the newest commit.
// Nothing here merges a PR, forces a push, signs, or answers for the owner.

const sleepSync = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const fail = message => { throw new Error(message); };

function context(opts) {
  const c = readCheckpoint(opts);
  const { state } = c;
  const pr = state.inputs?.pr_head;
  if (state.packId !== 'adlc' || state.graphId !== 'verification' || state.approvalMode !== 'harness' || !pr?.repository || !pr.pullNumber)
    fail('Refresh applies to a personal verification run bound to a PR head');
  return { c, state, pr, ctx: observationContext({ project: state.project, hostFacts: opts.hostFacts }) };
}

function gather(opts) {
  const base = context(opts);
  const { state, pr, ctx } = base;
  const warnings = [];
  let live, pins;
  try {
    live = observePullRequest(ctx, pr);
  } catch (error) {
    if (error instanceof HostEvidenceError) return { ...base, blocker: error.blocker, decision: decideDisposition({ state, live: undefined }) };
    throw error;
  }
  try {
    pins = observeContractPins(ctx, state.inputs.contract_pins, { sha: live.target.sha, ref: live.pull.baseRef, source: live.records[0].source },
      { head: live.pull.headSha });
  } catch (error) {
    if (!(error instanceof HostEvidenceError)) throw error;
    // A synchronization may not write while the contracts cannot be checked.
    warnings.push(error.blocker);
  }
  return { ...base, live, pins, warnings, decision: decideDisposition({ state, live, pins }) };
}

const summary = ({ state, live, pins }) => ({
  runId: state.runId, repository: state.inputs.pr_head.repository, pullNumber: state.inputs.pr_head.pullNumber,
  recordedHead: state.inputs.pr_head.headSha,
  ...(live && { observed: { headSha: live.pull.headSha, target: live.pull.baseRef, targetSha: live.target.sha, upToDate: live.upToDate,
    checks: live.checks.state, observedAt: live.records[0].capturedAt, expiresAt: live.records[0].expiresAt } }),
  ...(pins && { contracts: pins.rows.every(row => row.current) ? 'current' : pins.rows.filter(row => !row.current).map(row => ({ ...row })) }),
});

/** Read-only: the disposition of a run's PR against the live repository. No lease, no write. */
export function observeDrift(opts) {
  const g = gather(opts);
  return { ...summary(g), status: g.blocker ? 'evidence-blocked' : 'observed', ...g.decision,
    ...(g.blocker && { blocker: g.blocker }), ...(g.warnings?.length && { warnings: g.warnings }),
    ...(g.decision.disposition === 'replace-candidate' && g.decision.code === 'main-advanced' && {
      impact: impactOf({ git: g.ctx.git, head: g.live.pull.headSha, target: g.live.target.sha,
        declared: declaredPaths(g.state), pullChangedFiles: g.live.pull.changedFiles }) }) };
}

function declaredPaths(state) {
  return state.artifacts?.technical_tickets?.value?.tickets?.flatMap(ticket => ticket.likelyFiles ?? []) ?? [];
}

const blockerStatus = blocker => ({ status: 'evidence-blocked', blocker });
const stopped = status => ({ status, owner: 'none' });

function writerBlocker(runId, detail, code = 'branch-writer-not-configured') {
  return { status: 'evidence-blocked', code, fact: 'permission to update the PR branch',
    capability: 'a branch writer that merges the target into the PR branch (never forced) when the expected head matches',
    operator: 'repository administrator', detail,
    resume: 'Set POLYFORGE_BRANCH_WRITER=gh (or command with POLYFORGE_BRANCH_WRITER_COMMAND), or synchronize the branch manually and run polyforge refresh --run ' + runId };
}

function finish(opts, g, store, token, newHead, impact) {
  const { state, pr, ctx, live } = g;
  const subject = { repository: pr.repository, pullNumber: pr.pullNumber };
  const started = store.update(subject, (record, log) => {
    refreshQueueHead(state.project, pr, newHead);
    const successor = startRefreshSuccessor(opts, { predecessor: state, kind: g.kind ?? 'sync', headSha: newHead,
      targetTip: g.targetTip ?? live.target.sha, generation: token.generation, impact, repair: g.repair });
    record.pendingWrite = null;
    record.nextAttemptAt = null;
    record.raceLosses = 0;
    for (const key of Object.keys(record.attempts)) delete record.attempts[key];
    if (holdsLease(record, token)) record.active = null;
    log(record, { event: 'successor-started', runId: successor.runId, kind: successor.kind, headSha: newHead });
    return successor;
  });
  return { status: 'successor-started', ...summary(g), successor: started,
    notice: 'The PR was synchronized or repaired. A new verification run repeats every check. No owner action is needed for this step.' };
}

function adopt(opts, g, store, token, newHead, data) {
  const { state, pr, ctx, live } = g;
  const git = ctx.git;
  const origin = state.refreshLineage?.originHeadSha ?? pr.headSha;
  const missing = git.ensure([newHead], { fetch: ctx.fetch });
  if (missing.length) return blockerStatus({ status: 'evidence-blocked', code: 'commits-unavailable', fact: 'the new PR head', capability: 'a local copy of the new head',
    operator: 'project operator', detail: 'The new head could not be fetched', resume: 'Fetch it, then run polyforge refresh --run ' + state.runId });
  const chain = verifySyncChain(git, { originHead: origin, head: newHead, targetTip: live.target.sha });
  const impact = impactOf({ git, head: pr.headSha, target: live.target.sha, declared: declaredPaths(state), pullChangedFiles: null });
  if (chain.ok && chain.hops.some(hop => hop.previousHead === pr.headSha))
    return finish(opts, { ...g, kind: 'sync' }, store, token, newHead, impact);
  const repair = data.repair;
  if (repair) {
    // A repair that cannot be adopted spends one of the automatic attempts for its failure.
    const rejected = (status, code, detail, next) => {
      const key = repair.failureKey ?? failureKey({ repository: pr.repository, pullNumber: pr.pullNumber, kind: 'repair-rejected', paths: [] });
      const outcome = store.update({ repository: pr.repository, pullNumber: pr.pullNumber }, (record, log) => ({
        ...recordFailure(record, log, token, { key, kind: code, headSha: newHead, detail: { detail }, at: ctx.now(), spend: true }), escalation: record.escalation }));
      return outcome.escalated
        ? { status: 'escalated', ...summary(g), code, detail, escalation: outcome.escalation, owner: outcome.escalation.owner }
        : { status, code, ...summary(g), detail, attempts: outcome.attempts, next };
    };
    if (!git.isAncestor(pr.headSha, newHead))
      return rejected('unrecorded-change', 'history-rewritten', 'The new head does not contain the recorded head, so it replaces the candidate rather than repairing it',
        'Start a new verification run for the new head');
    if (!git.isAncestor(live.target.sha, newHead))
      return rejected('repair-not-current', 'repair-not-current', 'The repaired head does not include the current ' + live.pull.baseRef,
        'Synchronize the PR branch, then run polyforge refresh again');
    return finish(opts, { ...g, kind: 'repair', repair: { summary: repair.summary, tests: repair.tests, ...(repair.failureKey && { failureKey: repair.failureKey }) } },
      store, token, newHead, impact);
  }
  return { status: 'unrecorded-change', code: chain.code ?? 'edited-head', ...summary(g),
    detail: 'The PR head changed by more than a clean synchronization' + (chain.reasons ? ': ' + chain.reasons.join('; ') : ''),
    next: 'Record the change with refresh --data FILE ({"repair":{"summary":"...","tests":[{"name":"...","result":"pass"}]}}) or start a new verification run',
    owner: 'principal-engineer' };
}

function synchronize(opts, g, store, token, data) {
  const { state, pr, ctx, live } = g;
  const subject = { repository: pr.repository, pullNumber: pr.pullNumber };
  const git = ctx.git;
  const now = ctx.now;
  const merge = git.mergeTree(pr.headSha, live.target.sha);
  const impact = impactOf({ git, head: pr.headSha, target: live.target.sha, declared: declaredPaths(state), pullChangedFiles: live.pull.changedFiles });
  if (!merge.clean) {
    const key = failureKey({ repository: pr.repository, pullNumber: pr.pullNumber, kind: 'conflict', paths: merge.conflicts });
    const outcome = store.update(subject, (record, log) => ({ ...recordFailure(record, log, token, { key, kind: 'conflict', headSha: pr.headSha,
      detail: { paths: merge.conflicts }, at: now() }), escalation: record.escalation }));
    const failingCase = { kind: 'merge-conflict', head: pr.headSha, target: live.target.sha, paths: merge.conflicts };
    if (outcome.escalated) return { status: 'escalated', ...summary(g), failingCase, escalation: outcome.escalation, owner: outcome.escalation.owner };
    return { status: 'repair-required', ...summary(g), failureKey: key, failingCase, attempts: outcome.attempts, retryAt: outcome.retryAt ?? undefined,
      owner: 'principal-engineer', impact,
      next: 'Resolve the conflict on the PR branch with a normal commit (no force-push), add or run the affected tests, then run polyforge refresh --run '
        + state.runId + ' --data FILE with the repair record' };
  }
  let writer;
  try { writer = resolveBranchWriter(state.project, { writer: opts.hostFacts?.writer }); }
  catch (error) {
    if (error instanceof RepositoryAdapterError) return blockerStatus(writerBlocker(state.runId, error.message, 'branch-writer-misconfigured'));
    throw error;
  }
  if (!writer) {
    store.update(subject, (record, log) => { if (holdsLease(record, token)) record.active = null; log(record, { event: 'provisional', headSha: pr.headSha, tree: merge.tree }); });
    return { ...blockerStatus(writerBlocker(state.runId, 'No branch writer is configured, so the clean integration remains provisional')),
      ...summary(g), provisional: { clean: true, tree: merge.tree, target: live.target.sha }, impact };
  }
  // Reconcile before writing again: an earlier write may have been accepted but not observed.
  const previous = store.peek(subject).pendingWrite;
  if (previous && previous.expectedHead === pr.headSha && now().getTime() - Date.parse(previous.at) < pendingWriteWindowMs) {
    store.update(subject, (record) => { if (holdsLease(record, token)) record.active = null; });
    return { status: 'update-pending', ...summary(g), since: previous.at, next: 'Run polyforge refresh again after the provider finishes the update' };
  }
  store.update(subject, (record, log) => {
    record.pendingWrite = { expectedHead: pr.headSha, targetSha: live.target.sha, at: now().toISOString(), epoch: token.epoch };
    log(record, { event: 'write-intent', expectedHead: pr.headSha, targetSha: live.target.sha });
  });
  let result;
  try {
    result = store.update(subject, () => withRefreshSource(opts, state, () =>
      writer.updateBranch({ repository: pr.repository, pullNumber: pr.pullNumber, expectedHeadSha: pr.headSha })));
  }
  catch (error) {
    // The outcome is unknown. Keep the intent so the next call reconciles instead of repeating the write.
    store.update(subject, (record, log) => { if (holdsLease(record, token)) record.active = null; log(record, { event: 'write-unknown', detail: error.message }); });
    if (error instanceof RepositoryAdapterError) return blockerStatus(writerBlocker(state.runId, error.message, 'branch-writer-' + error.code));
    throw error;
  }
  if (result.status === 'head-changed') {
    const lost = store.update(subject, (record, log) => { record.pendingWrite = null; return recordRaceLoss(record, log, token, { headSha: pr.headSha, at: now() }); });
    return { status: lost.escalated ? 'escalated' : 'raced', ...summary(g), losses: lost.losses, retryAt: lost.retryAt,
      ...(lost.escalated && { owner: 'integration-owner' }), next: 'The branch changed during the update. The newest head is checked on the next run.' };
  }
  if (result.status === 'conflict' || result.status === 'forbidden') {
    store.update(subject, (record, log) => { record.pendingWrite = null; if (holdsLease(record, token)) record.active = null; log(record, { event: 'write-' + result.status }); });
    return result.status === 'forbidden' ? blockerStatus(writerBlocker(state.runId, result.message ?? 'The writer lacks permission', 'branch-update-forbidden'))
      : { status: 'repair-required', ...summary(g), failingCase: { kind: 'provider-conflict', head: pr.headSha, target: live.target.sha }, owner: 'principal-engineer',
          next: 'The provider reported a conflict that local Git did not. Inspect the PR branch before retrying.' };
  }
  const adapter = ctx.adapter('PR head after update');
  const attempts = opts.hostFacts?.pollAttempts ?? 15, pause = opts.hostFacts?.pollMs ?? 1000, sleep = opts.hostFacts?.sleep ?? sleepSync;
  let newHead;
  for (let i = 0; i < attempts && !newHead; i++) {
    const pull = adapter.pull({ repository: pr.repository, pullNumber: pr.pullNumber });
    if (pull.headSha !== pr.headSha) newHead = pull.headSha;
    else if (i + 1 < attempts) sleep(pause);
  }
  if (!newHead) {
    store.update(subject, (record, log) => { if (holdsLease(record, token)) record.active = null; log(record, { event: 'write-not-observed' }); });
    return { status: 'update-pending', ...summary(g), next: 'The provider accepted the update but the head has not moved yet. Run polyforge refresh again.' };
  }
  return adopt(opts, g, store, token, newHead, data);
}

/**
 * Observe, then act: synchronize the PR branch, adopt a verified new head, or
 * report exactly who must act. The successor run starts every check again.
 * `data`: { repair?: { summary, tests[] }, resume?: { reason } }.
 */
export function refreshPullRequest(opts, data = {}) {
  if (Object.keys(data).some(key => !['repair', 'resume'].includes(key))) fail('Refresh data accepts repair and resume');
  const { state, pr } = context(opts);
  const queue = verificationQueueBlock(state.project, pr);
  if (queue?.reason === 'not-queue-head') return { status: 'wait-merge-queue', queue };
  const now = opts.hostFacts?.now ?? (() => new Date());
  const store = refreshStore(state.project, { now });
  const subject = { repository: pr.repository, pullNumber: pr.pullNumber };
  if (data.resume) {
    const reason = data.resume.reason;
    if (typeof reason !== 'string' || !reason.trim()) fail('Resuming an escalated refresh requires a reason');
    const pending = store.update(subject, (record, log) => withRefreshSource(opts, state, () => {
      if (!record.escalation) fail('There is no active escalation to resume');
      const message = JSON.stringify({ purpose: 'polyforge-refresh-resume-v1', nodeId: 'resume-refresh',
        checkpoint: createHash('sha256').update(JSON.stringify(state)).digest('hex'),
        runId: state.runId, actor: localOwner.id, outcome: 'resume', subject, epoch: record.epoch,
        escalation: record.escalation, reason: reason.trim() });
      const receipt = confirmation(state, message, { replay: false });
      if (!receipt.accepted()) return receipt.request();
      clearEscalation(record, log, { reason, at: now(), by: localOwner.id, confirmationDigest: receipt.digest });
    }));
    if (pending) return pending;
  }
  const g = gather(opts);
  if (g.blocker) return { ...blockerStatus(g.blocker), ...summary(g) };
  const { decision } = g;
  const view = { ...summary(g), disposition: decision.disposition, code: decision.code, reason: decision.reason, next: decision.next, difference: decision.difference };
  if (decision.disposition === 'current') return { status: 'current', ...view };
  if (decision.disposition === 'refresh-evidence') return { status: 'refresh-evidence', ...view };
  if (decision.disposition === 'hold-reconcile') return { status: 'hold', ...view, ...(decision.successorRunId && { successorRunId: decision.successorRunId }) };
  if (decision.disposition === 'reopen-decision') return { status: 'reopen-decision', ...view, owner: 'contract-owner' };
  if (g.warnings?.length) return { ...blockerStatus(g.warnings[0]), ...view };
  const claimed = store.update(subject, (record, log) => claim(record, log, { now, runId: state.runId, headSha: g.live.pull.headSha, targetSha: g.live.target.sha }));
  if (!claimed.ok) {
    if (claimed.reason === 'escalated') return { status: 'escalated', ...view, escalation: claimed.escalation, owner: claimed.escalation.owner };
    if (claimed.reason === 'backoff') return { status: 'backoff', ...view, retryAt: claimed.retryAt };
    return { status: 'coalesced', ...view, since: claimed.active.claimedAt, notice: 'Another refresh of this PR is active. The newest target is used when it finishes.' };
  }
  // Every mutation after the claim (including writer dispatch and successor
  // creation) must still own the epoch under the per-PR lock.
  const fenced = {
    peek: store.peek.bind(store),
    update: (key, fn) => store.update(key, (record, log) => {
      if (!holdsLease(record, claimed.token) || Date.parse(record.active.expiresAt) <= now().getTime())
        fail('Refresh lease expired. Retry to reconcile the latest PR state.');
      return fn(record, log);
    }),
  };
  try {
    return decision.code === 'head-changed'
      ? adopt(opts, g, fenced, claimed.token, g.live.pull.headSha, data)
      : synchronize(opts, g, fenced, claimed.token, data);
  } catch (error) {
    // The branch may already have moved. The next call adopts it instead of writing again.
    if (error instanceof HostEvidenceError) return { ...blockerStatus(error.blocker), ...view };
    throw error;
  } finally {
    store.update(subject, (record, log) => { release(record, log, claimed.token, { event: 'released' }); });
  }
}


// A status cannot be answered as an approval. Keep provider diagnostics, exact
// object IDs and commands separate from the explanation shown to the owner.
export function refreshNotice(result, locale = process.env.POLYFORGE_OWNER_LOCALE ?? 'zh') {
  const copy = ownerCopy(locale);
  const key = result.status === 'observed' ? result.disposition : result.status;
  const rows = {
    'successor-started': ['The updated branch is ready for verification.', 'Reviewers will repeat all checks on the new version.', '\u5206\u652f\u5df2\u66f4\u65b0\uff0c\u53ef\u4ee5\u5f00\u59cb\u9a8c\u8bc1\u3002', '\u8bc4\u5ba1\u4eba\u5458\u4f1a\u5728\u65b0\u7248\u672c\u4e0a\u91cd\u65b0\u6267\u884c\u5168\u90e8\u68c0\u67e5\u3002'],
    'evidence-blocked': ['The system could not verify the current evidence.', 'The operator named in the details must restore access or supply the missing record before the check can run again.', '\u7cfb\u7edf\u65e0\u6cd5\u6838\u5b9e\u5f53\u524d\u8bc1\u636e\u3002', '\u8bf7\u7531\u8be6\u60c5\u4e2d\u5217\u51fa\u7684\u8d1f\u8d23\u4eba\u6062\u590d\u8bbf\u95ee\u6216\u8865\u5145\u7f3a\u5931\u7684\u8bb0\u5f55\uff0c\u518d\u91cd\u65b0\u68c0\u67e5\u3002'],
    'repair-required': ['The branch could not be integrated automatically.', 'Engineering must resolve the conflict and provide new test results.', '\u5206\u652f\u65e0\u6cd5\u81ea\u52a8\u96c6\u6210\u3002', '\u5de5\u7a0b\u8d1f\u8d23\u4eba\u9700\u8981\u89e3\u51b3\u51b2\u7a81\u5e76\u63d0\u4f9b\u65b0\u7684\u6d4b\u8bd5\u7ed3\u679c\u3002'],
    'unrecorded-change': ['The branch includes edits outside a clean update.', 'Engineering must document the change and its tests before verification restarts.', '\u5206\u652f\u5305\u542b\u540c\u6b65\u4ee5\u5916\u7684\u4fee\u6539\u3002', '\u5de5\u7a0b\u8d1f\u8d23\u4eba\u9700\u8981\u8bb0\u5f55\u6539\u52a8\u548c\u6d4b\u8bd5\uff0c\u518d\u91cd\u65b0\u9a8c\u8bc1\u3002'],
    escalated: ['Automatic retries have stopped.', 'The integration owner must investigate the repeated failure before resuming.', '\u81ea\u52a8\u91cd\u8bd5\u5df2\u505c\u6b62\u3002', '\u96c6\u6210\u8d1f\u8d23\u4eba\u9700\u8981\u68c0\u67e5\u53cd\u590d\u5931\u8d25\u7684\u539f\u56e0\u540e\u518d\u6062\u590d\u3002'],
    'reopen-decision': ['A contract used by this change has changed.', 'The contract owner must review the difference before work continues.', '\u8fd9\u6b21\u6539\u52a8\u4f9d\u8d56\u7684\u5408\u7ea6\u5df2\u6709\u53d8\u5316\u3002', '\u5408\u7ea6\u8d1f\u8d23\u4eba\u9700\u5148\u68c0\u67e5\u5dee\u5f02\uff0c\u518d\u7ee7\u7eed\u5de5\u4f5c\u3002'],
    'replace-candidate': ['The branch has moved since the last check.', 'Engineering will verify the new version before it can be merged.', '\u4e0a\u6b21\u68c0\u67e5\u540e\u5206\u652f\u5df2\u6709\u66f4\u65b0\u3002', '\u5de5\u7a0b\u4eba\u5458\u9700\u5148\u9a8c\u8bc1\u65b0\u7248\u672c\uff0c\u624d\u80fd\u5408\u5e76\u3002'],
    'refresh-evidence': ['The checks are incomplete.', 'Engineering must restore the checks and verify the result.', '\u68c0\u67e5\u5c1a\u672a\u5b8c\u6210\u3002', '\u5de5\u7a0b\u4eba\u5458\u9700\u8981\u6062\u590d\u68c0\u67e5\u5e76\u6838\u5b9e\u7ed3\u679c\u3002'],
    'hold-reconcile': ['Work is on hold.', 'Check the existing decision or merge receipt before continuing.', '\u5de5\u4f5c\u5df2\u6682\u505c\u3002', '\u7ee7\u7eed\u524d\u9700\u6838\u5bf9\u5df2\u6709\u7684\u51b3\u5b9a\u6216\u5408\u5e76\u56de\u6267\u3002']
  };
  const row = rows[key === 'hold' ? 'hold-reconcile' : key];
  if (!row) return {};
  const brief = buildStatusNotice({ locale, headline:copy.text('Verification update','\u9a8c\u8bc1\u8fdb\u5ea6'),
    happened:copy.text(row[0],row[2]), next:copy.text(row[1],row[3]),
    details:{status:result.status,code:result.code,blocker:result.blocker,owner:result.owner,difference:result.difference} });
  return { explanation:renderApprovalBrief(brief) };
}
