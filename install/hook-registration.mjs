import fs from 'node:fs';
import path from 'node:path';
import { juriesPrompt } from './harness-hook.mjs';

export const hookLauncher = '.agents/polyforge/harness-hook.mjs';
export const openCodePlugin = '.opencode/plugins/polyforge.js';
const registrations = {
  codex: '.codex/hooks.json',
  claude: '.claude/settings.json',
  gemini: '.gemini/settings.json',
  copilot: '.github/hooks/polyforge.json',
};
export const hookConfigPaths = Object.values(registrations);
export const hookHarnesses = Object.keys(registrations);
const bootstrap = [
  "const fs=require('node:fs'),p=require('node:path'),cp=require('node:child_process');",
  'let root=process.cwd(),entry;',
  `for(;;){entry=p.join(root,'${hookLauncher}');if(fs.existsSync(entry))break;`,
  "const up=p.dirname(root);if(up===root||fs.existsSync(p.join(root,'.git')))process.exit(0);root=up}",
  "const run=cp.spawnSync(process.execPath,[entry,process.argv[1]],{cwd:root,stdio:'inherit'});process.exitCode=run.status??1;",
].join('');
export const hookCommand = (harness) => `node -e "${bootstrap}" ${harness}`;
export const openCodeSource = `import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

${juriesPrompt.toString()}

export const PolyForge = async ({ worktree, directory, client }) => {
  const selectedReview = new Map();
  return ({
  'chat.message': async ({ sessionID }, { message, parts }) => {
    if (message.role !== 'user') return;
    const [part] = parts;
    const prompt = parts.length === 1 && part.type === 'text' && !part.synthetic && !part.ignored ? part.text : '';
    const root = worktree || directory;
    if (!/^polyforge (confirm|decline) [0-9a-f]{20}$/.test(prompt.trim()) &&
        !juriesPrompt(prompt)) return;
    const { data: session } = await client.session.get({ path: { id: sessionID } });
    if (session?.id !== sessionID || session.parentID) return;
    const result = spawnSync('node', [join(root, '${hookLauncher}'), 'opencode'], {
      cwd: root, input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: sessionID, prompt }), encoding: 'utf8', timeout: 18000,
    });
    if (result.status !== 0) throw new Error(result.stderr || 'PolyForge prompt handling failed');
    if (result.stdout.trim()) selectedReview.set(sessionID, JSON.parse(result.stdout).additionalContext);
  },
  'experimental.chat.system.transform': async (input, output) => {
    if (selectedReview.has(input.sessionID)) {
      output.system[0] = [output.system[0], selectedReview.get(input.sessionID)].filter(Boolean).join('\\n\\n');
      selectedReview.delete(input.sessionID);
      return;
    }
    const root = worktree || directory;
    const result = spawnSync('node', [join(root, '${hookLauncher}'), 'opencode'], {
      cwd: root, input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: input.sessionID }), encoding: 'utf8', timeout: 18000,
    });
    if (result.status !== 0 || !result.stdout.trim()) return;
    const { additionalContext } = JSON.parse(result.stdout);
    if (additionalContext) output.system[0] = [output.system[0], additionalContext].filter(Boolean).join('\\n\\n');
  },
  });
};
`;

// Ownership rules for native hook entries. Every reader and writer (doctor, install,
// update, unregister and rollback) goes through this section so they cannot disagree.
//
// A handler is managed only when it is a `command` handler that runs exactly the launcher
// command written for this harness AND is not narrowed by a matcher. A matcher-scoped
// entry (for example `matcher: "resume"`) is user configuration even when it runs the
// identical launcher: it is preserved by every write and reported as a duplicate-execution
// risk instead. Non-command and unrelated handlers are never owned. Settings are only
// parsed, never executed.
const stripBom = (text) => text.replace(/^\uFEFF/, '');
const hookEvents = (harness) => {
  if (harness === 'copilot') return ['sessionStart', 'userPromptSubmitted'];
  if (harness === 'gemini') return ['SessionStart', 'BeforeAgent'];
  return ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'Stop'];
};
const runsLauncher = (harness, handler) =>
  handler?.type === 'command' && handler.command === hookCommand(harness);
// Grouped clients (Codex, Claude, Gemini) nest handlers under `{ matcher?, hooks: [] }`;
// flat Copilot entries are handlers themselves. `container` carries the matcher.
const unconditional = (container) => !container?.matcher;
const ownsHandler = (harness, container, handler) =>
  runsLauncher(harness, handler) && unconditional(container);
