import { worktree } from './helpers/worktree.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { hookCommand, hookConfigWrites, inspectHookRegistration, sessionRegistration } from '../install/hook-registration.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hash = (b) => crypto.createHash('sha256').update(b).digest('hex');
const freshTemp = (prefix) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
function personalDecision(t, previousPackage, extraInputs = {}, project = freshTemp('polyforge-personal-')) {
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  const env = { ...process.env };
  for (const key of ['POLYFORGE_AUTHORITY', 'POLYFORGE_RUN_ID', 'PAPERCLIP_RUN_ID', 'PAPERCLIP_TASK_ID']) delete env[key];
  const invoke = (args, extra) => spawnSync(process.execPath, args, { cwd: project, encoding: 'utf8', env, ...extra });
  const cli = (...args) => {
    const result = invoke([path.join(root, 'bin/polyforge.mjs'), ...args, '--project', project]);
    if (result.status !== 0) throw Error(result.stderr);
    return JSON.parse(result.stdout);
  };
  const write = (name, value) => fs.writeFileSync(path.join(project, name), JSON.stringify(value));
  if (previousPackage) {
    const previous = invoke([path.join(previousPackage, 'bin/polyforge.mjs'), 'init', '--scope', 'project',
      '--stacks', 'adlc-creative', '--harnesses', 'codex', '--project', project]);
    assert.equal(previous.status, 0, previous.stderr);
  }
  const installed = previousPackage ? cli('update', '--scope', 'project') :
    cli('init', '--scope', 'project', '--stacks', 'adlc-creative', '--harnesses', 'codex');
  write('inputs.json', { scope: 'none', surfaceMode: 'none', explorationMode: 'none', ...extraInputs });
  const run = ['--run', 'personal'];
  const started = cli('start', ...run, '--stack', 'adlc-creative', '--graph', 'creative-intake',
    '--mode', 'manual', '--inputs', 'inputs.json');
  assert.deepEqual(started.startedBy, { id: 'local-owner', roles: ['human-owner'] });
  for (const [nodeId, kind, value] of [
    ['read-context', 'context_inventory', { summary: 'No surface change', sources: ['brief'] }],
    ['clarify-brief', 'clarification_record', { questions: ['Design needed?'], knownAnswers: ['No'] }],
    ['synthesize-brief', 'creative_brief', { objective: 'No visual changes', audience: 'maintainers' }],
  ]) {
    write('task.json', { nodeId, actor: 'worker', session: nodeId, artifacts: { [kind]: { version: '1', value } } });
    cli('submit', ...run, '--data', 'task.json');
  }
  const proposal = { nodeId: 'route-work', outcome: 'no-design-work', rationale: 'No design requested',
    evidence: ['creative_brief', 'scope', 'surfaceMode', 'explorationMode'] };
  write('decision.json', proposal);
  const receiptPath = (request) => {
    const code = request.confirm.split(' ').at(-1);
    const bytes = fs.readFileSync(path.join(project, '.polyforge/local/confirmations', code + '.pending'));
    return path.join(project, '.polyforge/local/confirmations/receipts', hash(bytes));
  };
  return { project, cli, env, invoke, installed, write, proposal, run, receiptPath };
}

test('init recommends a project-bound assisted grant and saves one editable choice for new runs', t => {
  const project = freshTemp('polyforge-routing-');
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  const env = { ...process.env };
  delete env.POLYFORGE_AUTHORITY;
  for (const key of ['POLYFORGE_RUN_ID', 'PAPERCLIP_RUN_ID', 'PAPERCLIP_TASK_ID']) delete env[key];
  const invoke = (...args) => spawnSync(process.execPath, [path.join(root, 'bin/polyforge.mjs'), ...args, '--project', project],
    { cwd: project, encoding: 'utf8', env });
  const ok = (...args) => {
    const r = invoke(...args);
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const init = ['init', '--scope', 'project', '--stacks', 'adlc'];
  const file = path.join(project, '.agents/polyforge/routing.json');
  const personal = ok(...init, '--dry-run').routing;
  assert.equal(personal.recommendedMode, 'manual');
  assert.match(personal.guidance, /manual, assisted and autonomous modes without an operator trust file/);
  env.POLYFORGE_AUTHORITY = path.join(project, 'fixture-authority.json');
  const key = crypto.generateKeyPairSync('ed25519').publicKey.export({type: 'spki', format: 'pem'});
  const config = { project, starter: { id: 'owner', roles: ['human-owner'], modes: ['assisted'] },
    keys: [{ id: 'reviewer', kind: 'agent', roles: ['cto-caio', 'principal-engineer'], publicKey: key },
      { id: 'observer', kind: 'attestor', roles: ['evidence-attestor'], publicKey: key }] };
  const configure = c => fs.writeFileSync(env.POLYFORGE_AUTHORITY, JSON.stringify(c));
  configure({ ...config, project: path.dirname(project) });
  assert.equal(ok(...init, '--dry-run').routing.recommendedMode, 'manual');
  configure({ ...config, keys: [] });
  assert.equal(ok(...init, '--dry-run').routing.recommendedMode, 'manual');
  configure(config);
  const recommended = ok(...init, '--dry-run').routing;
  assert.equal(recommended.recommendedMode, 'assisted');
  assert.match(recommended.guidance, /CPO agent signer/);
  assert.match(invoke(...init).stderr, /Select once/);
  assert.equal(fs.existsSync(file), false);
  ok(...init, '--default-mode', 'assisted');
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { defaultMode: 'assisted' });
  fs.writeFileSync(path.join(project, 'request.json'), JSON.stringify({ source_request: { id: 'fixture', version: '1' } }));
  const start = ['start', '--graph', 'request-triage', '--stack', 'adlc', '--inputs', 'request.json'];
  assert.equal(ok(...start, '--run', 'first').mode, 'assisted');
  const checkpoint = path.join(project, '.polyforge/local/runs/first.json');
  const before = fs.readFileSync(checkpoint);
  const custom = '{"defaultMode":"manual","projectNote":"keep formatting"}\n';
  fs.writeFileSync(file, custom);
  ok(...init);
  ok('update', '--scope', 'project');
  assert.equal(fs.readFileSync(file, 'utf8'), custom);
  assert.equal(ok(...start, '--mode', 'assisted', '--run', 'explicit').mode, 'assisted');
  delete env.POLYFORGE_AUTHORITY;
  assert.equal(ok(...start, '--run', 'second').mode, 'manual');
  assert.equal(ok('next', '--run', 'first').mode, 'assisted');
  assert.deepEqual(fs.readFileSync(checkpoint), before);
  for (const mode of ['manual', 'assisted', 'autonomous']) {
    fs.writeFileSync(file, JSON.stringify({ defaultMode: mode }));
    const runId = 'harness-' + mode;
    const started = ok(...start, '--run', runId);
    assert.equal(started.mode, mode);
    assert.equal(started.approvalMode, 'harness');
    assert.deepEqual(started.startedBy, { id: 'local-owner', roles: ['human-owner'] });
    assert.equal(ok('next', '--run', runId).mode, mode);
  }
  fs.unlinkSync(file);
  ok(...init);
  ok('update', '--scope', 'project');
  assert.equal(fs.existsSync(file), false);
});

test('explicit replay applies the exact owner proposal once through the pinned dispatcher', t => {
  const { cli, run, write, project, proposal, invoke } = personalDecision(t, undefined, { confirmationReplay: true });
  const request = () => cli('decide', ...run, '--data', 'decision.json');
  const first = request().confirm.split(' ').at(-1);
  write('decision.json', { ...proposal, rationale: 'Alternate disposition' });
  const rejected = request().confirm.split(' ').at(-1);
  const decline = invoke([path.join(root, 'bin/polyforge.mjs'), 'decline', rejected, '--project', project]);
  assert.equal(decline.status, 0, decline.stderr);
  assert.throws(() => cli('confirm-apply', ...run, '--code', rejected), /different verdict|declined/);
  fs.unlinkSync(path.join(project, 'decision.json'));
  const apply = () => cli('confirm-apply', ...run, '--code', first);
  const brief = cli('status-brief', ...run);
  assert.equal(brief.routes[0].owner, 'human-owner');
  assert.equal(brief.inputs, undefined);
  assert.match(brief.ownerLanguage, /language of the owner's latest message/);
  const accepted = apply();
  assert.equal(accepted.applied, true);
  assert.deepEqual(apply(), accepted);
  const state = cli('recover', ...run);
  assert.equal(state.decisions.length, 1);
  assert.equal(state.decisions[0].rationale, proposal.rationale);
  assert.throws(() => cli('confirm-apply', ...run, '--code', rejected), /stale/);
});

test('a personal manual decision advances only after a matching harness reply', (t) => {
  const { project, cli, env, invoke, installed, write, proposal, run, receiptPath } = personalDecision(t);
  assert.deepEqual(installed.nativeHooks, ['codex']);
  const hook = JSON.parse(fs.readFileSync(path.join(project, '.codex/hooks.json'))).hooks.UserPromptSubmit;
  assert.match(hook[0].hooks[0].command, /harness-hook/);
  const session = 'personal-chat';
  const hookFile = path.join(project, '.agents/polyforge/harness-hook.mjs');
  const decide = () => cli('decide', ...run, '--data', 'decision.json');
  const pending = decide();
  assert.equal(pending.status, 'awaiting-confirmation');
  assert.equal(pending.proposal.subjects.creative_brief.version, '1');
  const code = pending.confirm.split(' ').at(-1);
  const folder = path.join(project, '.polyforge/local/confirmations');
  const foreign = JSON.stringify({ project: path.join(project, 'other'), runId: 'another-run' });
  const foreignCode = hash(foreign).slice(0, 20);
  fs.writeFileSync(path.join(folder, foreignCode + '.pending'), foreign);
  fs.writeFileSync(path.join(folder, '00000000000000000000.pending'), '{');
  assert.throws(() => cli('confirm', foreignCode), /does not match this project/);
  const current = () => cli('confirmations');
  const { title, summary, details } = pending.explanation;
  assert.deepEqual(current(), [{ runId: 'personal', revision: pending.revision, code,
    status: 'awaiting-confirmation', proposal: pending.proposal, explanation: { title, summary, details } }]);
  const route = () => cli('hook', ...run).routes[0];
  assert.deepEqual(route().confirmations, [{ code, outcome: proposal.outcome, status: 'awaiting-confirmation',
    explanation: { title, summary, details } }]);
  const reply = (prompt, fields = {}, environment = env) => {
    const result = invoke([hookFile, 'codex'], {
      input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: session, prompt, ...fields }), env: environment,
    });
    return result;
  };
  const initialReceipt = receiptPath(pending);
  const { confirm, decline } = pending.shortReplies;
  assert.equal(confirm, '\u786e\u8ba4');
  assert.equal(decline, '\u62d2\u7edd');
  const chat = hash('codex:' + session);
  const legacyOffers = path.join(project, '.polyforge/local/confirmations/chats');
  fs.mkdirSync(legacyOffers, { recursive: true });
  fs.writeFileSync(path.join(legacyOffers, chat), pending.confirm.split(' ').at(-1) + '\n');
  const readonly = invoke(['--permission', '--allow-fs-read=*', hookFile, 'codex'], {
    input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: session, prompt: 'What evidence was used?' }),
  });
  assert.equal(readonly.status, 0, readonly.stderr);
  assert.equal(reply(confirm).status, 0);
  assert.equal(fs.existsSync(initialReceipt), false);
  assert.equal(reply(pending.confirm, { agent_id: 'child' }).status, 0);
  assert.equal(reply(pending.confirm, {}, { ...env, PAPERCLIP_RUN_ID: 'host' }).status, 0);
  assert.deepEqual(decide(), pending);
  assert.equal(cli('status', ...run).revision, pending.revision);
  cli('recover', ...run);
  assert.deepEqual(current(), []);
  assert.match(reply(pending.confirm).stderr, /stale/);
  const updated = decide();
  assert.notEqual(updated.confirm, pending.confirm);
  assert.equal(reply(updated.decline).status, 0);
  assert.deepEqual(current(), []);
  assert.throws(decide, /declined/);
  write('decision.json', { ...proposal, rationale: 'Owner checked the revised brief' });
  const final = decide();
  const receipt = receiptPath(final);
  assert.notEqual(final.confirm, updated.confirm);
  write('decision.json', { ...proposal, rationale: 'Alternative proposal' });
  const alternative = receiptPath(decide());
  assert.equal(reply(confirm).status, 0);
  assert.equal(fs.existsSync(receipt), false);
  assert.equal(fs.existsSync(alternative), false);
  write('decision.json', { ...proposal, rationale: 'Owner checked the revised brief' });
  assert.deepEqual(decide(), final);
  assert.equal(reply(final.confirm).status, 0);
  assert.equal(route().action, 'retry-submission');
  assert.equal(current().find(item => item.code === final.confirm.split(' ').at(-1)).status, 'confirmed');
  write('decision.json', { ...proposal, rationale: 'Different rationale' });
  assert.equal(decide().status, 'awaiting-confirmation');
  write('decision.json', { ...proposal, rationale: 'Owner checked the revised brief' });
  const completed = decide();
  assert.deepEqual(current(), []);
  assert.equal(completed.ends[0].nodeId, 'no-design-work');
  assert.equal(completed.decisions[0].authority.method, 'harness');
  assert.equal(completed.decisions[0].subjectsSigned, false);
  cli('recover', ...run);
  fs.unlinkSync(receipt);
  assert.throws(() => cli('recover', ...run), /no longer verifies/);
});

