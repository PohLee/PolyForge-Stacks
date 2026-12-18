import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { groomingProject } from './helpers/grooming-fixture.mjs';
import { groomingDigest } from '../shared/adlc/runtime/grooming.mjs';
import { appendLedger, readLedger } from '../runtime/grooming-host.mjs';
import { dispatchGroomingDue, ledgerView, lintCi } from '../runtime/grooming-automation.mjs';

const key = { projectId: 'shop', repository: 'org/shop' };
const at = '2024-01-01T00:00:00.000Z';

function setup(t) {
  const { project } = groomingProject(t);
  const outbox = realpathSync.native(mkdtempSync(join(tmpdir(), 'pf-outbox-')));
  t.after(() => rmSync(outbox, { recursive: true, force: true }));
  appendLedger(project, key, [
    { eventId: 'watch', type: 'observation', at, symbolId: 'helper', record: { status: 'observing', nextReviewAt: at } },
    { eventId: 'offer', type: 'architecture-offer', at, offer: { offerId: 'ask', status: 'pending', createdAt: at } },
  ], 0);
  const task = ledgerView(project, key).due.find(item => item.kind === 'observation-review');
  const requestId = groomingDigest([key.projectId, key.repository, task.dueKey]);
  const file = join(outbox, requestId.slice(7) + '.json');
  return { project, outbox, file, request: { ...key, requestId, task } };
}

test('scheduled CLI queues one durable scoped review and leaves architecture offers to the operator', t => {
  const { project, outbox, file, request } = setup(t);
  const cli = fileURLToPath(new URL('../runtime/cli.mjs', import.meta.url));
  const run = () => JSON.parse(execFileSync(process.execPath, [cli, 'grooming', 'dispatch-due', '--project', project,
    '--project-id', key.projectId, '--repository', key.repository], {
    env: { ...process.env, POLYFORGE_GROOMING_DISPATCH: '', POLYFORGE_GROOMING_OUTBOX: outbox }, encoding: 'utf8',
  }));
  assert.equal(run().dispatched[0].ref, file);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), request);
  assert.deepEqual(run().dispatched, []);
  assert.equal(readdirSync(outbox).length, 1);
  assert.deepEqual(ledgerView(project, key).due.map(item => item.kind), ['architecture-offer']);
});

test('a retry acknowledges the original file only after verifying its contents', t => {
  const { project, outbox, file, request } = setup(t);
  const run = () => dispatchGroomingDue(project, key, undefined, outbox);
  assert.throws(() => dispatchGroomingDue(project, key, process.execPath, outbox), /exactly one/);
  assert.throws(() => dispatchGroomingDue(project, key, undefined, project), /outside/);
  writeFileSync(file, '{}');
  assert.throws(run, /Conflicting grooming request/);
  assert.equal(readLedger(project, key).revision, 2);
  writeFileSync(file, JSON.stringify(request));
  assert.equal(run().dispatched[0].requestId, request.requestId);
  assert.equal(readFileSync(file, 'utf8'), JSON.stringify(request));
  assert.equal(readdirSync(outbox).length, 1);
});

test('suspending activation keeps pending reviews visible without publishing new work', t => {
  const { project, outbox } = setup(t);
  const prior = process.env.POLYFORGE_GROOMING_ACTIVATION;
  try {
    delete process.env.POLYFORGE_GROOMING_ACTIVATION;
    assert.throws(() => dispatchGroomingDue(project, key, undefined, outbox), /grooming_activation_missing/);
    assert.throws(() => lintCi(project, {}), /grooming_activation_missing/);
    assert.deepEqual(readdirSync(outbox), []);
    assert.equal(ledgerView(project, key).due.length, 2);
  } finally {
    if (prior !== undefined) process.env.POLYFORGE_GROOMING_ACTIVATION = prior;
  }
});
