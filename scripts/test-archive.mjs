// Exercise exactly what a user receives, outside both source checkouts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const tmp = realpathSync.native(mkdtempSync(join(tmpdir(), 'polyforge-archive-')));
const npm = process.env.npm_execpath;
let activation = '';
assert(npm, 'Use npm run test:archive');
const run = (args, cwd) =>
  execFileSync(process.execPath, [npm, ...args], {
    cwd,
    windowsHide: true,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    env: {
      ...process.env,
      npm_config_cache: join(tmp, 'cache'),
      npm_config_offline: 'true',
      npm_config_audit: 'false',
      npm_config_fund: 'false',
      POLYFORGE_AUTHORITY: join(tmp, 'trust.json'),
      POLYFORGE_GROOMING_ACTIVATION: activation,
    },
  });
try {
  const output = run(['pack', '--ignore-scripts', '--json', '--pack-destination', tmp], process.cwd());
  const [pack] = JSON.parse(output);
  const files = new Set(pack.files.map((f) => f.path));
  assert(![...files].some((f) => f.startsWith('shared/adlc/docs/')));
  const manifest = JSON.parse(readFileSync('dist/portable/manifest.json'));
  for (const stack of Object.values(manifest.stacks))
    for (const file of Object.keys(stack.files)) assert(files.has(file), 'Missing ' + file);
  for (const stacks of ['adlc', 'adlc-creative', 'adlc,adlc-creative']) {
    const project = join(tmp, stacks);
    mkdirSync(project);
    const cli = (...args) =>
      run(
        [
          'exec',
          '--yes',
          '--offline',
          '--package=' + join(tmp, pack.filename),
          '--',
          'polyforge',
          ...args,
          '--project',
          project,
        ],
        project,
      );
    cli('init', '--scope', 'project', '--stacks', stacks, '--harnesses', 'codex', '--hooks');
    cli('doctor', '--scope', 'project');
    cli('update', '--scope', 'project', '--check');
    const config = JSON.parse(readFileSync(join(project, '.codex', 'hooks.json')));
    assert.equal(config.hooks.SessionStart[0].hooks[0].type, 'command');
    writeFileSync(
      join(tmp, 'trust.json'),
      JSON.stringify({
        project,
        starter: { id: 'fixture', roles: ['human-owner'], modes: ['manual'] },
        keys: [],
      }),
    );
    writeFileSync(
      join(project, 'inputs.json'),
      JSON.stringify({ source_request: { id: 'request', version: '1' } }),
    );
    writeFileSync(join(project, 'knowledge', 'intents', 'overview.md'), 'Project context for the smoke run');
    const creative = stacks === 'adlc-creative';
    if (!creative) {
      const caps = JSON.parse(cli('grooming', 'capabilities'));
      assert.ok(caps.matrix['grooming-audit']);
      assert.ok(caps.matrix['standalone-maintenance-admission']);
      assert.equal(caps.portable['grooming-audit'].enabled, false,
        'An unconfigured project must not inherit grooming activation from the build host');
      assert.equal(caps.portable['grooming-merge-delegation'].enabled, false);
      const doc = JSON.parse(cli('grooming', 'activation-template', '--by', 'archive-fixture'));
      assert.deepEqual(Object.keys(doc.capabilities), ['grooming-audit']);
      activation = join(tmp, 'archive-activation.json');
      writeFileSync(activation, JSON.stringify(doc));
      const experimental = JSON.parse(cli('grooming', 'capabilities'));
      assert.equal(experimental.portable['grooming-audit'].level, 'experimental');
      assert.equal(experimental.portable['grooming-remediation'].enabled, false);
      activation = '';
    }
    cli(
      'start',
      '--run',
      'smoke.1',
      '--stack',
      creative ? stacks : 'adlc',
      '--graph',
      creative ? 'creative-intake' : 'request-triage',
      '--mode',
      'manual',
      '--inputs',
      'inputs.json',
    );
    const { projectMemory } = JSON.parse(cli('next', '--run', 'smoke.1'));
    assert.equal(projectMemory.sources[0].path, 'knowledge/intents/overview.md');
    assert.equal(projectMemory.sources[0].content, 'Project context for the smoke run');
    assert.equal(JSON.parse(cli('hook', '--run', 'smoke.1')).action, 'inspect');
    console.log('Offline npm exec passed for ' + stacks);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
