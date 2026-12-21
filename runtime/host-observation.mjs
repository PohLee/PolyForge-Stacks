import { isDeepStrictEqual } from 'node:util';
import { canonical, sha256 } from '../shared/adlc/scheduling/canonical.mjs';
import { isGitObjectId } from '../shared/adlc-creative-team/contracts/git-object-id.mjs';
import { validateContractPins } from '../shared/adlc-creative-team/contracts/contract-pins.mjs';
import { gitFacts, GitFactsError } from './git-facts.mjs';
import { resolveRepositoryAdapter, RepositoryAdapterError } from './repository-adapter.mjs';

// Host observations for a personal harness run (versioned path, opt-in per run).
//
// A claim such as "the PR head is current" is established here from Git and a
// read-only repository adapter. An agent-supplied boolean never stands in for it
// and the owner is never asked to confirm it. When a fact cannot be established
// the caller gets a structured blocker that names the missing capability and the
// person who can supply it. Facts no host can observe (review independence,
// candidate provenance) keep their existing attestation path.

export const observationVersion = 1;
export const verifierId = 'polyforge-host-observation@' + observationVersion;
export const defaultObservationTtlMs = 10 * 60 * 1000;
export const defaultContractsRoot = 'knowledge/contracts';

/** The identity recorded for claims the host observed itself. */
export const hostObserver = Object.freeze({ id: 'polyforge-host-observer', kind: 'attestor', roles: Object.freeze(['evidence-attestor']) });
export const isHostAttestation = attestation => attestation?.method === 'host-observation';

export class HostEvidenceError extends Error {
  constructor(blocker) {
    super(blockerMessage(blocker));
    this.name = 'HostEvidenceError';
    this.blocker = blocker;
  }
}

function blockerMessage(b) {
  return [`${b.status === 'stale-subject' ? 'stale_subject' : 'evidence_blocked'}: ${b.code}`, b.detail,
    b.capability && 'Missing: ' + b.capability, b.operator && 'Ask: ' + b.operator, b.resume && 'Then: ' + b.resume]
    .filter(Boolean).join('. ');
}
const blocked = (code, fields) => new HostEvidenceError({ status: 'evidence-blocked', code, ...fields });
const stale = (code, disposition, fields) => new HostEvidenceError({ status: 'stale-subject', code, disposition, ...fields });

const adapterHelp = {
  'adapter-unavailable': ['a read-only repository adapter', 'Install and authenticate the GitHub CLI, then retry'],
  unauthenticated: ['an authenticated read-only repository session', 'Run gh auth login for github.com with read access, then retry'],
  forbidden: ['read access to the repository, pull request and checks', 'Grant the repository adapter read access to pull requests, branches and check runs, then retry'],
  'not-found': ['visibility of the repository, PR or branch', 'Confirm the repository and PR number and that the adapter can see them, then retry'],
  'rate-limited': ['repository API quota', 'Retry after the rate limit resets'],
  incomplete: ['a complete check listing', 'Reduce the check count or supply a repository adapter that pages the full list'],
  'invalid-config': ['a valid repository adapter configuration', 'Fix POLYFORGE_REPOSITORY_ADAPTER and its command settings'],
};

function adapterBlocker(fact, error) {
  if (error instanceof HostEvidenceError) return error;
  if (error instanceof RepositoryAdapterError) {
    const [capability, resume] = adapterHelp[error.code] ?? ['a working repository adapter', 'Check the adapter and retry'];
    return blocked('repository-' + error.code, { fact, capability, operator: 'project operator', detail: error.message, resume });
  }
  if (error instanceof GitFactsError)
    return blocked('git-' + error.code, { fact, capability: 'a readable local Git repository with the needed commits', operator: 'project operator',
      detail: error.message, resume: 'Fetch the missing commits or fix the checkout, then retry' });
  return error;
}