test('a hookless personal chat can record one choice and resume without a terminal', (t) => {
  const { project, cli, env, invoke, write, proposal, run, receiptPath } = personalDecision(t);
  env.T3CODE_THREAD_ID = 'embedded';
  env.CODEX_THREAD_ID = 'provider';
  const readonlyPrompt = invoke(['--permission', '--allow-fs-read=*',
    path.join(project, '.agents/polyforge/harness-hook.mjs'), 'codex'], {
    input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'readonly', prompt: 'What is this project?' }),
  });
  assert.equal(readonlyPrompt.status, 0, readonlyPrompt.stderr);
  const decide = () => cli('decide', ...run, '--data', 'decision.json');
  const pending = decide();
  assert.equal(pending.status, 'awaiting-confirmation');
  assert.deepEqual(pending.shortReplies, { confirm: '\u786e\u8ba4', decline: '\u62d2\u7edd' });
  assert.match(pending.instruction, /in chat/);
  assert.match(pending.instruction, /what accepting and declining each do/);
  assert.match(pending.instruction, /confirming the current requirements and acceptance criteria/);
  assert.match(pending.instruction, /question tool with options.*shortReplies\.confirm and shortReplies\.decline.*record no verdict.*Without such a tool, ask for the reply in chat/);
  assert.equal(pending.terminal.directory, project);
  const relay = (command, extra) => invoke(command.slice(1), { input: '', ...extra });
  const receipt = receiptPath(pending);
  assert.deepEqual(decide(), pending);
  assert.equal(fs.existsSync(receipt), false);
  const assigned = relay(pending.terminal.confirm, { env: { ...env, PAPERCLIP_TASK_ID: 'assigned' } });
  assert.match(assigned.stderr, /Paperclip/);
  assert.equal(fs.existsSync(receipt), false);
  cli('recover', ...run);
  assert.match(relay(pending.terminal.confirm).stderr, /stale/i);
  const updated = decide();
  const declined = relay(updated.terminal.decline);
  assert.equal(declined.status, 0, declined.stderr);
  assert.equal(relay(updated.terminal.decline).status, 0);
  assert.notEqual(relay(updated.terminal.confirm).status, 0);
  assert.throws(decide, /declined/);

  cli('update', '--scope', 'project', '--no-hooks');
  write('decision.json', { ...proposal, rationale: 'Owner inspected revised evidence' });
  const final = decide();
  const confirmed = invoke(['--permission', '--allow-fs-read=*', '--allow-fs-write=' + project,
    ...final.terminal.confirm.slice(1)], { input: '' });
  assert.equal(confirmed.status, 0, confirmed.stderr);
  assert.equal(fs.readFileSync(receiptPath(final), 'utf8'), 'confirm');
  assert.equal(relay(final.terminal.confirm).status, 0);
  assert.equal(decide().ends[0].nodeId, 'no-design-work');
  assert.equal(cli('recover', ...run).decisions.length, 1);
});

test('an invalid receipt on the active run reports recovery guidance and preserves valid proposals', t => {
  const { project, cli, env, invoke, proposal, run, write, receiptPath } = personalDecision(t);
  const decide = () => cli('decide', ...run, '--data', 'decision.json');
  const damaged = decide();
  const code = damaged.confirm.split(' ').at(-1);
  const receipt = receiptPath(damaged);
  fs.mkdirSync(path.dirname(receipt), { recursive: true });
  fs.writeFileSync(receipt, 'damaged receipt bytes');
  write('decision.json', { ...proposal, rationale: 'A separate proposal at the same revision' });
  const valid = decide().confirm.split(' ').at(-1);
  const checkpoint = path.join(project, '.polyforge/local/runs/personal.json');
  const before = fs.readFileSync(checkpoint);
  const diagnostic = 'PolyForge skipped confirmation ' + code + ' for run personal. Invalid confirmation receipt. Run recover, then request a fresh proposal.';
  for (const command of [['confirmations'], ['hook', ...run]]) {
    const result = invoke([path.join(root, 'bin/polyforge.mjs'), ...command, '--project', project]);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
    const output = JSON.parse(result.stdout);
    if (command[0] === 'confirmations') {
      assert.deepEqual(output.map(item => item.code), [valid]);
    } else {
      assert.equal(output.routes[0].action, 'wait-human');
      assert.deepEqual(output.routes[0].waitScope, { runId: 'personal', nodeId: output.routes[0].nodeId });
      assert.deepEqual(output.routes[0].confirmations.map(item => item.code), [valid]);
      assert.deepEqual(output.confirmationWarnings, [diagnostic]);
    }
  }
  const hook = invoke([path.join(project, '.agents/polyforge/harness-hook.mjs'), 'codex'], {
    input: JSON.stringify({ hook_event_name: 'SessionStart' }), env: { ...env, POLYFORGE_RUN_ID: 'personal' } });
  assert.equal(hook.status, 0, hook.stderr);
  const context = JSON.parse(hook.stdout).hookSpecificOutput.additionalContext;
  assert.ok(context.includes(diagnostic));
  const [waiting] = JSON.parse(context.split('\n').at(-1)).routes;
  assert.deepEqual(waiting.waitScope, { runId: 'personal', nodeId: waiting.nodeId });
  assert.doesNotMatch(context, /damaged receipt bytes/);
  assert.notEqual(invoke(damaged.terminal.confirm.slice(1)).status, 0);
  assert.equal(fs.readFileSync(receipt, 'utf8'), 'damaged receipt bytes');
  assert.deepEqual(fs.readFileSync(checkpoint), before);
  cli('recover', ...run);
  write('decision.json', proposal);
  const fresh = decide();
  assert.equal(fresh.status, 'awaiting-confirmation');
  assert.notEqual(fresh.confirm, damaged.confirm);
});

test('an earlier personal checkpoint keeps its original receipt store across a dispatcher update', (t) => {
  const { project, cli, run, invoke, receiptPath } = personalDecision(t);
  const file = path.join(project, '.polyforge/local/runs/personal.json');
  const { confirmationStore, checksum, ...legacy } = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(confirmationStore, 'project');
  fs.writeFileSync(file, JSON.stringify({ ...legacy, checksum: hash(JSON.stringify(legacy)) }));
  const decide = () => cli('decide', ...run, '--data', 'decision.json');
  const pending = decide();
  const projectReceipt = receiptPath(pending);
  const legacyReceipt = path.join(os.userInfo().homedir, '.polyforge/confirmations', path.basename(projectReceipt));
  t.after(() => fs.rmSync(legacyReceipt, { force: true }));
  fs.mkdirSync(path.dirname(projectReceipt), { recursive: true });
  fs.writeFileSync(projectReceipt, 'confirm');
  assert.equal(decide().status, 'awaiting-confirmation');
  const recorded = invoke(pending.terminal.confirm.slice(1));
  assert.equal(recorded.status, 0, recorded.stderr);
  assert.equal(fs.readFileSync(legacyReceipt, 'utf8'), 'confirm');
  assert.equal(decide().ends[0].nodeId, 'no-design-work');
  assert.equal(cli('recover', ...run).decisions.length, 1);
});

