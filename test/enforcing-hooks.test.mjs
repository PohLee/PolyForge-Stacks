import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  classifyPreToolUse,
  handlePreToolUse,
  handleStop,
  hasActiveExemption,
  readEnforcementMode,
} from '../install/harness-hook.mjs';
import { hookCommand, hookConfigWrites, inspectHookRegistration } from '../install/hook-registration.mjs';
import { detectHarnesses } from '../install/installer.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hash = (text) => crypto.createHash('sha256').update(text).digest('hex');
const freshTemp = (prefix) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

function setupProject(t, { routing, lock = true } = {}) {
  const project = freshTemp('polyforge-enforce-');
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  const pfDir = path.join(project, '.agents', 'polyforge');
  fs.mkdirSync(pfDir, { recursive: true });
  if (lock) {
    fs.writeFileSync(
      path.join(pfDir, 'stack.lock.json'),
      JSON.stringify({ format: 1, scope: 'project', release: 'a'.repeat(64), nativeHooks: ['claude', 'codex'] }),
    );
  }
  if (routing !== undefined) {
    fs.writeFileSync(path.join(pfDir, 'routing.json'), typeof routing === 'string' ? routing : JSON.stringify(routing));
  }
  return project;
}

function writeRun(project, runId, overrides = {}) {
  const runsDir = path.join(project, '.polyforge', 'local', 'runs');
  fs.mkdirSync(runsDir, { recursive: true });
  const body = {
    schemaVersion: 1,
    runId,
    project,
    graphId: 'request-triage',
    active: ['assess-request'],
    ends: [],
    ...overrides,
  };
  fs.writeFileSync(
    path.join(runsDir, `${runId}.json`),
    JSON.stringify({ ...body, checksum: hash(JSON.stringify(body)) }),
  );
  return body;
}

function writeExemption(project, name, entry) {
  const dir = path.join(project, '.polyforge', 'local', 'exemptions');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), typeof entry === 'string' ? entry : JSON.stringify(entry));
}

function installStandaloneHook(project) {
  const pfDir = path.join(project, '.agents', 'polyforge');
  fs.mkdirSync(pfDir, { recursive: true });
  fs.copyFileSync(path.join(root, 'runtime', 'project-path.mjs'), path.join(pfDir, 'project-path.mjs'));
  const launcher = fs.readFileSync(path.join(root, 'install', 'harness-hook.mjs'), 'utf8')
    .replace('../runtime/project-path.mjs', './project-path.mjs');
  const file = path.join(pfDir, 'harness-hook.mjs');
  fs.writeFileSync(file, launcher);
  return file;
}

test('detectHarnesses detects project markers and honors POLYFORGE_DETECT_HARNESSES override', (t) => {
  const project = freshTemp('polyforge-detect-');
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  const home = path.join(project, 'home');
  const config = { HOME: home };
  assert.deepEqual(detectHarnesses(project, config), []);
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  assert.deepEqual(detectHarnesses(project, config), ['claude']);
  fs.mkdirSync(path.join(project, '.claude'));
  fs.mkdirSync(path.join(project, '.github', 'hooks'), { recursive: true });
  assert.deepEqual(detectHarnesses(project, {}), ['claude', 'copilot']);
  assert.deepEqual(
    detectHarnesses(project, { POLYFORGE_DETECT_HARNESSES: ' gemini, opencode , gemini ' }),
    ['gemini', 'opencode'],
  );
});