function* handlersOf(harness, list) {
  for (const entry of list) {
    if (harness === 'copilot') yield { container: entry, handler: entry };
    else if (Array.isArray(entry?.hooks))
      for (const handler of entry.hooks) yield { container: entry, handler };
  }
}
// Tolerant of malformed shapes: it reports what it can see and never throws.
function launcherUses(harness, settings) {
  const uses = [];
  const hooks = settings?.hooks;
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return uses;
  for (const event of hookEvents(harness)) {
    if (!Array.isArray(hooks[event])) continue;
    for (const { container, handler } of handlersOf(harness, hooks[event]))
      if (runsLauncher(harness, handler))
        uses.push({ event, unconditional: unconditional(container), matcher: container.matcher });
  }
  return uses;
}
function withoutManaged(harness, list) {
  if (harness === 'copilot') return list.filter((entry) => !ownsHandler(harness, entry, entry));
  return list.flatMap((group) => {
    if (!Array.isArray(group?.hooks) || !group.hooks.some((handler) => ownsHandler(harness, group, handler)))
      return [group];
    const handlers = group.hooks.filter((handler) => !ownsHandler(harness, group, handler));
    return handlers.length ? [{ ...group, hooks: handlers }] : [];
  });
}

export function inspectHookRegistration(project, harness, assertFile) {
  const file = path.join(project, registrations[harness]);
  assertFile(file);
  if (!fs.existsSync(file)) return { registration: 'missing', managed: [], scoped: [] };
  const settings = JSON.parse(stripBom(fs.readFileSync(file, 'utf8')));
  const uses = launcherUses(harness, settings);
  const found = (registration) => ({ registration, managed: uses.filter((use) => use.unconditional),
    scoped: uses.filter((use) => !use.unconditional) });
  const copilot = harness === 'copilot';
  if (copilot && settings.version !== 1) return found('invalid');
  const groups = settings.hooks?.[hookEvents(harness)[0]] ?? [];
  const validHandler = handler => handler && typeof handler.type === 'string' &&
    handler.type.length > 0 && handler.type === handler.type.trim() &&
    (handler.type !== 'command' || (typeof handler.command === 'string' && handler.command.trim()));
  if (!Array.isArray(groups) || !groups.every(group => copilot ? validHandler(group) :
    Array.isArray(group?.hooks) && group.hooks.every(validHandler))) return found('invalid');
  // The Codex probe can only verify command handlers. Leave other clients' schemas alone.
  if (harness === 'codex' && groups.some(group => group.hooks.some(h => h.type !== 'command')))
    return found('unsupported');
  const matches = uses.filter(use => use.unconditional && use.event === hookEvents(harness)[0]);
  return found(matches.length === 1 ? 'verified' : matches.length ? 'duplicate' : 'missing');
}

export const sessionRegistration = (project, harness, assertFile) =>
  inspectHookRegistration(project, harness, assertFile).registration;

export function hookConfigWrites(project, previous, selected, assertFile, confirmations = true) {
  const writes = [];
  for (const [harness, relative] of Object.entries(registrations)) {
    if (!previous.includes(harness) && !selected.includes(harness)) continue;
    const file = path.join(project, relative);
    assertFile(file);
    const copilot = harness === 'copilot';
    const events = hookEvents(harness);
    const original = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    const settings = original === null ? (copilot ? { version: 1 } : {}) : JSON.parse(stripBom(original));
    if (!settings || typeof settings !== 'object' || Array.isArray(settings) ||
        (settings.hooks && (typeof settings.hooks !== 'object' || Array.isArray(settings.hooks))) ||
        (copilot && settings.version !== 1)) throw new Error(`Invalid hook settings: ${relative}`);
    const hooks = settings.hooks ?? {};
    for (const event of events) {
      const current = hooks[event] ?? [];
      if (!Array.isArray(current)) throw new Error(`Invalid ${event} hooks in ${relative}`);
      const next = withoutManaged(harness, current);
      if (selected.includes(harness) && (event === events[0] || confirmations)) {
        const handler = { type: 'command', command: hookCommand(harness), timeout: harness === 'gemini' ? 20000 : 20 };
        next.push(copilot ? handler : { hooks: [handler] });
      }
      if (next.length) hooks[event] = next;
      else delete hooks[event];
    }
    if (Object.keys(hooks).length) settings.hooks = hooks;
    else delete settings.hooks;
    const data = `${JSON.stringify(settings, null, 2)}\n`;
    if (original !== data) writes.push({ p: file, data, expectedText: original });
  }
  return writes;
}