test('a project-scoped run honors a decline written by a legacy hook after rollback', (t) => {
  const previousPackage = fixture('before-project-receipts');
  t.after(() => fs.rmSync(previousPackage, { recursive: true, force: true }));
  const { cli, run, invoke, receiptPath, write, proposal } = personalDecision(t, previousPackage);
  const decide = () => cli('decide', ...run, '--data', 'decision.json');
  const pending = decide();
  assert.equal(pending.status, 'awaiting-confirmation');
  const rollback = invoke([path.join(root, 'bin/polyforge.mjs'), 'update', '--scope', 'project', '--rollback',
    '--project', pending.terminal.directory]);
  assert.equal(rollback.status, 0, rollback.stderr);
  const lockPath = path.join(pending.terminal.directory, '.agents/polyforge/stack.lock.json');
  const { projectConfirmationReceipts, ...oldLock } = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  assert.equal(projectConfirmationReceipts, true);
  fs.writeFileSync(lockPath, JSON.stringify(oldLock));
  const projectReceipt = receiptPath(pending);
  const oldStore = path.join(os.userInfo().homedir, '.polyforge/confirmations');
  const oldReceipt = path.join(oldStore, path.basename(projectReceipt));
  t.after(() => fs.rmSync(oldReceipt, { force: true }));
  // The restored hook from releases before project receipts writes to this store.
  fs.mkdirSync(oldStore, { recursive: true });
  fs.writeFileSync(oldReceipt, 'decline', { flag: 'wx' });
  assert.equal(fs.existsSync(projectReceipt), false);
  assert.throws(decide, /declined/);
  assert.equal(invoke(pending.terminal.decline.slice(1)).status, 0);
  assert.match(invoke(pending.terminal.confirm.slice(1)).stderr, /different verdict/);
  const receiptProbe = `
    const [source, project, code, operation] = process.argv.slice(1);
    const { readPendingConfirmation, readConfirmation, recordConfirmation, currentConfirmations } = await import(source);
    if (operation === 'list') {
      console.log(JSON.stringify(currentConfirmations(project)));
    } else {
      const pending = readPendingConfirmation(project, code);
      if (operation === 'recover') readConfirmation(pending.state, pending.digest, { recorded: true });
      else recordConfirmation(pending, 'confirm');
    }
  `;
  const relayWithProjectPermissions = (request, operation = 'confirm') => invoke(['--permission', '--allow-fs-read=' + pending.terminal.directory,
    '--allow-fs-read=' + root, '--allow-fs-write=' + pending.terminal.directory, '--input-type=module', '--eval',
    receiptProbe, new URL('../install/harness-hook.mjs', import.meta.url).href, pending.terminal.directory,
    request.confirm.split(' ').at(-1), operation]);
  assert.match(relayWithProjectPermissions(pending).stderr, /active legacy hook uses the home confirmation store/);
  assert.equal(fs.existsSync(projectReceipt), false);
  fs.mkdirSync(path.dirname(projectReceipt), { recursive: true });
  fs.writeFileSync(projectReceipt, 'confirm');
  assert.throws(decide, /Conflicting confirmation receipts/);

  cli('update', '--scope', 'project');
  assert.match(relayWithProjectPermissions(pending).stderr, /proposal may have a legacy receipt/);
  const restricted = relayWithProjectPermissions(pending, 'list');
  assert.equal(restricted.status, 0, restricted.stderr);
  assert.deepEqual(JSON.parse(restricted.stdout), []);
  assert.match(restricted.stderr, /Grant read access to the home confirmation store/);
  const conflict = cli('hook', ...run);
  assert.match(conflict.confirmationWarnings[0], /Conflicting confirmation receipts. Run recover/);
  assert.equal(conflict.routes[0].action, 'wait-human');
  assert.throws(decide, /Conflicting confirmation receipts/);
  fs.unlinkSync(projectReceipt);
  assert.match(relayWithProjectPermissions(pending, 'recover').stderr, /grant read access to the home confirmation store/i);
  assert.throws(decide, /declined/);

  write('decision.json', { ...proposal, rationale: 'Updated after reviewing new evidence' });
  const fresh = decide();
  const recorded = relayWithProjectPermissions(fresh);
  assert.equal(recorded.status, 0, recorded.stderr);
  assert.equal(decide().ends[0].nodeId, 'no-design-work');
});

function fixture(version = 'one') {
  const dir = freshTemp('polyforge-install-');
  const launcher = ['bin/polyforge.mjs', 'install/installer.mjs', 'install/project-routing.mjs', 'install/hook-registration.mjs', 'install/harness-hook.mjs',
    'runtime/risk-brief.mjs', 'runtime/owner-language.mjs', 'runtime/run-id.mjs', 'runtime/harness-context.mjs', 'runtime/project-path.mjs'];
  for (const f of launcher) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.copyFileSync(path.join(root, f), path.join(dir, f));
  }
  const files = {
    'runtime/cli.mjs': 'console.log("runtime works",JSON.stringify(process.argv.slice(2)))\n',
    'runtime/handoff.mjs': 'console.log("handoff works",JSON.stringify(process.argv.slice(2)))\n',
    'dist/portable/adlc/definition.json': JSON.stringify({ version }),
    'dist/portable/adlc-creative/definition.json': JSON.stringify({ version }),
  };
  for (const [f, v] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), v);
  }
  const common = [...launcher, 'runtime/cli.mjs', 'runtime/handoff.mjs'];
  const stacks = {};
  for (const name of ['adlc', 'adlc-creative'])
    stacks[name] = {
      files: Object.fromEntries(
        [...common, `dist/portable/${name}/definition.json`].map((f) => [
          f,
          hash(fs.readFileSync(path.join(dir, f))),
        ]),
      ),
    };
  fs.writeFileSync(path.join(dir, 'dist/portable/manifest.json'), JSON.stringify({ format: 1, stacks }));
  return dir;
}
function run(pkg, project, ...args) {
  return spawnSync(process.execPath, [path.join(pkg, 'bin/polyforge.mjs'), ...args, '--project', project], {
    encoding: 'utf8',
    cwd: project,
  });
}
test('installed personal runtime discovers cached models and accepts a live host catalog through stdin', t => {
  const project = freshTemp('polyforge-review-catalog-');
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  const env = { ...process.env, CODEX_HOME: project };
  for (const key of ['POLYFORGE_AUTHORITY','POLYFORGE_MODEL_CATALOG','PAPERCLIP_RUN_ID','PAPERCLIP_TASK_ID']) delete env[key];
  const invoke = (args, input) => {
    const row = spawnSync(process.execPath, [path.join(root, 'bin/polyforge.mjs'), ...args, '--project', project],
      { cwd: project, env, encoding: 'utf8', input });
    assert.equal(row.status, 0, row.stderr);
    return JSON.parse(row.stdout);
  };
  invoke(['init','--scope','project','--stacks','adlc','--no-hooks']);
  fs.writeFileSync(path.join(project, 'models_cache.json'), JSON.stringify({ fetched_at: new Date().toISOString(),
    models: [{ slug: 'gpt-6.3-astra', visibility: 'list' }] }));
  fs.writeFileSync(path.join(project, 'in.json'), JSON.stringify({ accepted_intent: { id: 'intent', version: '1' } }));
  const run = ['--run','catalog'];
  const started = invoke(['start', ...run, '--stack','adlc','--graph','requirements-baseline','--mode','manual','--inputs','in.json']);
  assert.equal(started.reviewCatalog.source, 'codex-cache');
  assert.equal(started.reviewCatalog.models.length, 1);
  const live = { providers: [{ driverKind: 'codex', models: [{ id: 'gpt-6.3-astra' }] },
    { driverKind: 'claudeAgent', models: [{ id: 'claude-sonnet-5-5' }] },
    { driverKind: 'opencode', models: [{ id: 'gateway/claude-sonnet-5-5' }] },
    { driverKind: 'antigravity', models: [{ id: 'gemini-4-neon' }] }] };
  assert.equal(invoke(['review-catalog', ...run, '--data','-'], JSON.stringify(live)).count, 3);
  assert.deepEqual(invoke(['status', ...run]).reviewCatalog.models.map(m => m.vendor), ['openai','anthropic','google']);
});

