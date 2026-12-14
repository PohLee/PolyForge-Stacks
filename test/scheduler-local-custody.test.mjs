import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

test('emptying the log while the head remains is detected, not reset to genesis', () => {
  const { dir, custody } = make();
  custody.compareAndCommit(0, next(custody.read().document));
  writeFileSync(path.join(dir, 'ledger.jsonl'), '');
  assert.throws(() => createLocalCustody({ dir, id: 'local' }), /scheduler_anchor_invalid/);
  assert.throws(() => custody.read(), /scheduler_anchor_invalid/);
});

test('a crash between the log append and the head write is recovered on the next commit', () => {
  const { dir, custody } = make();
  custody.compareAndCommit(0, next(custody.read().document, { intents: [{ a: 1 }] }));
  const head = path.join(dir, 'head.json'), log = path.join(dir, 'ledger.jsonl');
  const lastHead = readFileSync(head, 'utf8');
  custody.compareAndCommit(1, next(custody.read().document, { intents: [{ a: 2 }] }));
  writeFileSync(head, lastHead); // simulate crash before the head moved to record 3
  const reopened = createLocalCustody({ dir, id: 'local' });
  assert.equal(reopened.read().document.revision, 2, 'the appended record is the committed state');
  assert.equal(reopened.compareAndCommit(2, next(reopened.read().document)), true);
  assert.equal(JSON.parse(readFileSync(head, 'utf8')).seq, 4);
  // A head two records behind, or ahead of the log, is not recoverable.
  writeFileSync(head, JSON.stringify({ seq: 1, hash: JSON.parse(readFileSync(log, 'utf8').split('\n')[0]).hash }));
  assert.throws(() => reopened.read(), /scheduler_anchor_invalid/);
});

test('a crash during initialization and a torn final append are both recovered', () => {
  const a = make(); rmSync(path.join(a.dir, 'head.json'));
  const reopened = createLocalCustody({ dir: a.dir, id: 'local' });
  assert.equal(reopened.read().document.revision, 0, 'genesis without a head is repaired');
  const b = make(); b.custody.compareAndCommit(0, next(b.custody.read().document));
  appendFileSync(path.join(b.dir, 'ledger.jsonl'), '{"seq":3,"prev":"x"'); // append that never finished
  assert.equal(b.custody.read().document.revision, 1, 'the unfinished append is not committed');
  assert.equal(b.custody.compareAndCommit(1, next(b.custody.read().document)), true);
  assert.equal(createLocalCustody({ dir: b.dir, id: 'local' }).read().document.revision, 2);
});

test('readers do not see false tampering while a writer commits', async () => {
  const { dir, custody } = make();
  const code = `import { createLocalCustody } from ${JSON.stringify(new URL('../runtime/scheduler-local-custody.mjs', import.meta.url).href)};
const c = createLocalCustody({ dir: ${JSON.stringify(dir)}, id: 'local' });
for (let i = 0; i < 60; i++) { const d = c.read().document; c.compareAndCommit(d.revision, { ...d, revision: d.revision + 1 }); }`;
  const writer = import('node:child_process').then(({ spawn }) => new Promise(resolve => { const p = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'inherit' }); p.on('exit', resolve); }));
  let failures = 0, reads = 0, done = false; writer.then(() => { done = true; });
  while (!done) { try { custody.read(); reads++; } catch (error) { failures++; } await new Promise(r => setImmediate(r)); }
  assert.equal(failures, 0, `${failures} false errors in ${reads} reads`);
  assert.ok(custody.read().document.revision >= 1);
});

test('torn-append recovery truncates by bytes when committed records contain non-ASCII text', () => {
  const { dir, custody } = make();
  custody.compareAndCommit(0, next(custody.read().document, { intents: [{ project: 'C:/\u9879\u76ee/\u6d4b\u8bd5 \u2014 r\u00e9sum\u00e9' }] }));
  appendFileSync(path.join(dir, 'ledger.jsonl'), '{"seq":3,"prev":"unfinished \u9879\u76ee"');
  assert.equal(custody.compareAndCommit(1, next(custody.read().document)), true);
  const reopened = createLocalCustody({ dir, id: 'local' });
  assert.equal(reopened.read().document.revision, 2);
  assert.equal(reopened.read().document.intents[0].project, 'C:/\u9879\u76ee/\u6d4b\u8bd5 \u2014 r\u00e9sum\u00e9');
});

test('a leftover lock from a killed process is reported by name, not silently cleared', () => {
  const { dir } = make();
  writeFileSync(path.join(dir, 'lock', '.scheduler.lock'), '');
  assert.throws(() => createLocalCustody({ dir, id: 'local' }), /Scheduling scope is locked.*\.scheduler\.lock/);
});
