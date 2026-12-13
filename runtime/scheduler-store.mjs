import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { commonRoot } from './project-path.mjs';

const checksum = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const schedulingRoot = project => path.join(commonRoot(project), '.polyforge', 'local', 'scheduling');

// Callers acquire every required scope at once. Never break a stale lock until
// its owner is known to have stopped; deleting a live lock defeats exclusion.
export function withLocks(scopes, fn) {
  const names = [...new Set(scopes.map(scope => path.resolve(scope)))].sort();
  const held = [];
  try {
    for (const scope of names) {
      mkdirSync(scope, { recursive: true });
      const name = path.join(scope, '.scheduler.lock');
      let fd;
      try { fd = openSync(name, 'wx', 0o600); }
      catch (error) {
        if (error.code === 'EEXIST') throw new Error(`Scheduling scope is locked: ${name}. Inspect and remove a stale lock only after confirming no process is using it.`);
        throw error;
      }
      held.push({ name, fd });
    }
    return fn();
  } finally {
    for (const { name, fd } of held.reverse()) { closeSync(fd); unlinkSync(name); }
  }
}

export function readDocument(file, fallback = null) {
  if (!existsSync(file)) return fallback;
  const { checksum: stored, ...body } = JSON.parse(readFileSync(file, 'utf8'));
  if (stored !== checksum(body)) throw new Error(`Scheduling checksum mismatch: ${file}`);
  return body;
}

// The caller holds the relevant scope locks across read, compare and write.
export function writeDocument(file, document, expectedRevision) {
  if (expectedRevision !== undefined) {
    const current = readDocument(file);
    if ((current?.revision ?? 0) !== expectedRevision) throw new Error('Scheduling revision conflict');
  }
  const { checksum: ignored, ...body } = document;
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify({ ...body, checksum: checksum(body) }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    renameSync(temp, file);
  } finally { if (existsSync(temp)) unlinkSync(temp); }
}

export function appendEvent(file, event) {
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify(event) + '\n', { mode: 0o600 });
}

export function readEvents(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
}
