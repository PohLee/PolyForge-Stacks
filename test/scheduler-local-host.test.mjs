import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { status } from '../runtime/engine.mjs';
import { pack } from '../shared/adlc/index.mjs';
import { projectPath } from '../runtime/project-path.mjs';
import { schedulingRoot, writeDocument } from '../runtime/scheduler-store.mjs';
import { openLocalHost } from '../runtime/scheduler-local-host.mjs';
import { fixture } from './helpers/scheduler-fixture.mjs';

test('local host drives enable, admission, start, exit and cost settlement', t => {
  const { project, home, release, models } = fixture(t);
  const host = openLocalHost({ project, home, models, releaseRoot: release });
  assert.equal(host.enable('run', {}).status, 'enabled');
  const planned = host.plan('run', { requestIds: ['r1', 'r2'] });
  assert.equal(planned.decision.reservations.length, 2);
  const worker = { entryId: 'r1', executionId: 'worker-exec', session: 'worker-session' };
  assert.equal(host.start('run', worker).entry.state, 'running');
  assert.equal(host.start('run', worker).duplicate, true, 'retry is idempotent');
  assert.equal(host.exit('run', worker).entry.state, 'released');
  assert.equal(host.reconcile('run', { ...worker, payload: { noCharge: true } }).entry.commitment.outstanding, false);
  assert.throws(() => host.start('run', { entryId: 'missing', executionId: 'x', session: 'y' }), /entry_unavailable/);
});

test('lead cannot also be the worker, and the ledger survives reopening', t => {
  const { project, home, release, models } = fixture(t);
  let host = openLocalHost({ project, home, models, releaseRoot: release });
  host.enable('run', {}); host.plan('run', { requestIds: ['r1'] });
  assert.throws(() => host.start('run', { entryId: 'r1', executionId: 'run-lead', session: 's' }), /independent_execution_required/);
  host = openLocalHost({ project, home, releaseRoot: release });
  assert.equal(host.custody.read().document.entries.length, 1);
  assert.equal(host.start('run', { entryId: 'r1', executionId: 'w', session: 's' }).entry.state, 'running');
});

test('CLI schedule commands run through the local host and the engine gate lifts only after enable', t => {
  const { project, home, release, models } = fixture(t);
  const cli = fileURLToPath(new URL('../runtime/cli.mjs', import.meta.url)), env = { ...process.env, POLYFORGE_HOME: home };
  const data = (name, body) => { const file = path.join(project, name + '.json'); writeFileSync(file, JSON.stringify(body)); return file; };
  const run = (action, body) => spawnSync(process.execPath, [cli, 'schedule', action, '--run', 'run', '--data', data(action, body), '--project', project], { encoding: 'utf8', env });
  const engineOpts = { project, runId: 'run', releaseRoot: release };
  const old = process.env.POLYFORGE_HOME; process.env.POLYFORGE_HOME = home; t.after(() => { if (old === undefined) delete process.env.POLYFORGE_HOME; else process.env.POLYFORGE_HOME = old; });
  assert.throws(() => status(engineOpts), /scheduler_host_unavailable/);
  let r = run('enable', { models }); assert.equal(r.status, 0, r.stderr); assert.equal(JSON.parse(r.stdout).status, 'enabled');
  assert.doesNotThrow(() => status(engineOpts));
  r = run('plan', { requestIds: ['r1', 'r2'] }); assert.equal(r.status, 0, r.stderr);
  r = run('confirm-start', { entryId: 'r1', executionId: 'w1', session: 's1' }); assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).entry.state, 'running');
});
