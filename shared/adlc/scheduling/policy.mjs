export const POLICY_SCHEMA = 'polyforge.delivery-policy/1';
export const PILOT_DEFAULTS = Object.freeze({ schema: POLICY_SCHEMA, revision: 0, maxAgentsPerProject: 3, maxAgentsPerWave: 3, maxAgentsPerProvider: 2, maxReviewers: 2, maxDatabaseJobs: 2, maxFullSuites: 1, exclusivePerformance: true, maxTicketsPerWave: 4, maxStartsPerPoolPerMinute: 3, finishReservePercent: 20, waveOverrides: {}, paused: false, sealWaitMs: 600000, convergence: { noImprovementRounds: 2 }, legacy: { parallelAgents: 3, testDatabases: 2 } });
export const HARD_BOUNDS = Object.freeze({ 'legacy.parallelAgents': 5, 'legacy.testDatabases': 4, maxBrowserJobs: 1 });
export class PolicyError extends Error { constructor(code, message) { super(message); this.name = 'PolicyError'; this.code = code; } }
const fail = (key) => { throw new PolicyError('invalid_policy', `Invalid policy: ${key}`); };
const positive = (value, key, max = Number.MAX_SAFE_INTEGER) => { if (!Number.isSafeInteger(value) || value < 1 || value > max) fail(key); };
export function normalizePolicy(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('policy');
  const p = { ...PILOT_DEFAULTS, ...input, legacy: { ...PILOT_DEFAULTS.legacy, ...input.legacy }, convergence: { ...PILOT_DEFAULTS.convergence, ...input.convergence }, waveOverrides: { ...input.waveOverrides } };
  if (p.schema !== POLICY_SCHEMA || !Number.isSafeInteger(p.revision) || p.revision < 0) fail('schema or revision');
  for (const key of ['maxAgentsPerProject','maxAgentsPerWave','maxAgentsPerProvider','maxReviewers','maxDatabaseJobs','maxFullSuites','maxTicketsPerWave','maxStartsPerPoolPerMinute','sealWaitMs']) positive(p[key], key);
  if (p.maxBrowserJobs !== undefined) positive(p.maxBrowserJobs, 'maxBrowserJobs', HARD_BOUNDS.maxBrowserJobs);
  positive(p.convergence.noImprovementRounds, 'convergence.noImprovementRounds');
  for (const key of ['parallelAgents','testDatabases']) positive(p.legacy[key], `legacy.${key}`, HARD_BOUNDS[`legacy.${key}`]);
  if (!Number.isInteger(p.finishReservePercent) || p.finishReservePercent < 0 || p.finishReservePercent > 100) fail('finishReservePercent');
  if (typeof p.paused !== 'boolean' || typeof p.exclusivePerformance !== 'boolean') fail('boolean');
  for (const [id, wave] of Object.entries(p.waveOverrides)) { if (!wave || typeof wave !== 'object') fail(id); positive(wave.maxAgentsPerWave, id, p.maxAgentsPerWave); }
  return p;
}
export function effectivePolicy(layers, key) {
  const items = Array.isArray(layers) ? layers : Object.entries(layers).map(([source, value]) => ({ source, value: typeof value === 'object' ? value?.[key] : value }));
  const valid = items.filter(item => item.value !== undefined && item.value !== null);
  if (!valid.length) return null;
  for (const item of valid) positive(item.value, key ?? 'limit');
  return valid.reduce((best, item) => item.value < best.value ? item : best);
}
export function classifyChange(before, after) {
  const a = normalizePolicy(before), b = normalizePolicy(after); let lower = false, raise = false;
  const compare = (x, y) => { if (y < x) lower = true; if (y > x) raise = true; };
  for (const key of ['maxAgentsPerProject','maxAgentsPerWave','maxAgentsPerProvider','maxReviewers','maxDatabaseJobs','maxFullSuites','maxTicketsPerWave','maxStartsPerPoolPerMinute']) compare(a[key], b[key]);
  for (const key of ['parallelAgents','testDatabases']) compare(a.legacy[key], b.legacy[key]);
  for (const id of new Set([...Object.keys(a.waveOverrides), ...Object.keys(b.waveOverrides)])) compare(Math.min(a.maxAgentsPerWave, a.waveOverrides[id]?.maxAgentsPerWave ?? Infinity), Math.min(b.maxAgentsPerWave, b.waveOverrides[id]?.maxAgentsPerWave ?? Infinity));
  compare(b.finishReservePercent, a.finishReservePercent);
  return lower && raise ? 'mixed' : raise ? 'raise' : 'lower';
}
export function validateShares(pool, shares = pool.shares ?? []) {
  for (const key of ['maxAgents','maxStartsPerMinute']) { positive(pool[key], key); for (const share of shares) positive(share[key], key); if (shares.reduce((sum, share) => sum + share[key], 0) > pool[key]) throw new PolicyError('invalid_shares', `Shares exceed ${key}`); }
  if (pool.localBudget) {
    const budget = pool.localBudget; positive(budget.windowMinutes, 'windowMinutes'); positive(budget.maxStarts, 'maxStarts');
    if (!Number.isSafeInteger(budget.finishReserveStarts) || budget.finishReserveStarts < 0 || budget.finishReserveStarts > budget.maxStarts) fail('finishReserveStarts');
    let total = 0; for (const share of shares) { if (!share.localBudget || share.localBudget.windowMinutes !== budget.windowMinutes) throw new PolicyError('invalid_shares', 'Missing shared window budget'); positive(share.localBudget.maxStarts, 'maxStarts'); total += share.localBudget.maxStarts; }
    if (total > budget.maxStarts) throw new PolicyError('invalid_shares', 'Shares exceed window budget');
  }
  return true;
}
export function waveClosed(wave, ledger = []) { return wave.status === 'closed' && !ledger.some(entry => entry.waveId === wave.id && !['released','exited','queued','cancelled'].includes(entry.state)); }
export function resolvePolicy({ latestVerified, readError, partial }) {
  if (!latestVerified || latestVerified.verified !== true) return { reason: 'policy_unverifiable', policy: null };
  try { const policy = normalizePolicy(latestVerified.policy); if (readError && partial) { const p = normalizePolicy({ ...policy, ...partial }); for (const key of ['maxAgentsPerProject','maxAgentsPerWave','maxAgentsPerProvider','maxReviewers','maxDatabaseJobs','maxFullSuites','maxTicketsPerWave','maxStartsPerPoolPerMinute']) policy[key] = Math.min(policy[key], p[key]); } return { policy, reason: null }; } catch { return { reason: 'policy_unverifiable', policy: null }; }
}
export function previewPolicy(before, after, snapshot = {}) { const policy = normalizePolicy(after); const active = (snapshot.ledger ?? []).filter(entry => !['released','queued','cancelled','exited'].includes(entry.state)); return { policy, change: classifyChange(before, policy), active: active.length, queued: (snapshot.requests ?? []).length, draining: active.length > policy.maxAgentsPerProject }; }