test('hook registration includes PreToolUse and Stop for codex and claude while preserving user hooks', (t) => {
  const project = freshTemp('polyforge-reg-');
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  const customPre = { matcher: 'Bash', hooks: [{ type: 'command', command: 'my-pre-check' }] };
  const customStop = { hooks: [{ type: 'command', command: 'my-stop-check' }] };
  const scopedLauncher = { matcher: 'Edit', hooks: [{ type: 'command', command: hookCommand('claude') }] };
  const claudeSettings = path.join(project, '.claude', 'settings.json');
  fs.mkdirSync(path.dirname(claudeSettings), { recursive: true });
  fs.writeFileSync(claudeSettings, '\uFEFF' + JSON.stringify({
    hooks: {
      PreToolUse: [customPre, scopedLauncher],
      Stop: [customStop],
    },
  }));
  const writes = hookConfigWrites(project, [], ['claude', 'codex', 'gemini', 'copilot'], () => {});
  for (const w of writes) {
    fs.mkdirSync(path.dirname(w.p), { recursive: true });
    fs.writeFileSync(w.p, w.data);
  }
  const claude = JSON.parse(fs.readFileSync(claudeSettings, 'utf8'));
  assert.equal(claude.hooks.PreToolUse.length, 3);
  assert.deepEqual(claude.hooks.PreToolUse[0], customPre);
  assert.deepEqual(claude.hooks.PreToolUse[1], scopedLauncher);
  assert.equal(claude.hooks.Stop.length, 2);
  assert.deepEqual(claude.hooks.Stop[0], customStop);
  const inspected = inspectHookRegistration(project, 'claude', () => {});
  assert.deepEqual(inspected.managed.map(u => u.event), ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'Stop']);
  assert.equal(inspected.scoped.length, 1);

  const codex = JSON.parse(fs.readFileSync(path.join(project, '.codex', 'hooks.json'), 'utf8'));
  assert.equal(codex.hooks.PreToolUse.length, 1);
  assert.equal(codex.hooks.Stop.length, 1);
  const gemini = JSON.parse(fs.readFileSync(path.join(project, '.gemini', 'settings.json'), 'utf8'));
  assert.equal(gemini.hooks.PreToolUse, undefined);
  assert.equal(gemini.hooks.Stop, undefined);
  const copilot = JSON.parse(fs.readFileSync(path.join(project, '.github', 'hooks', 'polyforge.json'), 'utf8'));
  assert.equal(copilot.hooks.PreToolUse, undefined);
  assert.equal(copilot.hooks.Stop, undefined);
});

test('readEnforcementMode reads routing.json (with BOM) and env override', (t) => {
  const project = setupProject(t, { routing: '\uFEFF{"defaultMode":"manual","enforcementMode":"block"}' });
  assert.equal(readEnforcementMode(project, {}), 'block');
  assert.equal(readEnforcementMode(project, { POLYFORGE_ENFORCEMENT_MODE: 'off' }), 'off');
  assert.equal(readEnforcementMode(project, { POLYFORGE_ENFORCEMENT_MODE: 'warn' }), 'warn');
  assert.equal(readEnforcementMode(project, { POLYFORGE_ENFORCEMENT_MODE: 'invalid' }), 'block');
  const defaultProject = setupProject(t);
  assert.equal(readEnforcementMode(defaultProject, {}), 'warn');
});