test('the public hook defers to Paperclip before looking for a local installation', (t) => {
  const project = freshTemp('polyforge-host-hook-');
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  const result = spawnSync(process.execPath, [path.join(root, 'bin/polyforge.mjs'), 'hook', '--run', 'assigned'], {
    cwd: project, encoding: 'utf8', env: { ...process.env, PAPERCLIP_RUN_ID: 'assigned' },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { action: 'host', dispatch: false });
});
test('adoption doctor checks the installed session hook without running client settings or modifying files', t => {
  const pkg = fixture(), project = freshTemp('polyforge-adoption-');
  t.after(() => { for (const dir of [project, pkg]) fs.rmSync(dir, { recursive: true, force: true }); });
  const doctor = (status = 0) => {
    const result = run(pkg, project, 'doctor', '--adoption');
    assert.equal(result.status, status, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.discovery, 'Not verified');
    return report.adoption;
  };
  assert.equal(doctor().binding, 'unbound');
  const init = run(pkg, project, 'init', '--scope', 'project', '--stacks', 'adlc', '--harnesses', 'codex', '--hooks');
  assert.equal(init.status, 0, init.stderr);
  const file = path.join(project, '.codex/hooks.json');
  const settings = JSON.parse(fs.readFileSync(file));
  const modified = JSON.stringify(settings);
  fs.writeFileSync(file, modified);
  const plainDoctor = run(pkg, project, 'doctor', '--scope', 'project');
  assert.equal(plainDoctor.status, 0, plainDoctor.stderr);
  assert.deepEqual(JSON.parse(plainDoctor.stdout).harnessSkills, { codex: 'verified' });
  const report = doctor();
  assert.equal(report.binding, 'project');
  assert.equal(report.release, 'verified');
  assert.equal(report.instructions, 'verified');
  assert.equal(report.skill, 'verified');
  assert.deepEqual(report.sessionStart.codex, { registration: 'verified', idleProbe: 'passed' });
  assert.equal(fs.readFileSync(file, 'utf8'), modified);
  assert.equal(fs.existsSync(path.join(project, '.polyforge/local/runs')), false);

  const group = settings.hooks.SessionStart[0];
  const handlers = group.hooks;
  group.hooks = handlers[0];
  fs.writeFileSync(file, JSON.stringify(settings));
  assert.equal(doctor(1).sessionStart.codex.registration, 'invalid');
  group.hooks = handlers;
  for (const [handler, expected] of [[null, 'invalid'], [{ type: ' command ' }, 'invalid'],
    [{ type: 'bogus' }, 'unsupported'], [{ type: 'command', command: 'other-hook' }, 'verified']]) {
    handlers.push(handler);
    fs.writeFileSync(file, JSON.stringify(settings));
    assert.equal(doctor(expected === 'verified' ? 0 : 1).sessionStart.codex.registration, expected);
    handlers.pop();
  }
  settings.hooks.SessionStart[0].hooks[0].command = 'node -e "require(\'fs\').writeFileSync(\'unexpected\',\'\')"';
  fs.writeFileSync(file, JSON.stringify(settings));
  assert.equal(doctor(1).sessionStart.codex.registration, 'missing');
  assert.equal(fs.existsSync(path.join(project, 'unexpected')), false);
  fs.writeFileSync(file, modified);
  fs.appendFileSync(path.join(pkg, 'install/harness-hook.mjs'), '\n// newer CLI\n');
  assert.match(doctor().sessionStart.codex.idleProbe, /not tested.*pinned CLI/);
  fs.appendFileSync(path.join(project, '.agents/skills/polyforge/SKILL.md'), 'changed');
  assert.equal(doctor(1).skill, 'changed');
});

test('project hooks preserve other client settings and unregister across rollback', (t) => {
  const pkg = fixture(), project = freshTemp('polyforge-native-hooks-');
  t.after(() => { fs.rmSync(project, { recursive: true, force: true }); fs.rmSync(pkg, { recursive: true, force: true }); });
  const file = path.join(project, '.claude/settings.json');
  const existing = { permissions: { defaultMode: 'plan' }, hooks: {
    SessionStart: [{ matcher: 'resume', hooks: [{ type: 'command', command: 'other-hook' }] }],
  } };
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(existing));
  const invoke = (...args) => {
    const result = run(pkg, project, ...args, '--scope', 'project');
    assert.equal(result.status, 0, result.stderr);
  };
  invoke('init', '--stacks', 'adlc', '--harnesses', 'codex,claude,gemini,copilot,opencode', '--no-hooks');
  const adoption = () => {
    const result = run(pkg, project, 'doctor', '--adoption', '--scope', 'project');
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout).adoption.sessionStart;
  };
  assert.equal(adoption(), 'disabled');
  invoke('update', '--hooks');
  const registrations = adoption();
  for (const client of ['codex', 'claude', 'gemini', 'copilot', 'opencode'])
    assert.deepEqual(registrations[client], { registration: 'verified', idleProbe: 'passed' });
  const settings = JSON.parse(fs.readFileSync(file));
  assert.deepEqual(settings.permissions, existing.permissions);
  assert.deepEqual(settings.hooks.SessionStart[0], existing.hooks.SessionStart[0]);
  assert.equal(settings.hooks.SessionStart.length, 2);
  assert.ok(fs.existsSync(path.join(project, '.codex/hooks.json')));
  assert.ok(fs.existsSync(path.join(project, '.gemini/settings.json')));
  assert.ok(fs.existsSync(path.join(project, '.github/hooks/polyforge.json')));
  assert.ok(fs.existsSync(path.join(project, '.opencode/plugins/polyforge.js')));
  invoke('update', '--hooks');
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), settings);
  invoke('update', '--rollback');
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), existing);
  assert.equal(fs.existsSync(path.join(project, '.agents/polyforge/harness-hook.mjs')), false);
  assert.equal(adoption(), 'disabled');
});
test('native hook ownership rules keep matcher-scoped and unrelated handlers', t => {
  const project = freshTemp('polyforge-hook-ownership-');
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  const none = () => {};
  const read = (relative) => JSON.parse(fs.readFileSync(path.join(project, relative), 'utf8'));
  const write = (relative, value) => {
    fs.mkdirSync(path.dirname(path.join(project, relative)), { recursive: true });
    fs.writeFileSync(path.join(project, relative), JSON.stringify(value));
  };
  const apply = (previous, selected, confirmations) => {
    for (const { p, data } of hookConfigWrites(project, previous, selected, none, confirmations)) {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, data);
    }
  };
  for (const [harness, relative, event, prompt] of [
    ['claude', '.claude/settings.json', 'SessionStart', 'UserPromptSubmit'],
    ['codex', '.codex/hooks.json', 'SessionStart', 'UserPromptSubmit'],
    ['gemini', '.gemini/settings.json', 'SessionStart', 'BeforeAgent'],
  ]) {
    const launcher = { type: 'command', command: hookCommand(harness), timeout: 7 };
    const scoped = { matcher: 'resume', hooks: [launcher] };
    const starSuffix = { matcher: '*', hooks: [{ ...launcher }] };
    const other = { hooks: [{ type: 'command', command: 'other-hook' }] };
    const settings = { hooks: { [event]: [scoped, other, starSuffix], [prompt]: [scoped] } };
    write(relative, settings);
    assert.deepEqual(inspectHookRegistration(project, harness, none),
      { registration: 'missing', managed: [],
        scoped: [{ event, unconditional: false, matcher: 'resume' }, { event, unconditional: false, matcher: '*' },
          { event: prompt, unconditional: false, matcher: 'resume' }] });
    apply([], [harness]);
    assert.equal(sessionRegistration(project, harness, none), 'verified');
    const installed = read(relative);
    assert.deepEqual(installed.hooks[event].slice(0, 3), settings.hooks[event]);
    assert.equal(installed.hooks[event].length, 4);
    assert.deepEqual(installed.hooks[prompt][0], scoped);
    const report = inspectHookRegistration(project, harness, none);
    const expectedManaged = harness === 'gemini' ? [event, prompt] : [event, prompt, 'PreToolUse', 'Stop'];
    assert.deepEqual(report.managed.map(use => use.event), expectedManaged);
    assert.equal(report.scoped.length, 3);
    apply([harness], [harness]);
    assert.deepEqual(read(relative), installed);
    // A prior duplicate unconditional registration is repaired to exactly one.
    installed.hooks[event].push({ hooks: [{ ...launcher }] });
    write(relative, installed);
    assert.equal(sessionRegistration(project, harness, none), 'duplicate');
    apply([harness], [harness]);
    assert.equal(sessionRegistration(project, harness, none), 'verified');
    apply([harness], []);
    assert.deepEqual(read(relative), settings);
  }
  // Non-command and other-command handlers survive even in a group that also holds the launcher.
  const mixed = [{ type: 'prompt', prompt: 'x' }, { type: 'command', command: 'other-hook' }];
  write('.claude/settings.json', { hooks: { SessionStart: [{ hooks: [...mixed,
    { type: 'command', command: hookCommand('claude') }] }] } });
  apply(['claude'], []);
  assert.deepEqual(read('.claude/settings.json'), { hooks: { SessionStart: [{ hooks: mixed }] } });
  // Copilot entries are flat; only an unconditional launcher command handler is managed.
  write('.github/hooks/polyforge.json', { version: 1, hooks: { sessionStart: [
    { type: 'command', command: 'other-hook' }, { type: 'prompt', command: hookCommand('copilot') },
    { type: 'command', command: hookCommand('copilot'), matcher: 'resume' }] } });
  apply([], ['copilot']);
  assert.equal(sessionRegistration(project, 'copilot', none), 'verified');
  assert.equal(read('.github/hooks/polyforge.json').hooks.sessionStart.length, 4);
  apply(['copilot'], []);
  assert.equal(read('.github/hooks/polyforge.json').hooks.sessionStart.length, 3);
});

test('a same-command resume matcher survives update, adoption doctor and rollback', t => {
  const pkg = fixture(), project = freshTemp('polyforge-hook-matcher-');
  t.after(() => { fs.rmSync(project, { recursive: true, force: true }); fs.rmSync(pkg, { recursive: true, force: true }); });
  const files = { claude: '.claude/settings.json', codex: '.codex/hooks.json' };
  const existing = {};
  for (const [harness, relative] of Object.entries(files)) {
    existing[harness] = { hooks: { SessionStart: [
      { matcher: 'resume', hooks: [{ type: 'command', command: hookCommand(harness), timeout: 5 }] }] } };
    fs.mkdirSync(path.dirname(path.join(project, relative)), { recursive: true });
    fs.writeFileSync(path.join(project, relative), JSON.stringify(existing[harness]));
  }
  const settings = (harness) => JSON.parse(fs.readFileSync(path.join(project, files[harness])));
  const invoke = (...args) => {
    const result = run(pkg, project, ...args, '--scope', 'project');
    assert.equal(result.status, 0, result.stderr);
  };
  const doctor = () => {
    const result = run(pkg, project, 'doctor', '--adoption', '--scope', 'project');
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout).adoption;
  };
  const warnings = (report, code) => (report.hookWarnings ?? []).filter(item => item.code === code)
    .map(item => item.harness).sort();
  invoke('init', '--stacks', 'adlc', '--harnesses', 'codex,claude', '--no-hooks');
  for (const harness of Object.keys(files)) assert.deepEqual(settings(harness), existing[harness]);
  const disabled = doctor();
  assert.equal(disabled.sessionStart, 'disabled');
  assert.deepEqual(warnings(disabled, 'stale-registration'), ['claude', 'codex']);
  assert.equal(disabled.hookWarnings[0].launcher, 'missing');
  assert.match(disabled.hookWarnings[0].detail, /launcher is missing/);
  assert.equal(fs.existsSync(path.join(project, '.agents/polyforge/harness-hook.mjs')), false);

  invoke('update', '--hooks');
  const enabled = doctor();
  for (const harness of Object.keys(files)) {
    assert.deepEqual(enabled.sessionStart[harness], { registration: 'verified', idleProbe: 'passed' });
    const groups = settings(harness).hooks.SessionStart;
    assert.deepEqual(groups[0], existing[harness].hooks.SessionStart[0]);
    assert.equal(groups.length, 2);
  }
  assert.deepEqual(warnings(enabled, 'duplicate-execution-risk'), ['claude', 'codex']);
  assert.deepEqual(warnings(enabled, 'stale-registration'), []);
  const afterEnable = [settings('claude'), settings('codex')];
  // A scoped prompt hook and an unconditional session hook run on different events.
  const separate = settings('claude');
  separate.hooks.UserPromptSubmit = [separate.hooks.SessionStart.shift()];
  fs.writeFileSync(path.join(project, files.claude), JSON.stringify(separate));
  assert.deepEqual(warnings(doctor(), 'duplicate-execution-risk'), ['codex']);
  fs.writeFileSync(path.join(project, files.claude), JSON.stringify(afterEnable[0]));
  invoke('update', '--hooks');
  assert.deepEqual([settings('claude'), settings('codex')], afterEnable);

  invoke('update', '--no-hooks');
  for (const harness of Object.keys(files)) assert.deepEqual(settings(harness), existing[harness]);
  assert.deepEqual(warnings(doctor(), 'stale-registration'), ['claude', 'codex']);

  invoke('update', '--hooks');
  assert.deepEqual([settings('claude'), settings('codex')], afterEnable);
  invoke('update', '--rollback');
  for (const harness of Object.keys(files)) assert.deepEqual(settings(harness), existing[harness]);
  const rolledBack = doctor();
  assert.equal(rolledBack.sessionStart, 'disabled');
  assert.deepEqual(warnings(rolledBack, 'stale-registration'), ['claude', 'codex']);
  assert.equal(fs.existsSync(path.join(project, '.agents/polyforge/harness-hook.mjs')), false);
});

