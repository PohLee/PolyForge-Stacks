// Builds replay subjects from pack graphs so both hosts replay the same decision nodes (P0-3).
// Nothing here executes a decision. Hosts supply their own frozen legacy route for each node.
import { DECISION_CONTRACT_VERSION, modes } from './contract.mjs';
import { classifyDecisionType } from './classes.mjs';

export const approvalModes = Object.freeze(['harness', 'signed']);
export const replayProfiles = Object.freeze(['no-delegation', 'delegated-low-risk']);

const actionKinds = Object.freeze({
  'implementation-merge-approval': 'merge',
  'release-process-start': 'release',
  'release-process-outcome': 'release',
  'retro-governance-approval': 'change-governance',
  'pr-verification-exception': 'approve-control-exception'
});

export function actionKindFor(type) {
  if (Object.hasOwn(actionKinds, type)) return actionKinds[type];
  return classifyDecisionType(type).decisionClass === 'g5-delivery' ? 'accept-candidate' : 'decide';
}

/** Every decision node and every review task that carries a decision type. */
export function enumerateDecisionNodes(pack) {
  const nodes = [];
  for (const graph of pack.graphs) {
    for (const node of graph.nodes) {
      if (node.type === 'decision') {
        nodes.push({ packId: pack.id, graphId: graph.id, version: graph.version, nodeId: node.id, kind: 'decision',
          decisionType: node.decisionType ?? node.id, role: node.role ?? null });
      } else if (node.review) {
        nodes.push({ packId: pack.id, graphId: graph.id, version: graph.version, nodeId: node.id, kind: 'review',
          decisionType: node.review.decisionType ?? 'review', role: node.review.supervisorRole ?? null });
      }
    }
  }
  return nodes;
}

export function replayInput({ decisionType, mode, profile, modeLock = false, workItemId = 'replay-item', projectId = 'replay-project' }) {
  const { decisionClass } = classifyDecisionType(decisionType);
  const kind = actionKindFor(decisionType);
  const base = {
    contractVersion: DECISION_CONTRACT_VERSION, mode, phase: 'decide', now: 1000,
    project: { id: projectId, policyVersion: 'replay-1' }, workItem: { id: workItemId },
    decision: { type: decisionType }, action: { kind, target: 'replay-target', environment: 'replay-env', candidate: { sha: 'a'.repeat(40) } },
    risk: { level: 'low' }, facts: { evidenceComplete: true }, delegations: [],
    ...(modeLock && { state: { modeLock: true } })
  };
  if (profile === 'delegated-low-risk') {
    base.delegations = [{
      id: 'replay-delegation', humanIssued: true, issuer: { id: 'replay-owner', authorityRef: 'replay-authority' },
      scope: mode === 'autonomous' ? 'project' : 'task', projectId, workItemId, issuedAt: 0, expiresAt: 10000, riskCeiling: 'low',
      allowedClasses: [decisionClass], allowedActions: [kind], boundTo: { target: 'replay-target', environment: 'replay-env', candidateSha: 'a'.repeat(40) }
    }];
  }
  return base;
}

/**
 * host: 'portable' or 'graph'. legacyFor({ node, mode, approvalMode, pack }) returns the frozen legacy route.
 * Portable replays both approval modes. Graph has a single approval path.
 */
export function buildReplaySubjects({ packs, host, legacyFor }) {
  const subjects = [];
  for (const pack of packs) {
    for (const node of enumerateDecisionNodes(pack)) {
      for (const mode of modes) {
        for (const approvalMode of host === 'portable' ? approvalModes : [null]) {
          const legacy = legacyFor({ node, mode, approvalMode, pack });
          for (const profile of replayProfiles) {
            subjects.push({
              id: [host, pack.id, node.graphId, node.version, node.nodeId, mode, approvalMode ?? 'single', profile].join('|'),
              host, graph: `${node.graphId}@${node.version}`, node: node.nodeId, mode, approvalMode, profile, legacy,
              // The host reports a mode lock when the pack has no rule for this type and mode.
              input: replayInput({ decisionType: node.decisionType, mode, profile, modeLock: legacy.decider === 'none' })
            });
          }
        }
      }
    }
  }
  return subjects;
}
