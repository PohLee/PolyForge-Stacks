import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLocalCustody } from '../runtime/scheduler-local-custody.mjs';

const make = () => { const dir = mkdtempSync(path.join(tmpdir(), 'custody-')); return { dir, custody: createLocalCustody({ dir, id: 'local' }) }; };
const next = (doc, extra = {}) => ({ ...doc, revision: doc.revision + 1, ...extra });

test('starts from a verified empty ledger and commits compare-and-swap', () => {
  const { custody } = make();
  const { document, anchor } = custody.read();
  assert.equal(document.revision, 0);
  assert.equal(custody.verifyAnchor(document, anchor), true);
  assert.equal(custody.compareAndCommit(0, next(document, { intents: [{ a: 1 }] })), true);
  assert.equal(custody.compareAndCommit(0, next(document)), false, 'stale revision rejected');
  assert.equal(custody.compareAndCommit(1, { ...document, revision: 5 }), false, 'revision must advance by one');
  const after = custody.read();
  assert.equal(after.document.revision, 1);
  assert.equal(custody.verifyAnchor(document, after.anchor), false, 'old document does not match head');
});

test('survives reopen with the same state', () => {
  const { dir, custody } = make();
  custody.compareAndCommit(0, next(custody.read().document));
  assert.equal(createLocalCustody({ dir, id: 'local' }).read().document.revision, 1);
});

test('detects edited, truncated or appended-out-of-band records', () => {
  for (const tamper of [
    (log, head) => writeFileSync(log, readFileSync(log, 'utf8').replace('"revision":1', '"revision":0')),
    (log, head) => writeFileSync(log, readFileSync(log, 'utf8').split('\n').filter(Boolean).slice(0, 1).join('\n') + '\n'),
    (log, head) => appendFileSync(log, readFileSync(log, 'utf8').split('\n')[0] + '\n'),
    (log, head) => writeFileSync(head, '{}'),
  ]) {
    const { dir, custody } = make();
    custody.compareAndCommit(0, next(custody.read().document));
    tamper(path.join(dir, 'ledger.jsonl'), path.join(dir, 'head.json'));
    assert.throws(() => custody.read(), /scheduler_anchor_invalid/);
  }
});

test('rejects relative directories', () => {
  assert.throws(() => createLocalCustody({ dir: 'relative', id: 'x' }), /scheduler_custody_unavailable/);
});