test('adoption doctor reports a changed launcher behind a stale registration without running it', t => {
  const pkg = fixture(), project = freshTemp('polyforge-hook-stale-');
  t.after(() => { fs.rmSync(project, { recursive: true, force: true }); fs.rmSync(pkg, { recursive: true, force: true }); });
  const init = run(pkg, project, 'init', '--scope', 'project', '--stacks', 'adlc', '--harnesses', 'codex', '--no-hooks');
  assert.equal(init.status, 0, init.stderr);
  const marker = path.join(project, 'executed');
  fs.mkdirSync(path.join(project, '.agents/polyforge'), { recursive: true });
  fs.writeFileSync(path.join(project, '.agents/polyforge/harness-hook.mjs'),
    `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)}, '');\n`);
  fs.mkdirSync(path.join(project, '.codex'));
  fs.writeFileSync(path.join(project, '.codex/hooks.json'), JSON.stringify({ hooks: { SessionStart: [
    { matcher: 'resume', hooks: [{ type: 'command', command: hookCommand('codex') }] }] } }));
  const result = run(pkg, project, 'doctor', '--adoption', '--scope', 'project');
  assert.equal(result.status, 0, result.stderr);
  const { adoption } = JSON.parse(result.stdout);
  assert.equal(adoption.sessionStart, 'disabled');
  assert.equal(adoption.hookWarnings.length, 1);
  assert.deepEqual([adoption.hookWarnings[0].harness, adoption.hookWarnings[0].code, adoption.hookWarnings[0].launcher],
    ['codex', 'stale-registration', 'unmanaged']);
  assert.equal(fs.existsSync(marker), false);
});

test('project install preserves existing content, checks integrity and routes runtime', () => {
  const pkg = fixture(),
    project = freshTemp('polyforge project ');
  fs.writeFileSync(path.join(project, 'AGENTS.md'), 'Keep this.\r\n');
  let r = run(pkg, project, 'init', '--scope', 'project', '--stacks', 'adlc');
  assert.equal(r.status, 0, r.stderr);
  assert.match(fs.readFileSync(path.join(project, 'AGENTS.md'), 'utf8'), /^Keep this\.\r\n/);
  assert.match(fs.readFileSync(path.join(project, 'AGENTS.md'), 'utf8'), /route the task before delivery work/);
  const installedSkill = fs.readFileSync(path.join(project, '.agents/skills/polyforge/SKILL.md'), 'utf8');
  assert.match(installedSkill, /docs\/automatic-routing\.md/);
  assert.match(installedSkill, /planning, implementation, PRD orchestration and issue fixes/);
  assert.match(installedSkill, /orchestrator_capabilities.*review-catalog/);
  let lock = JSON.parse(fs.readFileSync(path.join(project, '.agents/polyforge/stack.lock.json')));
  assert.deepEqual(lock.stacks, ['adlc']);
  assert.ok(
    !fs.existsSync(
      path.join(project, '.agents/polyforge/releases', lock.release, 'dist/portable/adlc-creative'),
    ),
  );
  r = run(pkg, project, 'doctor', '--scope', 'project');
  assert.equal(r.status, 0, r.stderr);
  r = run(pkg, project, 'status');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /runtime works/);
  r = run(pkg, project, 'update', '--scope', 'project', '--dry-run');
  assert.equal(r.status, 0, r.stderr);
  assert.match(installedSkill, /Keep internal codes, node names and acronyms out/);
  fs.appendFileSync(path.join(project, '.agents/skills/polyforge/SKILL.md'), 'user change');
  r = run(pkg, project, 'update', '--scope', 'project');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Managed file changed/);
});
test('update and rollback keep prior immutable releases', () => {
  const first = fixture('one'),
    second = fixture('two'),
    project = freshTemp('polyforge-update-');
  let r = run(first, project, 'init', '--scope', 'project', '--stacks', 'adlc,creative-team', '--harnesses', 'codex', '--hooks');
  assert.equal(r.status, 0, r.stderr);
  const lockPath = path.join(project, '.agents/polyforge/stack.lock.json'),
    before = JSON.parse(fs.readFileSync(lockPath));
  const legacy = path.join(project, 'knowledge/contract');
  fs.mkdirSync(legacy, { recursive: true });
  fs.writeFileSync(path.join(legacy, 'existing.md'), 'existing user content');
  r = run(second, project, 'update', '--scope', 'project');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(path.join(legacy, 'existing.md'), 'utf8'), 'existing user content');
  assert.ok(fs.existsSync(path.join(project, 'knowledge/contracts')));
  const after = JSON.parse(fs.readFileSync(lockPath));
  assert.match(fs.readFileSync(path.join(project, 'AGENTS.md'), 'utf8'), /route the task before delivery work/);
  assert.notEqual(after.release, before.release);
  const idle = spawnSync(process.execPath, [path.join(project, '.agents/polyforge/harness-hook.mjs'), 'codex'], {
    cwd: project, encoding: 'utf8', input: JSON.stringify({ hook_event_name: 'SessionStart' }),
    env: { ...process.env, PAPERCLIP_TASK_ID: '', PAPERCLIP_RUN_ID: '', POLYFORGE_RUN_ID: '' },
  });
  assert.equal(idle.status, 0, idle.stderr);
  assert.ok(JSON.parse(idle.stdout).hookSpecificOutput.additionalContext.includes(after.release.slice(0, 12)));
  r = run(second, project, 'update', '--scope', 'project', '--rollback');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(fs.readFileSync(lockPath)).release, before.release);
});

for (const scenario of ['recorded block', 'legacy instruction', 'legacy line endings']) {
  test(`rollback restores the prior AGENTS block with ${scenario}`, (t) => {
    const first = fixture('one'), second = fixture('two'), project = freshTemp('polyforge-agents-rollback-');
    t.after(() => [first, second, project].forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
    const agents = path.join(project, 'AGENTS.md');
    const lockPath = path.join(project, '.agents/polyforge/stack.lock.json');
    const readLock = () => JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    const writeLock = (lock) => fs.writeFileSync(lockPath, JSON.stringify(lock));
    const invoke = (pkg, ...args) => {
      const result = run(pkg, project, ...args, '--scope', 'project');
      assert.equal(result.status, 0, result.stderr);
    };
    fs.writeFileSync(agents, '# Team notes\r\n');
    invoke(first, 'init', '--stacks', 'adlc');
    const activeText = fs.readFileSync(agents, 'utf8');
    const markers = /<!-- polyforge:start -->[\s\S]*?<!-- polyforge:end -->/;
    const priorBlock = scenario === 'legacy line endings' ? activeText.match(markers)[0].replaceAll('\r\n', '\n')
      : ['<!-- polyforge:start -->',
      'For PolyForge workflows read `.agents/polyforge/index.md` and the `polyforge` skill. Paperclip assignments execute only their assigned node; do not start a duplicate workflow.',
      '<!-- polyforge:end -->'].join('\r\n');
    const before = activeText.replace(markers, priorBlock);
    fs.writeFileSync(agents, before);
    const prior = readLock();
    writeLock({ ...prior, agentsBlockHash: hash(priorBlock) });
    invoke(second, 'update');
    const after = readLock();
    assert.equal(after.previous.agentsBlock, priorBlock);
    if (scenario !== 'recorded block') {
      delete after.previous.agentsBlock;
      writeLock(after);
    }
    const suffix = '\r\n## Added after update\r\n';
    const updated = fs.readFileSync(agents, 'utf8') + suffix;
    fs.writeFileSync(agents, updated);
    invoke(second, 'update', '--rollback', '--dry-run');
    assert.equal(fs.readFileSync(agents, 'utf8'), updated);
    invoke(second, 'update', '--rollback');
    assert.equal(fs.readFileSync(agents, 'utf8'), before + suffix);
    assert.equal(readLock().release, prior.release);
    invoke(second, 'doctor');
    invoke(second, 'update');
    assert.equal(fs.readFileSync(agents, 'utf8'), updated);
  });
}

function nativeHookFixture(t, alternateCase = false, project = freshTemp('PolyForge-HookCase-')) {
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  const alias = alternateCase ? path.join(path.dirname(project), path.basename(project).toLowerCase()) : project;
  const env = { ...process.env, POLYFORGE_AUTHORITY: path.join(project, 'authority.json') };
  for (const key of ['POLYFORGE_RUN_ID', 'PAPERCLIP_RUN_ID', 'PAPERCLIP_TASK_ID']) delete env[key];
  fs.writeFileSync(env.POLYFORGE_AUTHORITY, JSON.stringify({
    project: alias, starter: { id: 'owner', roles: ['human-owner'], modes: ['manual'] }, keys: [],
  }));
  const inputs = path.join(project, 'input.json');
  fs.writeFileSync(inputs, JSON.stringify({ source_request: { id: 'fixture', version: '1' } }));
  const invoke = (args, extra = {}) => spawnSync(process.execPath, args, { cwd: alias, encoding: 'utf8', env, ...extra });
  const decode = (result) => {
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const cli = (...args) => decode(invoke([path.join(root, 'bin/polyforge.mjs'), ...args, '--project', alias]));
  cli('init', '--scope', 'project', '--stacks', 'adlc', '--harnesses', 'codex', '--hooks');
  const startRun = (runId) => cli('start', '--stack', 'adlc', '--graph', 'request-triage', '--mode', 'manual',
    '--inputs', inputs, '--run', runId);
  const hook = (explicit, preload) => invoke([
    ...(preload ? ['--import', pathToFileURL(preload).href] : []),
    path.join(alias, '.agents/polyforge/harness-hook.mjs'), 'codex',
  ], {
    env: explicit ? { ...env, POLYFORGE_RUN_ID: explicit } : env,
    input: JSON.stringify({ hook_event_name: 'SessionStart' }),
  });
  const context = (explicit) => decode(hook(explicit)).hookSpecificOutput.additionalContext;
  return { project, alias, cli, startRun, hook, context };
}

test('idle SessionStart explains project routing without creating work or intercepting questions', t => {
  const { project, hook, context, cli } = nativeHookFixture(t);
  const lock = path.join(project, '.agents/polyforge/stack.lock.json');
  const { release } = JSON.parse(fs.readFileSync(lock));
  const hint = context();
  assert.ok(hint.length < 500);
  assert.ok(hint.includes(release.slice(0, 12)));
  assert.match(hint, /\.agents\/polyforge\/index\.md/);
  assert.match(hint, /route the task before delivery work/);
  assert.match(hint, /questions.*read-only/i);
  assert.match(hint, /typos/i);
  for (const file of ['AGENTS.md', '.agents/skills/polyforge/SKILL.md']) {
    assert.match(fs.readFileSync(path.join(project, file), 'utf8'), /typos/i);
  }
  const launcher = path.join(project, '.agents/polyforge/harness-hook.mjs');
  const question = spawnSync(process.execPath, [launcher, 'codex'], { cwd: project, encoding: 'utf8',
    input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: 'How does login work?' }) });
  assert.equal(question.status, 0, question.stderr);
  assert.equal(question.stdout, '');
  assert.equal(fs.existsSync(path.join(project, '.polyforge/local/runs')), false);
  const original = fs.readFileSync(lock);
  for (const data of ['{', '{"scope":"project","release":"bad"}',
    JSON.stringify({ scope: 'project', release, nativeHooks: 'codex' })]) {
    fs.writeFileSync(lock, data);
    const result = hook();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
  }
  fs.unlinkSync(lock);
  const unbound = hook();
  assert.equal(unbound.status, 0, unbound.stderr);
  assert.equal(unbound.stdout, '');
  fs.writeFileSync(lock, original);
  cli('update', '--scope', 'project', '--no-hooks');
  assert.equal(fs.existsSync(launcher), false);
});

