import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import path from 'node:path';
// This module also runs as a standalone project hook. The installer copies project-path.mjs beside it
// and rewrites this import, so keep every other dependency built in.
import { runStorage } from '../runtime/project-path.mjs';

const project = import.meta.main ? realpathSync.native(path.resolve(import.meta.dirname, '../..')) : undefined;
const runPattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const stripBom = (text) => (typeof text === 'string' ? text.replace(/^\uFEFF/, '') : text);
const enforcementModes = new Set(['warn', 'block', 'off']);
const readOnlyTools = new Set([
  'Read', 'Grep', 'Glob', 'LS', 'WebSearch', 'WebFetch', 'TodoRead', 'TodoWrite',
  'NotebookRead', 'TaskList', 'TaskGet', 'AskUserQuestion',
  'view_file', 'list_dir', 'find_by_name', 'grep_search', 'read_file',
]);
const editTools = new Set([
  'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'apply_patch',
  'edit_file', 'write_file', 'create_file', 'replace_file_content',
  'multi_replace_file_content', 'write_to_file',
]);
const shellTools = new Set(['Bash', 'bash', 'PowerShell', 'shell', 'execute', 'run_command', 'Terminal']);
const protectedPath = /(?:^|\/)(?:\.polyforge|\.agents|\.claude|\.codex|\.gemini|\.opencode|\.github|\.git)(?:\/|$)/i;
const gitCommitPattern = /(?:^|[;&|(\n])\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*git\b(?:\s+(?:-C|-c)\s+\S+|\s+--?[A-Za-z0-9-]+(?:=\S+)?)*\s+commit\b/;
const ghPrCreatePattern = /(?:^|[;&|(\n])\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*gh\b[^\n;&|]*\bpr\s+create\b/;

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

function activeRuns(deadline, proj = project) {
  const storage = runStorage(proj);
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
      const { checksum, ...state } = JSON.parse(stripBom(data));
      if (state.schemaVersion !== 1 || state.runId !== runId || !Array.isArray(state.active) ||
          checksum !== createHash('sha256').update(JSON.stringify(state)).digest('hex')) {
        skipped.push(runId);
        continue;
      }
      const sameProject = state.project === proj || (process.platform === 'win32' &&
        typeof state.project === 'string' && path.isAbsolute(state.project) &&
        path.relative(proj, state.project) === '' && realpathSync.native(state.project) === proj);
      if (sameProject && state.graphId !== 'pr-juries' && !state.childOf && !state.handoff && state.active.length) candidates.push(runId);
    } catch {
      skipped.push(runId);
    }
  }
  return { candidates: candidates.sort(), skipped };
}

function projectLock(proj = project) {
  const file = path.join(proj, '.agents/polyforge/stack.lock.json');
  const lock = JSON.parse(stripBom(readFileSync(file, 'utf8')));
  if (!/^[0-9a-f]{64}$/.test(lock.release) || !['project', 'global'].includes(lock.scope))
    throw new Error('Invalid PolyForge project lock');
  return lock;
}

function projectDispatcher(proj = project) {
  const lock = projectLock(proj);
  const base = lock.scope === 'global' ? path.join(homedir(), '.polyforge') : path.join(proj, '.agents/polyforge');
  return path.join(base, 'releases', lock.release, 'bin/polyforge.mjs');
}

export function readEnforcementMode(proj = project, env = process.env) {
  const fromEnv = env?.POLYFORGE_ENFORCEMENT_MODE;
  if (typeof fromEnv === 'string' && enforcementModes.has(fromEnv)) return fromEnv;
  if (proj) {
    try {
      const raw = readRun(path.join(proj, '.agents/polyforge/routing.json'));
      if (raw !== null) {
        const parsed = JSON.parse(stripBom(raw));
        if (typeof parsed?.enforcementMode === 'string' && enforcementModes.has(parsed.enforcementMode))
          return parsed.enforcementMode;
      }
    } catch {
      // Ignore unreadable routing.json and fall back to default mode.
    }
  }
  return 'warn';
}

function hasProjectLock(proj) {
  try {
    return readRun(path.join(proj, '.agents/polyforge/stack.lock.json')) !== null;
  } catch {
    return false;
  }
}

