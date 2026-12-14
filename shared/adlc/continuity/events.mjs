import { sha256 } from '../scheduling/index.mjs';

export const EVENT_SCHEMA = 'polyforge.continuity-event/1';
export const genesisDigest = binding => sha256(binding);
export const eventDigest = event => {
  const { digest, ...row } = event;
  return sha256(row);
};
export function createEvent({ binding, events, eventId, type, epoch, at, actor, body }) {
  const row = { schema: EVENT_SCHEMA, seq: events.length + 1, eventId, type, deliveryId: binding.deliveryId,
    epoch, at: new Date(at).toISOString(), actor, body, prev: events.at(-1)?.digest ?? genesisDigest(binding) };
  if (!eventId || !type || !at || !actor || !body || !Number.isSafeInteger(epoch) || epoch < 1) throw new Error('Invalid continuity event');
  return { ...row, digest: eventDigest(row) };
}
export const isCanonicalEventTime = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
};
export function verifyEvents(binding, events) {
  let prev = genesisDigest(binding);
  const ids = new Set();
  for (const [index, event] of events.entries()) {
    if (!isCanonicalEventTime(event.at) || event.schema !== EVENT_SCHEMA || event.deliveryId !== binding.deliveryId || event.seq !== index + 1 ||
      event.prev !== prev || event.digest !== eventDigest(event) || ids.has(event.eventId)) throw new Error('Invalid continuity event chain');
    ids.add(event.eventId);
    prev = event.digest;
  }
  return { seq: events.length, digest: prev };
}
