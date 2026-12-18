import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { syncSubject, syncGrant, reconcileSync } from '../shared/adlc/continuity/sync-grant.mjs';
import { runStorage } from './project-path.mjs';

function subject(state) {
  const read = key => state.artifacts?.[key]?.value;
  const context = read('merge_context'), plan = read('modernize_report');
  if (state.graphId !== 'verification' || plan?.baseBranch !== 'main' ||
      plan.headSha !== state.inputs.pr_head.headSha || plan.mergeBaseSha !== plan.baseSha ||
      plan.outcome !== 'MODERNIZE' || context?.riskLevel !== 'low' || context.neverAutoMerge?.length !== 0)
    throw Error('Sync delegation requires a current main-based verification and low merge risk');
  const { pr_head: pull, contract_pins: pins, verification_scope: scope } = state.inputs;
  return syncSubject({ project: state.project, pull, pins, scope, base: plan.baseSha,
    policy: [state.definitionDigest, state.graphVersion, state.releaseId],
    manifest: read('verification_manifest'), risk: context.risk ?? context,
    exception: state.decisions.some(d => d.nodeId === 'verification-exception') });
}

// The owner signs or confirms this entire value in supportingEvidence.sync_grant.
// Only the original G5 decision can issue a grant, never a refresh or a hook.
export function offerSyncGrant(state, issuer, issuedAt, expiresAt) {
  if (state.syncPredecessor || state.repairPredecessor || state.handoff || state.mode !== 'manual' || !state.active.includes('g5'))
    throw Error('Only the original active merge decision can offer clean sync');
  return syncGrant({ subject: subject(state), issuer, sourceRun: state.runId, issuedAt, expiresAt });
}
export function checkGrantProposal(state, proposal, actor, now = Date.now()) {
  const grant = proposal.supportingEvidence?.sync_grant;
  if (grant === undefined) return;
  if (proposal.nodeId !== 'g5' || proposal.outcome !== 'accept' || actor.kind !== 'human' ||
      !actor.roles.includes('human-owner') || !(grant?.issuedAt <= now && now < grant.expiresAt) ||
      !isDeepStrictEqual(grant, offerSyncGrant(state, actor.id, grant.issuedAt, grant.expiresAt)))
    throw Error('The proposed sync scope does not match the current owner decision');
}

export function revokeSyncGrant(state) {
  const grant = state.decisions.findLast(d => d.nodeId === 'g5')?.supportingEvidence?.sync_grant;
  const id = grant?.id?.match(/^sha256:([a-f0-9]{64})$/)?.[1];
  if (!id) throw Error('Select the original run with a confirmed clean sync grant');
  const folder = path.join(runStorage(state.project, {create:true}).primary, 'revoked-sync');
  mkdirSync(folder, { recursive:true });
  try { writeFileSync(path.join(folder,id), new Date().toISOString(), { flag:'wx', mode:0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  return { revoked: grant.id };
}

function readGit(project, ...args) {
  return execFileSync('git', ['--no-replace-objects', ...args], { cwd: project,
    encoding: 'utf8', timeout: 30000, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore','pipe','pipe'] });
}

// This conservative automatic subset excludes changes to code, tests, contracts,
// policy, configuration and generated inputs. Unknown impact needs normal review.
export function proveLocalSync(project, previousHead, previousBase, head, base) {
  if (![previousHead, previousBase, head, base].every(ref => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(ref)))
    throw Error('Missing full synchronization refs');
  const git = (...args) => readGit(project, ...args);
  const parents = git('show', '-s', '--format=%P', head).trim().split(' ');
  if (!isDeepStrictEqual(parents, [previousHead, base])) throw Error('Candidate has additional edits or unexpected parents');
  git('merge-base', '--is-ancestor', previousBase, previousHead);
  git('merge-base', '--is-ancestor', previousBase, base);
  const tree = git('merge-tree', '--write-tree', previousHead, base).trim();
  if (git('rev-parse', head + '^{tree}').trim() !== tree) throw Error('Manual merge resolution requires review');
  const changed = (a,b) => git('diff','--name-only','--no-renames','--no-ext-diff','-z',a,b,'--').split('\0').filter(Boolean);
  const target = changed(previousBase, base), original = new Set(changed(previousBase, previousHead));
  const unaffected = target.every(file => /^(?:README|CHANGELOG|docs\/[\w./-]+)\.md$/.test(file) && !original.has(file));
  return { previousHead, previousBase, head, base, complete: true, clean: true, unaffected };
}

export function resolveSyncGrant(state, readSource, now = Date.now()) {
  const chain = [], seen = new Set();
  let cursor = state;
  while (cursor.syncPredecessor) {
    const prior = cursor.syncPredecessor;
    if (seen.has(prior.runId) || seen.size >= 100) throw Error('Invalid synchronization lineage');
    seen.add(prior.runId);
    const parent = readSource(prior.runId);
    const {pr_head: before, ...oldInputs} = parent.inputs, {pr_head: after, ...nextInputs} = cursor.inputs;
    if (parent.project !== state.project || parent.runId !== prior.runId || parent.handoff ||
        parent.definitionDigest !== state.definitionDigest || parent.approvalMode !== state.approvalMode ||
        before.headSha !== prior.headSha || before.repository !== after.repository ||
        before.pullNumber !== after.pullNumber || !isDeepStrictEqual(oldInputs, nextInputs))
      return null;
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(after.headSha)) return null;
    chain.unshift({ previousHead: prior.headSha, previousBase: prior.baseSha, head: after.headSha });
    cursor = parent;
  }
  const decision = cursor.decisions.findLast(d => d.nodeId === 'g5');
  const grant = decision?.supportingEvidence?.sync_grant;
  if (!grant || decision.outcome !== 'accept' || decision.kind !== 'human' || !decision.roles.includes('human-owner'))
    return null;
  const original = subject(cursor);
  const id = grant.id?.match(/^sha256:([a-f0-9]{64})$/)?.[1];
  if (!id) throw Error('Invalid grant identity');
  const revoked = existsSync(path.join(runStorage(state.project).primary, 'revoked-sync', id));
  let base = original.base;
  const proof = chain.map((edge, index) => {
    const next = chain[index + 1]?.previousBase ?? readGit(state.project, 'show', '-s', '--format=%P', edge.head).trim().split(' ')[1];
    if (edge.previousBase !== base) throw Error('Unlinked synchronization base');
    base = next;
    return proveLocalSync(state.project, edge.previousHead, edge.previousBase, edge.head, base);
  });
  const current = { ...original, head: state.inputs.pr_head.headSha, base };
  const common = { grant, original, issuer: decision.actor, sourceRun: cursor.runId,
    chain: proof, now, stopped: false, revoked, effect: 'absent' };
  const eligible = reconcileSync({ ...common, current, checks: 'pending' });
  if (eligible.reason !== 'candidate-checks-required') return null;
  return { grant, execution() {
    const result = reconcileSync({ ...common, current: subject(state), checks: 'pass' });
    if (result.action !== 'authorize') throw Error('The new merge candidate needs a fresh decision');
    return result;
  } };
}
