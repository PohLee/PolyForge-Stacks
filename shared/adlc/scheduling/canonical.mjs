import { createHash } from 'node:crypto';

export function canonical(value) {
  const visit = v => {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (Array.isArray(v)) return v.map(visit);
    if (typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
      return Object.fromEntries(Object.keys(v).sort().map(key => [key, visit(v[key])]));
    }
    throw new TypeError('Value is not JSON');
  };
  return JSON.stringify(visit(value));
}
export const sha256 = value => `sha256:${createHash('sha256').update(typeof value === 'string' ? value : canonical(value), 'utf8').digest('hex')}`;
export function ordinalAliaser() {
  const maps = new Map();
  return (kind, value) => {
    if (!maps.has(kind)) maps.set(kind, new Map());
    const map = maps.get(kind);
    if (!map.has(value)) map.set(value, `${kind}#${map.size + 1}`);
    return map.get(value);
  };
}
export function normalizeForCompare(trace) {
  const alias = ordinalAliaser();
  const times = new Map();
  if (Array.isArray(trace)) trace.forEach((step, index) => { if (step.at) times.set(step.at, `e#${index + 1}`); });
  const visit = (value, key = '') => {
    if (key === 'prose') return undefined;
    if (typeof value === 'string') {
      if (times.has(value)) return times.get(value);
      const kind = /^(entryId|executionId|execId|issueId|path|worktree)$/.exec(key)?.[1];
      return kind ? alias(({ entryId: 'entry', executionId: 'exec', execId: 'exec', issueId: 'issue', path: 'path', worktree: 'path' })[kind], value) : value;
    }
    if (Array.isArray(value)) {
      const items = value.map(item => visit(item));
      if (['ready', 'waits', 'blocks'].includes(key)) items.sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0) || String(a.readyAt ?? '').localeCompare(String(b.readyAt ?? ''), 'en') || String(a.id ?? '').localeCompare(String(b.id ?? ''), 'en'));
      return items;
    }
    if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().filter(k => k !== 'prose').map(k => [k, visit(value[k], k)]));
    return value;
  };
  return visit(trace);
}