export function observationContext({ project, hostFacts = {}, env = process.env } = {}) {
  const now = hostFacts.now ?? (() => new Date());
  let adapter, resolved = false;
  return {
    project,
    git: hostFacts.git ?? gitFacts(project),
    now,
    ttlMs: hostFacts.ttlMs ?? defaultObservationTtlMs,
    fetch: hostFacts.fetch !== false,
    contractsRoot: hostFacts.contractsRoot ?? defaultContractsRoot,
    adapter(fact) {
      if (!resolved) {
        if (!hostFacts.repository && env.POLYFORGE_REPOSITORY_ADAPTER === 'command')
          throw blocked('untrusted-observer', { fact, capability: 'a trusted repository reader', operator: 'project operator',
            detail: 'An environment-selected command cannot certify repository facts',
            resume: 'Use the GitHub CLI or have a trusted host supply the repository reader' });
        try { adapter = resolveRepositoryAdapter(project, { adapter: hostFacts.repository, checkPolicy: hostFacts.checkPolicy, env }); }
        catch (error) { throw adapterBlocker(fact, error); }
        resolved = true;
      }
      if (!adapter)
        throw blocked('repository-adapter-not-configured', { fact, capability: 'a read-only repository adapter', operator: 'project operator',
          detail: 'POLYFORGE_REPOSITORY_ADAPTER is none', resume: 'Enable the gh or command adapter so the host can read the live PR' });
      return adapter;
    },
  };
}

function observed(ctx, kind, source, subject, facts) {
  const at = ctx.now();
  const body = { version: observationVersion, kind, verifier: verifierId, source, subject,
    capturedAt: at.toISOString(), expiresAt: new Date(at.getTime() + ctx.ttlMs).toISOString(), facts };
  return { ...body, digest: sha256(canonical(body)) };
}

/** Integrity, version and expiry of a stored observation. A caller must still re-observe before a side effect. */
export function checkObservation(record, { now = new Date() } = {}) {
  if (!record || typeof record !== 'object') return { ok: false, reason: 'missing' };
  const { digest, ...body } = record;
  if (record.version !== observationVersion || record.verifier !== verifierId) return { ok: false, reason: 'unsupported-verifier' };
  let expected;
  try { expected = sha256(canonical(body)); } catch { return { ok: false, reason: 'malformed' }; }
  if (digest !== expected) return { ok: false, reason: 'digest-mismatch' };
  if (!(Date.parse(record.expiresAt) > now.getTime())) return { ok: false, reason: 'expired' };
  return { ok: true };
}

function call(fact, fn) {
  try { return fn(); } catch (error) { throw adapterBlocker(fact, error); }
}

function requireCommits(ctx, fact, ids) {
  const missing = call(fact, () => ctx.git.ensure(ids, { fetch: ctx.fetch }));
  if (missing.length)
    throw blocked('commits-unavailable', { fact, capability: 'local copies of ' + missing.map(id => id.slice(0, 12)).join(', '),
      operator: 'project operator', detail: 'The commits are not in the local object database and could not be fetched',
      resume: 'Fetch the PR head and target branch into this checkout, then retry' });
}

function requireMain(pull, repository, fact) {
  if (pull.baseRef !== 'main' || pull.baseRepository?.toLowerCase() !== repository.toLowerCase())
    throw blocked('target-mismatch', { fact, capability: 'a PR targeting main in the recorded repository',
      operator: 'run owner', detail: 'The observed target does not match the authorized repository and branch',
      resume: 'Check the PR target before starting verification again' });
}

