// Frozen copies of the routing rules that exist today (P0-2 "legacy behavior frozen").
// They mirror the host code paths and are verified against the real engines in tests.
// The new contract is compared with these functions in shadow mode. They never change.

// Graph treats a missing allowedKinds list as "any kind". Portable's harness path requires `agent` to be listed (harnessAgentRole).
const kindAllowed = (rule, kind) => !rule.allowedKinds || rule.allowedKinds.includes(kind);
const harnessAgentAllowed = rule => rule.allowedKinds?.includes('agent') === true;

/**
 * Portable route for one decision node, mirroring nextRoute and harnessAgentRole in runtime/engine.mjs.
 * node: { role, rules } where rules are the decision rules for the node's type and run mode.
 */
export function legacyPortableRoute({ approvalMode, node, escalated = false }) {
  const rules = node.rules ?? [];
  if (!rules.length) return { route: 'wait-rule', human: false, decider: 'none' };
  const role = node.role;
  if (approvalMode === 'harness' && !escalated && role &&
      rules.every(rule => !rule.requiresHuman && harnessAgentAllowed(rule) && (!rule.allowedRoles || rule.allowedRoles.includes(role)))) {
    return { route: 'decide', human: false, decider: 'agent', role };
  }
  const human = approvalMode === 'harness' || escalated === true ||
    rules.some(rule => rule.requiresHuman || (rule.allowedKinds && !rule.allowedKinds.includes('agent')));
  return human ? { route: 'wait-human', human: true, decider: 'human' } : { route: 'decide', human: false, decider: 'agent' };
}

/** Graph work item for one decision node, mirroring policyWork in src/core/engine.mjs. */
export function legacyGraphRoute({ node, rule }) {
  if (!rule) return { route: 'blocked', human: false, decider: 'none' };
  const agentRoleAllowed = node.role && (!rule.allowedRoles || rule.allowedRoles.includes(node.role));
  if (!rule.requiresHuman && kindAllowed(rule, 'agent') && agentRoleAllowed) return { route: 'agent', human: false, decider: 'agent' };
  if (kindAllowed(rule, 'human')) return { route: 'human', human: true, decider: 'human' };
  return { route: 'blocked', human: false, decider: 'none' };
}