test('classifyPreToolUse allows read-only and documentation operations and gates control files and shell commands', (t) => {
  const project = setupProject(t);
  assert.equal(classifyPreToolUse({ tool_name: 'Read', tool_input: { file_path: 'src/app.js' } }, project), null);
  assert.equal(classifyPreToolUse({ tool_name: 'Grep', tool_input: { pattern: 'foo' } }, project), null);
  assert.equal(classifyPreToolUse({ tool_name: 'Edit', tool_input: { file_path: path.join(project, 'docs/notes.md') } }, project), null);
  assert.equal(classifyPreToolUse({ tool_name: 'Write', tool_input: { file_path: path.join(project, 'README.md') } }, project), null);
  assert.equal(classifyPreToolUse({ tool_name: 'Edit', tool_input: { file_path: '.agents/polyforge/routing.json' } }, project)?.kind, 'source-edit');
  assert.equal(classifyPreToolUse({ tool_name: 'Edit', tool_input: { file_path: '.polyforge/local/tmp.json' } }, project)?.kind, 'source-edit');
  assert.equal(classifyPreToolUse({ tool_name: 'Edit', tool_input: { file_path: '.claude/settings.json' } }, project)?.kind, 'source-edit');
  assert.equal(classifyPreToolUse({ tool_name: 'Edit', tool_input: { file_path: '.codex/hooks.json' } }, project)?.kind, 'source-edit');
  assert.equal(classifyPreToolUse({ tool_name: 'Edit', tool_input: { file_path: '.gemini/settings.json' } }, project)?.kind, 'source-edit');
  assert.equal(classifyPreToolUse({ tool_name: 'Edit', tool_input: { file_path: '.opencode/plugins/polyforge.js' } }, project)?.kind, 'source-edit');
  assert.equal(classifyPreToolUse({ tool_name: 'Write', tool_input: { file_path: 'polyforge-inputs/request.json' } }, project), null);
  assert.equal(classifyPreToolUse({ tool_name: 'Write', tool_input: { file_path: 'polyforge-inputs/run.mjs' } }, project)?.kind, 'source-edit');
  assert.equal(classifyPreToolUse({ tool_name: 'Write', tool_input: { file_path: 'polyforge-inputs/nested/request.json' } }, project)?.kind, 'source-edit');
  for (const command of ['polyforge confirm ABC123 --project .', 'polyforge confirm-apply --run r1 --code ABC123', 'polyforge decline ABC123 --project .', 'polyforge import-baseline --commit abc123'])
    assert.equal(classifyPreToolUse({ tool_name: 'Bash', tool_input: { command } }, project), null, command);
  assert.equal(classifyPreToolUse({ tool_name: 'PowerShell', tool_input: { command: 'git commit -m x' } }, project)?.kind, 'git-commit');
  assert.equal(classifyPreToolUse({ tool_name: 'PowerShell', tool_input: { command: 'Set-Content a.js 1' } }, project)?.kind, 'shell-command');
  assert.equal(classifyPreToolUse({ tool_name: 'PowerShell', tool_input: { command: 'polyforge start --request "a\u201d; Remove-Item x; \u201cb"' } }, project)?.kind, 'shell-command');
  const release = path.join(project, '.agents', 'polyforge', 'releases', 'a'.repeat(64), 'bin');
  fs.mkdirSync(release, { recursive: true });
  fs.writeFileSync(path.join(release, 'polyforge.mjs'), '');
  const confirm = `"${process.execPath}" "${path.join(release, 'polyforge.mjs')}" confirm ABC123 --project .`;
  assert.equal(classifyPreToolUse({ tool_name: 'Bash', tool_input: { command: confirm } }, project), null);
  assert.equal(classifyPreToolUse({ tool_name: 'PowerShell', tool_input: { command: '& ' + confirm } }, project), null);
  assert.equal(classifyPreToolUse({ tool_name: 'Bash', tool_input: { command: confirm.replace(process.execPath, path.join(release, 'polyforge.mjs')) } }, project)?.kind, 'shell-command');
  const dispatcher = path.join(release, 'polyforge.mjs');
  for (const [exe, script] of [['node', `"${dispatcher}\\"`], [`"${process.execPath}"`, `"${dispatcher}\\"`], [`"${process.execPath}\\"`, `"${dispatcher}"`]]) {
    const command = `${exe} ${script} confirm "; touch pwned #"`;
    assert.equal(classifyPreToolUse({ tool_name: 'Bash', tool_input: { command } }, project)?.kind, 'shell-command', command);
  }
  assert.equal(classifyPreToolUse({ tool_name: 'Bash', tool_input: { command: 'git status' } }, project), null);
  assert.equal(classifyPreToolUse({ tool_name: 'Bash', tool_input: { command: 'git diff HEAD' } }, project), null);
  assert.equal(classifyPreToolUse({ tool_name: 'Bash', tool_input: { command: 'node --test test/install.test.mjs' } }, project)?.kind, 'shell-command');
  assert.equal(classifyPreToolUse({ tool_name: 'Bash', tool_input: { command: 'echo "do not git commit yet"' } }, project)?.kind, 'shell-command');

  assert.deepEqual(
    classifyPreToolUse({ tool_name: 'Edit', tool_input: { file_path: 'src/index.js' } }, project),
    { kind: 'source-edit', target: 'src/index.js' },
  );
  assert.deepEqual(
    classifyPreToolUse({ tool_name: 'apply_patch', tool_input: '*** Update File: src/app.mjs\n@@\n' }, project),
    { kind: 'source-edit', target: 'src/app.mjs' },
  );
  assert.equal(
    classifyPreToolUse({ tool_name: 'apply_patch', tool_input: '*** Update File: docs/guide.md\n@@\n' }, project),
    null,
  );
  assert.deepEqual(
    classifyPreToolUse({ tool_name: 'Bash', tool_input: { command: 'git commit -m "wip"' } }, project),
    { kind: 'git-commit', target: 'git commit' },
  );
  assert.deepEqual(
    classifyPreToolUse({ tool_name: 'Bash', tool_input: { command: 'gh pr create --fill' } }, project),
    { kind: 'pr-create', target: 'gh pr create' },
  );
});

