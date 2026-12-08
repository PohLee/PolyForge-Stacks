import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const project = realpathSync.native(path.resolve(import.meta.dirname, '../..'));
const runPattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function activeRuns() {
  const directory = path.join(project, '.polyforge/local/runs');
  const runs = [];
  const skipped = [];
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return { runs, skipped };
    throw error;
  }
  for (const file of entries) {
    if (!file.isFile() || !file.name.endsWith('.json')) continue;
    const runId = file.name.slice(0, -5);
    if (!runPattern.test(runId)) continue;
    try {
      const { checksum, ...state } = JSON.parse(readFileSync(path.join(directory, file.name), 'utf8'));
      if (state.schemaVersion !== 1 || state.runId !== runId || !Array.isArray(state.active) ||
          checksum !== createHash('sha256').update(JSON.stringify(state)).digest('hex')) {
        skipped.push(runId);
        continue;
      }
      const sameProject = state.project === project || (process.platform === 'win32' &&
        typeof state.project === 'string' && path.isAbsolute(state.project) &&
        path.relative(project, state.project) === '' && realpathSync.native(state.project) === project);
      if (!sameProject || state.childOf || state.handoff || !state.active.length) continue;
      const run = inspect('hook', runId);
      if (run.active?.length && run.action !== 'frozen') runs.push(run);
    } catch (error) {
      if (error.code !== 'ENOENT') skipped.push(runId);
    }
  }
  return { runs, skipped: skipped.sort() };
}

function inspect(command, runId) {
  const lock = JSON.parse(readFileSync(path.join(project, '.agents/polyforge/stack.lock.json'), 'utf8'));
  if (!/^[0-9a-f]{64}$/.test(lock.release) || !['project', 'global'].includes(lock.scope))
    throw new Error('Invalid PolyForge project lock');
  const base = lock.scope === 'global' ? path.join(homedir(), '.polyforge') : path.join(project, '.agents/polyforge');
  const dispatcher = path.join(base, 'releases', lock.release, 'bin/polyforge.mjs');
  const result = spawnSync(process.execPath, [dispatcher, command, '--run', runId, '--project', project], {
    cwd: project, encoding: 'utf8', timeout: 8000, windowsHide: true,
  });
  if (result.status !== 0) throw new Error(result.stderr?.trim() || `PolyForge ${command} failed`);
  return JSON.parse(result.stdout);
}

function context() {
  if (process.env.PAPERCLIP_RUN_ID || process.env.PAPERCLIP_TASK_ID)
    return 'PolyForge route: host. Continue in the assigned Paperclip task.';
  const explicit = process.env.POLYFORGE_RUN_ID;
  if (explicit && !runPattern.test(explicit)) throw new Error('Invalid POLYFORGE_RUN_ID');
  const { runs, skipped } = explicit ? { runs: [inspect('hook', explicit)], skipped: [] } : activeRuns();
  const warning = skipped.length ? `Skipped PolyForge runs that could not be inspected: ${skipped.join(', ')}. ` +
    'Confirm the intended run before dispatch.\n' : '';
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
      next = inspect('next', runId);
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
try {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const event = input?.hook_event_name ?? (harness === 'copilot' && input?.sessionId ? 'SessionStart' : null);
  if (event !== 'SessionStart') process.exit(0);
  const additionalContext = context();
  if (additionalContext) {
    const output = harness === 'copilot' || harness === 'opencode'
      ? { additionalContext }
      : { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } };
    console.log(JSON.stringify(output));
  }
} catch (error) {
  console.error(`PolyForge harness hook: ${error.message}`);
  process.exitCode = 1;
}
