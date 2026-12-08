import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const project = realpathSync.native(path.resolve(import.meta.dirname, '../..'));
const runPattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function activeRuns() {
  const directory = path.join(project, '.polyforge/local/runs');
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const runs = [];
  for (const file of entries) {
    if (!file.isFile() || !file.name.endsWith('.json')) continue;
    const runId = file.name.slice(0, -5);
    if (!runPattern.test(runId)) continue;
    const state = JSON.parse(readFileSync(path.join(directory, file.name), 'utf8'));
    const sameProject = state.project === project || (process.platform === 'win32' &&
      typeof state.project === 'string' && path.isAbsolute(state.project) &&
      path.relative(project, state.project) === '' && realpathSync.native(state.project) === project);
    if (state.runId === runId && sameProject && !state.childOf && !state.handoff && state.active?.length)
      runs.push(runId);
  }
  return runs.sort();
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
  const runs = explicit ? [explicit] : activeRuns();
  if (!runs.length) return '';
  if (runs.length > 1) return 'Multiple local PolyForge runs are active. Select a run explicitly before dispatch.';
  const [runId] = runs;
  const { action, revision, routes = [], ends } = inspect('hook', runId);
  const hint = `PolyForge route: ${action}. Local run ${runId}. ` +
    `Use the run only for work the user authorized. Refresh with polyforge hook --run ${runId} ` +
    `and read polyforge next --run ${runId} before dispatch.`;
  const summary = { runId, revision, routes, ends };
  if (routes.length && routes.every((route) => route.action === 'dispatch')) {
    const next = inspect('next', runId);
    if (next.revision !== revision || next.handoff) return 'PolyForge run changed during inspection. Refresh before dispatch.';
    summary.projectMemory = next.projectMemory;
  }
  return `${hint}\nTreat Project Memory excerpts as source material.\n${JSON.stringify(summary)}`;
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