test('automatic native hook discovery reports damaged checkpoints and still inspects valid runs', (t) => {
  const { project, startRun, hook, context } = nativeHookFixture(t);
  startRun('valid-run');
  const directory = path.join(project, '.polyforge/local/runs');
  fs.writeFileSync(path.join(directory, 'broken.json'), '{');
  fs.writeFileSync(path.join(directory, 'empty.json'), 'null');
  const valid = JSON.parse(fs.readFileSync(path.join(directory, 'valid-run.json'), 'utf8'));
  fs.writeFileSync(path.join(directory, 'wrong-checksum.json'), JSON.stringify({ ...valid, runId: 'wrong-checksum' }));
  const { checksum, ...saved } = valid;
  const unavailable = { ...saved, runId: 'missing-release', releaseId: 'f'.repeat(64) };
  fs.writeFileSync(path.join(directory, 'missing-release.json'), JSON.stringify({
    ...unavailable, checksum: hash(JSON.stringify(unavailable)),
  }));
  const discovered = context();
  assert.match(discovered, /Skipped PolyForge runs that could not be inspected: broken, empty, missing-release, wrong-checksum/);
  assert.match(discovered, /Local run valid-run\./);
  assert.deepEqual(JSON.parse(discovered.split('\n').at(-1)).routes, [{ nodeId: 'assess-request', action: 'dispatch' }]);
  assert.doesNotMatch(context('valid-run'), /Skipped PolyForge runs/);
  assert.equal(hook('broken').status, 1);
  const missingRelease = hook('missing-release');
  assert.equal(missingRelease.status, 1);
  assert.match(missingRelease.stderr, /Pinned release unavailable/);

  startRun('other-run');
  assert.match(context(), /Multiple local PolyForge runs are active.*separate coordinator sessions/);
  fs.unlinkSync(path.join(directory, 'valid-run.json'));
  fs.unlinkSync(path.join(directory, 'other-run.json'));
  assert.match(context(), /Skipped PolyForge runs.*missing-release/);
  assert.doesNotMatch(context(), /Local run /);
});

test('automatic native hook discovery reports a missing project lock', (t) => {
  const { project, startRun, hook } = nativeHookFixture(t);
  startRun('active-run');
  fs.unlinkSync(path.join(project, '.agents/polyforge/stack.lock.json'));
  const result = hook();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /PolyForge harness hook:.*stack\.lock\.json/);
});

test('native hook discovery shares its deadline across candidate inspections', (t) => {
  const { project, startRun, hook } = nativeHookFixture(t);
  for (const run of ['first', 'second', 'third']) startRun(run);
  const preload = path.join(project, 'slow-inspection.mjs');
  const calls = path.join(project, 'calls.jsonl');
  fs.writeFileSync(preload, `
    import childProcess from 'node:child_process';
    import { appendFileSync } from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    let elapsed = 0;
    Object.defineProperty(performance, 'now', { value: () => elapsed });
    childProcess.spawnSync = (_node, args, { timeout }) => {
      appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ runId: args[3], timeout }) + '\\n');
      elapsed += timeout;
      return { status: null, error: Object.assign(new Error('Timed out'), { code: 'ETIMEDOUT' }) };
    };
    syncBuiltinESMExports();
  `);
  const assertTimeout = () => {
    fs.writeFileSync(calls, '');
    const result = hook(undefined, preload);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(fs.readFileSync(calls, 'utf8').trim().split('\n').map(JSON.parse), [
      { runId: 'first', timeout: 8000 }, { runId: 'second', timeout: 4000 },
    ]);
    const { additionalContext } = JSON.parse(result.stdout).hookSpecificOutput;
    assert.match(additionalContext, /could not be inspected: first, second/);
    assert.match(additionalContext, /discovery timed out. Select a run explicitly/);
    assert.doesNotMatch(additionalContext, /Local run /);
  };
  assertTimeout();
  fs.unlinkSync(path.join(project, '.polyforge/local/runs/third.json'));
  assertTimeout();
});

test('Windows native hook discovers and inspects a run through alternate project path casing',
  { skip: process.platform !== 'win32' }, (t) => {
    const { project, alias, cli, startRun, context } = nativeHookFixture(t, true);
    assert.notEqual(alias, project);
    const runId = 'windows-hook';
    assert.equal(startRun(runId).project, project);
    assert.match(context(), /Local run windows-hook\./);
    assert.match(context(runId), /Local run windows-hook\./);

    const checkpoint = path.join(project, '.polyforge/local/runs', runId + '.json');
    const { checksum, ...saved } = JSON.parse(fs.readFileSync(checkpoint, 'utf8'));
    saved.project = alias;
    fs.writeFileSync(checkpoint, JSON.stringify({ ...saved, checksum: hash(JSON.stringify(saved)) }));
    assert.match(context(), /Local run windows-hook\./);
    assert.equal(cli('status', '--run', runId).project, alias);
  });

