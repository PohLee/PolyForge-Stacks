import { execFileSync } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { appendLedger, readLedger } from './grooming-host.mjs';
import {
  classifyLintObservation, dueWork, foldLedger, groomingDigest, present, requireThat, time,
} from '../shared/adlc/runtime/grooming.mjs';

// One work item per active grant, whether expiry or a scan discovers it first.
const identity = row => {
  requireThat(present(row?.ruleId) && present(row.fingerprint), 'Missing lint rule or occurrence fingerprint');
  return JSON.stringify([row.ruleId, row.fingerprint]);
};
const cleanup = x => ({
  kind: 'exemption-cleanup', owner: 'lead-engineer', recordId: x.exemptionId,
  dueKey: 'cleanup:' + groomingDigest([identity(x), x.grantedAt]),
  ruleId: x.ruleId, fingerprint: x.fingerprint,
});
const pendingKey = key => 'pending:' + key;
const receiptKey = key => 'dispatched:' + key;
const event = (key, record, at) => ({
  type: 'due-work', eventId: 'due:' + groomingDigest(key), dueKey: key, record, at,
});

function occurrenceMap(rows, ruleIds) {
  const result = new Map();
  requireThat(Array.isArray(rows), 'Supply diagnostics for the scanned revision');
  for (const row of rows) {
    const id = identity(row);
    requireThat(ruleIds.includes(row.ruleId) && !result.has(id), 'Unexpected rule or duplicate lint occurrence ' + id);
    requireThat(/^sha256:[0-9a-f]{64}$/.test(row.constructDigest), 'Missing construct digest for ' + id);
    result.set(id, row);
  }
  return result;
}

// CI supplies normalized diagnostics from the configured scanner. Only the
// project's ledger can grant an exemption. PR scans never write to it.
export function lintCi(project, input) {
  const { projectId, repository, scan, ruleIds, violations, expectedRevision, headSha } = input;
  requireThat(['pr', 'partial', 'full'].includes(scan), 'Expected pr, partial or full scan');
  requireThat(Array.isArray(ruleIds) && ruleIds.length && ruleIds.every(present) && Array.isArray(violations),
    'Declare the checked ruleIds and violations');
  const head = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: project, encoding: 'utf8' }).trim();
  requireThat(head === headSha, 'Lint diagnostics do not match the checked-out head');
  const current = occurrenceMap(violations, ruleIds);
  let base;
  if (scan !== 'full') {
    requireThat(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(input.baseSha), 'Supply the PR base SHA');
    base = occurrenceMap(input.baseViolations, ruleIds);
  }
  const key = { projectId, repository };
  const ledger = readLedger(project, key);
  requireThat(ledger.revision === expectedRevision, 'Refresh the grooming ledger and repeat the scan');
  const state = foldLedger(ledger);
  const now = new Date().toISOString();
  const grants = new Map();
  for (const x of Object.values(state.exemptions)) {
    if (x.status === 'removed' || !ruleIds.includes(x.ruleId)) continue;
    const id = identity(x);
    requireThat(!grants.has(id), 'Multiple active exemptions for ' + id);
    requireThat(time(x.grantedAt, 'grantedAt') <= Date.parse(now) && time(x.grantedAt, 'grantedAt') < time(x.expiresAt, 'expiresAt'),
      'Invalid exemption dates for ' + id);
    grants.set(id, x);
  }
  const diagnostics = [], writes = [];
  function report(row, violation) {
    const id = identity(row);
    const previous = base?.get(id);
    const exemption = violation && base && !previous ? undefined : grants.get(id);
    const result = classifyLintObservation({
      violation, exemption, scan, now, removedFromSource: !violation,
      touched: previous && previous.constructDigest !== row.constructDigest, renameDisputed: row.renameDisputed,
    });
    const diagnostic = { ruleId: row.ruleId, fingerprint: row.fingerprint, ...result };
    if (exemption) {
      const task = cleanup(exemption);
      const receipt = state.due[receiptKey(task.dueKey)];
      if (receipt) diagnostic.workRef = receipt.ref;
      if (scan === 'full' && ['cleanup-item', 'require-exemption-removal'].includes(result.action)) {
        diagnostic.action = 'cleanup-item';
        diagnostic.dueKey = task.dueKey;
        if (!receipt && !state.due[pendingKey(task.dueKey)]) {
          writes.push(event(pendingKey(task.dueKey), { ...task, dueAt: now, headSha, reason: result.reason }, now));
        }
      }
    }
    diagnostics.push(diagnostic);
  }
  for (const row of current.values()) {
    requireThat(typeof row.renameDisputed === 'boolean', 'Supply renameDisputed for ' + identity(row));
    report(row, true);
  }
  for (const [id, x] of grants) if (!current.has(id)) report(x, false);
  const revision = writes.length ? appendLedger(project, key, writes, ledger.revision).revision : ledger.revision;
  const blocked = diagnostics.some(d => ['block', 'require-exemption-removal'].includes(d.action));
  return { scan, headSha, baseSha: input.baseSha, revision, blocked, diagnostics };
}

