function fail(code) { const error = new Error(code); error.code = code; throw error; }
export function assertWriter(owner, expected, instanceId) {
  if (!owner || !expected || owner.state !== 'active' || owner.freeze != null || owner.writerInstanceId !== instanceId ||
      owner.epoch !== expected.epoch || owner.revision !== expected.revision) fail('stale_writer');
  return owner;
}
export function acquireOwner(owner, expected, contender, authorizeTakeover) {
  if (!owner || !expected || !contender?.instanceId || !contender?.sessionId || owner.state !== 'active' || owner.freeze != null ||
      owner.epoch !== expected.epoch || owner.revision !== expected.revision) fail('stale_writer');
  if (owner.writerInstanceId === contender.instanceId && owner.sessionId === contender.sessionId) return { ...owner };
  if (typeof authorizeTakeover !== 'function' || authorizeTakeover({ owner: structuredClone(owner), contender: structuredClone(contender) }) !== true) fail('takeover_authority_required');
  return { ...owner, writerInstanceId: contender.instanceId, sessionId: contender.sessionId,
    epoch: owner.epoch + 1, revision: owner.revision + 1 };
}
export function advanceOwner(owner, expected, instanceId) {
  assertWriter(owner, expected, instanceId);
  return { ...owner, revision: owner.revision + 1 };
}
