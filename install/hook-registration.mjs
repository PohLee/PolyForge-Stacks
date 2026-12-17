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
const bootstrap = [
  "const fs=require('node:fs'),p=require('node:path'),cp=require('node:child_process');",
  'let root=process.cwd(),entry;',
  `for(;;){entry=p.join(root,'${hookLauncher}');if(fs.existsSync(entry))break;`,
  "const up=p.dirname(root);if(up===root||fs.existsSync(p.join(root,'.git')))process.exit(0);root=up}",
  "const run=cp.spawnSync(process.execPath,[entry,process.argv[1]],{cwd:root,stdio:'inherit'});process.exitCode=run.status??1;",
].join('');
const command = (harness) => `node -e "${bootstrap}" ${harness}`;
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

export function sessionRegistration(project, harness, assertFile) {
  const file = path.join(project, registrations[harness]);
  assertFile(file);
  if (!fs.existsSync(file)) return 'missing';
  const data = fs.readFileSync(file, 'utf8');
  const settings = JSON.parse(data);
  const copilot = harness === 'copilot';
  if (copilot && settings.version !== 1) return 'invalid';
  const groups = settings.hooks?.[copilot ? 'sessionStart' : 'SessionStart'] ?? [];
  const validHandler = handler => handler && typeof handler.type === 'string' &&
    handler.type.length > 0 && handler.type === handler.type.trim() &&
    (handler.type !== 'command' || (typeof handler.command === 'string' && handler.command.trim()));
  if (!Array.isArray(groups) || !groups.every(group => copilot ? validHandler(group) :
    Array.isArray(group?.hooks) && group.hooks.every(validHandler))) return 'invalid';
  // The Codex probe can only verify command handlers. Leave other clients' schemas alone.
  if (harness === 'codex' && groups.some(group => group.hooks.some(h => h.type !== 'command')))
    return 'unsupported';
  const handlers = copilot ? groups : groups.flatMap(group => group?.matcher ? [] : group?.hooks ?? []);
  const matches = handlers.filter(h => h?.type === 'command' && h.command === command(harness));
  return matches.length === 1 ? 'verified' : matches.length ? 'duplicate' : 'missing';
}

export function hookConfigWrites(project, previous, selected, assertFile, confirmations = true) {
  const writes = [];
  for (const [harness, relative] of Object.entries(registrations)) {
    if (!previous.includes(harness) && !selected.includes(harness)) continue;
    const file = path.join(project, relative);
    assertFile(file);
    const copilot = harness === 'copilot';
    const events = copilot ? ['sessionStart', 'userPromptSubmitted']
      : ['SessionStart', harness === 'gemini' ? 'BeforeAgent' : 'UserPromptSubmit'];
    const original = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    const settings = original === null ? (copilot ? { version: 1 } : {}) : JSON.parse(original);
    if (!settings || typeof settings !== 'object' || Array.isArray(settings) ||
        (settings.hooks && (typeof settings.hooks !== 'object' || Array.isArray(settings.hooks))) ||
        (copilot && settings.version !== 1)) throw new Error(`Invalid hook settings: ${relative}`);
    const hooks = settings.hooks ?? {};
    for (const event of events) {
      const current = hooks[event] ?? [];
      if (!Array.isArray(current)) throw new Error(`Invalid ${event} hooks in ${relative}`);
      const script = command(harness);
      const owns = (handler) => handler?.command === script;
      const next = copilot ? current.filter((hook) => !owns(hook)) : current.flatMap((group) => {
        if (!Array.isArray(group?.hooks) || !group.hooks.some(owns)) return [group];
        const handlers = group.hooks.filter((handler) => !owns(handler));
        return handlers.length ? [{ ...group, hooks: handlers }] : [];
      });
      if (selected.includes(harness) && (event === events[0] || confirmations)) {
        const handler = { type: 'command', command: script, timeout: harness === 'gemini' ? 20000 : 20 };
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
