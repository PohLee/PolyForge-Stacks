import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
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

// The log is the source of truth and the head file is a cached pointer. A
// crash between the two writes leaves the head exactly one record behind; that
// is a committed state and is repaired by the next writer. A head that is ahead
// of the log, or more than one behind, means truncation or tampering.
function load(logFile, headFile) {
  const lines = existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').filter(Boolean) : [];
  let prev = null, last = null;
  const hashes = [];
  lines.forEach((line, index) => {
    let record;
    try { record = JSON.parse(line); } catch { throw new Error('scheduler_anchor_invalid'); }
    if (record.seq !== index + 1 || record.prev !== prev || record.hash !== linkHash(record.seq, prev, record.document))
      throw new Error('scheduler_anchor_invalid');
    prev = record.hash; last = record; hashes.push(record.hash);
  });
  let head = null;
  if (existsSync(headFile)) {
    try { head = JSON.parse(readFileSync(headFile, 'utf8')); } catch { throw new Error('scheduler_anchor_invalid'); }
  }
  if (!last) {
    if (head) throw new Error('scheduler_anchor_invalid'); // head without a log: the log was emptied or removed
    return null;
  }
  if (!head || !Number.isSafeInteger(head.seq) || head.seq > last.seq || head.seq < last.seq - 1 || head.seq < 1 || head.hash !== hashes[head.seq - 1])
    throw new Error('scheduler_anchor_invalid');
  return { ...last, headBehind: head.seq !== last.seq };
}

// `dir` must be outside the agent workspace. The returned object satisfies the
// synchronous custody interface that scheduler-controller expects.
export function createLocalCustody({ dir, id }) {
  if (!path.isAbsolute(dir ?? '') || typeof id !== 'string' || !id) throw new Error('scheduler_custody_unavailable');
  const logFile = path.join(dir, 'ledger.jsonl'), headFile = path.join(dir, 'head.json');
  mkdirSync(dir, { recursive: true });
  const writeHead = (seq, hash) => {
    const temp = `${headFile}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify({ seq, hash }), { mode: 0o600 });
    renameSync(temp, headFile);
  };
  const lock = fn => withLocks([path.join(dir, 'lock')], fn);
  const append = document => {
    const current = load(logFile, headFile);
    if (current?.headBehind) writeHead(current.seq, current.hash);
    const seq = (current?.seq ?? 0) + 1, prev = current?.hash ?? null, hash = linkHash(seq, prev, document);
    const fd = openSync(logFile, 'a', 0o600);
    try { appendFileSync(fd, JSON.stringify({ seq, prev, hash, document }) + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
    writeHead(seq, hash);
    return { seq, hash };
  };
  lock(() => { if (!load(logFile, headFile)) append(structuredClone(genesis)); });
  return {
    id,
    read() {
      const record = load(logFile, headFile);
      return { document: structuredClone(record.document), anchor: { seq: record.seq, hash: record.hash } };
    },
    verifyAnchor(document, anchor) {
      const record = load(logFile, headFile);
      return !!anchor && anchor.seq === record.seq && anchor.hash === record.hash && canonical(document) === canonical(record.document);
    },
    compareAndCommit(expectedRevision, document) {
      return lock(() => {
        const record = load(logFile, headFile);
        if (record.document.revision !== expectedRevision || document.revision !== expectedRevision + 1) return false;
        append(structuredClone(document));
        return true;
      });
    },
  };
}

// Read-only view for callers that must not create state or take the lock.
export function readLocalLedger(dir) {
  const record = load(path.join(dir, 'ledger.jsonl'), path.join(dir, 'head.json'));
  return record ? structuredClone(record.document) : null;
}
