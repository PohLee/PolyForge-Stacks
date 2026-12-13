import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { appendEvent, readDocument, readEvents, withLocks, writeDocument } from '../runtime/scheduler-store.mjs';
import { seatAvailability, seatAbsenceElapsed } from '../runtime/seats.mjs';
import { reviewPacket } from '../runtime/review-evidence.mjs';

test('scheduler documents are atomic, checksummed and revision checked', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'scheduling-store-'));
  try {
    const file = path.join(dir, 'state.json');
    withLocks([dir], () => writeDocument(file, { revision: 1, value: 'first' }, 0));
    assert.deepEqual(readDocument(file), { revision: 1, value: 'first' });
    assert.throws(() => withLocks([dir], () => writeDocument(file, { revision: 2 }, 0)), /revision conflict/);
    assert.throws(() => withLocks([dir], () => withLocks([dir], () => {})), /locked/);
    const document = JSON.parse(readFileSync(file));
    document.value = 'changed';
    writeFileSync(file, JSON.stringify(document));
    assert.throws(() => readDocument(file), /checksum mismatch/);
    const events = path.join(dir, 'events.jsonl');
    appendEvent(events, { type: 'first' });
    appendEvent(events, { type: 'second' });
    assert.deepEqual(readEvents(events), [{ type: 'first' }, { type: 'second' }]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('capacity waits preserve reviewer availability and do not consume absence time', () => {
  assert.deepEqual(seatAvailability({ eligible: true, present: false }, {}, ['capacity']),
    { eligible: true, present: false, blockedBy: 'capacity' });
  assert.equal(seatAvailability({ eligible: false, present: false }).blockedBy, 'seat_absent');
  assert.equal(seatAbsenceElapsed(0, 1200000, [{ from: 100000, to: 1100000 }]), 200000);
});

test('internal review packet binds the candidate and excludes other seats and restricted opinions', () => {
  const binding = { kind: 'internal', deliveryKey: 'd', candidateId: 'c', base: 'base', sha: 'head', round: 1, seat: 'a' };
  const findings = { originals: [{ seat: 'a', text: 'mine', authorAssessment: 'secret' },
    { seat: 'b', text: 'other' }], restricted: [{ text: 'restricted' }], votes: [{ seat: 'b' }] };
  const packet = reviewPacket({}, 'review', 1, { binding, findings });
  assert.deepEqual(packet.originals, [{ seat: 'a', text: 'mine' }]);
  assert.equal(packet.restricted, undefined);
  assert.equal(packet.votes, undefined);
  assert.match(packet.bindingDigest, /^sha256:[a-f0-9]{64}$/);
  assert.throws(() => reviewPacket({}, 'review', 1, { binding: { ...binding, kind: 'official-pr' } }), /internal review binding/);
});

test('scheduler preview reads checksummed state without reserving capacity', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdirSync, existsSync } = await import('node:fs');
  const { schedulingRoot } = await import('../runtime/scheduler-store.mjs');
  const { schedulingSnapshot, schedulerStatus, previewSchedule } = await import('../runtime/scheduler-host.mjs');
  const dir = mkdtempSync(path.join(tmpdir(), 'scheduling-host-'));
  try {
    execFileSync('git', ['init', '-q', dir]);
    const root = schedulingRoot(dir);
    const delivery = path.join(root, 'deliveries', 'd');
    mkdirSync(delivery, { recursive: true });
    writeDocument(path.join(root, 'policy', 'head.json'), { revision: 1, policy: {} });
    writeDocument(path.join(delivery, 'state.json'), { revision: 1, writerLease: true, legacyDispatchers: 'drained', verifiedEligibility: { r: { trusted: true, dependenciesSatisfied: true, baselineReport: { status: 'accept' }, seatResolvable: true } }, requests: [
      { requestId: 'r', projectId: 'p', deliveryKey: 'd', ticketId: 't', role: 'development' },
    ] });
    assert.equal(schedulingSnapshot({ project: dir, deliveryKey: 'd' }).requests.length, 1);
    assert.equal(schedulerStatus({ project: dir, deliveryKey: 'd' }).blocks[0].cause, 'eligibility_unverified');
    assert.equal(schedulerStatus({ project: dir, deliveryKey: 'd' }).reservations.length, 0);
    assert.equal(previewSchedule({ project: dir, deliveryKey: 'd' }).decision.dispatched.length, 0);
    assert.equal(existsSync(path.join(root, 'capacity')), false);
    assert.throws(() => schedulingSnapshot({ project: dir, deliveryKey: '../escape' }), /Invalid delivery key/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('scheduler reports only this delivery\'s unsettled executions', async () => {
  const { execFileSync } = await import('node:child_process');
  const { schedulingRoot } = await import('../runtime/scheduler-store.mjs');
  const { schedulerStatus } = await import('../runtime/scheduler-host.mjs');
  const dir = mkdtempSync(path.join(tmpdir(), 'scheduling-unsettled-'));
  try {
    execFileSync('git', ['init', '-q', dir]);
    const entries = path.join(schedulingRoot(dir), 'capacity', 'entries');
    writeDocument(path.join(entries, 'a.json'), { entryId: 'a', deliveryKey: 'd', state: 'running' });
    writeDocument(path.join(entries, 'b.json'), { entryId: 'b', deliveryKey: 'other', state: 'unknown' });
    writeDocument(path.join(entries, 'c.json'), { entryId: 'c', deliveryKey: 'd', state: 'released' });
    writeDocument(path.join(entries, 'd.json'), { entryId: 'd', deliveryKey: 'd', state: 'reserved' });
    writeDocument(path.join(entries, 'e.json'), { entryId: 'e', deliveryKey: 'd', state: 'exited' });
    writeDocument(path.join(entries, 'f.json'), { entryId: 'f', deliveryKey: 'd', state: 'released', commitment: { outstanding: true } });
    writeDocument(path.join(entries, 'g.json'), { entryId: 'g', deliveryKey: 'd', state: 'released', commitment: { outstanding: false } });
    writeDocument(path.join(entries, 'h.json'), { entryId: 'h', deliveryKey: 'd', state: 'released', commitment: { outstanding: false }, costReconciled: true, costSettlement: { kind: 'no-charge' } });
    const result = schedulerStatus({ project: dir, deliveryKey: 'd' });
    assert.deepEqual(result.unsettled.map(entry => entry.entryId), ['a', 'd', 'e', 'f', 'g', 'h']);
    assert.match(result.stateDigest, /^sha256:[a-f0-9]{64}$/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('schedule preview CLI is read-only and rejects unknown options', async () => {
  const { spawnSync, execFileSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const cli = fileURLToPath(new URL('../runtime/cli.mjs', import.meta.url));
  const dir = mkdtempSync(path.join(tmpdir(), 'scheduling-cli-'));
  try {
    execFileSync('git', ['init', '-q', dir]);
    const preview = spawnSync(process.execPath, [cli, 'schedule', 'preview', '--project', dir], { encoding: 'utf8' });
    assert.equal(preview.status, 0, preview.stderr);
    assert.equal(JSON.parse(preview.stdout).decision.schema, 'polyforge.scheduling-decision/1');
    const unknown = spawnSync(process.execPath, [cli, 'schedule', 'preview', '--project', dir, '--other', 'x'], { encoding: 'utf8' });
    assert.notEqual(unknown.status, 0);
    assert.match(unknown.stderr, /accepts/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('requests and checkpoints are locked and resume requires a confirmed exit', async () => {
  const { execFileSync } = await import('node:child_process');
  const { schedulingRoot } = await import('../runtime/scheduler-store.mjs');
  const { sha256 } = await import('../shared/adlc/scheduling/index.mjs');
  const { requestSchedule, checkpointSchedule, resumeSchedule } = await import('../runtime/scheduler-host.mjs');
  const dir = mkdtempSync(path.join(tmpdir(), 'scheduler-mutation-'));
  try {
    execFileSync('git', ['init', '-q', dir]);
    const opts = { project: dir, deliveryKey: 'd' };
    const request = { requestId: 'r', projectId: 'p', deliveryKey: 'd', ticketId: 't', role: 'development' };
    requestSchedule(opts, request);
    assert.throws(() => requestSchedule(opts, request), /Duplicate/);
    writeDocument(path.join(schedulingRoot(dir), 'capacity', 'entries', 'parent.json'),
      { entryId: 'parent', deliveryKey: 'd', state: 'running' });
    checkpointSchedule(opts, { entryId: 'parent', token: 'token', ledgerDigest: sha256({}) });
    const resume = { entryId: 'parent', token: 'token', request: { ...request, requestId: 'resume', role: 'lead-resume' } };
    assert.throws(() => resumeSchedule(opts, resume), /Confirmed parent exit/);
    writeDocument(path.join(schedulingRoot(dir), 'capacity', 'entries', 'parent.json'),
      { entryId: 'parent', deliveryKey: 'd', state: 'released', releaseCause: 'exit_confirmed' });
    assert.equal(resumeSchedule(opts, resume).request.class, 'unlocks-dependencies');
    assert.throws(() => resumeSchedule(opts, resume), /checkpoint_stale/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

