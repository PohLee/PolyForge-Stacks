import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, truncateSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { canonical, sha256 } from '../shared/adlc/scheduling/canonical.mjs';
import { withLocks } from './scheduler-store.mjs';

// Owner-accepted trust level: this is a local, append-only, hash-chained
// ledger kept outside the agent workspace. It detects accidental edits,
// truncation and partial tampering. It does NOT resist the machine owner or
// any process that can rewrite both the log and the head file, and it is not
// a rollback-resistant anchor. See implementation-status.md.
const genesis = { schema: 'polyforge.scheduler-ledger/1', revision: 0, entries: [], operations: [], intents: [] };
const linkHash = (seq, prev, document) => sha256({ seq, prev, document });
const invalid = () => new Error('scheduler_anchor_invalid');
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// The log is the source of truth and the head file is a cached pointer. A
// crash between the two writes leaves the head exactly one record behind (or
// absent after the very first record); that is a committed state and is
// repaired by the next writer. A head ahead of the log, or more than one
// behind, means truncation or tampering. A final line without a newline is an
// append that never completed: it is not committed and is ignored.
function load(logFile, headFile) {
  // Read the head first. Writers append to the log before moving the head, so
  // a head read before the log can only be equal to or behind it.
  let head = null;
  if (existsSync(headFile)) {
    try { head = JSON.parse(readFileSync(headFile, 'utf8')); } catch { throw invalid(); }
  }
  const text = existsSync(logFile) ? readFileSync(logFile, 'utf8') : '';
  const torn = text.length > 0 && !text.endsWith('\n');
  const lines = (torn ? text.slice(0, text.lastIndexOf('\n') + 1) : text).split('\n').filter(Boolean);
  let prev = null, last = null;
  const hashes = [];
  lines.forEach((line, index) => {
    let record;
    try { record = JSON.parse(line); } catch { throw invalid(); }
    if (record.seq !== index + 1 || record.prev !== prev || record.hash !== linkHash(record.seq, prev, record.document)) throw invalid();
    prev = record.hash; last = record; hashes.push(record.hash);
  });
  if (!last) {
    if (head) throw invalid(); // head without a log: the log was emptied or removed
    return { record: null, torn };
  }
  if (!head) {
    // Only the very first record may exist without a head (crash during initialization).
    if (last.seq !== 1 || canonical(last.document) !== canonical(genesis)) throw invalid();
    return { record: { ...last, headBehind: true }, torn };
  }
  if (!Number.isSafeInteger(head.seq) || head.seq > last.seq || head.seq < last.seq - 1 || head.seq < 1 || head.hash !== hashes[head.seq - 1]) throw invalid();
  return { record: { ...last, headBehind: head.seq !== last.seq }, torn };
}

// Unlocked readers can still observe a commit in progress; retry before
// declaring tampering. Locked writers never need this. A lock left behind by a
// killed process is not cleared automatically (see scheduler-store withLocks).
function loadStable(logFile, headFile) {
  let error;
  for (let attempt = 0; attempt < 8; attempt++) {
    try { return load(logFile, headFile); } catch (caught) { if (caught.message !== 'scheduler_anchor_invalid') throw caught; error = caught; pause(5 * (attempt + 1)); }
  }
  throw error;
}

// `dir` must be outside the agent workspace. The returned object satisfies the
// synchronous custody interface that scheduler-controller expects.
export function createLocalCustody({ dir, id }) {
  if (!path.isAbsolute(dir ?? '') || typeof id !== 'string' || !id) throw new Error('scheduler_custody_unavailable');
  const logFile = path.join(dir, 'ledger.jsonl'), headFile = path.join(dir, 'head.json');
  mkdirSync(dir, { recursive: true });
  // Windows can refuse the rename while another process is reading the head.
  const writeHead = (seq, hash) => {
    const temp = `${headFile}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify({ seq, hash }), { mode: 0o600 });
    for (let attempt = 0; ; attempt++) {
      try { renameSync(temp, headFile); return; } catch (error) {
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 40) throw error;
        pause(5);
      }
    }
  };
  const lock = fn => withLocks([path.join(dir, 'lock')], fn);
  // Caller holds the lock. After the log append the record is committed, so a
  // head failure is repaired by the next writer rather than reported as failure.
  const append = document => {
    const { record: current, torn } = load(logFile, headFile);
    // Byte offset, not a character offset: records may contain non-ASCII text.
    if (torn) truncateSync(logFile, readFileSync(logFile).lastIndexOf(0x0a) + 1);
    if (current?.headBehind) writeHead(current.seq, current.hash);
    const seq = (current?.seq ?? 0) + 1, prev = current?.hash ?? null, hash = linkHash(seq, prev, document);
    const fd = openSync(logFile, 'a', 0o600);
    try { appendFileSync(fd, JSON.stringify({ seq, prev, hash, document }) + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
    try { writeHead(seq, hash); } catch { /* committed in the log; the next writer repairs the head */ }
    return { seq, hash };
  };
  lock(() => { if (!load(logFile, headFile).record) append(structuredClone(genesis)); });
  const current = () => { const { record } = loadStable(logFile, headFile); if (!record) throw invalid(); return record; };
  return {
    id,
    read() {
      const record = current();
      return { document: structuredClone(record.document), anchor: { seq: record.seq, hash: record.hash } };
    },
    verifyAnchor(document, anchor) {
      const record = current();
      return !!anchor && anchor.seq === record.seq && anchor.hash === record.hash && canonical(document) === canonical(record.document);
    },
    compareAndCommit(expectedRevision, document) {
      return lock(() => {
        const { record } = load(logFile, headFile);
        if (!record || record.document.revision !== expectedRevision || document.revision !== expectedRevision + 1) return false;
        append(structuredClone(document));
        return true;
      });
    },
  };
}

// Read-only view for callers that must not create state or take the lock.
export function readLocalLedger(dir) {
  const { record } = loadStable(path.join(dir, 'ledger.jsonl'), path.join(dir, 'head.json'));
  return record ? structuredClone(record.document) : null;
}