function appendHookEvent(proj, event) {
  if (!proj) return;
  try {
    const storage = runStorage(proj, { create: true });
    const file = path.join(storage.primary, 'hook-events.jsonl');
    if (process.permission && !process.permission.has('fs.write', file)) return;
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(file, JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n', 'utf8');
  } catch {
    // Audit logging is best-effort and must never fail under read-only or permission modes.
  }
}

function readValidRunState(proj, runId) {
  if (!runPattern.test(runId)) return null;
  try {
    const storage = runStorage(proj);
    const raw = readRun(storage.locate('runs', runId + '.json'));
    if (raw === null) return null;
    const { checksum, ...state } = JSON.parse(stripBom(raw));
    if (state.schemaVersion !== 1 || state.runId !== runId || !Array.isArray(state.active) ||
        checksum !== createHash('sha256').update(JSON.stringify(state)).digest('hex')) return null;
    if (!sameConfirmationProject(proj, state.project)) return null;
    return state;
  } catch {
    return null;
  }
}

export function hasActiveExemption(proj = project) {
  if (!proj) return null;
  try {
    const storage = runStorage(proj);
    const now = Date.now();
    for (const name of storage.entries('exemptions').sort()) {
      if (!name.endsWith('.json')) continue;
      try {
        const raw = readRun(storage.locate('exemptions', name));
        if (raw === null) continue;
        const entry = JSON.parse(stripBom(raw));
        if (!entry || typeof entry !== 'object') continue;
        if (!sameConfirmationProject(proj, entry.project)) continue;
        if (typeof entry.reason !== 'string' || !entry.reason.trim()) continue;
        if (entry.expiresAt !== undefined) {
          const expires = Date.parse(entry.expiresAt);
          if (!Number.isFinite(expires) || expires <= now) continue;
        }
        return { file: name, reason: entry.reason.trim(), expiresAt: entry.expiresAt };
      } catch {
        continue;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function isExemptPath(filePath, proj) {
  if (typeof filePath !== 'string' || !filePath.trim()) return false;
  if (!proj) return false;
  let target = path.resolve(proj, filePath.trim());
  const missing = [];
  while (true) {
    try {
      target = path.join(realpathSync.native(target), ...missing);
      break;
    } catch (error) {
      const parent = path.dirname(target);
      if (error.code !== 'ENOENT' || parent === target) return false;
      missing.unshift(path.basename(target));
      target = parent;
    }
  }
  const rel = path.relative(realpathSync.native(proj), target).replaceAll('\\', '/');
  if (!rel || rel === '..' || rel.startsWith('../') || path.isAbsolute(rel) || protectedPath.test(rel)) return false;
  return rel.startsWith('docs/') || /^polyforge-inputs\/[^/]+\.json$/i.test(rel) || /\.md$/i.test(rel);
}

function extractEditPaths(toolName, toolInput) {
  const paths = [];
  if (toolInput && typeof toolInput === 'object') {
    for (const key of ['file_path', 'path', 'filePath', 'notebook_path', 'TargetFile']) {
      if (typeof toolInput[key] === 'string' && toolInput[key].trim()) paths.push(toolInput[key].trim());
    }
    if (Array.isArray(toolInput.files)) {
      for (const item of toolInput.files) {
        if (typeof item === 'string' && item.trim()) paths.push(item.trim());
        else if (item && typeof item === 'object') {
          const p = item.file_path ?? item.path ?? item.filePath;
          if (typeof p === 'string' && p.trim()) paths.push(p.trim());
        }
      }
    }
  }
  if (toolName === 'apply_patch') {
    const patch = typeof toolInput === 'string' ? toolInput
      : typeof toolInput?.patch === 'string' ? toolInput.patch
        : typeof toolInput?.input === 'string' ? toolInput.input : '';
    for (const match of patch.matchAll(/^\*\*\* (?:Update|Add|Delete) File:\s*(.+)$|^\*\*\* Move to:\s*(.+)$/gm)) {
      const target = (match[1] ?? match[2] ?? '').trim();
      if (target) paths.push(target);
    }
  }
  return paths;
}

// PowerShell also ends a string at typographic double quotes, so those are rejected too.
const workflowCommand = /^polyforge (?:quick-start|start|hook|next|status|list|confirmations|confirm-apply|confirm|decline|import-baseline)(?: (?:[a-zA-Z0-9_./:@+=,-]+|"[^"\u201c\u201d\u201e\x60$!%\\\r\n]*"))+$/;

function launchesWorkflow(command, proj) {
  if (workflowCommand.test(command)) return true;
  // The runtime's confirmation commands name this Node executable by its absolute path.
  // A path must not end in a backslash: Bash would read \" as an escaped quote and run what follows.
  const match = /^(?:& )?(?:"([^"\u201c\u201d\u201e\x60$!%\r\n]+)"|([a-zA-Z0-9_./:\\-]+)) (?:"([^"\u201c\u201d\u201e\x60$!%\r\n]+)"|([a-zA-Z0-9_./:\\-]+)) (.+)$/.exec(command);
  if (!match || !proj || !workflowCommand.test('polyforge ' + match[5])) return false;
  if (match.slice(1, 5).some(part => part?.endsWith('\\'))) return false;
  try {
    const node = match[1] ?? match[2];
    if (!/^node(?:\.exe)?$/.test(node) && !(path.isAbsolute(node) &&
        realpathSync.native(node) === realpathSync.native(process.execPath))) return false;
    return realpathSync.native(path.resolve(proj, match[3] ?? match[4])) === realpathSync.native(projectDispatcher(proj));
  } catch {
    return false;
  }
}

export function classifyPreToolUse(input, proj = project) {
  const toolName = String(input?.tool_name ?? input?.toolName ?? '').trim();
  if (!toolName || readOnlyTools.has(toolName)) return null;
  const toolInput = input?.tool_input ?? input?.toolInput ?? {};
  if (editTools.has(toolName)) {
    const targets = extractEditPaths(toolName, toolInput);
    if (!targets.length) return { kind: 'source-edit', target: toolName };
    const nonExempt = targets.filter(target => !isExemptPath(target, proj));
    if (!nonExempt.length) return null;
    return { kind: 'source-edit', target: nonExempt[0] };
  }
  if (shellTools.has(toolName)) {
    const rawCommand = toolInput?.command ?? toolInput?.CommandLine ?? toolInput?.cmd ?? '';
    const command = Array.isArray(rawCommand) ? rawCommand.join(' ') : String(rawCommand);
    if (gitCommitPattern.test(command)) return { kind: 'git-commit', target: 'git commit' };
    if (ghPrCreatePattern.test(command)) return { kind: 'pr-create', target: 'gh pr create' };
    // Only recognize simple commands here. A shell expression can execute arbitrary code.
    if (launchesWorkflow(command, proj)) return null;
    if (/^[a-zA-Z0-9_./:@+=, -]+$/.test(command) && /^git (?:status|diff|log|show|rev-parse)(?: |$)/.test(command)
        && !/(?:^|\s)(?:--output|--ext-diff|--textconv)(?:[=\s]|$)/.test(command)) return null;
    return { kind: 'shell-command', target: toolName };
  }
  return null;
}

function findActiveRunStates(proj, env, deadline) {
  const explicit = env?.POLYFORGE_RUN_ID;
  if (explicit) {
    if (!runPattern.test(explicit)) return [];
    const state = readValidRunState(proj, explicit);
    return state && !state.handoff && state.active.length ? [state] : [];
  }
  const scan = activeRuns(deadline, proj);
  return scan.candidates.map(runId => readValidRunState(proj, runId)).filter(Boolean);
}

export function handlePreToolUse(input, proj = project, opts = {}) {
  const env = opts.env ?? process.env;
  const activeHarness = opts.harness ?? harness;
  if (env.PAPERCLIP_RUN_ID || env.PAPERCLIP_TASK_ID || input?.agent_id || input?.agentId) return null;
  if (!proj || !hasProjectLock(proj)) return null;
  const mode = readEnforcementMode(proj, env);
  if (mode === 'off') return null;
  const classification = classifyPreToolUse(input, proj);
  if (!classification) return null;
  const deadline = performance.now() + inspectionBudgetMs;
  const active = findActiveRunStates(proj, env, deadline);
  if (active.length > 0) return null;
  const exemption = hasActiveExemption(proj);
  if (exemption) {
    appendHookEvent(proj, {
      event: 'PreToolUse',
      harness: activeHarness,
      mode,
      action: 'exempt',
      kind: classification.kind,
      target: classification.target,
      reason: exemption.reason,
    });
    return null;
  }
  const message =
    `PolyForge (${mode}): No active workflow run for ${classification.kind} (${classification.target}). ` +
    'Start one with: polyforge quick-start --request "<summary>" --project . ' +
    '(or polyforge start --stack adlc --graph request-triage --mode manual --inputs polyforge-inputs/<name>.json). ' +
    'For a small documented change, ask the project owner to record an exemption outside the harness.';
  appendHookEvent(proj, {
    event: 'PreToolUse',
    harness: activeHarness,
    mode,
    action: mode === 'block' ? 'deny' : 'warn',
    kind: classification.kind,
    target: classification.target,
  });
  if (mode === 'block') {
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: message,
      },
    };
  }
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      additionalContext: message,
    },
  };
}

function isAtHumanGate(proj, state, deadline) {
  if (state.handoff) return true;
  try {
    const confirmations = currentConfirmations(proj, state.runId);
    if (confirmations.some(item => item.status === 'awaiting-confirmation')) return true;
  } catch {
    // Continue to hook check or fallback.
  }
  try {
    const hook = inspect(projectDispatcher(proj), 'hook', state.runId, deadline, '--run', proj);
    const humanWaits = new Set(['wait-human', 'wait-juries-start', 'wait-confirmation', 'wait-seat', 'wait-merge-queue']);
    if (humanWaits.has(hook?.action) ||
        (hook?.routes?.length && hook.routes.every(route => humanWaits.has(route.action)))) return true;
  } catch {
    // When no release is installed or hook inspection is unavailable, rely on local checkpoint and confirmation state.
  }
  return false;
}

export function handleStop(input, proj = project, opts = {}) {
  const env = opts.env ?? process.env;
  const activeHarness = opts.harness ?? harness;
  if (env.PAPERCLIP_RUN_ID || env.PAPERCLIP_TASK_ID || input?.agent_id || input?.agentId) return null;
  if (input?.stop_hook_active === true) return null;
  if (!proj || !hasProjectLock(proj)) return null;
  const mode = readEnforcementMode(proj, env);
  if (mode === 'off') return null;
  const deadline = performance.now() + inspectionBudgetMs;
  const active = findActiveRunStates(proj, env, deadline);
  if (!active.length) return null;
  const pending = active.find(state => state.active.length > 0 && !isAtHumanGate(proj, state, deadline));
  if (!pending) return null;
  const message =
    `PolyForge (${mode}): Active run ${pending.runId} still has pending step(s): ${pending.active.join(', ')}. ` +
    `Refresh with: polyforge hook --run ${pending.runId} and read: polyforge next --run ${pending.runId} before stopping.`;
  appendHookEvent(proj, {
    event: 'Stop',
    harness: activeHarness,
    mode,
    action: mode === 'block' ? 'block' : 'warn',
    runId: pending.runId,
    active: pending.active,
  });
  if (mode === 'block') return { decision: 'block', reason: message };
  return { systemMessage: message };
}

function inspect(dispatcher, command, runId, deadline, selector = '--run', proj = project) {
  const remaining = timeLeft(deadline);
  if (remaining <= 0) throw new Error('PolyForge hook inspection timed out');
  const result = spawnSync(process.execPath, [dispatcher, command, selector, runId, '--project', proj], {
    cwd: proj, encoding: 'utf8', timeout: Math.min(inspectionTimeoutMs, remaining), killSignal: 'SIGKILL', windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr?.trim() || `PolyForge ${command} failed`);
  return JSON.parse(stripBom(result.stdout));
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
  const proposal = JSON.parse(stripBom(bytes));
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest.slice(0, 20) !== code || typeof proposal.runId !== 'string' ||
      !runPattern.test(proposal.runId) || !sameConfirmationProject(project, proposal.project))
    throw new Error('Confirmation does not match this project or run');
  if (runId && runId !== proposal.runId) {
    if (listing) return null;
    throw new Error('Confirmation does not match this project or run');
  }
  const rawState = readRun(storage.locate('runs', proposal.runId + '.json'));
  const state = rawState === null ? null : JSON.parse(stripBom(rawState));
  const message = JSON.parse(stripBom(proposal.message));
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
    const data = JSON.parse(stripBom(bytes));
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
    const lock = JSON.parse(stripBom(readRun(path.join(state.project, '.agents/polyforge/stack.lock.json'))));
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
  const rawInput = stripBom(readFileSync(0, 'utf8'));
  const input = JSON.parse(rawInput);
  const event = input?.hook_event_name ?? (harness === 'copilot' && input?.sessionId
    ? (typeof input.prompt === 'string' ? 'UserPromptSubmit' : 'SessionStart') : null);
  if (event === 'PreToolUse') {
    const response = handlePreToolUse(input, project, { harness });
    if (response) console.log(JSON.stringify(response));
    return;
  }
  if (event === 'Stop') {
    const response = handleStop(input, project, { harness });
    if (response) console.log(JSON.stringify(response));
    return;
  }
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
