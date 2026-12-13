import test from 'node:test';
import assert from 'node:assert/strict';
import { charge, chargeKey, classifyEvent } from '../shared/adlc/scheduling/counters.mjs';

test('local repairs do not consume reset or correction budgets', () => {
  assert.deepEqual(classifyEvent({ type: 'ticket.returned' }), ['ticketReturns', 'waveReturns']);
  assert.deepEqual(classifyEvent({ type: 'implementation_correction', ticketReturn: true }),
    ['implementationCorrections', 'ticketReturns', 'waveReturns']);
  for (const type of ['rework.started', 'work.rework_requested', 'node.retry_requested', 'evidence.invalidated']) {
    assert.deepEqual(classifyEvent({ type }), ['runResets']);
    assert.deepEqual(classifyEvent({ type, cause: 'throttle' }), []);
  }
  assert.throws(() => classifyEvent({ type: 'new.unknown.event' }));
});

test('charges are immutable, idempotent and bound to category, start and SHA', () => {
  const args = { deliveryKey: 'd', category: 'candidateRegressions', startId: 's', sha: 'abc' };
  const key = chargeKey(args);
  const input = { rulesVersion: 1, charged: {} };
  const updated = charge(input, { ...args, key });
  assert.deepEqual(input.charged, {});
  assert.strictEqual(charge(updated, { ...args, key }), updated);
  assert.notEqual(chargeKey({ ...args, sha: 'def' }), key);
  assert.notEqual(chargeKey({ ...args, category: 'epicRegressions' }), key);
  assert.throws(() => charge(updated, { ...args, key, sha: 'def' }), /Conflicting/);
  assert.throws(() => charge(updated, { ...args, key, rulesVersion: 2 }), /version/);
  assert.throws(() => charge(updated, { ...args, key, cause: 'throttle' }), /Throttling/);
});

 test('reset chains honor the stricter limit and deduplicate across segments', async () => {
  const { consumeChainReset } = await import('../shared/adlc/scheduling/counters.mjs');
  let chain = { chainRoot: 'root', count: 0, eventIds: [] };
  for (let i = 0; i < 6; i++) {
    const result = consumeChainReset(chain, { eventId: `reset-${i}`, graphLimit: 6, deliveryLimit: 8 });
    assert.equal(result.accepted, true);
    chain = result.chain;
  }
  assert.equal(consumeChainReset(chain, { eventId: 'reset-0', graphLimit: 6, deliveryLimit: 8 }).chain.count, 6);
  const stopped = consumeChainReset(chain, { eventId: 'reset-6', graphLimit: 6, deliveryLimit: 8 });
  assert.equal(stopped.reason, 'run_reset_limit');
  assert.equal(consumeChainReset(stopped.chain, { eventId: 'next', graphLimit: 9, deliveryLimit: 9 }).accepted, false);
});
