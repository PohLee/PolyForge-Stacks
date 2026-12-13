export const WINDOW_SOURCES = Object.freeze(['fixed-observation-5h', 'provider-window', 'local-budget']);
const WIDTH_MS = 18_000_000;
export function bucketOf(at, source = 'fixed-observation-5h') {
  if (source !== 'fixed-observation-5h') throw new RangeError('Explicit boundaries required for this window source');
  const time = typeof at === 'number' ? at : Date.parse(at);
  if (!Number.isFinite(time)) throw new RangeError('Invalid timestamp');
  const index = Math.floor(time / WIDTH_MS), start = index * WIDTH_MS;
  return { source, index, start: new Date(start).toISOString(), end: new Date(start + WIDTH_MS).toISOString() };
}
export function comparable(a, b) {
  return Boolean(a && b && WINDOW_SOURCES.includes(a.source) && a.source === b.source &&
    typeof a.start === 'string' && typeof a.end === 'string' && a.start === b.start && a.end === b.end);
}
