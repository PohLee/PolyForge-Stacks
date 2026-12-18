import { sha256 } from '../scheduling/canonical.mjs';

const objectId = x => typeof x === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(x);
const text = x => typeof x === 'string' && x.trim().length > 0;
export const syncPolicy = 'polyforge.clean-sync/1';

// Only host adapters construct subjects. Never use the contents of a proposal
// as a source of current branch, authorization, or check state.
export function syncSubject({ project, pull, base, pins, scope, policy, manifest, risk, exception }) {
  if (!text(project) || !text(pull?.repository) || !Number.isSafeInteger(pull.pullNumber) ||
      pull.pullNumber < 1 || !objectId(pull.headSha) || !objectId(base) || !Array.isArray(pins) ||
      !pins.length || !scope || !policy || !text(manifest?.id) || !text(manifest.version) ||
      manifest.checkoutSha !== pull.headSha || risk?.riskLevel !== 'low' || risk.evidenceComplete !== true ||
      !Array.isArray(risk.neverAutoMerge) || risk.neverAutoMerge.length || !text(risk.authorAgentId) ||
      exception !== false) throw Error('Clean sync needs an independently verified low-risk candidate');
  return {
    project, repository: pull.repository.toLowerCase(), number: pull.pullNumber, target: 'main',
    head: pull.headSha, base, qa: sha256(manifest),
    scope: sha256({ pins, scope, policy, author: risk.authorAgentId, riskRules: risk.rules ?? [] })
  };
}

export function syncGrant({ subject, issuer, sourceRun, issuedAt, expiresAt }) {
  if (![issuer, sourceRun].every(text) || !subject || !Number.isSafeInteger(issuedAt) ||
      !Number.isSafeInteger(expiresAt) || expiresAt <= issuedAt || expiresAt - issuedAt > 86400000)
    throw Error('Choose an explicit expiry within 24 hours');
  const terms = {
    policy: syncPolicy, issuer, sourceRun, subject, issuedAt, expiresAt,
    action: 'one-merge', ceiling: 'low', successorMode: 'assisted',
    gates: ['review-disposition', 'implementation-merge-approval'],
    exclusions: ['repair', 'exception', 'policy-change', 'contract-change', 'release']
  };
  return { ...terms, id: sha256(terms) };
}

// Re-evaluate from the original decision on every generation. A proof is
// supplied by the host after checking the actual parents and integration tree.
export function reconcileSync({ grant, original, issuer, sourceRun, current, chain, now,
  revoked, stopped, effect, checks, manifestChanged = false }) {
  const result = (action, reason) => ({ action, reason });
  if (effect !== 'absent') return result('hold', effect === 'confirmed' ? 'already-merged' : 'reconcile-write');
  if (stopped !== false || revoked !== false) return result('hold', 'authority-unavailable');
  if (!grant || !original || !Number.isSafeInteger(now) || !(grant.issuedAt <= now && now < grant.expiresAt))
    return result('decision', 'grant-unavailable');
  const expected = syncGrant({ subject: original, issuer, sourceRun, issuedAt: grant.issuedAt, expiresAt: grant.expiresAt });
  if (sha256(grant) !== sha256(expected)) return result('decision', 'terms-changed');
  if (!current || !Array.isArray(chain)) return result('refresh', 'observations-missing');
  if (['project', 'repository', 'number', 'target', 'scope'].some(k => current[k] !== original[k]))
    return result('decision', 'scope-changed');
  if (current.head === original.head || manifestChanged) return result('decision', 'exact-review-required');
  let prior = original;
  for (const step of chain) {
    if (step.previousHead !== prior.head || step.previousBase !== prior.base ||
        !objectId(step.head) || !objectId(step.base) || step.head === prior.head || step.base === prior.base ||
        step.clean !== true || step.complete !== true || step.unaffected !== true)
      return result('decision', 'sync-not-proven');
    prior = step;
  }
  if (prior.head !== current.head || prior.base !== current.base) return result('refresh', 'stale-observation');
  if (checks !== 'pass') return result('refresh', 'candidate-checks-required');
  return { action: 'authorize', reason: 'clean-sync', grantId: grant.id,
    execution: sha256({ grant: grant.id, current, chain }) };
}