test('PreToolUse enforces warn, block, off, Paperclip, subagents, active runs, and exemptions', (t) => {
  const project = setupProject(t, { routing: { defaultMode: 'manual', enforcementMode: 'warn' } });
  const edit = { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: 'src/app.mjs' } };

  // Paperclip and subagents are ignored.
  assert.equal(handlePreToolUse(edit, project, { env: { PAPERCLIP_RUN_ID: 'pc-1' } }), null);
  assert.equal(handlePreToolUse(edit, project, { env: { PAPERCLIP_TASK_ID: 'task-1' } }), null);
  assert.equal(handlePreToolUse({ ...edit, agent_id: 'sub-1' }, project, { env: {} }), null);
  assert.equal(handlePreToolUse({ ...edit, agentId: 'sub-2' }, project, { env: {} }), null);

  // Warn mode emits additionalContext and logs audit event.
  const warnRes = handlePreToolUse(edit, project, { env: {}, harness: 'claude' });
  assert.equal(warnRes.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.match(warnRes.hookSpecificOutput.additionalContext, /polyforge quick-start/);
  assert.equal(warnRes.hookSpecificOutput.permissionDecision, undefined);

  // Block mode denies tool execution.
  const blockRes = handlePreToolUse(edit, project, { env: { POLYFORGE_ENFORCEMENT_MODE: 'block' }, harness: 'claude' });
  assert.equal(blockRes.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(blockRes.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(blockRes.hookSpecificOutput.permissionDecisionReason, /polyforge quick-start/);

  // Off mode allows silently.
  assert.equal(handlePreToolUse(edit, project, { env: { POLYFORGE_ENFORCEMENT_MODE: 'off' } }), null);

  // Expired exemption does not allow.
  writeExemption(project, 'expired.json', {
    project,
    reason: 'old small tweak',
    expiresAt: new Date(Date.now() - 60_000).toISOString(),
  });
  assert.equal(hasActiveExemption(project), null);
  assert.equal(
    handlePreToolUse(edit, project, { env: { POLYFORGE_ENFORCEMENT_MODE: 'block' } }).hookSpecificOutput.permissionDecision,
    'deny',
  );

  // Valid exemption allows and logs exempt event.
  writeExemption(project, 'valid.json', {
    project,
    reason: 'minor comment fix',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  assert.equal(handlePreToolUse(edit, project, { env: { POLYFORGE_ENFORCEMENT_MODE: 'block' } }), null);

  // Active run allows even without exemption.
  fs.rmSync(path.join(project, '.polyforge', 'local', 'exemptions'), { recursive: true, force: true });
  writeRun(project, 'run-1');
  assert.equal(handlePreToolUse(edit, project, { env: { POLYFORGE_ENFORCEMENT_MODE: 'block' } }), null);

  const logLines = fs.readFileSync(path.join(project, '.polyforge', 'local', 'hook-events.jsonl'), 'utf8')
    .trim().split('\n').map(JSON.parse);
  assert.deepEqual(logLines.map(e => e.action), ['warn', 'deny', 'deny', 'exempt']);
});

test('Stop warns/blocks on active steps, avoids infinite loops, and skips pending human gates', (t) => {
  const project = setupProject(t, { routing: { defaultMode: 'manual', enforcementMode: 'warn' } });
  const stopInput = { hook_event_name: 'Stop' };

  // No active run -> allowed.
  assert.equal(handleStop(stopInput, project, { env: {} }), null);

  writeRun(project, 'active-run', { active: ['assess-request'] });

  // Loops, Paperclip, and subagents are skipped.
  assert.equal(handleStop({ ...stopInput, stop_hook_active: true }, project, { env: {} }), null);
  assert.equal(handleStop(stopInput, project, { env: { PAPERCLIP_RUN_ID: 'pc-1' } }), null);
  assert.equal(handleStop({ ...stopInput, agent_id: 'child' }, project, { env: {} }), null);
  assert.equal(handleStop(stopInput, project, { env: { POLYFORGE_ENFORCEMENT_MODE: 'off' } }), null);

  // Warn mode displays a system message without blocking.
  const warn = handleStop(stopInput, project, { env: {}, harness: 'codex' });
  assert.match(warn.systemMessage, /active-run/);
  assert.match(warn.systemMessage, /polyforge next --run active-run/);

  // Block mode returns decision: 'block'.
  const block = handleStop(stopInput, project, { env: { POLYFORGE_ENFORCEMENT_MODE: 'block' }, harness: 'codex' });
  assert.deepEqual(block.decision, 'block');
  assert.match(block.reason, /active-run/);

  // Pending human confirmation pauses Stop enforcement.
  const confDir = path.join(project, '.polyforge', 'local', 'confirmations');
  fs.mkdirSync(confDir, { recursive: true });
  const runRaw = fs.readFileSync(path.join(project, '.polyforge', 'local', 'runs', 'active-run.json'), 'utf8');
  const runObj = JSON.parse(runRaw);
  const runWithHarness = { ...runObj, approvalMode: 'harness' };
  const { checksum: _old, ...body } = runWithHarness;
  const fixedState = { ...body, checksum: hash(JSON.stringify(body)) };
  fs.writeFileSync(path.join(project, '.polyforge', 'local', 'runs', 'active-run.json'), JSON.stringify(fixedState));
  const msg = JSON.stringify({
    purpose: 'polyforge-decision-v1',
    nodeId: 'assess-request',
    outcome: 'ready',
    checkpoint: hash(JSON.stringify(fixedState)),
  });
  const pending = JSON.stringify({ project, runId: 'active-run', message: msg });
  const code = hash(pending).slice(0, 20);
  fs.writeFileSync(path.join(confDir, `${code}.pending`), pending);
  assert.equal(handleStop(stopInput, project, { env: { POLYFORGE_ENFORCEMENT_MODE: 'block' } }), null);
});

test('standalone harness hook process handles PreToolUse with BOM stdin and stays read-only on idle probe', (t) => {
  const project = setupProject(t, { routing: { defaultMode: 'manual', enforcementMode: 'block' } });
  const hookFile = installStandaloneHook(project);

  // Idle probe under --permission --allow-fs-read=* must succeed without creating hook-events.jsonl.
  const probe = spawnSync(process.execPath, ['--permission', '--allow-fs-read=*', hookFile, 'codex', '--probe-idle'], {
    cwd: project,
    input: '\uFEFF' + JSON.stringify({ hook_event_name: 'SessionStart' }),
    encoding: 'utf8',
  });
  assert.equal(probe.status, 0, probe.stderr);
  assert.ok(JSON.parse(probe.stdout).hookSpecificOutput.additionalContext.includes('a'.repeat(12)));
  assert.equal(fs.existsSync(path.join(project, '.polyforge', 'local', 'hook-events.jsonl')), false);

  // PreToolUse with BOM stdin in block mode returns deny decision.
  const pre = spawnSync(process.execPath, [hookFile, 'claude'], {
    cwd: project,
    input: '\uFEFF' + JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git commit -m test' } }),
    encoding: 'utf8',
  });
  assert.equal(pre.status, 0, pre.stderr);
  const parsed = JSON.parse(pre.stdout);
  assert.equal(parsed.hookSpecificOutput.permissionDecision, 'deny');
  assert.ok(fs.existsSync(path.join(project, '.polyforge', 'local', 'hook-events.jsonl')));
});
