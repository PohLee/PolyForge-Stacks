import { canonical, normalizeForCompare, sha256 } from './canonical.mjs';
import { occupies } from './ledger.mjs';

// Transfer only delivery semantics. Host paths, incidental timestamps and event
// storage details are not part of the cross-host agreement.
const fields = ['counters', 'chainRoot', 'chainRoots', 'stops', 'clocks', 'controlledWaits',
  'convergence', 'waves', 'candidates', 'findings', 'pendingApprovals', 'amendments'];
const clean = value => {
  if (Array.isArray(value)) return value.map(clean).sort((a, b) => canonical(a).localeCompare(canonical(b), 'en'));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().filter(key =>
    !/^(path|worktree|absolutePath|hostId|createdAt|updatedAt|releasedAt|prose)$/.test(key) && value[key] !== undefined
  ).map(key => [key, clean(value[key])]));
};
export function projectSchedulingForTransfer(state) {
  if (!state || typeof state !== 'object') throw new TypeError('Scheduling state required');
  const delivery = state.delivery ?? state;
  const ledger = (state.ledger ?? delivery.ledger ?? []).filter(entry => !delivery.deliveryKey || !entry.deliveryKey || entry.deliveryKey === delivery.deliveryKey);
  if (ledger.some(occupies)) throw new TypeError('scheduler_unsettled');
  const result = { policyDigest: sha256(clean(state.policy ?? {})), policyRevision: state.policy?.revision ?? 0, ledger: [] };
  for (const field of fields) if (delivery[field] !== undefined) result[field] = clean(delivery[field]);
  const pools = (state.pools ?? delivery.pools ?? []).map(pool => ({ poolId: pool.poolId,
    usage: (pool.usage ?? []).filter(item => !delivery.deliveryKey || item.deliveryKey === delivery.deliveryKey || ledger.some(entry => entry.entryId === item.entryRef)).map(({ entryRef, ...item }) => item) }))
    .filter(pool => pool.usage.length);
  if (pools.length) result.poolUsage = clean(pools);
  return normalizeForCompare(result);
}
export function schedulingStateDigest(projection) { return sha256(projection); }
