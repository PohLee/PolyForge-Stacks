import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { commonRoot, sameProjectPath } from './project-path.mjs';
import { canonical } from '../shared/adlc/scheduling/canonical.mjs';
import { balanceStatus, observationIdentity } from '../shared/adlc/scheduling/quota.mjs';

const checksum = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const schedulingRoot = project => path.join(commonRoot(project), '.polyforge', 'local', 'scheduling');

// The host supplies custody, never command data. Its read, verifyAnchor and
// compareAndCommit methods must be synchronous; compareAndCommit must commit
// the whole document and its rollback-resistant anchor as one transaction.
// The protected configuration declares this requirement, not proof of custody.
export function readSchedulingLedger({ project, custody, required = false, authorityFile = process.env.POLYFORGE_AUTHORITY } = {}) {
  const root = schedulingRoot(project), entries = path.join(root, 'capacity', 'entries');
  let document = null;
  let config = null;
  if (authorityFile) {
    try {
      if (!path.isAbsolute(authorityFile)) throw new Error('missing');
      config = JSON.parse(readFileSync(authorityFile, 'utf8'));
      if (!sameProjectPath(config.project, path.resolve(project))) throw new Error('project');
    } catch { throw new Error('scheduler_custody_unavailable'); }
    required ||= config.scheduling?.enabled === true;
  }
  if (custody) {
    if (typeof custody.read !== 'function' || typeof custody.verifyAnchor !== 'function' || typeof custody.compareAndCommit !== 'function') throw new Error('scheduler_custody_unavailable');
    if (config?.scheduling?.enabled !== true || !config.scheduling?.custodyId || custody.id !== config.scheduling.custodyId) throw new Error('scheduler_custody_unavailable');
    const record = custody.read();
    if (!record || !record.document || custody.verifyAnchor(record.document, record.anchor) !== true) throw new Error('scheduler_anchor_invalid');
    document = record.document;
    if (document.schema !== 'polyforge.scheduler-ledger/1' || !Number.isSafeInteger(document.revision) || document.revision < 0 || !Array.isArray(document.entries) || !Array.isArray(document.operations) || !Array.isArray(document.intents)) throw new Error('scheduler_ledger_invalid');
  } else if (required) throw new Error('scheduler_custody_unavailable');
  const legacy = existsSync(entries) ? readdirSync(entries).filter(name => name.endsWith('.json')).sort().map(name => readDocument(path.join(entries, name))) : [];
  const combined = document ? structuredClone(document.entries) : [];
  for (const entry of legacy) {
    if (!entry || !entry.entryId || !entry.state || !entry.deliveryKey) throw new Error('legacy_occupancy_unverifiable');
    const matching = combined.filter(item => item.entryId === entry.entryId);
    if (matching.length && canonical(matching[0]) !== canonical(entry)) throw new Error('legacy_occupancy_conflict');
    if (!matching.length) combined.push(entry);
  }
  if (new Set(combined.map(entry => entry.entryId)).size !== combined.length || combined.some(entry => !entry.entryId || !entry.deliveryKey || !entry.state)) throw new Error('scheduler_ledger_invalid');
  return { document, entries: combined };
}

export function hasAuthenticatedCostSettlement(snapshot, entry, now = new Date().toISOString()) {
  const doc = snapshot?.document;
  const authenticated = !!(doc?.entries.some(item => item.entryId === entry.entryId && canonical(item) === canonical(entry)) &&
    entry.commitment?.outstanding === false && entry.costReconciled === true && ['no-charge', 'observation'].includes(entry.costSettlement?.kind) &&
    doc.intents.some(intent => intent.action === 'reconcile' && intent.entryId === entry.entryId && intent.signature && intent.operation));
  if (!authenticated || entry.costSettlement.kind === 'no-charge') return authenticated;
  const settlement = entry.costSettlement;
  let balance;
  try { balance = balanceStatus({ observations:(doc.poolObservations ?? []).filter(o => o.pool === entry.pool) }, now); }
  catch { return false; }
  return balance.status === 'known' && balance.source === settlement.source && balance.unit === settlement.unit &&
    (Date.parse(balance.observedAt) > Date.parse(settlement.observedAt) || observationIdentity(balance) === settlement.observationIdentity);
}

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
