// Pure helpers for scheduling counters. Hosts remain responsible for persistence.
import { createHash } from 'node:crypto';

const RESET_EVENTS = new Set([
  'rework.started', 'work.rework_requested', 'node.retry_requested', 'evidence.invalidated'
]);

/** Classify only events whose counter meaning is defined by the scheduling contract. */
export function classifyEvent(event) {
  if (!event || typeof event.type !== 'string') throw new TypeError('Event type is required');
  if (event.cause === 'throttle') return [];
  if (RESET_EVENTS.has(event.type)) return ['runResets'];
  if (event.type === 'implementation_correction') {
    return event.ticketReturn === true
      ? ['implementationCorrections', 'ticketReturns', 'waveReturns']
      : ['implementationCorrections'];
  }
  if (event.type === 'ticket.returned') return ['ticketReturns', 'waveReturns'];
  if (event.type === 'matrix_job.started') return ['matrixRuns'];
  if (event.type === 'candidate_regression.started') return ['candidateRegressions'];
  if (event.type === 'epic_regression.started') return ['epicRegressions'];
  if (event.type === 'full_regression') return ['fullRegressions'];
  throw new TypeError(`Unknown counter event: ${event.type}`);
}

/** Length-delimited JSON prevents ambiguous charge keys. */
export function chargeKey({ deliveryKey, category, startId, sha = null }) {
  if (![deliveryKey, category, startId].every(value => typeof value === 'string' && value.length)) {
    throw new TypeError('Delivery, category and start ID are required');
  }
  return createHash('sha256').update(JSON.stringify([deliveryKey, category, startId, sha])).digest('hex');
}

/** Charge a started operation exactly once, rejecting conflicting replays. */
export function charge(bucket, { key, category, startId, sha = null, cause, rulesVersion = 1 }) {
  if (cause === 'throttle') throw new TypeError('Throttling cannot charge a business counter');
  if (![key, category, startId].every(value => typeof value === 'string' && value.length)) {
    throw new TypeError('Charge key, category and start ID are required');
  }
  if (!Number.isSafeInteger(rulesVersion) || rulesVersion < 1) throw new TypeError('Invalid rules version');
  const current = bucket ?? { rulesVersion, charged: {} };
  if (current.rulesVersion !== rulesVersion) throw new TypeError('Counter rules version mismatch');
  const record = { category, startId, sha };
  const existing = Object.hasOwn(current.charged, key) ? current.charged[key] : undefined;
  if (existing) {
    if (existing.category !== category || existing.startId !== startId || existing.sha !== sha) {
      throw new TypeError('Conflicting charge key');
    }
    return current;
  }
  return { ...current, charged: { ...current.charged, [key]: record } };
}

/** Consume a reset once across a linked delivery chain. */
export function consumeChainReset(chain, { eventId, graphLimit, deliveryLimit, priorCount = 0 }) {
  if (typeof eventId !== 'string' || !eventId || ![graphLimit, deliveryLimit, priorCount].every(Number.isSafeInteger) ||
      graphLimit < 0 || deliveryLimit < 0 || priorCount < 0) throw new TypeError('Invalid reset request');
  if (!chain || typeof chain.chainRoot !== 'string' || !chain.chainRoot || !Array.isArray(chain.eventIds) ||
      !Number.isSafeInteger(chain.count) || chain.count < 0) throw new TypeError('Invalid reset chain');
  if (chain.eventIds.includes(eventId)) return { chain, accepted: true, duplicate: true };
  if (chain.stopped) return { chain, accepted: false, reason: chain.stopped };
  const count = Math.max(chain.count, priorCount);
  if (count >= Math.min(graphLimit, deliveryLimit)) {
    return { chain: { ...chain, count, stopped: 'run_reset_limit' }, accepted: false, reason: 'run_reset_limit' };
  }
  return { chain: { ...chain, count: count + 1, eventIds: [...chain.eventIds, eventId] }, accepted: true, duplicate: false };
}
