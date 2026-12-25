import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { advanceQueue, dequeuePr, enqueuePr, inspectQueue } from '../runtime/merge-queue.mjs';
import { runStorage } from '../runtime/project-path.mjs';

function makeProject() {
  return mkdtempSync(path.join(tmpdir(), 'polyforge-merge-queue-'));
}

test('5-PR FIFO simulation runs head-only verification (5 verifications instead of 15)', () => {
  const project = makeProject();
  try {
    const prs = [101, 102, 103, 104, 105];
    for (const prNumber of prs) {
      enqueuePr(project, {
        prNumber,
        headSha: `sha-${prNumber}`,
        branch: `feat/pr-${prNumber}`,
      });
    }

    let naiveVerifications = 0;
    let queuedVerifications = 0;
    const verifiedOrder = [];

    // Each round merges the head PR into main; without a queue every remaining PR would re-verify.
    while (prs.length > 0) {
      const remaining = inspectQueue(project).queue.map(item => item.prNumber);
      naiveVerifications += remaining.length;

      for (const prNumber of remaining) {
        const state = inspectQueue(project, prNumber);
        if (state.action === 'verify') {
          assert.equal(state.isHead, true);
          assert.equal(state.position, 0);
          queuedVerifications += 1;
          verifiedOrder.push(prNumber);
        } else {
          assert.equal(state.action, 'wait');
          assert.equal(state.isHead, false);
          assert.ok(state.position > 0);
        }
      }

      const currentHead = prs.shift();
      const result = advanceQueue(project, currentHead);
      assert.equal(result.promoted?.prNumber ?? null, prs[0] ?? null);
    }

    assert.equal(naiveVerifications, 15);
    assert.equal(queuedVerifications, 5);
    assert.deepEqual(verifiedOrder, [101, 102, 103, 104, 105]);
    assert.equal(inspectQueue(project, 101).action, 'unlisted');
    assert.equal(inspectQueue(project).head, null);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('enqueuePr is idempotent and preserves position unless resetPosition is true', () => {
  const project = makeProject();
  try {
    const first = enqueuePr(project, { prNumber: 1, headSha: 'aaa', branch: 'feat/1', enqueuedAt: '2026-01-01T00:00:00.000Z' });
    enqueuePr(project, { prNumber: 2, headSha: 'bbb', branch: 'feat/2', enqueuedAt: '2026-01-01T00:01:00.000Z' });
    enqueuePr(project, { prNumber: 3, headSha: 'ccc', branch: 'feat/3', enqueuedAt: '2026-01-01T00:02:00.000Z' });
    assert.equal(first.position, 0);

    const updated = enqueuePr(project, { prNumber: 2, headSha: 'bbb-2', branch: 'feat/2' });
    assert.equal(updated.position, 1);
    assert.equal(updated.queue[1].headSha, 'bbb-2');
    assert.equal(updated.queue[1].enqueuedAt, '2026-01-01T00:01:00.000Z');
    assert.equal(updated.head.prNumber, 1);

    const reset = enqueuePr(project, { prNumber: 1, headSha: 'aaa-2', branch: 'feat/1', resetPosition: true });
    assert.equal(reset.position, 2);
    assert.equal(reset.head.prNumber, 2);
    assert.deepEqual(reset.queue.map(item => item.prNumber), [2, 3, 1]);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('dequeuePr removes queued PR and leaves unrelated PRs intact', () => {
  const project = makeProject();
  try {
    enqueuePr(project, { prNumber: 10, headSha: 's10', branch: 'feat/10' });
    enqueuePr(project, { prNumber: 20, headSha: 's20', branch: 'feat/20' });
    enqueuePr(project, { prNumber: 30, headSha: 's30', branch: 'feat/30' });

    const afterMiddle = dequeuePr(project, 20);
    assert.deepEqual(afterMiddle.queue.map(item => item.prNumber), [10, 30]);
    assert.equal(afterMiddle.head.prNumber, 10);
    assert.equal(inspectQueue(project, 20).action, 'unlisted');

    const afterHead = dequeuePr(project, 10);
    assert.deepEqual(afterHead.queue.map(item => item.prNumber), [30]);
    assert.equal(afterHead.head.prNumber, 30);

    const afterMissing = dequeuePr(project, 999);
    assert.deepEqual(afterMissing.queue.map(item => item.prNumber), [30]);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('advanceQueue bounds completion history to the last 50 entries and cleans up locks', () => {
  const project = makeProject();
  try {
    for (let i = 1; i <= 55; i += 1) {
      enqueuePr(project, { prNumber: i, headSha: `sha-${i}`, branch: `feat/${i}` });
      advanceQueue(project, i);
    }

    const storage = runStorage(project);
    const file = storage.locate('merge-queue.json');
    assert.equal(existsSync(file), true);
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(saved.queue.length, 0);
    assert.equal(saved.history.length, 50);
    assert.equal(saved.history[0].prNumber, 6);
    assert.equal(saved.history[49].prNumber, 55);

    const runsDir = path.join(storage.primary, 'runs');
    const leftoverLocks = existsSync(runsDir) ? readdirSync(runsDir).filter(name => name.endsWith('.lock')) : [];
    assert.deepEqual(leftoverLocks, []);
    const leftoverTemps = readdirSync(storage.primary).filter(name => name.endsWith('.tmp'));
    assert.deepEqual(leftoverTemps, []);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('advanceQueue handles out-of-order completion without falsely reporting promotion', () => {
  const project = makeProject();
  try {
    enqueuePr(project, { prNumber: 1, headSha: 's1', branch: 'feat/1' });
    enqueuePr(project, { prNumber: 2, headSha: 's2', branch: 'feat/2' });
    enqueuePr(project, { prNumber: 3, headSha: 's3', branch: 'feat/3' });

    const outOfOrder = advanceQueue(project, 2);
    assert.equal(outOfOrder.head.prNumber, 1);
    assert.equal(outOfOrder.promoted, null);
    assert.deepEqual(outOfOrder.queue.map(item => item.prNumber), [1, 3]);

    const headDone = advanceQueue(project, 1);
    assert.equal(headDone.head.prNumber, 3);
    assert.equal(headDone.promoted.prNumber, 3);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('merge queue strips UTF-8 BOM when reading persisted state', () => {
  const project = makeProject();
  try {
    const storage = runStorage(project, { create: true });
    mkdirSync(storage.primary, { recursive: true });
    const file = path.join(storage.primary, 'merge-queue.json');
    const seeded = {
      schemaVersion: 1,
      queue: [{ prNumber: 7, headSha: 'bom-sha', branch: 'feat/bom', baseBranch: 'main', enqueuedAt: '2026-01-01T00:00:00.000Z' }],
      history: [],
    };
    writeFileSync(file, '\uFEFF' + JSON.stringify(seeded, null, 2), 'utf8');

    const inspected = inspectQueue(project, 7);
    assert.equal(inspected.isHead, true);
    assert.equal(inspected.action, 'verify');
    assert.equal(inspected.head.headSha, 'bom-sha');

    const next = enqueuePr(project, { prNumber: 8, headSha: 'next-sha', branch: 'feat/next' });
    assert.equal(next.position, 1);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('merge queue validates required fields', () => {
  const project = makeProject();
  try {
    assert.throws(() => enqueuePr(project, { prNumber: 0, headSha: 'abc', branch: 'feat/0' }), /prNumber/);
    assert.throws(() => enqueuePr(project, { prNumber: 1, headSha: '  ', branch: 'feat/1' }), /headSha/);
    assert.throws(() => enqueuePr(project, { prNumber: 1, headSha: 'abc', branch: '' }), /branch/);
    assert.throws(() => dequeuePr(project, -1), /prNumber/);
    assert.throws(() => inspectQueue(project, '1'), /prNumber/);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});