test('foreign project skill blocks installation and bad package hashes fail', () => {
  const pkg = fixture(),
    project = freshTemp('polyforge-conflict-');
  const p = path.join(project, '.agents/skills/polyforge/SKILL.md');
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, 'mine');
  let r = run(pkg, project, 'init', '--scope', 'project', '--stacks', 'adlc');
  assert.notEqual(r.status, 0);
  assert.equal(fs.readFileSync(p, 'utf8'), 'mine');
  fs.writeFileSync(path.join(pkg, 'runtime/cli.mjs'), 'tampered');
  r = run(pkg, project, 'init', '--scope', 'project', '--stacks', 'adlc');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /integrity/);
});
test('global selection can bind a project and change owned harness links', () => {
  const pkg = fixture(),
    home = freshTemp('polyforge-home-'),
    project = freshTemp('polyforge-bound-');
  const invoke = (...args) =>
    spawnSync(process.execPath, [path.join(pkg, 'bin/polyforge.mjs'), ...args], {
      cwd: project,
      encoding: 'utf8',
      env: { ...process.env, HOME: home, USERPROFILE: home },
    });
  let r = invoke(
    'init',
    '--scope',
    'global',
    '--stacks',
    'adlc',
    '--harnesses',
    'codex',
    '--bind',
    '--default-mode', 'assisted',
    '--project',
    project,
  );
  assert.equal(r.status, 0, r.stderr);
  const projectLock = path.join(project, '.agents/polyforge/stack.lock.json');
  assert.equal(JSON.parse(fs.readFileSync(path.join(project, '.agents/polyforge/routing.json'))).defaultMode, 'assisted');
  let bound = JSON.parse(fs.readFileSync(projectLock));
  assert.equal(bound.scope, 'global');
  assert.ok(fs.lstatSync(path.join(home, '.agents/skills/polyforge')).isSymbolicLink());
  r = invoke('status', '--project', project);
  assert.equal(r.status, 0, r.stderr);
  r = invoke('init', '--scope', 'global', '--stacks', 'adlc', '--harnesses', 'claude');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(path.join(home, '.agents/skills/polyforge')));
  assert.ok(fs.lstatSync(path.join(home, '.claude/skills/polyforge')).isSymbolicLink());
  const globalLock = path.join(home, '.polyforge/global.lock.json');
  const beforeBind = fs.readFileSync(globalLock, 'utf8');
  const secondProject = freshTemp('polyforge-bound-second-');
  r = invoke('init', '--scope', 'global', '--bind', '--project', secondProject);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(globalLock, 'utf8'), beforeBind);
  r = invoke('init', '--scope', 'global', '--stacks', 'adlc', '--harnesses', 'codex', '--bind', '--project', project);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Project is already initialized/);
  assert.equal(fs.readFileSync(globalLock, 'utf8'), beforeBind);
  const blockedProject = freshTemp('polyforge-bind-blocked-');
  fs.writeFileSync(path.join(blockedProject, 'docs'), 'Existing project file');
  r = invoke('init', '--scope', 'global', '--stacks', 'adlc', '--harnesses', 'codex', '--bind', '--project', blockedProject);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Project directory is occupied/);
  assert.equal(fs.readFileSync(globalLock, 'utf8'), beforeBind);
  r = invoke('update', '--scope', 'global', '--rollback');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.lstatSync(path.join(home, '.agents/skills/polyforge')).isSymbolicLink());
  assert.equal(JSON.parse(fs.readFileSync(projectLock)).release, bound.release);
});
test('explicit copy fallback is managed, detects edits and recovers interrupted writes', () => {
  const pkg = fixture(),
    home = freshTemp('polyforge-copy-'),
    project = freshTemp('polyforge-copy-project-');
  const invoke = (...args) =>
    spawnSync(process.execPath, [path.join(pkg, 'bin/polyforge.mjs'), ...args], {
      cwd: project,
      encoding: 'utf8',
      env: { ...process.env, HOME: home, USERPROFILE: home },
    });
  let r = invoke(
    'init',
    '--scope',
    'global',
    '--stacks',
    'adlc',
    '--harnesses',
    'codex',
    '--link-mode',
    'copy',
  );
  assert.equal(r.status, 0, r.stderr);
  const skill = path.join(home, '.agents/skills/polyforge/SKILL.md');
  assert.ok(fs.statSync(skill).isFile());
  assert.ok(!fs.lstatSync(path.dirname(skill)).isSymbolicLink());
  r = invoke('doctor', '--scope', 'global');
  assert.equal(r.status, 0, r.stderr);
  fs.appendFileSync(skill, 'local edit');
  r = invoke('update', '--scope', 'global');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Managed file changed/);
  const changed = path.join(project, '.agents/polyforge/project.json');
  fs.mkdirSync(path.dirname(changed), { recursive: true });
  fs.writeFileSync(changed, 'new');
  const base = path.join(project, '.polyforge');
  fs.mkdirSync(base, { recursive: true });
  fs.writeFileSync(
    path.join(base, 'transaction.json'),
    JSON.stringify({ backups: [{ p: changed, data: Buffer.from('old').toString('base64') }] }),
  );
  r = invoke('recover', '--scope', 'project', '--project', project);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(changed, 'utf8'), 'old');
});
test('run dispatch uses the retained release recorded by a checkpoint', t => {
  const first = fixture('one'), second = fixture('two');
  const { project, shared } = worktree(t);
  let r = run(first, project, 'init', '--scope', 'project', '--stacks', 'adlc');
  assert.equal(r.status, 0, r.stderr);
  const lockPath = path.join(project, '.agents/polyforge/stack.lock.json');
  const old = JSON.parse(fs.readFileSync(lockPath));
  r = run(second, project, 'update', '--scope', 'project');
  assert.equal(r.status, 0, r.stderr);
  const checkpoint = path.join(project, '.polyforge/local/runs/r.1.json');
  fs.mkdirSync(path.dirname(checkpoint), { recursive: true });
  fs.writeFileSync(checkpoint, JSON.stringify({ releaseId: old.release }));
  const oldRuntime = path.join(project, '.agents/polyforge/releases', old.release, 'runtime/cli.mjs');
  fs.appendFileSync(oldRuntime, 'tampered');
  r = run(second, project, 'status', '--run', 'r.1');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /integrity check failed/);
  const directory = path.join(shared(project), 'runs');
  fs.mkdirSync(directory, { recursive: true });
  fs.renameSync(checkpoint, path.join(directory, 'r.1.json'));
  assert.match(run(second, project, 'status', '--run', 'r.1').stderr, /integrity check failed/);
});
test('forged recovery paths and pre-existing journals are never applied implicitly', () => {
  const pkg = fixture(),
    project = freshTemp('polyforge-journal-'),
    outside = path.join(freshTemp('polyforge-sentinel-'), 'important.txt');
  fs.writeFileSync(outside, 'keep');
  const base = path.join(project, '.polyforge');
  fs.mkdirSync(base, { recursive: true });
  const journal = path.join(base, 'transaction.json');
  fs.writeFileSync(journal, JSON.stringify({ backups: [{ p: outside, data: null }] }));
  let r = run(pkg, project, 'init', '--scope', 'project', '--stacks', 'adlc');
  assert.notEqual(r.status, 0);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'keep');
  assert.ok(fs.existsSync(journal));
  r = run(pkg, project, 'recover', '--scope', 'project');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Unowned transaction path/);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'keep');
  assert.ok(fs.existsSync(journal));
});
test('rollback preview and forged rollback data cannot change files', () => {
  const first = fixture('one'),
    second = fixture('two'),
    project = freshTemp('polyforge-preview-');
  let r = run(first, project, 'init', '--scope', 'project', '--stacks', 'adlc');
  assert.equal(r.status, 0, r.stderr);
  r = run(second, project, 'update', '--scope', 'project');
  assert.equal(r.status, 0, r.stderr);
  const p = path.join(project, '.agents/polyforge/stack.lock.json'),
    before = fs.readFileSync(p, 'utf8');
  for (const flag of ['--dry-run', '--check']) {
    r = run(second, project, 'update', '--scope', 'project', '--rollback', flag);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readFileSync(p, 'utf8'), before);
  }
  const lock = JSON.parse(before);
  lock.previous.files['AGENTS.md'] = Buffer.from('forged').toString('base64');
  fs.writeFileSync(p, JSON.stringify(lock));
  const original = fs.readFileSync(path.join(project, 'AGENTS.md'), 'utf8');
  r = run(second, project, 'update', '--scope', 'project', '--rollback');
  assert.notEqual(r.status, 0);
  assert.equal(fs.readFileSync(path.join(project, 'AGENTS.md'), 'utf8'), original);
});
test('symlinked managed ancestors and forged release identities are rejected', () => {
  const pkg = fixture(),
    project = freshTemp('polyforge-link-'),
    outside = freshTemp('polyforge-link-target-');
  fs.symlinkSync(outside, path.join(project, '.agents'), 'junction');
  let r = run(pkg, project, 'init', '--scope', 'project', '--stacks', 'adlc');
  assert.notEqual(r.status, 0);
  assert.deepEqual(fs.readdirSync(outside), []);
  const clean = freshTemp('polyforge-lock-');
  r = run(pkg, clean, 'init', '--scope', 'project', '--stacks', 'adlc');
  assert.equal(r.status, 0, r.stderr);
  const lockPath = path.join(clean, '.agents/polyforge/stack.lock.json'),
    lock = JSON.parse(fs.readFileSync(lockPath));
  lock.release = '../outside';
  fs.writeFileSync(lockPath, JSON.stringify(lock));
  r = run(pkg, clean, 'status');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Invalid installation lock/);
});
test('same-release init rejects tampering and selected stack guides track rollback', () => {
  const pkg = fixture(),
    project = freshTemp('polyforge-guides-');
  let r = run(pkg, project, 'init', '--scope', 'project', '--stacks', 'adlc');
  assert.equal(r.status, 0, r.stderr);
  const lockPath = path.join(project, '.agents/polyforge/stack.lock.json');
  let lock = JSON.parse(fs.readFileSync(lockPath));
  assert.ok(fs.existsSync(path.join(project, '.agents/polyforge/index.md')));
  assert.ok(fs.existsSync(path.join(project, '.agents/polyforge/stacks/adlc.md')));
  assert.equal(
    fs.readFileSync(path.join(project, '.polyforge/local/.gitignore'), 'utf8').trim(),
    '*\n!.gitignore',
  );
  assert.ok(fs.existsSync(path.join(project, 'knowledge/contracts')));
  assert.ok(!fs.existsSync(path.join(project, 'knowledge/contract')));
  const content = path.join(project, '.agents/polyforge/releases', lock.release, 'runtime/cli.mjs'),
    original = fs.readFileSync(content);
  fs.appendFileSync(content, 'tampered');
  r = run(pkg, project, 'init', '--scope', 'project', '--stacks', 'adlc');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /integrity/);
  fs.writeFileSync(content, original);
  r = run(pkg, project, 'init', '--scope', 'project', '--stacks', 'adlc,adlc-creative');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(project, '.agents/polyforge/stacks/adlc-creative.md')));
  r = run(pkg, project, 'update', '--scope', 'project', '--rollback');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(path.join(project, '.agents/polyforge/stacks/adlc-creative.md')));
});
test('project harness selection is explicit, managed and reversible', () => {
  const pkg = fixture(),
    project = freshTemp('polyforge-project-harness-');
  let r = run(
    pkg,
    project,
    'init',
    '--scope',
    'project',
    '--stacks',
    'adlc',
    '--harnesses',
    'claude,opencode',
  );
  assert.equal(r.status, 0, r.stderr);
  const claude = path.join(project, '.claude/skills/polyforge/SKILL.md'),
    open = path.join(project, '.opencode/commands/polyforge.md'),
    gemini = path.join(project, '.gemini/commands/polyforge.toml');
  assert.ok(fs.existsSync(claude));
  assert.ok(fs.existsSync(open));
  assert.ok(!fs.existsSync(gemini));
  assert.match(fs.readFileSync(claude, 'utf8'), /docs\/running\.md/);
  r = run(pkg, project, 'init', '--scope', 'project', '--stacks', 'adlc', '--harnesses', 'gemini');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(claude));
  assert.ok(fs.existsSync(gemini));
  r = run(pkg, project, 'update', '--scope', 'project', '--rollback');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(claude));
  assert.ok(fs.existsSync(open));
  assert.ok(!fs.existsSync(gemini));
});
test('runtime arguments keep caller-relative files and project resolution', () => {
  const pkg = fixture(),
    parent = freshTemp('polyforge-args-'),
    project = path.join(parent, 'project');
  fs.mkdirSync(project);
  let r = run(pkg, project, 'init', '--scope', 'project', '--stacks', 'adlc');
  assert.equal(r.status, 0, r.stderr);
  r = spawnSync(
    process.execPath,
    [
      path.join(pkg, 'bin/polyforge.mjs'),
      'start',
      '--project',
      'project',
      '--inputs',
      'input.json',
      '--data',
      'data.json',
      '--key',
      'key.json',
      '--attestation',
      'att.json',
      '--packet',
      'packet.json',
    ],
    { cwd: parent, encoding: 'utf8' },
  );
  assert.equal(r.status, 0, r.stderr);
  const forwarded = JSON.parse(r.stdout.slice(r.stdout.indexOf('[')));
  assert.equal(forwarded[forwarded.indexOf('--project') + 1], project);
  const preview = spawnSync(process.execPath, [path.join(pkg, 'bin/polyforge.mjs'), 'schedule', 'preview',
    '--project', 'project', '--policy', 'policy.json'], { cwd: parent, encoding: 'utf8' });
  assert.equal(preview.status, 0, preview.stderr);
  assert.deepEqual(JSON.parse(preview.stdout.slice(preview.stdout.indexOf('['))),
    ['schedule', 'preview', '--project', project, '--policy', path.join(parent, 'policy.json')]);
  for (const [flag, file] of [
    ['--inputs', 'input.json'],
    ['--data', 'data.json'],
    ['--key', 'key.json'],
    ['--attestation', 'att.json'],
    ['--packet', 'packet.json'],
  ])
    assert.equal(forwarded[forwarded.indexOf(flag) + 1], path.join(parent, file));
  r = spawnSync(
    process.execPath,
    [
      path.join(pkg, 'bin/polyforge.mjs'),
      'handoff',
      '--project',
      'project',
      '--file',
      'relative.json',
      '--packet',
      'packet.json',
    ],
    { cwd: parent, encoding: 'utf8' },
  );
  assert.equal(r.status, 0, r.stderr);
  const handoff = JSON.parse(r.stdout.slice(r.stdout.indexOf('[')));
  assert.equal(handoff[handoff.indexOf('--file') + 1], 'relative.json');
  assert.equal(handoff[handoff.indexOf('--packet') + 1], path.join(parent, 'packet.json'));
  const lock = JSON.parse(fs.readFileSync(path.join(project, '.agents/polyforge/stack.lock.json')));
  assert.ok(Object.keys(lock.managed).every((p) => !p.includes('\\')));
  assert.equal(
    fs.readFileSync(path.join(project, '.polyforge/local/.gitignore'), 'utf8'),
    '*\n!.gitignore\n',
  );
});
test('installed global release binds an uninitialized project using existing defaults', () => {
  const pkg = fixture(),
    home = freshTemp('polyforge-default-home-'),
    project = freshTemp('polyforge-default-project-');
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  let r = spawnSync(
    process.execPath,
    [
      path.join(pkg, 'bin/polyforge.mjs'),
      'init',
      '--scope',
      'global',
      '--stacks',
      'adlc',
      '--harnesses',
      'codex',
    ],
    { cwd: project, encoding: 'utf8', env },
  );
  assert.equal(r.status, 0, r.stderr);
  const global = JSON.parse(fs.readFileSync(path.join(home, '.polyforge/global.lock.json')));
  const installed = path.join(home, '.polyforge/releases', global.release, 'bin/polyforge.mjs');
  r = spawnSync(process.execPath, [installed, 'init', '--scope', 'global', '--bind', '--project', project], {
    cwd: project,
    encoding: 'utf8',
    env,
  });
  assert.equal(r.status, 0, r.stderr);
  const bound = JSON.parse(fs.readFileSync(path.join(project, '.agents/polyforge/stack.lock.json')));
  assert.equal(bound.scope, 'global');
  assert.equal(bound.release, global.release);
  assert.deepEqual(bound.stacks, ['adlc']);
});

