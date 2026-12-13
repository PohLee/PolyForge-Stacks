import { canonical } from './canonical.mjs';
const ms = value => { const n = typeof value === 'number' ? value : Date.parse(value); if (!Number.isFinite(n)) throw new TypeError('Valid time required'); return n; };
const iso = n => new Date(n).toISOString();
export const observationIdentity = observation => canonical(Object.fromEntries(['source','unit','value','total','observedAt','resetAt'].map(key => [key, observation[key] ?? null])));
const starts = (pool, now, window) => (pool.startLog ?? []).map(x => typeof x === 'object' ? x.at : x).filter(x => ms(x) > now - window && ms(x) <= now).sort((a,b) => ms(a)-ms(b));
export function reduce(pool = {}, event) {
  if (!event?.eventId || !event.type) throw new TypeError('Event ID and type required');
  const digest = canonical(event), seen = pool.events ?? {};
  if (Object.hasOwn(seen, event.eventId)) { if (seen[event.eventId] !== digest) throw new TypeError('event_conflict'); return { state: pool, effects: [], audit: [] }; }
  const state = { ...pool, events: { ...seen, [event.eventId]: digest }, startLog: [...(pool.startLog ?? [])], observations: [...(pool.observations ?? [])] };
  switch (event.type) {
    case 'pool.usage_recorded': {
      if (!event.poolId || !event.entryRef || !event.usageKey || !Number.isSafeInteger(event.units) || event.units < 1 || !event.window || ms(event.window.start) >= ms(event.window.end) || (pool.poolId && pool.poolId !== event.poolId)) throw new TypeError('Invalid pool usage');
      const usage = { poolId: event.poolId, entryRef: event.entryRef, usageKey: event.usageKey, units: event.units, window: event.window };
      const existing = (pool.usage ?? []).find(item => item.usageKey === event.usageKey);
      if (existing && canonical(existing) !== canonical(usage)) throw new TypeError('usage_conflict');
      state.usage = existing ? pool.usage : [...(pool.usage ?? []), usage];
      break;
    }
    case 'pool.rate_limited': {
      const attempts = (pool.probeAttempts ?? 0) + (pool.status === 'probing' ? 1 : 0);
      if (attempts >= 3) { state.status = 'manual-recovery'; state.until = null; break; }
      if (!Number.isFinite(event.jitter ?? 0) || (event.jitter ?? 0) < 0 || (event.jitter ?? 0) > .25) throw new TypeError('Invalid jitter');
      state.status = 'frozen'; state.probeAttempts = attempts; state.until = event.retryAt ?? iso(ms(event.at) + 60000 * 2 ** attempts * (1 + (event.jitter ?? 0))); break;
    }
    case 'pool.exhausted': state.status = 'exhausted'; state.resetAt = event.resetAt ?? null; break;
    case 'pool.reset_observed': state.status = 'probing'; state.probeInFlight = false; break;
    case 'pool.probe_succeeded': if (pool.status !== 'probing' || !pool.probeInFlight) throw new TypeError('No probe in flight'); state.status = 'ramping'; state.probeInFlight = false; state.rampLimit = 2; state.probeAttempts = 0; break;
    case 'pool.success': if (pool.status === 'ramping') { state.rampLimit = (pool.rampLimit ?? 2) + 1; if (state.rampLimit >= (pool.maxAgents ?? Infinity)) state.status = 'open'; } break;
    case 'pool.start': state.startLog.push({ at: event.at, startId: event.startId }); if (pool.status === 'probing' || pool.status === 'frozen') { if (pool.probeInFlight) throw new TypeError('Probe already in flight'); state.status = 'probing'; state.probeInFlight = true; } break;
    case 'pool.balance_observed': state.observations = state.observations.filter(o => o.source !== event.source); state.observations.push({ source: event.source, unit: event.unit, value: event.value, total: event.total, resetAt: event.resetAt, observedAt: event.observedAt, ttlMs: event.ttlMs }); break;
    case 'pool.history_gap': state.historyGap = { from: event.from }; break;
    case 'pool.history_backfilled': if (state.historyGap && ms(event.from) <= ms(state.historyGap.from)) state.historyGap = null; state.startLog.push(...(event.starts ?? [])); break;
    default: throw new TypeError(`Unsupported event: ${event.type}`);
  }
  return { state, effects: [], audit: [] };
}
export function balanceStatus(pool, now, tolerance = 0) {
  const observations = pool.observations ?? []; if (!observations.length) return { status: 'missing' };
  if (observations.some(o => typeof o.unit !== 'string' || !o.unit || typeof o.value !== 'number' || !Number.isFinite(o.value) || o.value < 0 || typeof o.total !== 'number' || !Number.isFinite(o.total) || o.total <= 0 || typeof o.ttlMs !== 'number' || !Number.isFinite(o.ttlMs) || o.ttlMs < 0)) return { status: 'conflicting' };
  const fresh = observations.filter(o => ms(o.observedAt) + o.ttlMs > ms(now)); if (!fresh.length) return { status: 'stale' };
  if (fresh.some(o => o.unit !== fresh[0].unit || Math.abs(o.value / o.total - fresh[0].value / fresh[0].total) > tolerance)) return { status: 'conflicting' };
  const observation = fresh.reduce((a,b) => a.value / a.total <= b.value / b.total ? a : b); return { status: 'known', ...observation };
}
export function poolAdmission(pool, request, { now, policy = {}, occupied = 0, share, verifiedEligibility, plannedCost = 0 } = {}) {
  const at = ms(now), status = pool.status ?? 'open';
  const deny = (cause, extra = {}) => ({ allowed: false, cause, ...extra });
  if (status === 'manual-recovery') return deny('manual-recovery');
  if (status === 'exhausted') return deny(pool.resetAt ? 'exhausted' : 'reset-unknown', { nextEligibleAt: pool.resetAt ?? null });
  if (status === 'frozen' && (!pool.until || at < ms(pool.until))) return deny('cooldown', { nextEligibleAt: pool.until ?? null });
  if ((status === 'probing' || status === 'frozen') && (pool.probeInFlight || occupied > 0)) return deny('cooldown');
  const recent = starts(pool, at, 60000), rate = Math.min(pool.maxStartsPerMinute ?? Infinity, policy.maxStartsPerPoolPerMinute ?? Infinity, share?.maxStartsPerMinute ?? Infinity);
  if (recent.length >= rate) return deny('rate_limit', { nextEligibleAt: iso(ms(recent[0]) + 60000) });
  const facts = verifiedEligibility?.trusted === true && verifiedEligibility.requestId === request.requestId ? verifiedEligibility : {};
  const finishing = facts.class === 'signoff' || facts.class === 'blocking-repair' || ['evidence','integration','review','lead-resume'].includes(facts.role) || facts.underway === true;
  const costClass = facts.class ?? 'other-ready';
  const budget = share?.localBudget ?? pool.localBudget;
  if (budget) {
    const window = budget.windowMinutes * 60000, log = starts(pool, at, window);
    if (pool.historyGap && ms(pool.historyGap.from) > at - window) return deny('history_gap', { basis: 'local-estimate' });
    const cap = budget.maxStarts - (finishing ? 0 : budget.finishReserveStarts ?? 0);
    const usage = (pool.usage ?? []).filter(item => ms(item.window.start) <= at && ms(item.window.end) > at).reduce((sum, item) => sum + item.units, 0);
    if (log.length + usage >= cap) return deny('local_budget', { basis: 'local-estimate', nextEligibleAt: usage ? null : log.length ? iso(ms(log[0]) + window) : null });
  }
  let balance = balanceStatus(pool, now, policy.balanceTolerance ?? 0);
  const samples = pool.settledCosts?.[costClass] ?? [];
  const configured = [policy.costEstimate?.[costClass], ...samples].filter(value => value !== undefined);
  if (![...configured, plannedCost].every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER)) throw new TypeError('Invalid cost estimate');
  const sorted = samples.slice().sort((a,b) => a-b);
  const costs = [policy.costEstimate?.[costClass], ...(sorted.length ? [sorted[Math.ceil(sorted.length * .9) - 1]] : [])].filter(value => value !== undefined);
  const estimatedCost = costs.length ? Math.max(...costs) : null;
  if (estimatedCost === null && balance.status === 'known') balance = { status: 'missing' };
  if (balance.status === 'known') {
    const reserve = balance.total * (policy.finishReservePercent ?? 20) / 100;
    const remaining = balance.value - plannedCost;
    if (estimatedCost > remaining || (!finishing && (remaining <= reserve || estimatedCost > remaining - reserve))) return deny('finish_reserve', { balance, estimatedCost });
  }
  const ceiling = Math.min(pool.maxAgents ?? Infinity, share?.maxAgents ?? Infinity, status === 'ramping' ? pool.rampLimit : Infinity, balance.status !== 'known' && !budget ? 1 : Infinity);
  if (occupied >= ceiling) return deny('pool_cap', { ceiling, balance });
  return { allowed: true, balance, estimatedCost, ceiling, basis: budget ? 'local-estimate' : 'provider' };
}
