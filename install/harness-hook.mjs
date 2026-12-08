import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import path from 'node:path';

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
  const directory = path.join(project, '.polyforge/local/runs');
  const candidates = [];
  const skipped = [];
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return { candidates, skipped };
    throw error;
  }
  for (const file of entries) {
    if (timeLeft(deadline) <= 0) return { candidates, skipped, timedOut: true };
    if (!file.isFile() || !file.name.endsWith('.json')) continue;
    const runId = file.name.slice(0, -5);
    if (!runPattern.test(runId)) continue;
    try {
      const data = readRun(path.join(directory, file.name));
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
      if (sameProject && !state.childOf && !state.handoff && state.active.length) candidates.push(runId);
    } catch {
      skipped.push(runId);
    }
  }
  return { candidates: candidates.sort(), skipped };
}

function projectDispatcher() {
  const lock = JSON.parse(readFileSync(path.join(project, '.agents/polyforge/stack.lock.json'), 'utf8'));
  if (!/^[0-9a-f]{64}$/.test(lock.release) || !['project', 'global'].includes(lock.scope))
    throw new Error('Invalid PolyForge project lock');
  const base = lock.scope === 'global' ? path.join(homedir(), '.polyforge') : path.join(project, '.agents/polyforge');
  return path.join(base, 'releases', lock.release, 'bin/polyforge.mjs');
}