/** Live PR, target tip and check facts, bound to the exact PR subject. */
export function observePullRequest(ctx, { repository, pullNumber, headSha }) {
  const fact = 'live pull request ' + repository + '#' + pullNumber;
  const adapter = ctx.adapter(fact);
  const pull = call(fact, () => adapter.pull({ repository, pullNumber }));
  if (pull.baseRepository && pull.baseRepository.toLowerCase() !== repository.toLowerCase())
    throw blocked('repository-mismatch', { fact, capability: 'a PR in the recorded repository', operator: 'project operator',
      detail: 'The PR belongs to ' + pull.baseRepository, resume: 'Start the run from the repository that owns the PR' });
  requireMain(pull, repository, fact);
  const target = call(fact, () => adapter.branch({ repository, branch: pull.baseRef }));
  if (pull.baseSha && pull.baseSha !== target.sha)
    throw blocked('target-moved', { fact, capability: 'a consistent PR and target snapshot', operator: 'run owner',
      detail: 'The target changed during observation', resume: 'Retry to read the new target' });
  const checks = call(fact, () => adapter.checks({ repository, sha: pull.headSha, branch: pull.baseRef }));
  requireCommits(ctx, fact, [pull.headSha, target.sha, ...(isGitObjectId(headSha) ? [headSha] : [])]);
  const upToDate = call(fact, () => ctx.git.isAncestor(target.sha, pull.headSha));
  const source = { type: 'repository', adapter: adapter.name, adapterVersion: adapter.version };
  const subject = { repository, pullNumber };
  const records = [
    observed(ctx, 'repository-pull', source, subject, pull),
    observed(ctx, 'repository-branch', source, { repository, branch: pull.baseRef }, { sha: target.sha, protected: target.protected === true }),
    observed(ctx, 'repository-checks', source, { repository, sha: pull.headSha }, { state: checks.state, total: checks.total, failing: checks.failing, pending: checks.pending,
      ...(checks.advisory && { advisory: checks.advisory, missing: checks.missing, policy: checks.policy }) }),
    observed(ctx, 'git-ancestry', { type: 'git' }, { ancestor: target.sha, descendant: pull.headSha }, { upToDate }),
  ];
  return { pull, target, checks, upToDate, records };
}

function targetTip(ctx, fact, pr) {
  if (pr?.repository && pr.pullNumber) {
    const adapter = ctx.adapter(fact);
    const pull = call(fact, () => adapter.pull({ repository: pr.repository, pullNumber: pr.pullNumber }));
    requireMain(pull, pr.repository, fact);
    const branch = call(fact, () => adapter.branch({ repository: pr.repository, branch: pull.baseRef }));
    return { sha: branch.sha, ref: pull.baseRef, source: { type: 'repository', adapter: adapter.name, adapterVersion: adapter.version } };
  }
  const local = call(fact, () => ctx.git.defaultTarget());
  if (!local)
    throw blocked('target-unknown', { fact, capability: 'a known target branch', operator: 'project operator',
      detail: 'No origin/HEAD, origin/main or origin/master tracking ref exists', resume: 'Fetch the target branch or configure the repository adapter' });
  return { sha: local.sha, ref: local.ref, source: { type: 'git-ref', note: 'Local tracking ref; fetch to refresh' } };
}

function indexEntry(ctx, commit, contractId) {
  const bytes = ctx.git.read(commit, ctx.contractsRoot + '/INDEX.json');
  if (!bytes) return undefined;
  let rows;
  try { rows = JSON.parse(bytes.toString('utf8')); } catch { return undefined; }
  if (!Array.isArray(rows)) return undefined;
  return rows.find(row => typeof row?.contractId === 'string' && row.contractId.toLowerCase() === contractId.toLowerCase()) ?? null;
}

/**
 * Whether each pin is published (merged into the target) and current (its
 * section is unchanged at the target tip). Reads only committed files.
 */
export function observeContractPins(ctx, pins, tip, { head } = {}) {
  const fact = 'contract pins';
  validateContractPins(pins);
  requireCommits(ctx, fact, [...pins.map(pin => pin.commit), tip.sha]);
  const rows = pins.map(pin => {
    const atPin = call(fact, () => indexEntry(ctx, pin.commit, pin.contractId));
    if (!atPin)
      throw blocked('contract-index-unavailable', { fact, capability: 'a committed contract index naming ' + pin.contractId + ' at ' + pin.commit.slice(0, 12),
        operator: 'contract owner', detail: ctx.contractsRoot + '/INDEX.json does not list the pinned contract at its commit',
        resume: 'Commit the index entry, or use a signed attestation for contracts held outside this repository' });
    const folder = ctx.contractsRoot + '/' + atPin.folder + '/' + pin.section;
    const atTip = call(fact, () => indexEntry(ctx, tip.sha, pin.contractId));
    const pinned = call(fact, () => ctx.git.entry(pin.commit, folder));
    const latest = call(fact, () => ctx.git.entry(tip.sha, folder));
    const published = call(fact, () => ctx.git.isAncestor(pin.commit, tip.sha));
    const current = published && !!pinned && pinned === latest && atTip?.status === 'active' && atTip.folder === atPin.folder;
    return { contractId: pin.contractId, section: pin.section, commit: pin.commit, published, current,
      ...(head ? { inPullRequest: call(fact, () => ctx.git.isAncestor(pin.commit, head)) } : {}),
      ...(current ? {} : { reason: !published ? 'not-merged' : !pinned ? 'section-missing' : atTip?.status !== 'active' ? 'inactive' : 'section-changed' }) };
  });
  return {
    rows, published: rows.every(row => row.published), current: rows.every(row => row.current),
    pins: pins.map(({ contractId, section, commit }) => ({ contractId, section, commit })),
    record: observed(ctx, 'git-contracts', tip.source, { target: tip.sha, ref: tip.ref }, { rows }),
  };
}