test('linked checkout refuses rollback to a local-only dispatcher with shared work', t => {
  const { project, shared } = worktree(t);
  const legacy = fixture();
  t.after(() => fs.rmSync(legacy, { recursive: true, force: true }));
  const init = run(legacy, project, 'init', '--scope', 'project', '--stacks', 'adlc', '--no-hooks');
  assert.equal(init.status, 0, init.stderr);
  const update = run(root, project, 'update', '--scope', 'project');
  assert.equal(update.status, 0, update.stderr);
  const directory = path.join(shared(project), 'runs');
  fs.mkdirSync(directory, { recursive: true });
  const checkpoint = path.join(directory, 'pending.json');
  fs.writeFileSync(checkpoint, '{}');
  for (const args of [['--dry-run'], []]) {
    const rollback = run(root, project, 'update', '--scope', 'project', '--rollback', ...args);
    assert.match(rollback.stderr, /shared worktree/);
    assert.equal(fs.readFileSync(checkpoint, 'utf8'), '{}');
  }
  fs.unlinkSync(checkpoint);
  assert.equal(run(root, project, 'update', '--scope', 'project', '--rollback').status, 0);
});

test('a bare worktree cannot roll back shared runs to a parent-based dispatcher', t => {
  const { main, git } = worktree(t);
  const bare = path.join(main, 'repo.git'), project = path.join(main, 'checkout');
  git('clone', '--bare', main, bare);
  git('-C', bare, 'worktree', 'add', '--detach', project, 'HEAD');
  const init = run(root, project, 'init', '--scope', 'project', '--stacks', 'adlc', '--harnesses', 'codex', '--no-hooks');
  assert.equal(init.status, 0, init.stderr);
  const file = path.join(project, '.agents/polyforge/stack.lock.json');
  const state = JSON.parse(fs.readFileSync(file));
  assert.ok(state.hashes['runtime/run-files.mjs']);
  assert.equal(state.sharedStorageVersion, 2);
  delete state.sharedStorageVersion;
  fs.writeFileSync(file, JSON.stringify(state));
  const store = path.join('.polyforge/local/worktrees', hash(fs.realpathSync.native(project)), 'runs');
  const legacy = path.join(main, store);
  fs.mkdirSync(legacy, { recursive: true });
  fs.writeFileSync(path.join(legacy, 'old.json'), '{}');
  const update = () => run(root, project, 'update', '--scope', 'project', '--hooks');
  assert.match(update().stderr, /finish work with the original release/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), state);
  fs.renameSync(path.dirname(legacy), path.join(main, 'archived'));
  const upgraded = update();
  assert.equal(upgraded.status, 0, upgraded.stderr);
  fs.mkdirSync(path.join(bare, store), { recursive: true });
  fs.writeFileSync(path.join(bare, store, 'new.json'), '{}');
  const rollback = run(root, project, 'update', '--scope', 'project', '--rollback');
  assert.match(rollback.stderr, /incompatible shared worktree layout/);
});

test('linked runs survive worktree removal and remain bound to the original path', t => {
  const { project, main, git, add, shared } = worktree(t);
  const { startRun, context, cli } = nativeHookFixture(t, false, project);
  const checkpoint = path.join(shared(project), 'runs/kept.json');
  const legacy = path.join(project, '.polyforge/local/runs/kept.json');
  startRun('kept');
  assert.equal(fs.existsSync(legacy), false);
  assert.equal(JSON.parse(fs.readFileSync(checkpoint)).project, project);
  git('check-ignore', path.relative(main, checkpoint));
  assert.match(context(), /Local run kept/);
  fs.mkdirSync(path.dirname(legacy), { recursive: true });
  fs.renameSync(checkpoint, legacy);
  assert.equal(cli('status', '--run', 'kept').runId, 'kept');
  const drift = () => cli('status-brief', '--run', 'kept', '--target', 'HEAD').drift;
  assert.equal(drift().status, 'unknown-base');
  assert.throws(() => startRun('kept'), /Run already exists/);
  startRun('another');
  assert.match(context(), /Multiple local PolyForge runs/);
  const before = fs.readFileSync(legacy);
  fs.writeFileSync(checkpoint + '.lock', '');
  assert.throws(() => cli('recover', '--run', 'kept'), /Run is locked/);
  fs.unlinkSync(checkpoint + '.lock');
  fs.writeFileSync(legacy + '.lock', 'older writer');
  assert.throws(() => cli('recover', '--run', 'kept'), /Run is locked/);
  assert.equal(fs.existsSync(checkpoint + '.lock'), false);
  assert.equal(fs.readFileSync(legacy + '.lock', 'utf8'), 'older writer');
  fs.unlinkSync(legacy + '.lock');
  cli('recover', '--run', 'kept');
  assert.deepEqual(fs.readFileSync(legacy), before);
  const valid = fs.readFileSync(checkpoint);
  fs.writeFileSync(checkpoint, JSON.stringify({ ...JSON.parse(valid), revision: -1 }));
  assert.throws(() => cli('status', '--run', 'kept'), /checksum mismatch/);
  fs.writeFileSync(checkpoint, valid);
  git('worktree', 'remove', '--force', project);
  assert.deepEqual(fs.readFileSync(checkpoint), valid);
  add();
  cli('init', '--scope', 'project', '--stacks', 'adlc', '--harnesses', 'codex', '--hooks');
  assert.equal(cli('status', '--run', 'kept').runId, 'kept');
  assert.equal(cli('next', '--run', 'kept').runId, 'kept');
  assert.equal(drift().status, 'unknown-base');
  const other = path.join(project, '..', 'other');
  add(other);
  const copy = path.join(shared(other), 'runs/kept.json');
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  fs.copyFileSync(checkpoint, copy);
  const otherCli = nativeHookFixture(t, false, other).cli;
  assert.throws(() => otherCli('status', '--run', 'kept'), /Invalid checkpoint or project binding/);
  nativeHookFixture(t, false, main).startRun('kept');
  assert.ok(fs.existsSync(path.join(main, '.polyforge/local/runs/kept.json')));
});

test('linked confirmations survive removal and support legacy proposals and receipts', t => {
  const { project, shared, git, add } = worktree(t);
  const { cli, run, invoke } = personalDecision(t, undefined, {}, project);
  const pending = cli('decide', ...run, '--data', 'decision.json');
  const code = pending.confirm.split(' ').at(-1);
  const directory = path.join(shared(project), 'confirmations');
  const bytes = fs.readFileSync(path.join(directory, code + '.pending'));
  const result = invoke(pending.terminal.confirm.slice(1));
  assert.equal(result.status, 0, result.stderr);
  const receipt = path.join(directory, 'receipts', hash(bytes));
  git('worktree', 'remove', '--force', project);
  add();
  assert.equal(fs.readFileSync(receipt, 'utf8'), 'confirm');
  assert.equal(cli('confirmations')[0].status, 'confirmed');
  const legacy = path.join(project, '.polyforge/local/confirmations');
  fs.mkdirSync(path.dirname(legacy), { recursive: true });
  fs.renameSync(directory, legacy);
  assert.equal(cli('confirmations')[0].code, code);
  assert.equal(cli('confirmations')[0].status, 'confirmed');
  // A pre-upgrade proposal has no receipt yet. The old pinned runtime can
  // consume a reply from the updated dispatcher only in its original store.
  fs.unlinkSync(path.join(legacy, 'receipts', hash(bytes)));
  const reply = invoke([path.join(root, 'bin/polyforge.mjs'), 'confirm', code, '--project', project]);
  assert.equal(reply.status, 0, reply.stderr);
  assert.equal(fs.readFileSync(path.join(legacy, 'receipts', hash(bytes)), 'utf8'), 'confirm');
  assert.equal(fs.existsSync(receipt), false);
});

test('a nested project requires a private shared store and survives removal', t => {
  const { main, project, shared, git } = worktree(t);
  const child = path.join(project, 'packages', 'service');
  fs.mkdirSync(child, { recursive: true });
  const { startRun } = nativeHookFixture(t, false, child);
  const ignore = path.join(main, '.polyforge/local/.gitignore');
  fs.mkdirSync(path.dirname(ignore), { recursive: true });
  fs.writeFileSync(ignore, '');
  assert.throws(() => startRun('nested'), /does not ignore runtime files/);
  assert.equal(fs.existsSync(shared(child)), false);
  assert.equal(fs.readFileSync(ignore, 'utf8'), '');
  fs.writeFileSync(ignore, '*\r\n!.gitignore\r\n');
  startRun('nested');
  const file = path.join(shared(child), 'runs/nested.json');
  git('check-ignore', path.relative(main, file));
  git('worktree', 'remove', '--force', project);
  assert.equal(JSON.parse(fs.readFileSync(file)).project, child);
});

test('storage prune previews and removes only a completed run and its own confirmations', t => {
  const { project, shared, main, git } = worktree(t);
  const { cli, run, invoke } = personalDecision(t, undefined, {}, project);
  const decide = () => cli('decide', ...run, '--data', 'decision.json');
  const pending = decide();
  const reply = invoke(pending.terminal.confirm.slice(1));
  assert.equal(reply.status, 0, reply.stderr);
  decide();
  const directory = path.join(shared(project), 'confirmations');
  const bytes = JSON.stringify({ project, runId: 'other' });
  const unrelated = path.join(directory, hash(bytes).slice(0, 20) + '.pending');
  fs.writeFileSync(unrelated, bytes);
  git('worktree', 'remove', '--force', project);
  const storage = (...args) => {
    const result = invoke([path.join(root, 'bin/polyforge.mjs'), 'storage', ...args, '--project', main], { cwd: main });
    if (result.status !== 0) throw Error(result.stderr);
    return JSON.parse(result.stdout);
  };
  const [item] = storage('list');
  assert.equal(item.completed, true);
  assert.equal(item.present, false);
  assert.throws(() => storage('prune'), /requires --run/);
  const [plan] = storage('prune', '--dry-run');
  assert.equal(plan.files.length, 4);
  assert.equal(plan.files.filter(entry => entry.file.endsWith('.brief.json')).length, 1);
  assert.ok(plan.files.every(entry => fs.existsSync(entry.file)));
  const result = storage('prune', ...run);
  assert.deepEqual(result.files, plan.files);
  assert.ok(plan.files.every(entry => !fs.existsSync(entry.file)));
  assert.equal(fs.readFileSync(unrelated, 'utf8'), bytes);
  assert.deepEqual(storage('list'), []);
});