function inspect(dispatcher, command, runId, deadline) {
  const remaining = timeLeft(deadline);
  if (remaining <= 0) throw new Error('PolyForge hook inspection timed out');
  const result = spawnSync(process.execPath, [dispatcher, command, '--run', runId, '--project', project], {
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

function context() {
  if (process.env.PAPERCLIP_RUN_ID || process.env.PAPERCLIP_TASK_ID)
    return 'PolyForge route: host. Continue in the assigned Paperclip task.';
  const explicit = process.env.POLYFORGE_RUN_ID;
  if (explicit && !runPattern.test(explicit)) throw new Error('Invalid POLYFORGE_RUN_ID');
  const deadline = performance.now() + inspectionBudgetMs;
  const scan = explicit ? { candidates: [explicit], skipped: [] } : activeRuns(deadline);
  if (scan.timedOut) return skippedWarning(scan.skipped) + timeoutHint;
  if (!scan.candidates.length) return skippedWarning(scan.skipped).trimEnd();

  const dispatcher = projectDispatcher();
  const inspectRun = (command, runId) => inspect(dispatcher, command, runId, deadline);
  const { runs, timedOut } = explicit ? { runs: [inspectRun('hook', explicit)] }
    : inspectActiveRuns(scan.candidates, scan.skipped, inspectRun, deadline);
  const warning = skippedWarning(scan.skipped);
  if (timedOut) return warning + timeoutHint;
  if (!runs.length) return warning.trimEnd();
  if (runs.length > 1) return warning + 'Multiple local PolyForge runs are active. Select a run explicitly before dispatch.';
  const [{ runId, action, revision, routes = [], ends }] = runs;
  const hint = `PolyForge route: ${action}. Local run ${runId}. ` +
    `Use the run only for work the user authorized. Refresh with polyforge hook --run ${runId} ` +
    `and read polyforge next --run ${runId} before dispatch.`;
  const summary = { runId, revision, routes, ends };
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

// Consume the previous turn's offers together. Concurrent submissions for the next turn
// can start a new file as soon as the rename succeeds.
function takeChatOffers(chat) {
  if (!chat) return [];
  const file = path.join(project, '.polyforge/local/confirmations/chats', chat);
  if (!existsSync(file)) return [];
  const taken = file + '.' + randomUUID();
  try {
    renameSync(file, taken);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  try {
    const codes = readFileSync(taken, 'utf8').trimEnd().split('\n');
    if (codes.some((code) => !/^[0-9a-f]{20}$/.test(code))) throw new Error('Invalid pending chat proposal');
    return [...new Set(codes)];
  } finally {
    unlinkSync(taken);
  }
}

// This module also runs as a standalone project hook. Keep its dependencies built in.
export function readPendingConfirmation(project, code) {
  if (!/^[0-9a-f]{20}$/.test(code)) throw new Error('Invalid confirmation code');
  const bytes = readRun(path.join(project, '.polyforge/local/confirmations', code + '.pending'));
  if (bytes === null) return null;
  const proposal = JSON.parse(bytes);
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest.slice(0, 20) !== code || typeof proposal.runId !== 'string' ||
      !runPattern.test(proposal.runId) || path.relative(project, proposal.project) !== '' ||
      (process.env.POLYFORGE_RUN_ID && process.env.POLYFORGE_RUN_ID !== proposal.runId))
    throw new Error('Confirmation does not match this project or run');
  const state = JSON.parse(readRun(path.join(project, '.polyforge/local/runs', proposal.runId + '.json')));
  const message = JSON.parse(proposal.message);
  if (!state || state.approvalMode !== 'harness' || state.handoff || state.runId !== proposal.runId ||
      state.project !== proposal.project ||
      createHash('sha256').update(JSON.stringify(state)).digest('hex') !== message.checkpoint)
    throw new Error('Proposal is stale. Request the current review or decision.');
  return { digest, state, runId: proposal.runId };
}

// The checkpoint selects the store understood by its pinned runtime.
const legacyReceiptDirectory = () => path.join(userInfo().homedir, '.polyforge/confirmations');

export function confirmationReceiptDirectory(state) {
  if (state.confirmationStore === 'project') return path.join(state.project, '.polyforge/local/confirmations/receipts');
  if (state.confirmationStore !== undefined) throw new Error('Unknown confirmation receipt store');
  return legacyReceiptDirectory();
}

function isPermissionError(error) {
  return ['EACCES', 'EPERM', 'EROFS', 'ERR_ACCESS_DENIED'].includes(error.code);
}

export function readConfirmation(state, digest) {
  const current = readRun(path.join(confirmationReceiptDirectory(state), digest));
  // An older hook restored by rollback still writes to the home directory.
  if (current !== null || state.confirmationStore !== 'project') return current;
  try {
    return readRun(path.join(legacyReceiptDirectory(), digest));
  } catch (error) {
    if (!isPermissionError(error)) throw error;
    return null;
  }
}

export function recordConfirmation({ state, digest }, verdict) {
  const previous = readConfirmation(state, digest);
  if (previous === verdict) return;
  if (previous !== null) throw new Error('This proposal already has a different verdict.');
  const directory = confirmationReceiptDirectory(state);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const receipt = path.join(directory, digest);
  try {
    writeFileSync(receipt, verdict, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST' || readFileSync(receipt, 'utf8') !== verdict)
      throw new Error('Could not record this confirmation. Check the existing receipt and permissions.');
  }
}

function runHook() {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const session = input.session_id ?? input.sessionId;
  const chat = typeof session === 'string' && session && createHash('sha256').update(harness + ':' + session).digest('hex');
  const event = input?.hook_event_name ?? (harness === 'copilot' && input?.sessionId
    ? (typeof input.prompt === 'string' ? 'UserPromptSubmit' : 'SessionStart') : null);
  if ((['codex', 'claude', 'copilot', 'opencode'].includes(harness) && event === 'UserPromptSubmit') ||
      (harness === 'gemini' && event === 'BeforeAgent')) {
    if (process.env.PAPERCLIP_RUN_ID || process.env.PAPERCLIP_TASK_ID || input.agent_id || input.agentId) return;
    if (harness === 'codex' && chat) {
      const sessions = path.join(project, '.polyforge/local/confirmations/sessions');
      try {
        mkdirSync(sessions, { recursive: true, mode: 0o700 });
        writeFileSync(path.join(sessions, chat), '', { mode: 0o600 });
      } catch (error) {
        if (!isPermissionError(error)) throw error;
      }
    }
    const offers = takeChatOffers(chat);
    const text = typeof input.prompt === 'string' ? input.prompt.trim() : '';
    const coded = /^polyforge (confirm|decline) ([0-9a-f]{20})$/.exec(text);
    const short = text === '\u786e\u8ba4' ? 'confirm' : text === '\u62d2\u7edd' ? 'decline' : undefined;
    if (!coded && (!short || !offers.length)) return;
    if (short && offers.length > 1)
      throw new Error('Multiple proposals were shown in this chat. Ask which one the user meant and present it again.');
    const verdict = coded?.[1] ?? short;
    const pending = readPendingConfirmation(project, coded?.[2] ?? offers[0]);
    if (pending) recordConfirmation(pending, verdict);
    return;
  }
  if (event !== 'SessionStart') return;
  const replyHint = chat && !input.agent_id && !input.agentId && !process.env.PAPERCLIP_RUN_ID && !process.env.PAPERCLIP_TASK_ID
    ? 'For personal PolyForge review and decide commands in this chat, pass --reply-context ' + chat + ' so the user can answer in chat.'
    : '';
  const additionalContext = [replyHint, context()].filter(Boolean).join('\n');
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