function guardPins(pins, rows) {
  const stale = rows.filter(row => !row.current);
  return stale.map(row => `${row.contractId}/${row.section} (${row.reason})`).join(', ') || pins.length + ' pins';
}

/** Claims the host can establish at a pin-based start. */
export function observeStart(ctx, inputs) {
  const pr = inputs.pr_head && inputs.pr_head.pullNumber ? inputs.pr_head : undefined;
  const fact = 'contract publication';
  const tip = targetTip(ctx, fact, pr);
  const pins = observeContractPins(ctx, inputs.contract_pins, tip);
  if (!pins.published)
    throw blocked('contracts-unpublished', { fact, capability: 'pinned contracts merged into ' + tip.ref, operator: 'contract owner',
      detail: 'Not merged: ' + guardPins(inputs.contract_pins, pins.rows.filter(row => !row.published)), resume: 'Merge the contract change, then pin its merge commit' });
  if (!pins.current)
    throw stale('contracts-changed', 'reopen-decision', { fact, detail: 'Superseded: ' + guardPins(inputs.contract_pins, pins.rows.filter(row => !row.current)),
      operator: 'the owner of the changed contract', resume: 'Refresh the contract pins and re-confirm the plan against the current contract' });
  return { claims: { currentContracts: true, publicationVerified: true }, records: [pins.record] };
}

const requirements = {
  verification: {
    'request-merge': { action: 'submit', claims: ['currentContracts', 'currentPull', 'headSha'], upToDate: true },
    g5: { action: 'decide', claims: ['currentContracts', 'currentPull', 'headSha', 'pullSnapshot'], upToDate: true },
    'acceptance-gate': { action: 'decide', claims: ['currentContracts', 'currentPull', 'headSha'], except: ['0.1.7'] },
    'verification-exception': { action: 'decide', claims: ['currentContracts', 'currentPull', 'headSha'] },
  },
  'code-delivery': {
    'collect-delivery-evidence': { action: 'submit', claims: ['mergeReceiptVerified', 'currentContracts', 'mergeReceipt'], except: ['0.1.0'] },
  },
};

/** The claims the host observes for this step, or null when the step has no observed claim. */
export function observedRequirement(graph, nodeId, action) {
  const rule = requirements[graph?.id]?.[nodeId];
  return rule && rule.action === action && !rule.except?.includes(graph.version) ? rule : null;
}

export const observableClaimKeys = new Set(['currentContracts', 'currentPull', 'headSha', 'pullSnapshot', 'publicationVerified',
  'mergeReceiptVerified', 'mergeReceipt']);

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Combine claims supplied by the agent with observed ones. An agent value that
 * contradicts an observation is rejected, never preferred and never silently dropped.
 */
export function mergeClaims(supplied = {}, observedClaims) {
  const merged = { ...supplied };
  const conflict = key => { throw new Error(`Claim ${key} conflicts with the host observation. Omit it: the host supplies observed facts.`); };
  for (const [key, value] of Object.entries(observedClaims)) {
    if (!Object.hasOwn(supplied, key)) { merged[key] = value; continue; }
    if (plain(value) && plain(supplied[key])) {
      for (const [inner, expected] of Object.entries(value))
        if (Object.hasOwn(supplied[key], inner) && !isDeepStrictEqual(supplied[key][inner], expected)) conflict(key + '.' + inner);
      merged[key] = { ...supplied[key], ...value };
    } else if (!isDeepStrictEqual(supplied[key], value)) conflict(key);
  }
  return merged;
}

