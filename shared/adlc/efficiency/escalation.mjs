import { sha256 } from '../scheduling/canonical.mjs';
const categories = {
  refusal: ['refusal', 'policy_block'], 'incompatible-tools': ['tool_missing', 'tool_error'], 'context-overflow': ['context_insufficient', 'context_overflow'], throttling: ['http_429', 'provider_quota', 'rate_limit'], 'insufficient-evidence': ['evidence_gap', 'missing_receipts'], 'implementation-failure': ['test_failed', 'check_failed'], 'host-fault': ['http_5xx', 'timeout', 'auth_expired', 'model_offline', 'adapter_engine_unavailable', 'crash']
};
export function classifyFailure(event) {
  const reason = event.reason ?? event.code;
  const category = Object.keys(categories).find(k => categories[k].includes(reason)) ?? 'host-fault';
  return { category, reason: reason ?? 'unknown', businessRetry: !['throttling', 'host-fault'].includes(category) };
}
export function countFailures(events) {
  const seen = new Set(), counts = {};
  for (const event of events) {
    if (!event.rootAttemptId || !(event.eventId ?? event.operationId)) throw new Error('invalid_failure');
    const { category } = classifyFailure(event), key = sha256([event.rootAttemptId, category, event.eventId ?? event.operationId]);
    if (!seen.has(key)) { seen.add(key); counts[event.rootAttemptId] ??= {}; counts[event.rootAttemptId][category] = (counts[event.rootAttemptId][category] ?? 0) + 1; }
  }
  return counts;
}
export function escalationDecision(counts, limits, context = {}) {
  const exceeded = Object.keys(counts).filter(k => Number.isFinite(limits[k]) && counts[k] >= limits[k]);
  const warning = Object.keys(counts).some(k => Number.isFinite(limits[k]) && counts[k] === limits[k] - 1);
  return { state: exceeded.length ? 'escalate' : warning ? 'warn' : 'none', categories: exceeded, ...(exceeded.length ? { packet: { attemptedRemedies: context.attemptedRemedies ?? [], remainingQuota: context.remainingQuota ?? { state: 'unknown', lastTrustedAt: null }, options: [{ kind: 'approve-model-switch', needs: 'policy-authority' }, { kind: 'amend-scope', needs: 'pe' }, { kind: 'raise-limit', needs: 'settings-authority' }, { kind: 'stop' }] } } : {}) };
}
export function assertNoRepeat(completedOperations, request) {
  if (completedOperations.some(o => o.receipted && (request.operationId && o.operationId === request.operationId || request.promotionKey && o.promotionKey === request.promotionKey))) throw new Error('already_receipted');
}
