// Pure calculations over persisted controlled-wait intervals. Times are milliseconds.
const OCCUPIED = new Set(['running', 'sent', 'starting', 'cancel-pending', 'unknown']);

export function mergeIntervals(intervals, now) {
  if (!Number.isFinite(now)) throw new TypeError('Explicit current time required');
  const sorted = intervals.map(({ from, to }) => {
    const end = to ?? now;
    if (!Number.isFinite(from) || !Number.isFinite(end) || end < from) throw new TypeError('Invalid wait interval');
    return { from, to: end };
  }).sort((a, b) => a.from - b.from || a.to - b.to);
  return sorted.reduce((merged, interval) => {
    const last = merged.at(-1);
    if (last && interval.from <= last.to) last.to = Math.max(last.to, interval.to);
    else merged.push({ ...interval });
    return merged;
  }, []);
}

export function overlapMs(intervals, from, to) {
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) throw new TypeError('Invalid time range');
  return mergeIntervals(intervals, to).reduce((sum, interval) =>
    sum + Math.max(0, Math.min(to, interval.to) - Math.max(from, interval.from)), 0);
}

export function allPathsInControlledWait(paths, entries) {
  return paths.length > 0 && !entries.some(entry => OCCUPIED.has(entry.state)) &&
    paths.every(path => path.controlled === true && !(path.reason?.startsWith('dependency:') &&
      (path.upstreamState === 'running' || path.upstreamState === 'unknown')));
}

export function absenceElapsed(firstAbsentAt, now, controlledWaits) {
  return now - firstAbsentAt - overlapMs(controlledWaits, firstAbsentAt, now);
}

export function recordProgress(receipts, receipt) {
  const keys = { 'first-check': ['ticketId'], promotion: ['candidateId'], 'verified-repair': ['scopeKey', 'round'] };
  const fields = keys[receipt.kind];
  if (!fields || fields.some(field => receipt[field] === undefined || receipt[field] === null || receipt[field] === '')) {
    throw new TypeError('Invalid progress receipt');
  }
  const key = JSON.stringify([receipt.kind, ...fields.map(field => receipt[field])]);
  return receipts.some(item => item.key === key) ? receipts : [...receipts, { key, receipt: { ...receipt } }];
}