export function ledgerView(project, key, now = new Date().toISOString()) {
  const ledger = readLedger(project, key);
  const state = foldLedger(ledger);
  return { revision: ledger.revision, findings: state.findings, observations: state.observations, occurrences: state.occurrences,
    exemptions: state.exemptions, handoffs: state.handoffs, offers: state.offers, prevention: state.prevention,
    settings: state.settings.at(-1)?.to ?? {}, due: pendingGroomingWork(state, now),
    receipts: Object.values(state.due).filter(row => row.requestId) };
}

function pendingGroomingWork(state, now) {
  const work = new Map();
  for (const item of dueWork(state, now)) {
    const x = state.exemptions[item.recordId];
    if (item.kind === 'exemption-notice' && time(x.expiresAt, 'expiresAt') <= Date.parse(now)) continue;
    const task = item.kind === 'exemption-cleanup' ? { ...item, ...cleanup(x) } : item;
    work.set(task.dueKey, task);
  }
  for (const [id, task] of Object.entries(state.due)) {
    if (task.kind !== 'exemption-cleanup' || id !== pendingKey(task.dueKey)) continue;
    const x = state.exemptions[task.recordId];
    if (x && x.status !== 'removed' && cleanup(x).dueKey === task.dueKey) work.set(task.dueKey, task);
  }
  return [...work.values()].filter(task => !state.due[receiptKey(task.dueKey)]);
}

// Scheduler adapters must durably deduplicate by requestId. A crash or a
// concurrent ledger edit between delivery and acknowledgement replays that ID.
export function dispatchGroomingDue(project, key, command) {
  requireThat(isAbsolute(command ?? ''), 'Set POLYFORGE_GROOMING_DISPATCH to a trusted absolute executable path');
  const ledger = readLedger(project, key);
  const work = pendingGroomingWork(foldLedger(ledger), new Date().toISOString());
  const dispatched = [];
  let revision = ledger.revision;
  for (const task of work) {
    if (task.kind === 'architecture-offer') continue; // Only a human may answer.
    const id = receiptKey(task.dueKey);
    const requestId = groomingDigest([key.projectId, key.repository, task.dueKey]);
    const request = { ...key, requestId, task };
    const receipt = JSON.parse(execFileSync(command, [], {
      input: JSON.stringify(request), encoding: 'utf8', timeout: 30000, windowsHide: true,
    }));
    requireThat(receipt?.requestId === requestId && present(receipt.ref), 'Dispatcher must return the matching requestId and durable ref');
    const record = { requestId, ref: receipt.ref, dueKey: task.dueKey };
    revision = appendLedger(project, key, [event(id, record, new Date().toISOString())], revision).revision;
    dispatched.push(record);
  }
  return { revision, dispatched };
}
