// The same receipt binds a portable checkpoint and a host task to its reviewed source.
export const reviewHandoffs = {
  'g3-visual-contract': { gate: 'g3', outcome: 'return-to-g2', terminal: 'behavior-changed',
    receiver: 'receive-g2-return', role: 'product-manager', producer: 'design-audit', kind: 'visual_audit' },
  verification: { gate: 'review-route', outcome: 'escalate', terminal: 'review-escalation',
    receiver: 'receive-review-escalation', role: 'cto-caio', producer: 'review-head', kind: 'pr_reviews' },
  'technical-design': { gate: 'egm-route', outcome: 'escalate', terminal: 'technical-review-escalation',
    receiver: 'receive-technical-escalation', role: 'cto-caio', producer: 'comprehension-review', kind: 'implementation_egm' }
};

export function withReviewHandoff(graph, version, task) {
  const route = reviewHandoffs[graph.id];
  return { ...graph, version, nodes: [...graph.nodes, { ...task, id: route.receiver, type: 'task', role: route.role,
    produces: ['review_handoff_receipt'], requiredInputs: ['contract_pins', route.kind, ...task.requiredInputs] }],
    edges: [...graph.edges.map(edge => edge.from === route.gate && edge.when === route.outcome
      ? { ...edge, to: route.receiver } : edge), { from: route.receiver, to: route.terminal }] };
}

export function validateReviewHandoff(receipt) {
  const text = value => typeof value === 'string' && value.trim().length > 0;
  if (!receipt || ![receipt.id, receipt.version, receipt.sourceRunId, receipt.sourceDecisionId, receipt.sourceRevision,
    receipt.ownerId, receipt.trackingRef, receipt.nextAction, receipt.resumeWhen].every(text) ||
    !Array.isArray(receipt.evidenceRefs) || !receipt.evidenceRefs.length || !receipt.evidenceRefs.every(text))
    throw new Error('Review handoff needs the source run, decision, reviewed revision, receiver, tracking item, next action, resume condition and evidence');
  return receipt;
}

export function checkReviewHandoff(run, nodeId, receipt, actorId, decisionId) {
  validateReviewHandoff(receipt);
  const route = reviewHandoffs[run.graph.id];
  const gate = run.nodeStates[route?.gate];
  const producer = run.nodeStates[route?.producer];
  const revision = producer?.artifacts?.findLast(item => item.kind === route.kind)?.version;
  if (!route || nodeId !== route.receiver || gate?.status !== 'completed' || gate.outcome !== route.outcome ||
    producer?.status !== 'completed' || receipt.sourceRevision !== revision || receipt.sourceRunId !== run.id ||
    receipt.sourceDecisionId !== (decisionId ?? gate.attempts?.at(-1)?.decisionId) || receipt.ownerId !== actorId)
    throw new Error('Review handoff must acknowledge the current decision and reviewed revision at the assigned receiving task');
}
