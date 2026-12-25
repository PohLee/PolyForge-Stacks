import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isRunId } from './run-id.mjs';

export function readRunFile(file, runId) {
  const state = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  return verifyRunState(state, runId);
}

export function verifyRunState(state, runId) {
  const { checksum, ...body } = state;
  if (checksum !== createHash('sha256').update(JSON.stringify(body)).digest('hex'))
    throw Error('Checkpoint checksum mismatch. Restore a verified backup.');
  if (state.schemaVersion !== 1 || state.runId !== runId || typeof state.project !== 'string')
    throw Error('Invalid checkpoint or project binding');
  return state;
}

// Older pinned runtimes only take the checkout-local lock. Always acquire the
// shared lock first, then the legacy lock while the checkout is present.
export function withRunLocks(roots, runId, fn) {
  if (!isRunId(runId)) throw Error('Invalid run ID');
  const held = [];
  try {
    for (const root of roots) {
      const lock = path.join(root, 'runs', runId + '.json.lock');
      mkdirSync(path.dirname(lock), { recursive: true });
      try {
        writeFileSync(lock, '', { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        throw Error('Run is locked: ' + lock + '. Inspect and remove a stale lock only after confirming no process is using it.');
      }
      held.push(lock);
    }
    return fn();
  } finally {
    let failure;
    for (const lock of held.reverse()) {
      try { unlinkSync(lock); }
      catch (error) { if (error.code !== 'ENOENT') failure ??= error; }
    }
    if (failure) throw failure;
  }
}
