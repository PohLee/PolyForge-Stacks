import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { hasActiveExemption } from '../install/harness-hook.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = path.join(root, 'bin', 'polyforge.mjs');
const runtimeCli = path.join(root, 'runtime', 'cli.mjs');
const hash = (b) => crypto.createHash('sha256').update(b).digest('hex');
const freshTemp = (prefix) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

function runNode(script, args, { cwd, env, input } = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    env: { ...process.env, ...env },
    input,
    encoding: 'utf8',
  });
}

function makePkgFixture(t) {
  const dir = freshTemp('polyforge-cli-pkg-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const launcher = [
    'bin/polyforge.mjs',
    'install/installer.mjs',
    'install/project-routing.mjs',
    'install/hook-registration.mjs',
    'install/harness-hook.mjs',
    'runtime/risk-brief.mjs',
    'runtime/owner-language.mjs',
    'runtime/run-id.mjs',
    'runtime/harness-context.mjs',
    'runtime/project-path.mjs',
  ];
  for (const f of launcher) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.copyFileSync(path.join(root, f), path.join(dir, f));
  }
  const files = {
    'runtime/cli.mjs': 'console.log(JSON.stringify({ forwarded: process.argv.slice(2) }))\n',
    'runtime/handoff.mjs': 'console.log(JSON.stringify({ handoff: process.argv.slice(2) }))\n',
    'dist/portable/adlc/definition.json': JSON.stringify({ version: 'one' }),
  };
  for (const [f, v] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), v);
  }
  const common = [...launcher, 'runtime/cli.mjs', 'runtime/handoff.mjs'];
  const stacks = {
    adlc: {
      files: Object.fromEntries(
        [...common, 'dist/portable/adlc/definition.json'].map((f) => [
          f,
          hash(fs.readFileSync(path.join(dir, f))),
        ]),
      ),
    },
  };
  fs.writeFileSync(path.join(dir, 'dist/portable/manifest.json'), JSON.stringify({ format: 1, stacks }));
  return dir;
}

test('--help and -h exit 0 with usage for all installer and runtime subcommands', (t) => {
  const project = freshTemp('polyforge-help-');
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  for (const args of [
    ['--help'],
    ['-h'],
    ['storage', '--help'],
    ['storage', '-h'],
    ['confirm', '--help'],
    ['decline', '--help'],
    ['confirmations', '--help'],
    ['init', '--help'],
    ['doctor', '--help'],
    ['start', '--help'],
    ['status', '-h'],
    ['quick-start', '--help'],
    ['exempt', '--help'],
    ['verify-pr', '--help'],
    ['adoption-metric', '--help'],
    ['queue', '--help'],
  ]) {
    const res = runNode(bin, args, { cwd: project });
    assert.equal(res.status, 0, `${args.join(' ')} failed: ${res.stderr}`);
    assert.match(res.stdout, /Usage:/i, `${args.join(' ')} missing usage`);
  }
  for (const args of [
    ['start', '--help'],
    ['status', '-h'],
    ['quick-start', '--help'],
    ['exempt', '--help'],
    ['verify-pr', '--help'],
    ['adoption-metric', '--help'],
    ['queue', '--help'],
    ['schedule', '--help'],
    ['grooming', '--help'],
  ]) {
    const res = runNode(runtimeCli, args, { cwd: project });
    assert.equal(res.status, 0, `cli ${args.join(' ')} failed: ${res.stderr}`);
    assert.match(res.stdout, /Usage:/i, `cli ${args.join(' ')} missing usage`);
  }
});

