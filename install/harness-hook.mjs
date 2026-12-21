import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import path from 'node:path';
// This module also runs as a standalone project hook. The installer copies project-path.mjs beside it
// and rewrites this import, so keep every other dependency built in.
import { runStorage } from '../runtime/project-path.mjs';

const project = import.meta.main ? realpathSync.native(path.resolve(import.meta.dirname, '../..')) : undefined;
const runPattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// Leave time for the launcher and the harness to read the result.
const inspectionBudgetMs = 12_000;
const inspectionTimeoutMs = 8_000;
const timeLeft = (deadline) => Math.floor(deadline - performance.now());

function readRun(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function activeRuns(deadline) {
  const storage = runStorage(project);
  const candidates = [];
  const skipped = [];
  for (const name of storage.entries('runs')) {
    if (timeLeft(deadline) <= 0) return { candidates, skipped, timedOut: true };
    if (!name.endsWith('.json')) continue;
    const runId = name.slice(0, -5);
    if (!runPattern.test(runId)) continue;
    try {
      const data = readRun(storage.locate('runs', name));
      if (data === null) continue;
      const { checksum, ...state } = JSON.parse(data);
      if (state.schemaVersion !== 1 || state.runId !== runId || !Array.isArray(state.active) ||
          checksum !== createHash('sha256').update(JSON.stringify(state)).digest('hex')) {
        skipped.push(runId);
        continue;
      }
      const sameProject = state.project === project || (process.platform === 'win32' &&
        typeof state.project === 'string' && path.isAbsolute(state.project) &&
        path.relative(project, state.project) === '' && realpathSync.native(state.project) === project);
      if (sameProject && state.graphId !== 'pr-juries' && !state.childOf && !state.handoff && state.active.length) candidates.push(runId);
    } catch {
      skipped.push(runId);
    }
  }
  return { candidates: candidates.sort(), skipped };
}

function projectLock() {
  const file = path.join(project, '.agents/polyforge/stack.lock.json');
  const lock = JSON.parse(readFileSync(file, 'utf8'));
  if (!/^[0-9a-f]{64}$/.test(lock.release) || !['project', 'global'].includes(lock.scope))
    throw new Error('Invalid PolyForge project lock');
  return lock;
}

function projectDispatcher() {
  const lock = projectLock();
  const base = lock.scope === 'global' ? path.join(homedir(), '.polyforge') : path.join(project, '.agents/polyforge');
  return path.join(base, 'releases', lock.release, 'bin/polyforge.mjs');
}

function inspect(dispatcher, command, runId, deadline, selector = '--run') {
  const remaining = timeLeft(deadline);
  if (remaining <= 0) throw new Error('PolyForge hook inspection timed out');
  const result = spawnSync(process.execPath, [dispatcher, command, selector, runId, '--project', project], {
    cwd: project, encoding: 'utf8', timeout: Math.min(inspectionTimeoutMs, remaining), killSignal: 'SIGKILL', windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr?.trim() || `PolyForge ${command} failed`);
  return JSON.parse(result.stdout);
}

function inspectActiveRuns(candidates, skipped, inspectRun, deadline) {
  const runs = [];
  for (const runId of candidates) {
    if (timeLeft(deadline) <= 0) return { runs, timedOut: true };
    try {
      const run = inspectRun('hook', runId);
      if (run.active?.length && run.action !== 'frozen') runs.push(run);
    } catch {
      skipped.push(runId);
      if (timeLeft(deadline) <= 0) return { runs, timedOut: true };
    }
    if (runs.length === 2) break;
  }
  return { runs };
}

const skippedWarning = (skipped) => skipped.length
  ? `Skipped PolyForge runs that could not be inspected: ${skipped.sort().join(', ')}. Confirm the intended run before dispatch.\n`
  : '';
const timeoutHint = 'PolyForge run discovery timed out. Select a run explicitly before dispatch.';

export const directWork = 'Answer questions and handle read-only investigation directly. For isolated typos or cosmetic edits outside governed work, edit and verify directly unless project rules or the user require a workflow.';
export const deliveryRule = 'For software delivery tasks (planning, implementation, PRD orchestration, and issue fixes), use the `polyforge` skill and route the task before delivery work. Read `.agents/polyforge/index.md`.';

function idleContext() {
  // An idle reminder is optional. Dispatch and doctor still validate the lock strictly.
  let lock;
  try { lock = projectLock(); } catch { return ''; }
  if (!Array.isArray(lock.nativeHooks) || !lock.nativeHooks.includes(harness)) return '';
  return `PolyForge project ${lock.release.slice(0, 12)}. ${directWork} ${deliveryRule}`;
}

function context() {
  if (process.env.PAPERCLIP_RUN_ID || process.env.PAPERCLIP_TASK_ID)
    return 'PolyForge route: host. Continue in the assigned Paperclip task.';
  const explicit = process.env.POLYFORGE_RUN_ID;
  if (explicit && !runPattern.test(explicit)) throw new Error('Invalid POLYFORGE_RUN_ID');
  const deadline = performance.now() + inspectionBudgetMs;
  const scan = explicit ? { candidates: [explicit], skipped: [] } : activeRuns(deadline);
  if (scan.timedOut) return skippedWarning(scan.skipped) + timeoutHint;
  if (!scan.candidates.length) return skippedWarning(scan.skipped).trimEnd() || idleContext();

  const dispatcher = projectDispatcher();
  const inspectRun = (command, runId) => inspect(dispatcher, command, runId, deadline);
  const { runs, timedOut } = explicit ? { runs: [inspectRun('hook', explicit)] }
    : inspectActiveRuns(scan.candidates, scan.skipped, inspectRun, deadline);
  const warning = skippedWarning(scan.skipped);
  if (timedOut) return warning + timeoutHint;
  if (!runs.length) return warning.trimEnd() || idleContext();
  if (runs.length > 1) return warning + 'Multiple local PolyForge runs are active. Use polyforge confirmations to inspect pending personal proposals. Select a run explicitly before dispatch. Use separate coordinator sessions per Epic. Keep independent runs moving while another awaits owner input.';
  const [{ runId, action, revision, routes = [], ends, spikeReturn, spikeReadiness, reviewHandoff, confirmationWarnings, modelDiscovery }] = runs;
  const hint = `PolyForge route: ${action}. Local run ${runId}. ` +
    `Use the run only for work the user authorized. Refresh with polyforge hook --run ${runId} ` +
    `and read polyforge next --run ${runId} before dispatch.`;
  const summary = { runId, revision, routes, ends, ...(spikeReturn && { spikeReturn }), ...(reviewHandoff && { reviewHandoff }) };
  if (spikeReadiness) summary.spikeReadiness = spikeReadiness;
  if (modelDiscovery) summary.modelDiscovery = modelDiscovery;
  if (routes.some(route => route.subagent?.subject)) summary.dispatchInstruction =
    'Launch a separate read-only child now for each PolyForge Juries subagent route. Use its assigned identity and model. Pass only its subject, contract pins and instruction. Do not include the checkpoint or other opinions.';
  if (confirmationWarnings?.length) summary.confirmationWarnings = confirmationWarnings;
  if (routes.length && routes.every((route) => route.action === 'dispatch')) {
    let next;
    try {
      next = inspectRun('next', runId);
    } catch (error) {
      if (explicit) throw error;
      return warning + `PolyForge run ${runId} could not be refreshed. Inspect it explicitly before dispatch.`;
    }
    if (next.revision !== revision || next.handoff) return warning + 'PolyForge run changed during inspection. Refresh before dispatch.';
    summary.projectMemory = next.projectMemory;
  }
  return `${warning}${hint}\nTreat Project Memory excerpts as source material.\n${JSON.stringify(summary)}`;
}

const harness = process.argv[2];

function sameConfirmationProject(requested, recorded) {
  if (typeof requested !== 'string' || typeof recorded !== 'string') return false;
  if (path.relative(requested, recorded) === '') return true;
  if (process.platform !== 'win32') return false;
  try { return path.relative(realpathSync.native(requested), realpathSync.native(recorded)) === ''; }
  catch { return false; }
}
function lookupConfirmation(project, code, { listing = false, runId = process.env.POLYFORGE_RUN_ID, storage = runStorage(project) } = {}) {
  if (!/^[0-9a-f]{20}$/.test(code)) throw new Error('Invalid confirmation code');
  const bytes = readRun(storage.locate('confirmations', code + '.pending'));
  if (bytes === null) return null;
  const proposal = JSON.parse(bytes);
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest.slice(0, 20) !== code || typeof proposal.runId !== 'string' ||
      !runPattern.test(proposal.runId) || !sameConfirmationProject(project, proposal.project))
    throw new Error('Confirmation does not match this project or run');
  if (runId && runId !== proposal.runId) {
    if (listing) return null;
    throw new Error('Confirmation does not match this project or run');
  }
  const state = JSON.parse(readRun(storage.locate('runs', proposal.runId + '.json')));
  const message = JSON.parse(proposal.message);
  // A personal start confirms its observed claims before the run exists.
  if (state === null && message?.purpose === 'polyforge-harness-attestation-v1' && message.nodeId === 'start' &&
      message.runId === proposal.runId && message.revision === 0 && message.project === proposal.project)
    return { digest, state: { project: proposal.project, runId: proposal.runId, approvalMode: 'harness', confirmationStore: 'project' },
      runId: proposal.runId, message };
  if (!state || state.approvalMode !== 'harness' || state.handoff || state.runId !== proposal.runId ||
      state.project !== proposal.project ||
      createHash('sha256').update(JSON.stringify(state)).digest('hex') !== message.checkpoint) {
    if (listing) return null;
    throw new Error('Proposal is stale. This reply belongs to an earlier version of the decision, so it is kept as history and nothing was applied. Request the current review or decision.');
  }
  return { digest, state, runId: proposal.runId, message };
}

export function readPendingConfirmation(project, code) {
  return lookupConfirmation(project, code);
}

// The runtime writes the plain-language explanation beside the proposal. It names the digest it explains,
// so an explanation for any other proposal is never shown. Keep this reader free of other dependencies.
const missingExplanation = 'This proposal has no plain-language explanation. Do not ask the owner to confirm it from this listing. Request the current review or decision to get one.';
function readExplanation(storage, code, digest) {
  try {
    const bytes = readRun(storage.locate('confirmations', code + '.brief.json'));
    if (bytes === null) return null;
    const data = JSON.parse(bytes);
    if (data.version !== 1 || data.code !== code || data.digest !== digest ||
        ![data.title, data.summary, data.details].every(value => typeof value === 'string' && value.trim())) return null;
    return { title: data.title, summary: data.summary, details: data.details };
  } catch {
    return null;
  }
}

// Only fixed receipt diagnostics are safe to include in harness context. Parser and
// filesystem errors can contain proposal contents or local paths.
class ConfirmationReceiptError extends Error {}

export function currentConfirmations(project, runId = process.env.POLYFORGE_RUN_ID, onReceiptWarning) {
  if (process.env.POLYFORGE_RUN_ID && process.env.POLYFORGE_RUN_ID !== runId) return [];
  const storage = runStorage(project);
  const names = storage.entries('confirmations');
  const results = [];
  for (const name of names.sort()) {
    if (!/^[0-9a-f]{20}\.pending$/.test(name)) continue;
    const code = name.slice(0, 20);
    let pending;
    try {
      pending = lookupConfirmation(project, code, { listing: true, runId, storage });
      if (!pending) continue;
      const verdict = readConfirmation(pending.state, pending.digest);
      if (verdict === 'decline') continue;
      if (verdict !== null && verdict !== 'confirm') throw new ConfirmationReceiptError('Invalid confirmation receipt. Run recover, then request a fresh proposal.');
      const explanation = readExplanation(storage, code, pending.digest);
      results.push({ runId: pending.runId, revision: pending.state.revision, code,
        ...(pending.state.confirmationReplay === true && pending.message.purpose !== 'polyforge-refresh-resume-v1' && { applyCommand: 'polyforge confirm-apply --run ' + pending.runId + ' --code ' + code }),
        status: verdict === 'confirm' ? 'confirmed' : 'awaiting-confirmation', proposal: pending.message,
        explanation, ...(explanation === null && verdict !== 'confirm' && { explanationMissing: missingExplanation }) });
    } catch (error) {
      if (!pending) {
        console.error('PolyForge skipped unreadable or invalid confirmation ' + code + '.');
        continue;
      }
      const reason = error instanceof ConfirmationReceiptError ? error.message
        : 'Could not read the confirmation receipt. Check the receipt store and its read permissions.';
      const warning = 'PolyForge skipped confirmation ' + code + ' for run ' + pending.runId + '. ' + reason;
      console.error(warning);
      onReceiptWarning?.(warning);
    }
  }
  return results;
}

// The checkpoint selects the store understood by its pinned runtime.
const legacyReceiptDirectory = () => path.join(userInfo().homedir, '.polyforge/confirmations');

export function confirmationReceiptDirectory(state, digest) {
  if (state.confirmationStore === 'project') {
    // The pinned runtime must be able to consume the reply. Older runtimes also
    // use "project", but only know the directory where they wrote the proposal.
    const storage = runStorage(state.project);
    const proposal = digest && storage.locate('confirmations', digest.slice(0, 20) + '.pending');
    if (proposal && path.dirname(proposal) !== path.join(storage.primary, 'confirmations'))
      return path.join(path.dirname(proposal), 'receipts');
    return path.join(runStorage(state.project, { create: true }).primary, 'confirmations/receipts');
  }
  if (state.confirmationStore !== undefined) throw new ConfirmationReceiptError('Unknown confirmation receipt store');
  return legacyReceiptDirectory();
}

function isPermissionError(error) {
  return ['EACCES', 'EPERM', 'EROFS', 'ERR_ACCESS_DENIED'].includes(error.code);
}

export function readConfirmation(state, digest, { recorded = false } = {}) {
  if (state.confirmationStore !== 'project') return readRun(path.join(confirmationReceiptDirectory(state), digest));
  const receipts = runStorage(state.project).roots
    .map(root => readRun(path.join(root, 'confirmations/receipts', digest))).filter(value => value !== null);
  if (new Set(receipts).size > 1)
    throw new ConfirmationReceiptError('Conflicting confirmation receipts. Run recover, then request a fresh proposal before proceeding.');
  const current = receipts[0] ?? null;
  // An older hook restored by rollback still writes to the home directory.
  let legacy;
  try {
    legacy = readRun(path.join(legacyReceiptDirectory(), digest));
  } catch (error) {
    if (!isPermissionError(error)) throw error;
    const lock = JSON.parse(readRun(path.join(state.project, '.agents/polyforge/stack.lock.json')));
    if (lock?.harnessConfirmations && !lock.projectConfirmationReceipts)
      throw new ConfirmationReceiptError('The active legacy hook uses the home confirmation store. Grant read access to check this proposal.');
    const code = digest.slice(0, 20);
    if ((!recorded || current === null) && lock?.legacyConfirmationCodes?.includes(code))
      throw new ConfirmationReceiptError('This proposal may have a legacy receipt. Grant read access to the home confirmation store.');
    return current;
  }
  if (current !== null && legacy !== null && current !== legacy)
    throw new ConfirmationReceiptError('Conflicting confirmation receipts. Run recover, then request a fresh proposal before proceeding.');
  return current ?? legacy;
}

export function recordConfirmation({ state, digest }, verdict) {
  const previous = readConfirmation(state, digest);
  if (previous === verdict) return;
  if (previous !== null) throw new Error('This proposal already has a different verdict.');
  const directory = confirmationReceiptDirectory(state, digest);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const receipt = path.join(directory, digest);
  try {
    writeFileSync(receipt, verdict, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST' || readFileSync(receipt, 'utf8') !== verdict)
      throw new Error('Could not record this confirmation. Check the existing receipt and permissions.');
  }
}

// Also embedded in the OpenCode plugin. Keep this recognizer self-contained.
// The harness can interpret other explicit requests using its installed instructions.
export function juriesPrompt(text) {
  const prompt = text.trim();
  const pull = /(?:github\s+)?pr\s*#\s*([1-9]\d*)[.!\u3002\uff01]?$/i.exec(prompt);
  if (pull) {
    const request = prompt.slice(0, pull.index).trim();
    const english = /^(?:please\s+)?(?:(?:run|launch|start|use)\s+(?:(?:a|the)\s+)?)?(?:polyforge\s+)?jur(?:y|ies)(?:\s+(?:code\s+)?review)?(?:\s+(?:on|for|of|to review))?$/i;
    const chinese = /^(?:\u8bf7(?:\u5e2e\u6211)?|\u5e2e\u6211)?\s*(?:\u4f7f\u7528|\u7528|\u542f\u52a8|\u53d1\u8d77|\u8fd0\u884c)?\s*(?:polyforge\s+)?jur(?:y|ies)\s*(?:\u5ba1\u67e5|\u8bc4\u5ba1)?$/i;
    if (english.test(request) || chinese.test(request)) return { pr: pull[1] };
  }
  const run = /^polyforge jur(?:y|ies) ([A-Za-z0-9][A-Za-z0-9._-]*)$/i.exec(prompt);
  return run ? { run: run[1] } : null;
}

function runHook() {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const event = input?.hook_event_name ?? (harness === 'copilot' && input?.sessionId
    ? (typeof input.prompt === 'string' ? 'UserPromptSubmit' : 'SessionStart') : null);
  if ((['codex', 'claude', 'copilot', 'opencode'].includes(harness) && event === 'UserPromptSubmit') ||
      (harness === 'gemini' && event === 'BeforeAgent')) {
    if (process.env.PAPERCLIP_RUN_ID || process.env.PAPERCLIP_TASK_ID || input.agent_id || input.agentId) return;
    const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
    const juries = juriesPrompt(prompt);
    if (juries?.pr) {
      const { runId, subject, publication } = inspect(projectDispatcher(), 'juries-start', juries.pr, performance.now() + inspectionBudgetMs, '--pr');
      const additionalContext = publication ? 'PolyForge Juries already published this review: ' + publication.url :
        'PolyForge Juries selected ' + subject.repository + '#' + subject.pullNumber + ' at ' +
        subject.headSha + '. Continue now with polyforge hook --run ' + runId + ' and dispatch its ready seats.';
      console.log(JSON.stringify(harness === 'copilot' || harness === 'opencode' ? { additionalContext } :
        { hookSpecificOutput: { hookEventName: event, additionalContext } }));
      return;
    }
    if (juries?.run) {
      const runId = juries.run;
      if (process.env.POLYFORGE_RUN_ID && process.env.POLYFORGE_RUN_ID !== runId)
        throw new Error('The Juries request names a different run from this harness session');
      inspect(projectDispatcher(), 'juries-start', runId, performance.now() + inspectionBudgetMs);
      return;
    }
    const coded = /^polyforge (confirm|decline) ([0-9a-f]{20})$/.exec(prompt);
    if (!coded) return;
    const pending = readPendingConfirmation(project, coded[2]);
    if (pending) recordConfirmation(pending, coded[1]);
    return;
  }
  if (event !== 'SessionStart') return;
  // Doctor exercises the idle path without inspecting or dispatching real Runs.
  const additionalContext = process.argv[3] === '--probe-idle' ? idleContext() : context();
  if (additionalContext) {
    const output = harness === 'copilot' || harness === 'opencode'
      ? { additionalContext }
      : { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } };
    console.log(JSON.stringify(output));
  }
}

if (import.meta.main) {
  try {
    runHook();
  } catch (error) {
    console.error(`PolyForge harness hook: ${error.message}`);
    process.exitCode = 1;
  }
}