export function suppliedClaims(attestation) {
  if (attestation === undefined) return {};
  if (!['harness', 'host-observation'].includes(attestation.method) || !plain(attestation.claims ?? {}) ||
      Object.keys(attestation).some(key => !['method', 'claims'].includes(key)))
    throw new Error('Use a host-observation attestation with only non-observable claims');
  return attestation.claims ?? {};
}

function verificationClaims(ctx, state, rule) {
  const pr = state.inputs?.pr_head;
  if (!pr?.repository || !pr.pullNumber || !isGitObjectId(pr.headSha))
    throw blocked('pull-subject-missing', { fact: 'PR identity', capability: 'a run bound to an exact PR head', operator: 'run owner',
      detail: 'The run has no pr_head', resume: 'Start the verification run with an exact PR head' });
  const live = observePullRequest(ctx, pr);
  const fact = 'live pull request ' + pr.repository + '#' + pr.pullNumber;
  if (live.pull.merged || live.pull.state !== 'open')
    throw stale('pull-not-open', 'hold-reconcile', { fact, detail: live.pull.merged ? 'The PR is already merged' : 'The PR is closed',
      operator: 'run owner', resume: 'Reconcile the merge receipt or close this run' });
  if (live.pull.headSha !== pr.headSha)
    throw stale('head-changed', 'replace-candidate', { fact, detail: `The PR head is now ${live.pull.headSha.slice(0, 12)}, not ${pr.headSha.slice(0, 12)}`,
      operator: 'run owner', resume: 'Run polyforge refresh --run ' + state.runId + ' to verify the new head in a successor run' });
  if (rule.upToDate && !live.upToDate)
    throw stale('main-advanced', 'replace-candidate', { fact, detail: `${live.pull.baseRef} advanced to ${live.target.sha.slice(0, 12)} after this head`,
      operator: 'run owner', resume: 'Run polyforge refresh --run ' + state.runId + ' to synchronize and verify in a successor run' });
  if (rule.upToDate) {
    const basis = state.artifacts?.modernize_report?.value;
    if (basis && (basis.baseBranch !== 'main' || basis.baseSha !== live.target.sha ||
        basis.mergeBaseSha !== live.target.sha || basis.headSha !== live.pull.headSha))
      throw stale('basis-changed', 'reopen-decision', { fact, operator: 'principal engineer',
        detail: 'The live target or head differs from the tested basis', resume: 'Repeat verification against the current main branch' });
    if (live.pull.draft || live.pull.mergeable === false || live.checks.state !== 'passing' || !(live.checks.total > 0))
      throw blocked('merge-not-ready', { fact, capability: 'a ready PR with passing checks', operator: 'principal engineer',
        detail: 'The PR is a draft, conflicts with main or lacks passing checks', resume: 'Restore merge readiness and repeat verification' });
  }
  const pins = observeContractPins(ctx, state.inputs.contract_pins, { sha: live.target.sha, ref: live.pull.baseRef,
    source: live.records[0].source }, { head: pr.headSha });
  if (!pins.current)
    throw stale('contracts-changed', 'reopen-decision', { fact: 'contract pins', detail: 'Superseded: ' + guardPins(state.inputs.contract_pins, pins.rows.filter(row => !row.current)),
      operator: 'the owner of the changed contract', resume: 'Reopen the plan against the current contract' });
  const claims = { currentContracts: true, currentPull: true, headSha: pr.headSha };
  if (rule.claims.includes('pullSnapshot')) {
    claims.pullSnapshot = {
      headSha: live.pull.headSha, upToDate: live.upToDate, checksPassed: live.checks.state === 'passing',
      currentPins: pins.pins, prPins: pins.rows.filter(row => row.inPullRequest).map(({ contractId, section, commit }) => ({ contractId, section, commit })),
      baseRef: live.pull.baseRef, targetSha: live.target.sha, checks: { state: live.checks.state, total: live.checks.total },
    };
  }
  return { claims, records: [...live.records, pins.record] };
}

