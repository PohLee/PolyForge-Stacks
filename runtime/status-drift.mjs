import { execFileSync } from 'node:child_process';
import { isGitObjectId } from '../shared/adlc-creative-team/contracts/git-object-id.mjs';
import { gitFacts } from './git-facts.mjs';
import { impactOf } from './main-drift.mjs';

// Local Git only. The live repository comparison is `polyforge drift`. Impact is
// informational: every mandatory check still repeats after a synchronization.
function pullRequestDrift(state, target) {
  const head = state.inputs?.pr_head?.headSha;
  if (!isGitObjectId(head)) return undefined;
  try {
    const git = gitFacts(state.project);
    const tip = git.commit(target) ?? (/^[\w./-]+$/.test(target) ? git.run(['rev-parse', '--verify', '--quiet', '--end-of-options', target + '^{commit}'], { ok: [0, 1] }).stdout.toString('ascii').trim() : '');
    if (!isGitObjectId(tip) || !git.has(head)) return { status: 'unavailable', reason: 'The PR head or target is not in the local object database' };
    const upToDate = git.isAncestor(tip, head);
    return { status: upToDate ? 'current' : 'behind', head, target: tip, upToDate,
      ...(!upToDate && { behind: Number(git.run(['rev-list', '--count', head + '..' + tip]).stdout.toString().trim()),
        impact: impactOf({ git, head, target: tip, declared: state.artifacts?.technical_tickets?.value?.tickets?.flatMap(t => t.likelyFiles ?? []) ?? [] }) }),
      ...(!upToDate && state.hostObservation && { action: 'polyforge refresh --run ' + state.runId }) };
  } catch (error) { return { status: 'unavailable', reason: error.message }; }
}

export function statusDrift(state, target) {
  const pullRequest = pullRequestDrift(state, target);
  const result = statusDriftBase(state, target);
  return pullRequest ? { ...result, pullRequest } : result;
}

function statusDriftBase(state, target) {
  const read = name => state.artifacts?.[name]?.value;
  const snapshot = state.inputs?.projectReadiness;
  const plan = read('technical_tickets');
  const base = snapshot?.baseCommit ?? plan?.baseCommit ?? read('spike_readiness')?.baseCommit ??
    read('spike_plan')?.baseCommit ?? state.localContractRevision?.verifiedHead ?? state.initialContractBaseline?.verifiedHead;
  if (!isGitObjectId(base)) return { target, status: 'unknown-base' };
  const git = args => execFileSync('git', ['--no-replace-objects', ...args], { cwd: state.project, encoding: 'utf8',
    stdio: ['ignore','pipe','pipe'], timeout: 10000, maxBuffer: 64 * 1024 * 1024 });
  const head = git(['rev-parse','--verify','--end-of-options',target + '^{commit}']).trim();
  const mergeBase = git(['merge-base',base,head]).trim();
  const changed = git(['diff','--no-ext-diff','--no-relative','--no-renames','--name-only','-z',mergeBase,head,'--']).split('\0').filter(Boolean);
  const paths = new Set(plan?.tickets?.flatMap(t => t.likelyFiles ?? []) ?? []);
  const required = new Set([...(state.inputs?.implementationPrerequisites ?? []), ...(plan?.tickets?.flatMap(t => t.requires ?? []) ?? [])]);
  if (snapshot) {
    paths.add(snapshot.catalog.path);
    for (const entry of snapshot.entries) if (required.has(entry.id)) for (const ref of entry.evidence) paths.add(ref.path);
  }
  return { base, target: head, mergeBase, behind: Number(git(['rev-list','--count',base + '..' + head])),
    changedPathCount: changed.length, matchingPaths: changed.filter(file => [...paths].some(p => file === p || file.startsWith(p + '/'))) };
}
