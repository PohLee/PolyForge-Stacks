import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { runStorage } from './project-path.mjs';
import { withRunLocks } from './run-files.mjs';

const QUEUE_FILE = 'merge-queue.json';
const QUEUE_LOCK_ID = 'merge-queue';
const MAX_HISTORY = 50;

function stripBom(text) {
  return text.replace(/^\uFEFF/, '');
}

function requirePrNumber(value) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`Invalid prNumber: expected a positive integer, received ${String(value)}`);
  }
  return value;
}

function requireText(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label} is required`);
  }
  return value.trim();
}

function emptyState() {
  return { schemaVersion: 1, queue: [], history: [] };
}

function readQueueState(storage) {
  const file = storage.locate(QUEUE_FILE);
  if (!existsSync(file)) return emptyState();
  const raw = JSON.parse(stripBom(readFileSync(file, 'utf8')));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`Invalid merge queue state in ${file}`);
  }
  if (!Array.isArray(raw.queue)) {
    throw new Error(`Invalid merge queue state in ${file}: queue must be an array`);
  }
  if (raw.history !== undefined && !Array.isArray(raw.history)) {
    throw new Error(`Invalid merge queue state in ${file}: history must be an array`);
  }
  return {
    schemaVersion: 1,
    queue: raw.queue.map(item => ({ ...item })),
    history: (raw.history ?? []).map(item => ({ ...item })),
  };
}

function writeQueueState(storage, state) {
  const file = path.join(storage.primary, QUEUE_FILE);
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  const payload = JSON.stringify(state, null, 2) + '\n';
  try {
    writeFileSync(temp, payload, { flag: 'wx', mode: 0o600 });
    renameSync(temp, file);
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
}

function withQueueLock(project, fn) {
  const storage = runStorage(project, { create: true });
  return withRunLocks(storage.roots, QUEUE_LOCK_ID, () => fn(storage));
}

function normalizeEntry(entry, existing) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error('Queue entry must be an object');
  }
  const prNumber = requirePrNumber(entry.prNumber);
  const headSha = requireText(entry.headSha, 'headSha');
  const branch = requireText(entry.branch, 'branch');
  const baseBranch = entry.baseBranch === undefined ? (existing?.baseBranch ?? 'main') : requireText(entry.baseBranch, 'baseBranch');
  const resetPosition = entry.resetPosition === true;
  const enqueuedAt = entry.enqueuedAt !== undefined
    ? requireText(entry.enqueuedAt, 'enqueuedAt')
    : (existing && !resetPosition ? existing.enqueuedAt : new Date().toISOString());
  return { prNumber, headSha, branch, baseBranch, enqueuedAt };
}

/**
 * Enqueue a PR for FIFO head-only verification.
 * Updates an existing entry in place without losing queue position unless resetPosition is true.
 */
export function enqueuePr(project, entry) {
  return withQueueLock(project, storage => {
    const state = readQueueState(storage);
    const prNumber = requirePrNumber(entry?.prNumber);
    const index = state.queue.findIndex(item => item.prNumber === prNumber);
    const resetPosition = entry?.resetPosition === true;
    const normalized = normalizeEntry(entry, index >= 0 ? state.queue[index] : undefined);

    let position;
    if (index >= 0 && !resetPosition) {
      state.queue[index] = normalized;
      position = index;
    } else {
      if (index >= 0) state.queue.splice(index, 1);
      state.queue.push(normalized);
      position = state.queue.length - 1;
    }

    writeQueueState(storage, state);
    return {
      queue: state.queue,
      position,
      head: state.queue[0] ?? null,
    };
  });
}

/**
 * Remove a PR from the merge verification queue.
 */
export function dequeuePr(project, prNumber) {
  const target = requirePrNumber(prNumber);
  return withQueueLock(project, storage => {
    const state = readQueueState(storage);
    const index = state.queue.findIndex(item => item.prNumber === target);
    if (index >= 0) {
      state.queue.splice(index, 1);
      writeQueueState(storage, state);
    }
    return {
      queue: state.queue,
      head: state.queue[0] ?? null,
    };
  });
}

/**
 * Inspect whether a PR is at the head of the queue (verify), waiting behind head (wait), or unlisted.
 */
export function inspectQueue(project, prNumber) {
  const storage = runStorage(project);
  const state = readQueueState(storage);
  const head = state.queue[0] ?? null;
  if (prNumber === undefined) {
    return { queue: state.queue, position: -1, isHead: false, action: 'unlisted', head };
  }
  const target = requirePrNumber(prNumber);
  const position = state.queue.findIndex(item => item.prNumber === target);
  const isHead = position === 0;
  const action = isHead ? 'verify' : (position > 0 ? 'wait' : 'unlisted');
  return { queue: state.queue, position, isHead, action, head };
}

/**
 * Remove the completed head PR (or named PR), record bounded completion history, and promote the next PR.
 */
export function advanceQueue(project, completedPrNumber) {
  return withQueueLock(project, storage => {
    const state = readQueueState(storage);
    if (state.queue.length === 0) {
      return { queue: state.queue, head: null, promoted: null };
    }

    const previousHead = state.queue[0] ?? null;
    const index = completedPrNumber === undefined
      ? 0
      : state.queue.findIndex(item => item.prNumber === requirePrNumber(completedPrNumber));

    if (index < 0) {
      return { queue: state.queue, head: previousHead, promoted: null };
    }

    const [completed] = state.queue.splice(index, 1);
    state.history.push({ ...completed, completedAt: new Date().toISOString() });
    if (state.history.length > MAX_HISTORY) {
      state.history = state.history.slice(-MAX_HISTORY);
    }

    writeQueueState(storage, state);
    const head = state.queue[0] ?? null;
    const promoted = previousHead?.prNumber !== head?.prNumber ? head : null;
    return { queue: state.queue, head, promoted };
  });
}

export function verificationQueueBlock(project, pull) {
  const { head, position } = inspectQueue(project, pull.pullNumber);
  if (!head || (position === 0 && head.headSha === pull.headSha)) return null;
  return { nextPullNumber: head.prNumber, reason: position === 0 ? 'head-changed' : 'not-queue-head' };
}

export function refreshQueueHead(project, previous, headSha) {
  return withQueueLock(project, storage => {
    const state = readQueueState(storage);
    const head = state.queue[0];
    if (!head) return;
    if (head.prNumber !== previous.pullNumber || ![previous.headSha, headSha].includes(head.headSha))
      throw Error('Verification queue head changed during PR refresh');
    if (head.headSha === headSha) return;
    head.headSha = headSha;
    writeQueueState(storage, state);
  });
}