function deliveryClaims(ctx, state, signedReceipt) {
  const request = state.inputs?.implementation_merge_request;
  const fact = 'merge receipt';
  if (!request?.repository || !request.pullNumber)
    throw blocked('merge-request-missing', { fact, capability: 'a recorded merge request', operator: 'run owner', detail: 'The run has no merge request',
      resume: 'Start code delivery with the exact merge request' });
  const adapter = ctx.adapter(fact);
  const pull = call(fact, () => adapter.pull({ repository: request.repository, pullNumber: request.pullNumber }));
  requireMain(pull, request.repository, fact);
  if (!pull.merged || !pull.mergeCommitSha || pull.headSha !== request.headSha)
    throw blocked('merge-not-observed', { fact, capability: 'a merged PR whose merge commit and head match the request', operator: 'merge executor',
      detail: pull.merged ? 'The merged head differs from the requested head' : 'The PR is not merged',
      resume: 'Wait for the merge receipt or reconcile the outcome, then collect the evidence again' });
  const branch = call(fact, () => adapter.branch({ repository: request.repository, branch: pull.baseRef }));
  requireCommits(ctx, fact, [pull.mergeCommitSha, branch.sha]);
  if (!call(fact, () => ctx.git.isAncestor(pull.mergeCommitSha, branch.sha)))
    throw blocked('merge-not-on-target', { fact, capability: 'a merge commit in the target branch', operator: 'merge executor',
      detail: 'The reported merge commit is not in ' + pull.baseRef, resume: 'Reconcile the merge outcome with the repository' });
  const tip = { sha: branch.sha, ref: pull.baseRef, source: { type: 'repository', adapter: adapter.name, adapterVersion: adapter.version } };
  const pins = observeContractPins(ctx, state.inputs.contract_pins, tip);
  if (!pins.published) throw blocked('contracts-unpublished', { fact: 'contract pins', capability: 'pinned contracts merged into ' + pull.baseRef,
    operator: 'contract owner', detail: 'A pinned contract is not merged', resume: 'Merge the contract change' });
  if (!pins.current)
    throw stale('contracts-changed', 'reopen-decision', { fact, operator: 'contract owner',
      detail: 'The merged contracts are no longer current', resume: 'Reconcile the delivery against the current contracts' });
  // GitHub proves the merge but cannot attest to an internal decision or QA revision.
  const receipt = { repository: request.repository, pullNumber: request.pullNumber, headSha: request.headSha,
    decisionId: request.decisionId, manifestId: request.manifest.id, revisionId: request.manifest.revisionId, mergeCommitSha: pull.mergeCommitSha };
  if (!isDeepStrictEqual(signedReceipt, receipt))
    throw blocked('receipt-binding-missing', { fact, capability: 'an independently signed merge receipt', operator: 'merge executor',
      detail: 'The provider cannot verify the decision and QA revision for this merge',
      resume: 'Supply the exact mergeReceipt signed by a project evidence attestor' });
  return {
    claims: { mergeReceiptVerified: true, currentContracts: true, mergeReceipt: receipt },
    records: [observed(ctx, 'repository-pull', tip.source, { repository: request.repository, pullNumber: request.pullNumber }, pull), pins.record],
  };
}

/** Collect the observed claims for one step. Throws a HostEvidenceError when a fact cannot be established. */
export function collectClaims(ctx, state, graph, nodeId, action, signedReceipt) {
  const rule = observedRequirement(graph, nodeId, action);
  if (!rule) return null;
  return graph.id === 'code-delivery' ? deliveryClaims(ctx, state, signedReceipt) : verificationClaims(ctx, state, rule);
}

export const observedStartGraphs = ['implementation', 'verification', 'code-delivery'];

/** A compact, durable copy of what the host saw. */
export function receiptOf(records) {
  return { verifier: verifierId, version: observationVersion,
    records: records.map(({ kind, source, subject, capturedAt, expiresAt, digest }) => ({ kind, source, subject, capturedAt, expiresAt, digest })) };
}