test('init detects harnesses, adoption doctor verifies all selected harness skills and reports enforcementMode', (t) => {
  const pkg = makePkgFixture(t);
  const pkgBin = path.join(pkg, 'bin', 'polyforge.mjs');
  const project = freshTemp('polyforge-detect-init-');
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  const env = { ...process.env };
  delete env.POLYFORGE_AUTHORITY;
  delete env.POLYFORGE_ENFORCEMENT_MODE;
  fs.mkdirSync(path.join(project, '.claude'));
  fs.mkdirSync(path.join(project, '.opencode'));
  fs.writeFileSync(path.join(project, '.claude', 'settings.json'), '\uFEFF{}');

  const init = runNode(pkgBin, ['init', '--scope', 'project', '--stacks', 'adlc', '--project', project], { cwd: project, env });
  assert.equal(init.status, 0, init.stderr);
  const plan = JSON.parse(init.stdout);
  assert.deepEqual(plan.harnesses, ['claude', 'opencode']);
  assert.deepEqual(plan.nativeHooks, ['claude', 'opencode']);

  // Verify new runtime commands are forwarded by installer dispatcher.
  for (const cmd of ['quick-start', 'exempt', 'verify-pr', 'adoption-metric', 'queue']) {
    const fwd = runNode(pkgBin, [cmd, '--project', project], { cwd: project, env });
    assert.equal(fwd.status, 0, `${cmd} forward failed: ${fwd.stderr}`);
    assert.equal(JSON.parse(fwd.stdout).forwarded[0], cmd);
  }

  const doctorOk = runNode(pkgBin, ['doctor', '--adoption', '--project', project], { cwd: project, env });
  assert.equal(doctorOk.status, 0, doctorOk.stderr);
  const okReport = JSON.parse(doctorOk.stdout).adoption;
  assert.equal(okReport.enforcementMode, 'warn');
  assert.deepEqual(okReport.harnessSkills, { claude: 'verified', opencode: 'verified' });

  // Removing a selected harness skill file marks adoption doctor unhealthy (exit 1).
  fs.unlinkSync(path.join(project, '.claude', 'skills', 'polyforge', 'SKILL.md'));
  const doctorBad = runNode(pkgBin, ['doctor', '--adoption', '--project', project], { cwd: project, env });
  assert.equal(doctorBad.status, 1);
  const badReport = JSON.parse(doctorBad.stdout).adoption;
  assert.equal(badReport.harnessSkills.claude, 'missing');
  assert.equal(badReport.harnessSkills.opencode, 'verified');
});

test('quick-start supports dry-run routing and live start with BOM-prefixed routing.json', (t) => {
  const project = freshTemp('polyforge-quickstart-');
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  const env = { ...process.env };
  delete env.POLYFORGE_AUTHORITY;
  fs.mkdirSync(path.join(project, '.agents', 'polyforge'), { recursive: true });
  fs.writeFileSync(
    path.join(project, '.agents', 'polyforge', 'routing.json'),
    '\uFEFF' + JSON.stringify({ defaultMode: 'assisted', enforcementMode: 'warn' }),
  );

  const dry = runNode(runtimeCli, [
    'quick-start',
    '--request', 'Fix crash on empty input',
    '--dry-run', 'yes',
    '--project', project,
  ], { cwd: project, env });
  assert.equal(dry.status, 0, dry.stderr);
  const dryPlan = JSON.parse(dry.stdout);
  assert.equal(dryPlan.dryRun, true);
  assert.equal(dryPlan.type, 'bug');
  assert.equal(dryPlan.recommendedGraph, 'bug-fast-lane');
  assert.equal(dryPlan.graph, 'request-triage');
  assert.equal(dryPlan.mode, 'assisted');
  assert.ok(dryPlan.inputs.source_request.id);
  assert.equal(fs.existsSync(path.join(project, '.polyforge', 'local', 'runs')), false);

  fs.mkdirSync(path.join(project, 'polyforge-inputs'));
  fs.writeFileSync(path.join(project, 'polyforge-inputs', 'pr.json'), JSON.stringify({ source_request: { id: 'pr', version: '1' } }));
  const withInputs = runNode(runtimeCli, ['quick-start', '--request', 'Verify the PR', '--dry-run', 'yes',
    '--inputs', 'polyforge-inputs/pr.json', '--run', 'qs-pr', '--project', project], { cwd: project, env });
  assert.equal(withInputs.status, 0, withInputs.stderr);
  assert.match(JSON.parse(withInputs.stdout).nextCommand, /--inputs "polyforge-inputs\/pr\.json" --run "qs-pr"$/);

  const live = runNode(runtimeCli, [
    'quick-start',
    '--type', 'requirements',
    '--request', 'Define initial login requirements',
    '--run', 'qs-req-1',
    '--project', project,
  ], { cwd: project, env });
  assert.equal(live.status, 0, live.stderr);
  const started = JSON.parse(live.stdout);
  assert.equal(started.started, true);
  assert.equal(started.graph, 'requirements-baseline');
  assert.equal(started.runId, 'qs-req-1');
  assert.match(started.nextAction, /polyforge next --run qs-req-1/);
});

test('exempt writes a valid exemption receipt recognized by PreToolUse', (t) => {
  const project = freshTemp('polyforge-exempt-');
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  const env = { ...process.env };
  delete env.POLYFORGE_AUTHORITY;

  const res = runNode(runtimeCli, ['exempt', '--reason', 'hotfix comment typo', '--ttl-minutes', '15', '--project', project], { cwd: project, env });
  assert.equal(res.status, 0, res.stderr);
  const created = JSON.parse(res.stdout);
  assert.equal(created.exempted, true);
  assert.equal(created.reason, 'hotfix comment typo');
  assert.ok(fs.existsSync(created.file));

  const active = hasActiveExemption(project);
  assert.ok(active);
  assert.equal(active.reason, 'hotfix comment typo');
});
