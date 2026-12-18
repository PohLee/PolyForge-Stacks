// Control map for the governance changes proposed in the lifecycle plan, section 2.4.
// Listing a control here proposes it. It does not approve it. Only an independent QA verdict
// followed by a product-contract owner approval moves a control past "pending".
// Until then the legacy path stays the only path that executes.

export const qaVerdicts = Object.freeze(['pending', 'equal-or-stronger-proven', 'rule-change-needed', 'cannot-prove']);
export const approvalStates = Object.freeze(['proposed', 'approved', 'rejected']);

export const controlMap = Object.freeze([
  Object.freeze({
    id: 'C-DUAL-DRAFT-EGM',
    oldControl: 'Large requirements use two drafts and a judge, then an independent EGM challenge with consecutive clean rounds.',
    risk: 'Missed requirement gaps, correlated reviewer blind spots, endless refinement.',
    replacement: 'Keep every check dimension and blind review. Replay candidates with known misses. Compare new major-defect detection and misses. Verify high-risk specialist challenge.',
    counterexamples: ['seeded-missing-requirement', 'correlated-reviewer-blind-spot', 'high-risk-skips-challenge'],
    appliesToGraphs: ['requirements-baseline'],
    fallbackWhenUnproven: 'Run both drafts, the independent EGM and the original convergence rule.',
    owner: 'product-contract-owner',
    expires: 'one release after approval, then re-evaluate',
    rollbackVersion: 'requirements-baseline@0.1.4',
    qaVerdict: 'pending',
    approval: 'proposed'
  }),
  Object.freeze({
    id: 'C-FULL-RE-REVIEW',
    oldControl: 'Any revision triggers a full re-review by every seat; absent seats cannot be replaced.',
    risk: 'Unreviewed dependent behavior after a change.',
    replacement: 'Dependency-covered incremental review, identity isolation, invalidation tests and an independent QA comparison report. The first release keeps all seats.',
    counterexamples: ['unknown-dependency', 'stale-evidence', 'cross-module-contract-change'],
    appliesToGraphs: ['requirements-baseline'],
    fallbackWhenUnproven: 'Full re-review by every seat. Seat absence or exhausted quota is never a reason to drop a seat.',
    owner: 'product-contract-owner',
    expires: 'one release after approval, then re-evaluate',
    rollbackVersion: 'requirements-baseline@0.1.4',
    qaVerdict: 'pending',
    approval: 'proposed'
  }),
  Object.freeze({
    id: 'C-HUMAN-PROOF',
    oldControl: 'People confirm technical proof, itemized dispositions and every G1 to G5 decision regardless of authority.',
    risk: 'Unverified claims pass, or authority is assumed without a signed grant.',
    replacement: 'Verifiable execution provenance, per-decision delegation credentials with revocation and expiry counterexamples, and a list of decisions that stay human.',
    counterexamples: ['forged-evidence', 'expired-delegation', 'revoked-delegation', 'cross-action-reuse'],
    appliesToGraphs: ['*'],
    fallbackWhenUnproven: 'Missing evidence waits for repair. Missing authority follows the original gate.',
    owner: 'product-contract-owner',
    expires: 'one release after approval, then re-evaluate',
    rollbackVersion: 'legacy-approval-routing',
    qaVerdict: 'pending',
    approval: 'proposed'
  }),
  Object.freeze({
    id: 'C-BUDGET-RETRY',
    oldControl: 'Per-node rework limits and stop conditions.',
    risk: 'Budget bypass through restart, split or concurrency; unbounded retries.',
    replacement: 'Cumulative work-item budget with atomic reservation, checked against each old limit and stop condition.',
    counterexamples: ['restart-resets-budget', 'split-resets-budget', 'concurrent-overspend', 'duplicate-receipt-double-settle'],
    appliesToGraphs: ['*'],
    fallbackWhenUnproven: 'Apply the stricter limit and keep rejected and stopped states.',
    owner: 'product-contract-owner',
    expires: 'one release after approval, then re-evaluate',
    rollbackVersion: 'legacy-node-limits',
    qaVerdict: 'pending',
    approval: 'proposed'
  })
]);

export function controlById(id) {
  return controlMap.find(control => control.id === id);
}

/** A control may switch a path only after both an equal-or-stronger QA verdict and an owner approval. */
export function controlMayActivate(id) {
  const control = controlById(id);
  return !!control && control.qaVerdict === 'equal-or-stronger-proven' && control.approval === 'approved';
}
