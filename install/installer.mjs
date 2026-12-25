import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { isRunId } from '../runtime/run-id.mjs';
import { hasPaperclipAssignment } from '../runtime/harness-context.mjs';
import { localIgnoreContent, projectPath, runStorage, sameProjectPath } from '../runtime/project-path.mjs';
import { hookConfigPaths, hookConfigWrites, hookHarnesses, hookLauncher, inspectHookRegistration, openCodePlugin, openCodeSource } from './hook-registration.mjs';
import { currentConfirmations, readEnforcementMode, readPendingConfirmation, recordConfirmation, deliveryRule, directWork } from './harness-hook.mjs';
import { checkedMode, initialRouting, routingFile, savedMode } from './project-routing.mjs';

const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const relativePath = (root, p) => path.relative(root, p).split(path.sep).join('/');
const digest = (data) => crypto.createHash('sha256').update(data).digest('hex');
const exists = (p) => fs.existsSync(p);
const stripBom = (text) => text.replace(/^\uFEFF/, '');
const read = (p) => JSON.parse(stripBom(fs.readFileSync(p, 'utf8')));
const json = (x) => `${JSON.stringify(x, null, 2)}\n`;
const mkdir = (p) => {
  noSymlinkParents(p, true);
  fs.mkdirSync(p, { recursive: true });
};
const normalize = (s) => (s === 'creative-team' || s === 'adlc-creative-team' ? 'adlc-creative' : s);
const harnessPaths = {
  codex: ['.agents/skills/polyforge', 'dir'],
  claude: ['.claude/skills/polyforge', 'dir'],
  opencode: ['.config/opencode/commands/polyforge.md', 'file'],
  copilot: ['.copilot/skills/polyforge', 'dir'],
  gemini: ['.gemini/commands/polyforge.toml', 'file'],
};
let context;
function noSymlinkParents(p, includeLeaf = false) {
  const abs = path.resolve(p),
    parsed = path.parse(abs);
  let current = parsed.root;
  const parts = abs.slice(parsed.root.length).split(path.sep).filter(Boolean);
  if (!includeLeaf) parts.pop();
  for (const part of parts) {
    current = path.join(current, part);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) throw Error('Symbolic link in owned path: ' + current);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
}
function allowedFile(p) {
  if (!context) throw Error('Missing installation scope');
  const abs = path.resolve(p),
    { scope, root } = context;
  const rel = path.relative(root, abs).replaceAll('\\', '/');
  if (rel.startsWith('../') || path.isAbsolute(rel)) return false;
  if (scope === 'project')
    return (
      Object.values(projectHarnessPaths).includes(rel) ||
      hookConfigPaths.includes(rel) ||
      [
        'AGENTS.md',
        '.agents/skills/polyforge/SKILL.md',
        '.agents/polyforge/index.md',
        '.agents/polyforge/project.json',
        routingFile,
        '.agents/polyforge/stack.lock.json',
        '.polyforge/local/.gitignore',
        hookLauncher,
        hookPaths,
        openCodePlugin,
      ].includes(rel) ||
      /^\.agents\/polyforge\/stacks\/[a-z0-9-]+\.md$/.test(rel)
    );
  if (rel === '.polyforge/global.lock.json') return true;
  for (const [name, [harness, type]] of Object.entries(harnessPaths)) {
    const entry = '.polyforge/entries/' + name + '/' + (type === 'dir' ? 'SKILL.md' : path.basename(harness));
    const copy = harness + (type === 'dir' ? '/SKILL.md' : '');
    if (rel === entry || rel === copy) return true;
  }
  return false;
}
function assertFile(p) {
  if (!allowedFile(p)) throw Error('Unowned transaction path: ' + p);
  noSymlinkParents(p, true);
}
function assertLink(l) {
  if (context?.scope !== 'global' || !l || typeof l.p !== 'string' || typeof l.target !== 'string')
    throw Error('Invalid harness link');
  const ok = Object.entries(harnessPaths).some(
    ([name, [rel, type]]) =>
      path.resolve(l.p) === path.resolve(context.root, rel) &&
      l.type === type &&
      path.resolve(l.target) ===
        path.resolve(context.root, '.polyforge', 'entries', name, type === 'dir' ? '' : path.basename(rel)),
  );
  if (!ok) throw Error('Unowned harness link: ' + l.p);
  noSymlinkParents(l.p);
  noSymlinkParents(l.target, true);
}
function validateState(state, root, scope) {
  if (
    !state ||
    state.format !== 1 ||
    !['project', 'global'].includes(state.scope) ||
    !/^[a-f0-9]{64}$/.test(state.release || '') ||
    !state.hashes ||
    digest(json(state.hashes)) !== state.release
  )
    throw Error('Invalid installation lock or release hash');
  for (const [rel, h] of Object.entries(state.managed || {})) {
    const p = path.resolve(root, rel);
    assertFile(p);
    if (scope === 'project' && path.relative(root, p).toLowerCase() === 'agents.md')
      throw Error('AGENTS.md ownership must be limited to the marked block');
    if (scope === 'project' && relativePath(root, p).toLowerCase() === routingFile)
      throw Error('Project routing must remain project-owned');
    if (!/^[a-f0-9]{64}$/.test(h)) throw Error('Invalid managed hash');
  }
  if (state.nativeHooks !== undefined && (!Array.isArray(state.nativeHooks) ||
      state.nativeHooks.some((harness) => !Object.hasOwn(harnessPaths, harness)))) throw Error('Invalid native hook selection');
  if (state.legacyConfirmationCodes !== undefined && (!Array.isArray(state.legacyConfirmationCodes) ||
      state.legacyConfirmationCodes.some(code => typeof code !== 'string' || !/^[0-9a-f]{20}$/.test(code))))
    throw Error('Invalid legacy confirmation codes');
  for (const l of state.links || []) {
    if (l.mode === 'copy') {
      const match = Object.values(harnessPaths).some(
        ([rel, type]) =>
          path.resolve(l.p) === path.resolve(root, rel) &&
          path.resolve(l.target) === path.resolve(root, rel, type === 'dir' ? 'SKILL.md' : ''),
      );
      if (scope !== 'global' || !match) throw Error('Invalid managed copy');
      assertFile(l.target);
    } else assertLink(l);
  }
}
const projectHarnessPaths = {
  claude: '.claude/skills/polyforge/SKILL.md',
  opencode: '.opencode/commands/polyforge.md',
  gemini: '.gemini/commands/polyforge.toml',
  copilot: '.github/skills/polyforge/SKILL.md',
};
const projectDirectoryNames = [
  'docs',
  'knowledge/intents',
  'knowledge/contracts',
  '.agents/polyforge/overrides',
];
const hookPaths = '.agents/polyforge/project-path.mjs';
import { ownerLanguage, ownerGlossary } from '../runtime/owner-language.mjs';
const skill = `---\nname: polyforge\ndescription: Route software delivery requests through PolyForge, including planning, implementation, PRD orchestration and issue fixes. Handle PR code reviews requested as Jury or Juries.\n---\n\n# PolyForge\n\n${ownerLanguage}\n\nFor a new personal PR verification, let the host observe the live pull request and contracts. Omit legacy start claims. Use polyforge drift to inspect a stale PR, then polyforge refresh only with permission to update its branch. Follow the successor run and repeat verification. Never replay the old decision. At an eligible manual merge decision explain both choices before consent. Exact approval covers this version. For one low-risk merge after unrelated documentation changes on main, preview polyforge sync-grant, show the expiry and exclusions, and include the entire grant in the proposal only if selected. Deployment, repairs and exceptions require separate authority.\n\nRead .agents/polyforge/stack.lock.json and index.md in the project; if unbound, read ~/.polyforge/global.lock.json and resolve its release under ~/.polyforge/releases/. A project lock takes precedence over the global default; never add unselected stacks. If a Paperclip assignment is present, perform only the assigned node and do not start a duplicate workflow. If the source is unclear, stop.\n\n${directWork}\n\nFor other software delivery requests, including plan, implement, execute, orchestrate and fix, read the pinned release docs/automatic-routing.md and route the request before doing delivery work. Follow its steps and the release docs/running.md. A global installation needs an explicit project binding before project workflow commands: run the installed global release's bin/polyforge.mjs init --scope global --bind --project <directory>. For init or update, ask in chat for missing scope, stack and harness choices, then pass explicit flags to the CLI. For a new project or global binding, inspect init --dry-run. When routing includes a recommendation, show its guidance and ask once for the default mode, then pass --default-mode. Keep an existing project choice. For init, install, update, doctor and rollback, use the PolyForge CLI in the installed release, as described by the index. Pass user choices as separate arguments, not shell text. For every workflow command run node <release>/bin/polyforge.mjs from the project directory; the dispatcher resolves the run's pinned release. For an upgrade use the CLI from the exact release package supplied by the operator. When next specifies harnessAgentRole, execute the assigned decision or independent review within the harness permissions and submit the actual actor and session. For personal model seats always read hook --run first. When modelDiscovery appears, automatically fetch the host child model catalog before dispatch. On T3 use orchestrator_capabilities and pass its structured providers and inheritedProviderInstanceId to review-catalog --run ID --data - as JSON on stdin. On other hosts use their child model list as {"models":[{"id":"..."}]}. Do not include credentials. Refresh hook --run after recording the catalog. If enumeration is unavailable use the existing routes. Use the returned provider and model to launch a fresh child and record its real actor and session. If a target cannot run, refresh with the remaining eligible models and check the hook again. Give blind judges only the rubric, anonymous texts and scoring instructions. When the hook reports wait-juries-start, offer the chat prompt "PolyForge Juries <run-id>". Treat Jury and Juries as names of the same PR code review, in any letter case, including natural-language requests in the operator's language. When the operator explicitly asks to review a PR (for example "use jury to review PR #12"), use the PR from the request or its unambiguous conversation context. Only ask which PR when the target is unclear. Route directly to Juries instead of starting a delivery workflow. The chat prompt "PolyForge Juries GitHub PR#12" authorizes a review of PR 12 on the current GitHub origin. Follow the run ID from the prompt hook, or run juries-start --pr 12 through the installed dispatcher if no hook supplied it. Use the actual PR number. Continue immediately with hook --run on the returned ID, including for a PR-only review. A PR number is sufficient. An explicit operator request in their own language to start PolyForge Juries authorizes juries-start for the named run. Ask which run if the target is ambiguous. Use the pinned dispatcher and refresh the run hook afterwards, including when the native prompt hook already recorded the start. Questions about Juries do not authorize dispatch. When its hook then returns dispatch routes with subagent assignments, dispatch one fresh read-only child per seat using the specified agent and model. Give each child only its subject, contract pins, and seat instructions. Collect separately attested submissions and continue to the publication task. Give each independent Epic its own coordinator session and explicit run ID. Before asking a blocking owner question, hand off unrelated active runs to their own coordinators. If separate sessions are unavailable, ask asynchronously and drain completed reviews and ready work for other authorized runs. Pause only the affected run and its dependents. Never infer approval. For independent review, the coordinator supplies review-brief and separate technical evidence to a fresh reviewer. Keep full checkpoint output, raw mixed logs and author self-review out of the first pass. After a fresh review, verify the candidate and attempt and arrange submission of the new review under its actual authority. Report the resulting proposal code and outcome. Use confirmations to present pending personal proposals together with each code, outcome and evidence. Record only the specific choices the user makes. For a personal human proposal, present the full proposal, outcome and evidence in chat. If the harness has a nonblocking question tool with options or this session is dedicated to the affected run, and options are available, then ask with exactly two options labeled with the proposal's shortReplies.confirm and shortReplies.decline, translated into the conversation language, keeping the code and outcome in the proposal details; any other answer is the owner's comment, so record no verdict, address it and ask again. Without such a tool, ask for the reply in chat. Wait until the user explicitly accepts or declines the exact proposal after seeing it, then run the corresponding confirm or decline command with its code. Reuse that reply if the same proposal is still pending. For an older pinned run use the updated dispatcher to record the reply. For an accepted proposal use its applyCommand or terminal.confirm when offered. After confirm-apply the disposition is complete. With a receipt-only confirmation retry the original submission. Ask for clarification if the choice or proposal is ambiguous. Preserve knowledge and existing approvals.\n\n## Owner glossary\n\nTranslate these meanings into the conversation language. Use the actual workflow and evidence to explain consequences.\n\n${ownerGlossary}\n Missing credentials or verifiable evidence must stop the affected workflow.\n`;
const markerStart = '<!-- polyforge:start -->',
  markerEnd = '<!-- polyforge:end -->';
const legacyAgentInstruction = 'For PolyForge workflows read `.agents/polyforge/index.md` and the `polyforge` skill. Paperclip assignments execute only their assigned node; do not start a duplicate workflow.';
const previousAgentInstruction = deliveryRule + ' Paperclip assignments execute only their assigned node; do not start a duplicate workflow.';
const agentInstruction = directWork + ' ' + previousAgentInstruction;

function blockRange(old) {
  const begin = old.indexOf(markerStart),
    end = old.indexOf(markerEnd);
  if (
    begin < 0 !== end < 0 ||
    (begin >= 0 &&
      (end < begin || old.indexOf(markerStart, begin + 1) >= 0 || old.indexOf(markerEnd, end + 1) >= 0))
  )
    throw Error('AGENTS.md has malformed PolyForge markers');
  return begin < 0 ? null : [begin, end + markerEnd.length];
}

function readAgents(project, state) {
  const p = path.join(project, 'AGENTS.md');
  assertFile(p);
  const original = exists(p) ? fs.readFileSync(p, 'utf8') : null;
  const range = blockRange(original ?? '');
  const current = range ? original.slice(...range) : null;
  if ((current ? digest(current) : null) !== (state?.agentsBlockHash ?? null))
    throw Error('PolyForge block in AGENTS.md is not owned or was modified');
  return { p, original, range, current };
}

function rollbackAgents(agents, previous) {
  const expected = previous.state.agentsBlockHash ?? null;
  let block = previous.agentsBlock;
  if (block === undefined) {
    // Older rollback points stored only the hash. Recover the historical block by its exact hash.
    const historical = [legacyAgentInstruction, previousAgentInstruction, agentInstruction].flatMap((instruction) =>
      ['\n', '\r\n'].map((nl) => [markerStart, instruction, markerEnd].join(nl)));
    block = expected === null ? null : [agents.current, ...historical].find((item) => item && digest(item) === expected);
  }
  if (block === null && expected === null) return '';
  const range = typeof block === 'string' && blockRange(block);
  if (!range || range[0] !== 0 || range[1] !== block.length || digest(block) !== expected)
    throw Error('Invalid or unavailable rollback block for AGENTS.md');
  return block;
}

function block(old) {
  const range = blockRange(old);
  const nl = old.includes('\r\n') ? '\r\n' : '\n';
  const content = [markerStart, agentInstruction, markerEnd].join(nl);
  return range
    ? old.slice(0, range[0]) + content + old.slice(range[1])
    : old + (old && !old.endsWith('\n') ? nl : '') + (old ? nl : '') + content + nl;
}
function parse(args) {
  const out = {};
  let command = args.shift() || 'init';
  while (args.length) {
    const a = args.shift();
    if (a === '-h') {
      out.help = true;
      continue;
    }
    if (!a.startsWith('--')) throw Error(`Unexpected argument ${a}`);
    const k = a.slice(2);
    if (['check', 'dry-run', 'rollback', 'bind', 'help', 'hooks', 'no-hooks', 'adoption'].includes(k)) out[k] = true;
    else {
      if (!args.length || args[0].startsWith('--')) throw Error(`Missing value for ${a}`);
      out[k] = args.shift();
    }
  }
  return { command, out };
}
const harnessMarkers = {
  codex: '.codex',
  claude: '.claude',
  gemini: '.gemini',
  opencode: '.opencode',
  copilot: '.github/hooks',
};
export function detectHarnesses(project, env = process.env) {
  const override = env?.POLYFORGE_DETECT_HARNESSES;
  if (typeof override === 'string' && override.trim()) {
    return [...new Set(list(override))];
  }
  const detected = Object.entries(harnessMarkers).filter(([, marker]) => exists(path.join(project, marker)));
  if (detected.length) return detected.map(([name]) => name);
  const home = env.USERPROFILE || env.HOME || os.homedir();
  const globalMarkers = {
    codex: env.CODEX_HOME || path.join(home, '.codex'),
    claude: env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'),
    gemini: path.join(home, '.gemini'),
    opencode: path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode'),
    copilot: path.join(home, '.copilot'),
  };
  return Object.keys(globalMarkers).filter(name => exists(globalMarkers[name]));
}
function list(value) {
  return (value || '')
    .split(',')
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
}
function walk(root, rel = '') {
  const p = path.join(root, rel);
  if (!exists(p)) throw Error(`Distribution is missing ${rel}`);
  const st = fs.lstatSync(p);
  if (st.isSymbolicLink()) throw Error(`Symbolic link in distribution: ${rel}`);
  if (st.isDirectory())
    return fs
      .readdirSync(p)
      .sort()
      .flatMap((n) => walk(root, path.join(rel, n)));
  if (!st.isFile()) throw Error(`Unsupported distribution file: ${rel}`);
  return [rel];
}
function bundle(stacks) {
  const manifestPath = path.join(source, 'dist', 'portable', 'manifest.json');
  if (!exists(manifestPath)) throw Error('Distribution is missing dist/portable/manifest.json');
  const manifest = read(manifestPath);
  if (manifest.format !== 1) throw Error('Unsupported distribution manifest');
  const hashes = {};
  for (const stack of stacks) {
    const entry = manifest.stacks?.[stack];
    if (!entry?.files) throw Error('Stack missing from manifest: ' + stack);
    for (const [f, h] of Object.entries(entry.files)) {
      if (
        path.isAbsolute(f) ||
        f.split(/[\\/]/).some((part) => part === '..' || part === '') ||
        !/^[a-f0-9]{64}$/.test(h)
      )
        throw Error('Invalid manifest entry: ' + f);
      if (hashes[f] && hashes[f] !== h) throw Error('Conflicting manifest entry: ' + f);
      const p = path.join(source, f);
      if (
        !exists(p) ||
        fs.lstatSync(p).isSymbolicLink() ||
        !fs.lstatSync(p).isFile() ||
        digest(fs.readFileSync(p)) !== h
      )
        throw Error('Package integrity check failed: ' + f);
      hashes[f] = h;
    }
  }
  hashes['dist/portable/manifest.json'] = digest(fs.readFileSync(manifestPath));
  const sorted = Object.fromEntries(Object.entries(hashes).sort(([a], [b]) => a.localeCompare(b)));
  return { files: Object.keys(sorted), hashes: sorted, id: digest(json(sorted)) };
}
function verifyRelease(dir, hashes) {
  noSymlinkParents(dir, true);
  for (const [f, h] of Object.entries(hashes)) {
    const p = path.resolve(dir, f);
    noSymlinkParents(p, true);
    if (
      !p.startsWith(path.resolve(dir) + path.sep) ||
      !exists(p) ||
      fs.lstatSync(p).isSymbolicLink() ||
      digest(fs.readFileSync(p)) !== h
    )
      throw Error(`Release integrity check failed: ${f}`);
  }
}
function writeAtomic(p, data) {
  noSymlinkParents(p, true);
  mkdir(path.dirname(p));
  const temp = `${p}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(temp, data);
  try {
    fs.renameSync(temp, p);
  } finally {
    if (exists(temp)) fs.unlinkSync(temp);
  }
}
function release(base, b) {
  noSymlinkParents(base, true);
  const metadata = path.join(base, 'release-manifests', `${b.id}.json`);
  if (exists(metadata)) {
    if (digest(json(read(metadata))) !== b.id) throw Error('Release manifest integrity check failed');
  } else writeAtomic(metadata, json(b.hashes));
  const target = path.join(base, 'releases', b.id);
  if (exists(target)) {
    verifyRelease(target, b.hashes);
    return target;
  }
  mkdir(path.dirname(target));
  const temp = `${target}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    for (const f of b.files) {
      const to = path.join(temp, f);
      mkdir(path.dirname(to));
      fs.copyFileSync(path.join(source, f), to);
    }
    verifyRelease(temp, b.hashes);
    fs.renameSync(temp, target);
  } finally {
    if (exists(temp)) fs.rmSync(temp, { recursive: true, force: true });
  }
  return target;
}
function transaction(base, writes, links, expectedLock) {
  for (const item of writes) assertFile(item.p);
  for (const item of links) assertLink(item);
  noSymlinkParents(base, true);
  mkdir(base);
  const lock = path.join(base, 'install.lock');
  try {
    fs.mkdirSync(lock);
  } catch {
    throw Error(
      `Installer lock exists: ${lock}. Check for another installer or recover an interrupted transaction.`,
    );
  }
  const journal = path.join(base, 'transaction.json');
  let createdJournal = false;
  try {
    if (exists(journal)) throw Error(`Unfinished transaction: ${journal}; run recover first`);
    assertFile(expectedLock.path);
    const currentLock = exists(expectedLock.path) ? fs.readFileSync(expectedLock.path, 'utf8') : null;
    if (currentLock !== expectedLock.bytes) throw Error('Installation changed during planning; retry the command');
    const backups = [];
    for (const { p, expectedText } of writes) {
      if (exists(p) && !fs.lstatSync(p).isFile()) throw Error(`Not a regular file: ${p}`);
      const previous = exists(p) ? fs.readFileSync(p) : null;
      if (expectedText !== undefined && (previous?.toString('utf8') ?? null) !== expectedText)
        throw Error(`Installation file changed during planning: ${p}. Retry the command.`);
      backups.push({ p, data: previous?.toString('base64') ?? null });
    }
    for (const { p, target, type, remove } of links) {
      try {
        const st = fs.lstatSync(p);
        if (
          !st.isSymbolicLink() ||
          path.resolve(path.dirname(p), fs.readlinkSync(p)) !== path.resolve(target)
        )
          throw Error(`Harness entry conflict: ${p}`);
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
      backups.push({ p, link: true, created: !existsLink(p), target, type });
    }
    writeAtomic(journal, json({ backups }));
    createdJournal = true;
    for (const { p, data, remove } of writes) {
      if (remove) {
        if (exists(p)) fs.unlinkSync(p);
      } else writeAtomic(p, data);
    }
    for (const { p, target, type, remove } of links) {
      if (remove) {
        if (existsLink(p)) fs.unlinkSync(p);
      } else if (!existsLink(p)) {
        mkdir(path.dirname(p));
        fs.symlinkSync(target, p, type === 'dir' ? 'junction' : 'file');
      }
    }
    fs.unlinkSync(journal);
  } catch (e) {
    if (createdJournal && exists(journal)) {
      try {
        restore(journal);
      } catch (restoreError) {
        throw Error(`${e.message}; recovery required: ${restoreError.message}`);
      }
    }
    throw e;
  } finally {
    fs.rmdirSync(lock);
  }
}
function existsLink(p) {
  try {
    fs.lstatSync(p);
    return true;
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
}
function restore(journal) {
  noSymlinkParents(journal, true);
  const { backups } = read(journal);
  if (!Array.isArray(backups)) throw Error('Invalid recovery journal');
  for (const b of backups) {
    if (!b || typeof b.p !== 'string') throw Error('Invalid recovery record');
    if (b.link) {
      assertLink(b);
      if (typeof b.created !== 'boolean') throw Error('Invalid link recovery record');
    } else {
      assertFile(b.p);
      if (
        b.data !== null &&
        (typeof b.data !== 'string' ||
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(b.data))
      )
        throw Error('Invalid recovery data');
    }
  }
  for (const b of backups.reverse()) {
    if (b.link) {
      if (b.created && existsLink(b.p)) {
        if (
          !fs.lstatSync(b.p).isSymbolicLink() ||
          path.resolve(path.dirname(b.p), fs.readlinkSync(b.p)) !== path.resolve(b.target)
        )
          throw Error('Recovery link changed: ' + b.p);
        fs.unlinkSync(b.p);
      } else if (!b.created && !existsLink(b.p)) {
        mkdir(path.dirname(b.p));
        fs.symlinkSync(b.target, b.p, b.type === 'dir' ? 'junction' : 'file');
      }
    } else if (b.data === null) {
      if (exists(b.p)) fs.unlinkSync(b.p);
    } else writeAtomic(b.p, Buffer.from(b.data, 'base64'));
  }
  fs.unlinkSync(journal);
}
function resolveProject(input) {
  if (!input) {
    const git = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
    if (git.status !== 0) throw Error('Project scope requires a Git repository or --project <directory>');
    input = git.stdout.trim();
  }
  noSymlinkParents(input, true);
  return projectPath(input);
}
function statePaths(scope, project, home) {
  const base = scope === 'project' ? path.join(project, '.polyforge') : path.join(home, '.polyforge');
  return {
    base,
    lock:
      scope === 'project'
        ? path.join(project, '.agents', 'polyforge', 'stack.lock.json')
        : path.join(base, 'global.lock.json'),
  };
}
function managedPath(root, p) {
  const resolved = path.resolve(root, p);
  assertFile(resolved);
  return resolved;
}
function checkManaged(old, root) {
  for (const [relative, h] of Object.entries(old?.managed || {})) {
    const p = managedPath(root, relative);
    if (!exists(p) || !fs.lstatSync(p).isFile() || digest(fs.readFileSync(p)) !== h)
      throw Error(
        `Managed file changed or missing: ${p}. Preserve your changes in overrides and resolve the conflict.`,
      );
  }
}
const hookPathsSource = () => fs.readFileSync(new URL('../runtime/project-path.mjs', import.meta.url));
const hookLauncherSource = () => fs.readFileSync(new URL('./harness-hook.mjs', import.meta.url), 'utf8')
  .replace('../runtime/project-path.mjs', './project-path.mjs');

const untestedLauncher = 'not tested with this CLI. Use the pinned CLI';
function probeIdleHook(project, harness, release) {
  // Never execute a shell command from client settings or an unfamiliar launcher.
  const file = path.join(project, hookLauncher);
  assertFile(file);
  const paths = path.join(project, hookPaths);
  assertFile(paths);
  if (fs.readFileSync(file, 'utf8') !== hookLauncherSource() || !fs.readFileSync(paths).equals(hookPathsSource()))
    return untestedLauncher;
  const result = spawnSync(process.execPath, ['--permission', '--allow-fs-read=*', file, harness, '--probe-idle'], {
    cwd: project, input: JSON.stringify({ hook_event_name: 'SessionStart' }),
    encoding: 'utf8', timeout: 5000, windowsHide: true,
  });
  if (result.status !== 0 || !result.stdout.trim()) return 'failed';
  const response = JSON.parse(stripBom(result.stdout));
  const output = ['copilot', 'opencode'].includes(harness) ? response : response.hookSpecificOutput;
  return output?.additionalContext?.includes(release.slice(0, 12)) ? 'passed' : 'failed';
}

function adoptionReport(project, state, base) {
  const enforcementMode = readEnforcementMode(project);
  if (!state) return { binding: 'unbound', enforcementMode };
  const check = (inspect) => {
    try { return inspect(); } catch { return 'invalid'; }
  };
  const managed = (file) => {
    const target = path.join(project, file);
    assertFile(target);
    if (!exists(target)) return 'missing';
    return digest(fs.readFileSync(target)) === state.managed?.[file] ? 'verified' : 'changed';
  };
  const release = check(() => {
    verifyRelease(path.join(base, 'releases', state.release), state.hashes);
    return 'verified';
  });
  const instructions = check(() => readAgents(project, state).current ? 'verified' : 'missing');
  const skill = check(() => managed('.agents/skills/polyforge/SKILL.md'));
  const hooks = state.nativeHooks ?? [];
  const selectedHarnesses = [...new Set([...hooks, ...(state.harnesses ?? [])])];
  const harnessSkills = {};
  const sessionStart = {};
  const hookWarnings = [];
  let healthy = [release, instructions, skill].every(value => value === 'verified');
  for (const harness of selectedHarnesses) {
    if (!Object.hasOwn(projectHarnessPaths, harness)) continue;
    harnessSkills[harness] = check(() => managed(projectHarnessPaths[harness]));
    if (harnessSkills[harness] !== 'verified') healthy = false;
  }
  const launcher = check(() => {
    const status = managed(hookLauncher);
    return status === 'changed' && state.managed?.[hookLauncher] === undefined ? 'unmanaged' : status;
  });
  const inspect = (harness) => {
    try { return inspectHookRegistration(project, harness, assertFile); } catch { return null; }
  };
  for (const harness of hooks) {
    const inspection = harness === 'opencode' ? null : inspect(harness);
    const registration = harness === 'opencode' ? check(() => managed(openCodePlugin))
      : inspection?.registration ?? 'invalid';
    const idleProbe = check(() => launcher === 'verified'
      ? probeIdleHook(project, harness, state.release) : 'missing or changed launcher');
    sessionStart[harness] = { registration, idleProbe };
    if (registration !== 'verified' || !['passed', untestedLauncher].includes(idleProbe)) healthy = false;
    const managedEvents = new Set(inspection?.managed.map(use => use.event));
    const overlap = inspection?.scoped.filter(use => managedEvents.has(use.event)) ?? [];
    if (overlap.length)
      hookWarnings.push({ harness, code: 'duplicate-execution-risk',
        events: [...new Set(overlap.map(use => use.event))],
        detail: 'The managed hook and a user matcher can run the same launcher twice for one event. Review the matcher in your client settings.' });
  }
  // Registrations for harnesses that are not selected (hooks disabled, rolled back, or never
  // chosen for this harness) outlive the launcher that the installer removes with them.
  for (const harness of hookHarnesses) {
    if (hooks.includes(harness)) continue;
    const uses = inspect(harness);
    if (!uses?.managed.length && !uses?.scoped.length) continue;
    hookWarnings.push({ harness, code: 'stale-registration', launcher,
      events: [...new Set([...uses.managed, ...uses.scoped].map(use => use.event))],
      detail: launcher === 'missing'
        ? 'A registration still runs the PolyForge launcher but this installation does not manage native hooks for this harness and the launcher is missing, so the hook exits silently without injecting context.'
        : `A registration still runs the PolyForge launcher but this installation does not manage native hooks for this harness (launcher: ${launcher}).` });
  }
  const globalLock = path.join(os.homedir(), '.polyforge/global.lock.json');
  const globalDefault = check(() => {
    noSymlinkParents(globalLock, true);
    if (!exists(globalLock)) return 'absent';
    return read(globalLock).release === state.release ? 'same' : 'different (project pin takes precedence)';
  });
  if (!healthy) process.exitCode = 1;
  return {
    binding: state.scope,
    release,
    instructions,
    skill,
    ...(Object.keys(harnessSkills).length && { harnessSkills }),
    enforcementMode,
    globalDefault,
    sessionStart: hooks.length ? sessionStart : 'disabled',
    ...(hookWarnings.length && { hookWarnings }),
  };
}

const commandHelps = {
  storage: 'Usage: polyforge storage list [--project DIR]\n       polyforge storage prune [--dry-run] [--run ID] [--key HASH] [--abandoned] [--project DIR]\n',
  confirm: 'Usage: polyforge confirm <code> [--project DIR]\n',
  decline: 'Usage: polyforge decline <code> [--project DIR]\n',
  confirmations: 'Usage: polyforge confirmations [--project DIR]\n',
  'quick-start': 'Usage: polyforge quick-start [--request TEXT] [--type bug|feature|small-change|verification|requirements] [--mode manual|assisted|autonomous] [--project DIR] [--run ID] [--dry-run yes]\n',
  exempt: 'Usage: polyforge exempt --reason TEXT [--project DIR] [--ttl-minutes N]\n',
  'verify-pr': 'Usage: polyforge verify-pr --commit SHA [--evidence FILE] [--run ID] [--project DIR]\n',
  'adoption-metric': 'Usage: polyforge adoption-metric [--commits SHA,SHA] [--merged-prs N,N] [--data FILE] [--project DIR]\n',
  queue: 'Usage: polyforge queue enqueue|dequeue|inspect|advance [--pr NUMBER] [--head-sha SHA] [--branch NAME] [--base-branch NAME] [--data FILE] [--project DIR]\n',
  start: 'Usage: polyforge start --stack ID --graph ID --mode manual|assisted|autonomous --inputs FILE [--version VERSION] [--project DIR] [--run ID]\n',
  status: 'Usage: polyforge status --run ID [--project DIR]\n',
  next: 'Usage: polyforge next --run ID [--project DIR]\n',
  hook: 'Usage: polyforge hook --run ID [--project DIR]\n',
  recover: 'Usage: polyforge recover --run ID [--project DIR]\n       polyforge recover --scope project|global [--project PATH]\n',
  submit: 'Usage: polyforge submit --run ID --data FILE [--project DIR]\n',
  review: 'Usage: polyforge review --run ID --data FILE [--project DIR]\n',
  decide: 'Usage: polyforge decide --run ID --data FILE [--project DIR]\n',
};

function usage() {
  const storage = '       polyforge storage list [--project DIR]\n' +
    '       polyforge storage prune [--dry-run] [--run ID] [--key HASH] [--abandoned] [--project DIR]\n';
  return `Usage: polyforge init|install --scope project|global --stacks adlc,adlc-creative [--harnesses codex,claude,opencode,copilot,gemini] [--project PATH] [--bind] [--hooks] [--default-mode manual|assisted|autonomous]\n       polyforge update --scope project|global [--check|--dry-run|--rollback] [--project PATH] [--hooks|--no-hooks]\n       polyforge doctor|recover --scope project|global [--project PATH]\n       polyforge doctor --adoption [--scope project] [--project PATH]\n       polyforge quick-start [--request TEXT] [--type bug|feature|small-change|verification|requirements] [--mode manual|assisted|autonomous] [--project DIR] [--dry-run yes]\n       polyforge exempt --reason TEXT [--project DIR] [--ttl-minutes N]\n       polyforge verify-pr --commit SHA [--evidence FILE] [--run ID] [--project DIR]\n       polyforge adoption-metric [--commits SHA,SHA] [--merged-prs N,N] [--data FILE] [--project DIR]\n       polyforge queue enqueue|dequeue|inspect|advance [--pr NUMBER] [--head-sha SHA] [--branch NAME] [--base-branch NAME] [--data FILE] [--project DIR]\n       polyforge generate-locks --commit COMMIT [--contract ID] [--root PATH] [--project PATH]\n       polyforge import-baseline --commit COMMIT [--contract ID] [--for implementation] [--root PATH] [--project PATH]\n       polyforge sign-contract-revision --commit COMMIT --contract ID --key FILE --key-id ID [--root PATH] [--project PATH]\n       polyforge import-contract-revision --commit COMMIT --contract ID [--root PATH] [--project PATH]\n       polyforge confirmations [--project PATH]\n${storage}       polyforge confirm|decline <code> [--project PATH]\nProject installs can enable native lifecycle hooks. Global installs require at least one harness.\n`;
}
function planProjectBinding(project, home, stacks, bundle) {
  const previousContext = context;
  const { id: releaseId, hashes } = bundle;
  context = { scope: 'project', root: project };
  try {
    const pp = statePaths('project', project, home);
    assertFile(pp.lock);
    const oldProject = exists(pp.lock) ? read(pp.lock) : null;
    if (oldProject) throw Error('Project is already initialized; its lock was preserved.');
    const skillPath = path.join(project, '.agents', 'skills', 'polyforge', 'SKILL.md'),
      index = path.join(project, '.agents', 'polyforge', 'index.md'),
      config = path.join(project, '.agents', 'polyforge', 'project.json'),
      agents = path.join(project, 'AGENTS.md');
    for (const p of [skillPath, index, config])
      if (exists(p)) throw Error('Existing file is not managed by PolyForge: ' + p);
    const original = exists(agents) ? fs.readFileSync(agents, 'utf8') : '';
    if (original.includes(markerStart) || original.includes(markerEnd))
      throw Error('Existing PolyForge block is not owned by this installation');
    const agentText = block(original),
      agentBlock = agentText.slice(
        agentText.indexOf(markerStart),
        agentText.indexOf(markerEnd) + markerEnd.length,
      );
    const indexText =
      '# PolyForge project\n\nStacks: ' +
      stacks.join(', ') +
      '\n\nGlobal release: ' +
      releaseId +
      '\n\nRestore this exact release to the user global cache if missing. It is not silently replaced by the global default. Run the CLI at ~/.polyforge/releases/' +
      releaseId +
      '/bin/polyforge.mjs from the project root.\n';
    const configText = json({
      stacks,
      knowledge: { intents: 'knowledge/intents', contracts: 'knowledge/contracts' },
      overrides: '.agents/polyforge/overrides',
    });
    const files = [
      { p: skillPath, data: skill },
      { p: index, data: indexText },
      { p: config, data: configText },
    ];
    for (const stack of stacks) {
      const p = path.join(project, '.agents', 'polyforge', 'stacks', stack + '.md');
      if (exists(p)) throw Error('Existing stack guide is not managed: ' + p);
      files.push({
        p,
        data:
          '# ' +
          stack +
          '\n\nRead ~/.polyforge/releases/' +
          releaseId +
          '/dist/portable/' +
          stack +
          '/README.md and its workflows, skills, roles, policies, templates and tools. Use bin/polyforge.mjs for commands.\n',
      });
    }
    const localIgnore = path.join(project, '.polyforge', 'local', '.gitignore');
    if (!exists(localIgnore)) files.push({ p: localIgnore, data: localIgnoreContent });
    else if (fs.readFileSync(localIgnore, 'utf8').trim() !== localIgnoreContent.trim())
      throw Error('Existing local .gitignore does not ignore runtime files');
    const ownedFiles = [...files];
    files.push({ p: agents, data: agentText });
    const projectState = {
      format: 1,
      scope: 'global',
      sharedStorageVersion: 2,
      release: releaseId,
      stacks,
      harnesses: [],
      hashes,
      managed: Object.fromEntries(
        ownedFiles.map((x) => [relativePath(project, x.p), digest(Buffer.from(x.data))]),
      ),
      links: [],
      agentsBlockHash: digest(agentBlock),
      previous: null,
    };
    files.push({ p: pp.lock, data: json(projectState) });
    for (const { p } of files) {
      assertFile(p);
      if (exists(p) && !fs.lstatSync(p).isFile()) throw Error('Not a regular file: ' + p);
    }
    noSymlinkParents(pp.base, true);
    if (exists(path.join(pp.base, 'transaction.json')))
      throw Error('Unfinished project transaction; run doctor and recover first');
    const directories = projectDirectoryNames.map((name) => path.join(project, name));
    for (const directory of directories) {
      noSymlinkParents(directory, true);
      let existing = directory;
      while (existing !== project && !exists(existing)) existing = path.dirname(existing);
      if (exists(existing) && !fs.lstatSync(existing).isDirectory())
        throw Error('Project directory is occupied by a file: ' + existing);
    }
    return { ...pp, files, directories };
  } finally {
    context = previousContext;
  }
}

function bindProject(project, binding, releaseId) {
  context = { scope: 'project', root: project };
  for (const directory of binding.directories) mkdir(directory);
  transaction(binding.base, binding.files, [], { path: binding.lock, bytes: null });
  console.log('Bound project to global release ' + releaseId);
}

async function prompt(out) {
  if (!process.stdin.isTTY) throw Error('Explicit choices required in non-interactive mode.\n' + usage());
  const catalog = read(path.join(source, 'dist', 'portable', 'manifest.json'));
  const choices = Object.keys(catalog.stacks).join(',');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    out.scope ||= (await rl.question('Scope (project/global) [project]: ')).trim() || 'project';
    out.stacks ||= (await rl.question('Stacks (comma-separated) [' + choices + ']: ')).trim() || choices;
    const global = out.scope === 'global';
    const names = Object.keys(global ? harnessPaths : projectHarnessPaths);
    out.harnesses ||=
      (
        await rl.question(
          (global ? 'Required harnesses' : 'Optional project entries in addition to the generic skill') +
            ' (' +
            names.join(', ') +
            '): ',
        )
      ).trim() || undefined;
  } finally {
    rl.close();
  }
}
function recordPersonalReply([verdict, code, ...args]) {
  if (!/^[0-9a-f]{20}$/.test(code) || (args.length && (args.length !== 2 || args[0] !== '--project' || !args[1])))
    throw Error('Usage: polyforge ' + verdict + ' <code> [--project DIR]');
  if (hasPaperclipAssignment()) throw Error('Continue in the assigned Paperclip task.');
  const project = resolveProject(args[1]);
  const pending = readPendingConfirmation(project, code);
  if (!pending) throw Error('No pending proposal with this code in the selected project.');
  recordConfirmation(pending, verdict);
  console.log(`Recorded ${verdict} for ${pending.runId}. Retry the same review or decision.`);
}

function showConfirmationRoutes(project, hook) {
  if (hook.action !== 'inspect' || !hook.routes?.some(route => ['review', 'wait-human'].includes(route.action))) return hook;
  const warnings = [];
  const current = currentConfirmations(project, hook.runId, warning => warnings.push(warning));
  if (warnings.length) hook.confirmationWarnings = warnings;
  for (const route of hook.routes) {
    if (!['review', 'wait-human'].includes(route.action)) continue;
    const proposals = current.filter(item => item.revision === hook.revision && item.proposal.nodeId === route.nodeId);
    if (!proposals.length) continue;
    const confirmed = proposals.find(item => item.status === 'confirmed');
    route.action = confirmed?.applyCommand ? 'apply-confirmation' : confirmed ? 'retry-submission' : 'wait-human';
    route.confirmations = proposals.map(({ code, status, proposal, applyCommand, explanation, explanationMissing }) => ({
      code, outcome: proposal.outcome, status, explanation, ...(explanationMissing && { explanationMissing }),
      ...(applyCommand && { applyCommand }) }));
  }
  for (const route of hook.routes) {
    if (route.action === 'wait-human') route.waitScope = { runId: hook.runId, nodeId: route.nodeId };
  }
  return hook;
}

function legacyConfirmationCodes(project, installation) {
  const recorded = installation?.legacyConfirmationCodes ?? [];
  if (!project || !installation || installation.projectConfirmationReceipts) return recorded;
  const entries = runStorage(project).entries('confirmations');
  // A legacy hook could have written a home receipt for any offer made before this upgrade.
  const pending = entries.filter(name => /^[0-9a-f]{20}\.pending$/.test(name)).map(name => name.slice(0, 20));
  return [...new Set([...recorded, ...pending])].sort();
}

export async function main(args) {
  const wantsHelp = args.includes('--help') || args.includes('-h');
  if (args[0] === '--help' || args[0] === '-h' || args[0] === 'help') {
    console.log(usage());
    return;
  }
  if (wantsHelp && Object.hasOwn(commandHelps, args[0])) {
    console.log(commandHelps[args[0]]);
    return;
  }
  if (args[0] === 'storage') {
    if (hasPaperclipAssignment()) throw Error('Continue in the assigned Paperclip task.');
    const { manageStorage } = await import('./storage.mjs');
    console.log(json(manageStorage(args.slice(1), resolveProject, noSymlinkParents)));
    return;
  }
  if (['confirm', 'decline'].includes(args[0])) return recordPersonalReply(args);
  if (args[0] === 'confirmations') {
    if (args.length !== 1 && !(args.length === 3 && args[1] === '--project' && args[2]))
      throw Error('Usage: polyforge confirmations [--project DIR]');
    if (hasPaperclipAssignment()) throw Error('Continue in the assigned Paperclip task.');
    console.log(json(currentConfirmations(resolveProject(args[2]))));
    return;
  }
  if (args[0] === 'hook' && hasPaperclipAssignment()) {
    console.log(json({ action: 'host', dispatch: false }));
    return;
  }
  const runtimeCommands = [
    'quick-start',
    'exempt',
    'verify-pr',
    'adoption-metric',
    'queue',
    'drift',
    'refresh',
    'sync-grant',
    'revoke-sync',
    'confirm-apply',
    'juries-start',
    'juries-publish',
    'council-start',
    'council-publish',
    'status-brief',
    'review-brief',
    'review-catalog',
    'check-risk',
    'delivery',
    'schedule',
    'generate-locks',
    'import-baseline',
    'sign-contract-revision',
    'import-contract-revision',
    'sign-start',
    'start',
    'next',
    'submit',
    'review',
    'decide',
    'status',
    'handoff',
    'sign-decision',
    'sign-attestation',
    'preview-decision',
    'preview-attestation',
    'child-start',
    'child-collect',
    'hook',
    'grooming',
  ];
  if (wantsHelp && runtimeCommands.includes(args[0])) {
    console.log(commandHelps[args[0]] ?? `Usage: polyforge ${args[0]} [options]\n\n${usage()}`);
    return;
  }
  if (runtimeCommands.includes(args[0]) || (args[0] === 'recover' && args.includes('--run'))) {
    if (args[0] === 'handoff') {
      args = args.flatMap((arg) => {
        const option = /^(--(?:project|run|packet))=(.*)$/.exec(arg);
        return option ? option.slice(1) : [arg];
      });
    }
    const command = args[0],
      i = args.indexOf('--project'),
      project = resolveProject(i >= 0 ? args[i + 1] : undefined),
      lock = path.join(project, '.agents', 'polyforge', 'stack.lock.json');
    context = { scope: 'project', root: project };
    assertFile(lock);
    if (!exists(lock)) throw Error('Project is not initialized');
    const state = read(lock);
    validateState(state, project, 'project');
    const base =
      state.scope === 'global'
        ? path.join(os.homedir(), '.polyforge')
        : path.join(project, '.agents', 'polyforge');
    if (
      exists(path.join(project, '.polyforge', 'transaction.json')) ||
      exists(path.join(base, 'transaction.json'))
    )
      throw Error('Unfinished installation transaction; run doctor and recover');
    let root = path.join(base, 'releases', state.release);
    let hashes = state.hashes;
    let runtimeProject = project;
    const runIndex = args.indexOf('--run');
    if (command !== 'start' && runIndex >= 0) {
      const run = args[runIndex + 1];
      if (!isRunId(run)) throw Error('Invalid run ID');
      const checkpoint = runStorage(project).locate('runs', `${run}.json`);
      if (exists(checkpoint)) {
        const { releaseId: pinned, project: recordedProject } = read(checkpoint);
        if (pinned && sameProjectPath(project, recordedProject)) runtimeProject = recordedProject;
        if (pinned && pinned !== state.release) {
          if (!/^[a-f0-9]{64}$/.test(pinned)) throw Error('Invalid pinned release ID');
          const stores = [path.join(project, '.agents', 'polyforge'), path.join(os.homedir(), '.polyforge')];
          let found = false;
          for (const store of stores) {
            const meta = path.join(store, 'release-manifests', `${pinned}.json`);
            if (exists(meta)) {
              const candidate = read(meta);
              if (digest(json(candidate)) !== pinned)
                throw Error('Pinned release manifest integrity check failed');
              root = path.join(store, 'releases', pinned);
              hashes = candidate;
              found = true;
              break;
            }
          }
          if (!found)
            throw Error('Pinned release unavailable; restore the original verified release before resuming');
        }
      }
    }
    verifyRelease(root, hashes);
    if (['start', 'sign-start'].includes(command) && !args.includes('--mode')) {
      const file = path.join(project, routingFile);
      noSymlinkParents(file, true);
      const mode = savedMode(file);
      if (mode) args = [...args, '--mode', mode];
    }
    const entry = command === 'handoff' ? 'handoff.mjs' : 'cli.mjs';
    const forwarded = command === 'handoff' ? args.slice(1) : [...args];
    for (let j = 0; j < forwarded.length - 1; j++) {
      if (forwarded[j] === '--project') forwarded[j + 1] = runtimeProject;
      else if (command === 'review-catalog' && forwarded[j] === '--data' && forwarded[j + 1] === '-') continue;
      else if (['--inputs', '--data', '--plan', '--policy', '--key', '--attestation', '--packet'].includes(forwarded[j]))
        forwarded[j + 1] = path.resolve(process.cwd(), forwarded[j + 1]);
    }
    if (!forwarded.includes('--project') && runtimeProject !== project) forwarded.push('--project', runtimeProject);
    const result = spawnSync(process.execPath, [path.join(root, 'runtime', entry), ...forwarded], {
      cwd: project,
      stdio: ['hook','status-brief'].includes(command) ? ['inherit', 'pipe', 'inherit'] : 'inherit',
      encoding: 'utf8',
    });
    if (result.error) throw result.error;
    if (['hook','status-brief'].includes(command) && result.status === 0)
      console.log(json(showConfirmationRoutes(project, JSON.parse(stripBom(result.stdout)))));
    process.exitCode = result.status ?? 1;
    return;
  }
  const { command, out } = parse([...args]);
  if (out.help || command === 'help') {
    console.log(usage());
    return;
  }
  if (!['init', 'install', 'update', 'doctor', 'recover'].includes(command))
    throw Error(`Unknown command ${command}\n${usage()}`);
  if (out.adoption) {
    if (command !== 'doctor' || (out.scope && out.scope !== 'project'))
      throw Error('--adoption requires doctor with project scope');
    out.scope = 'project';
  }
  if (out['default-mode']) {
    if (!['init', 'install'].includes(command) || (out.scope === 'global' && !out.bind))
      throw Error('--default-mode is for initial project setup or a new global binding');
    checkedMode(out['default-mode']);
  }
  if (['init', 'install'].includes(command) && out.scope === 'global' && out.bind && !out.stacks) {
    const globalLock = path.join(os.homedir(), '.polyforge', 'global.lock.json');
    noSymlinkParents(globalLock, true);
    if (exists(globalLock)) {
      const defaults = read(globalLock);
      if (Array.isArray(defaults.stacks)) out.stacks = defaults.stacks.join(',');
      if (!out.harnesses && Array.isArray(defaults.harnesses)) out.harnesses = defaults.harnesses.join(',');
    }
  }
  let interactive = false;
  if (
    ['init', 'install'].includes(command) &&
    (!out.scope || !out.stacks || (out.scope === 'global' && !out.harnesses && process.stdin.isTTY))
  ) {
    await prompt(out);
    interactive = true;
  }
  if (out.bind && out.scope !== 'global') throw Error('--bind requires --scope global');
  if (out['default-mode'] && out.scope === 'global' && !out.bind) throw Error('--default-mode requires a project');
  if (!['project', 'global'].includes(out.scope))
    throw Error(`Specify --scope project or --scope global.\n${usage()}`);
  if ((out.hooks || out['no-hooks']) && out.scope !== 'project') throw Error('Native hooks require --scope project');
  if (out.hooks && out['no-hooks']) throw Error('Choose --hooks or --no-hooks');
  const home = os.homedir(),
    project = out.scope === 'project' || out.bind ? resolveProject(out.project) : null,
    paths = statePaths(out.scope, project, home),
    lock = paths.lock,
    transactionBase = paths.base;
  let base = out.scope === 'project' ? path.join(project, '.agents', 'polyforge') : paths.base;
  context = { scope: out.scope, root: out.scope === 'project' ? project : home };
  assertFile(lock);
  noSymlinkParents(transactionBase, true);
  if (command === 'recover') {
    const journal = path.join(transactionBase, 'transaction.json');
    if (!exists(journal)) throw Error('No unfinished transaction');
    const guard = path.join(transactionBase, 'install.lock');
    if (exists(guard))
      throw Error(`Lock exists: ${guard}. Verify no installer is running and remove it before recovery.`);
    restore(journal);
    console.log('Recovered previous files.');
    return;
  }
  const ownerRoot = out.scope === 'project' ? project : home;
  const lockBytes = exists(lock) ? fs.readFileSync(lock, 'utf8') : null;
  const old = lockBytes === null ? null : JSON.parse(stripBom(lockBytes));
  const expectedLock = { path: lock, bytes: lockBytes };
  if (old) validateState(old, ownerRoot, out.scope);
  if (out.scope === 'project' && old?.scope === 'global') base = path.join(home, '.polyforge');
  if (command === 'doctor') {
    const adoption = out.adoption ? adoptionReport(project, old, base) : undefined;
    const harnessSkills = old && out.scope === 'project'
      ? Object.fromEntries((old.harnesses ?? []).map(harness => {
        const file = harness === 'codex' ? '.agents/skills/polyforge/SKILL.md' : projectHarnessPaths[harness];
        const target = path.join(project, file);
        assertFile(target);
        return [harness, !exists(target) ? 'missing'
          : digest(fs.readFileSync(target)) === old.managed?.[file] ? 'verified' : 'changed'];
      }))
      : undefined;
    if (harnessSkills && Object.values(harnessSkills).some(status => status !== 'verified')) process.exitCode = 1;
    console.log(
      json({
        scope: out.scope,
        lock,
        installed: !!old,
        release: old?.release,
        stacks: old?.stacks,
        harnesses: old?.harnesses,
        nativeHooks: old?.nativeHooks ?? [],
        unfinished: exists(path.join(transactionBase, 'transaction.json')),
        discovery: 'Not verified',
        harnessSkills,
        adoption,
      }),
    );
    if (old) {
      checkManaged(old, ownerRoot);
      if (out.scope === 'project') readAgents(project, old);
      if (!adoption) verifyRelease(path.join(base, 'releases', old.release), old.hashes);
      for (const l of old.links || []) {
        if (l.mode === 'copy') continue;
        if (
          !existsLink(l.p) ||
          !fs.lstatSync(l.p).isSymbolicLink() ||
          path.resolve(path.dirname(l.p), fs.readlinkSync(l.p)) !== path.resolve(l.target)
        )
          throw Error(`Broken or changed harness entry: ${l.p}`);
      }
    }
    return;
  }
  if (command === 'update' && !old) throw Error('No installation found; run init first.');
  if (exists(path.join(transactionBase, 'transaction.json')))
    throw Error('Unfinished transaction; run doctor and recover first');
  const agents = out.scope === 'project' ? readAgents(project, old) : null;
  if (out.rollback) {
    if (command !== 'update' || !old?.previous) throw Error('No rollback point available');
    checkManaged(old, ownerRoot);
    const prev = old.previous;
    validateState(prev.state, ownerRoot, out.scope);
    if (prev.release !== prev.state.release || json(prev.hashes) !== json(prev.state.hashes))
      throw Error('Invalid rollback release');
    for (const l of prev.links || []) if (l.mode !== 'copy') assertLink(l);
    verifyRelease(path.join(base, 'releases', prev.release), prev.hashes);
    if (out.scope === 'project') {
      const { layout, primary } = runStorage(project);
      // Older releases with run-files only understand the conventional checkout layout.
      const supported = !Object.hasOwn(prev.hashes, 'runtime/run-files.mjs') ? 0 :
        prev.state.sharedStorageVersion === 2 ? 2 : 1;
      if (layout > supported && ['runs', 'confirmations', 'confirmations/receipts'].some(folder => {
        const dir = path.join(primary, folder);
        return exists(dir) && fs.readdirSync(dir).some(name => folder !== 'confirmations' || name !== 'receipts');
      })) throw Error('Cannot roll back to an incompatible shared worktree layout while checkpoints or confirmations remain. Keep a compatible release.');
    }
    if (json(prev.links || []) !== json(prev.state.links || [])) throw Error('Invalid rollback links');
    for (const [p, data] of Object.entries(prev.files || {})) {
      if (
        !prev.state.managed?.[p] ||
        typeof data !== 'string' ||
        digest(Buffer.from(data, 'base64')) !== prev.state.managed[p]
      )
        throw Error('Invalid rollback file: ' + p);
    }
    const restoredBlock = agents ? rollbackAgents(agents, prev) : null;
    if (restoredBlock && !agents.range) throw Error('Cannot restore AGENTS.md without the current managed block');
    if (out.check || out['dry-run']) {
      console.log(json({ scope: out.scope, rollback: prev.release, current: old.release }));
      return;
    }
    const writes = Object.entries(prev.files).map(([p, data]) => ({
      p: managedPath(ownerRoot, p),
      data: Buffer.from(data, 'base64'),
    }));
    if (agents?.range && restoredBlock !== agents.current) {
      const [begin, end] = agents.range;
      writes.push({ p: agents.p, expectedText: agents.original,
        data: agents.original.slice(0, begin) + restoredBlock + agents.original.slice(end) });
    }
    for (const rel of Object.keys(old.managed || {}))
      if (
        (/^\.agents[\\/]polyforge[\\/]stacks[\\/]/.test(rel) ||
          Object.values(projectHarnessPaths).includes(rel.replaceAll('\\', '/')) ||
          [hookLauncher, hookPaths, openCodePlugin].includes(rel)) &&
        !prev.state.managed?.[rel]
      )
        writes.push({ p: managedPath(ownerRoot, rel), remove: true });
    if (project && out.scope === 'project')
      writes.push(...hookConfigWrites(project, old.nativeHooks ?? [], prev.state.nativeHooks ?? [], assertFile,
        prev.state.harnessConfirmations === true));
    const legacyCodes = [...new Set([...(prev.state.legacyConfirmationCodes ?? []),
      ...legacyConfirmationCodes(out.scope === 'project' ? project : null, old)])].sort();
    writes.push({ p: lock, data: json({ ...prev.state, previous: null,
      ...(legacyCodes.length && { legacyConfirmationCodes: legacyCodes }) }) });
    for (const l of old.links || [])
      if (l.mode === 'copy' && !(prev.links || []).some((p) => p.p === l.p))
        writes.push({ p: l.target, remove: true });
    transaction(transactionBase, writes, [
      ...(old.links || [])
        .filter((l) => l.mode !== 'copy' && !(prev.links || []).some((p) => p.p === l.p))
        .map((l) => ({ ...l, remove: true })),
      ...(prev.links || []).filter((l) => l.mode !== 'copy'),
    ], expectedLock);
    console.log(`Rolled back to ${prev.release}`);
    return;
  }
  // Resolve the store before replacing a dispatcher that may still own legacy Runs.
  if (project) runStorage(project);
  const catalog = read(path.join(source, 'dist', 'portable', 'manifest.json'));
  const available = Object.keys(catalog.stacks || {}).filter((s) => /^[a-z0-9-]+$/.test(s));
  const stacks = [...new Set((out.stacks ? list(out.stacks) : old?.stacks || []).map(normalize))];
  if (!stacks.length || stacks.some((s) => !available.includes(s)))
    throw Error('Choose at least one valid stack: ' + available.join(', '));
  const detectedHarnesses =
    out.scope === 'project' && ['init', 'install'].includes(command) && !out.harnesses && !old?.harnesses
      ? detectHarnesses(project, process.env)
      : null;
  const harnesses = out.harnesses
    ? list(out.harnesses)
    : old?.harnesses || detectedHarnesses || [];
  if (harnesses.some((h) => !harnessPaths[h])) throw Error('Unknown harness');
  if (out.scope === 'global' && !harnesses.length) throw Error('Global installation requires --harnesses');
  if (old) checkManaged(old, ownerRoot);
  const newPersonalProject = out.scope === 'project' && !old && !Object.hasOwn(process.env, 'POLYFORGE_AUTHORITY');
  const nativeHooks = !out['no-hooks'] && (out.hooks || old?.nativeHooks?.length || newPersonalProject)
    ? [...new Set(harnesses.length ? harnesses : ['codex'])] : [];
  const hookWrites = out.scope === 'project'
    ? hookConfigWrites(project, old?.nativeHooks ?? [], nativeHooks, assertFile) : [];
  const b = bundle(stacks);
  if (out.to && out.to !== b.id) throw Error(`Requested release is unavailable in this package: ${out.to}`);
  if (out.stack && !stacks.includes(normalize(out.stack))) throw Error('Requested stack is not installed');
  if (out.stack && b.id !== old?.release)
    throw Error(
      'Single-stack update is unavailable because this bundle is versioned as a unit; update the full selected combination.',
    );
  const target = path.join(base, 'releases', b.id);
  const plan = {
    scope: out.scope,
    project,
    release: b.id,
    stacks,
    harnesses,
    nativeHooks,
    previous: old?.release || null,
    retains: 'Knowledge, active runs, old releases and user files',
    discovery: 'Entries written; client discovery not verified',
  };
  let routingWrite;
  const binding = out.bind ? planProjectBinding(project, home, stacks, b) : null;
  if (project && ['install', 'init'].includes(command)) {
    const file = path.join(project, routingFile);
    if (!old || binding) {
      noSymlinkParents(file, true);
      const { write, ...routing } = await initialRouting(project, stacks, out['default-mode'], out.check || out['dry-run']);
      plan.routing = routing;
      if (binding && write) binding.files.push(write);
      else routingWrite = write;
    } else if (out['default-mode']) {
      noSymlinkParents(file, true);
      if (savedMode(file) !== out['default-mode'])
        throw Error('Project already initialized. Edit routing.json to change the default for new runs.');
    }
  }
  if (out.check || out['dry-run']) {
    console.log(json(plan));
    return;
  }
  if (interactive) {
    console.log(json(plan));
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = (await rl.question('Apply this plan? [y/N] ')).trim().toLowerCase();
      if (!['y', 'yes'].includes(answer)) {
        console.log('Cancelled.');
        return;
      }
    } finally {
      rl.close();
    }
  }
  if (
    old &&
    old.release === b.id &&
    JSON.stringify(old.stacks) === JSON.stringify(stacks) &&
    JSON.stringify(old.harnesses) === JSON.stringify(harnesses) &&
    JSON.stringify(old.nativeHooks ?? []) === JSON.stringify(nativeHooks) && !hookWrites.length &&
    (!out['link-mode'] || out['link-mode'] === (old.linkMode || 'symlink'))
  ) {
    verifyRelease(target, old.hashes);
    console.log(json({ ...plan, status: 'unchanged' }));
    if (binding) bindProject(project, binding, b.id);
    return;
  }
  release(base, b);
  const managed = out.scope === 'global' ? { ...(old?.managed || {}) } : {},
    writes = routingWrite ? [routingWrite] : [],
    links = [];
  const linkMode = out['link-mode'] || old?.linkMode || 'symlink';
  if (!['symlink', 'copy'].includes(linkMode)) throw Error('Use --link-mode symlink or copy');
  if (old?.linkMode && old.linkMode !== linkMode)
    throw Error(
      'Changing link mode is not supported in place; preserve and remove owned entries before reinstalling.',
    );
  const add = (p, data) => {
    writes.push({ p, data });
    managed[relativePath(ownerRoot, p)] = digest(Buffer.from(data));
  };
  let agentBlock = null;
  if (agents) {
    const skillPath = path.join(project, '.agents', 'skills', 'polyforge', 'SKILL.md');
    const index = path.join(project, '.agents', 'polyforge', 'index.md');
    const config = path.join(project, '.agents', 'polyforge', 'project.json');
    for (const p of [skillPath, index, config])
      if (exists(p) && !old?.managed?.[relativePath(ownerRoot, p)])
        throw Error(`Existing file is not managed by PolyForge: ${p}`);
    add(skillPath, skill);
    add(
      index,
      `# PolyForge project\n\nStacks: ${stacks.join(', ')}\n\nRelease: ${b.id}\n\nRun the installed CLI with \`node ${base === path.join(project, '.agents', 'polyforge') ? '.agents/polyforge' : '~/.polyforge'}/releases/${b.id}/bin/polyforge.mjs\`. Use this dispatcher for every workflow command so pinned runs retain their release. Run from the project root. If this release is missing, restore it from the matching package; do not use a different version silently.\n\nRead .agents/polyforge/stacks/ for selected workflows, skills, templates and tools. Only migrated workflows are supported; consult the portable stack manifests for coverage. Paperclip assignments stay in their host ledger.\n`,
    );
    add(
      config,
      json({
        stacks,
        knowledge: { intents: 'knowledge/intents', contracts: 'knowledge/contracts' },
        overrides: '.agents/polyforge/overrides',
      }),
    );
    const relRelease =
      base === path.join(project, '.agents', 'polyforge') ? '.agents/polyforge' : '~/.polyforge';
    for (const stack of stacks) {
      const p = path.join(project, '.agents', 'polyforge', 'stacks', stack + '.md');
      if (exists(p) && !old?.managed?.[relativePath(ownerRoot, p)])
        throw Error('Existing stack guide is not managed: ' + p);
      add(
        p,
        '# ' +
          stack +
          '\n\nRead ' +
          relRelease +
          '/releases/' +
          b.id +
          '/dist/portable/' +
          stack +
          '/README.md. Its workflows, skills, roles, policies, templates and tools are in sibling directories. Use bin/polyforge.mjs for commands.\n',
      );
    }
    for (const rel of Object.keys(old?.managed || {}))
      if (
        /^\.agents[\\/]polyforge[\\/]stacks[\\/]/.test(rel) &&
        !stacks.some((stack) => rel.replaceAll('\\', '/') === '.agents/polyforge/stacks/' + stack + '.md')
      )
        writes.push({ p: managedPath(ownerRoot, rel), remove: true });
    for (const harness of harnesses) {
      if (harness === 'codex') continue;
      const rel = projectHarnessPaths[harness];
      if (!rel) throw Error('Unsupported project harness: ' + harness);
      const p = path.join(project, rel);
      if (exists(p) && !old?.managed?.[relativePath(ownerRoot, p)])
        throw Error('Existing project harness entry is not managed: ' + p);
      const body =
        harness === 'gemini'
          ? 'description = "Use PolyForge"\nprompt = ' +
            JSON.stringify(skill + '\nArguments: {{args}}') +
            '\n'
          : harness === 'opencode'
            ? '---\ndescription: Use PolyForge\n---\n' + skill + '\nArguments: $ARGUMENTS\n'
            : skill;
      add(p, body);
    }
    for (const [harness, rel] of Object.entries(projectHarnessPaths))
      if (!harnesses.includes(harness) && old?.managed?.[relativePath(ownerRoot, path.join(project, rel))])
        writes.push({ p: path.join(project, rel), remove: true });
    for (const [relative, data, enabled] of [
      [hookPaths, hookPathsSource, nativeHooks.length > 0],
      [hookLauncher, hookLauncherSource, nativeHooks.length > 0],
      [openCodePlugin, () => openCodeSource, nativeHooks.includes('opencode')],
    ]) {
      const file = path.join(project, relative);
      if (enabled) {
        if (exists(file) && !old?.managed?.[relative]) throw Error('Existing hook entry is not managed: ' + file);
        add(file, data());
      } else if (old?.managed?.[relative]) writes.push({ p: file, remove: true });
    }
    writes.push(...hookWrites);
    const localIgnore = path.join(project, '.polyforge', 'local', '.gitignore');
    if (!exists(localIgnore)) add(localIgnore, localIgnoreContent);
    else if (
      !old?.managed?.[relativePath(ownerRoot, localIgnore)] &&
      fs.readFileSync(localIgnore, 'utf8').trim() !== localIgnoreContent.trim()
    )
      throw Error('Existing local .gitignore does not ignore runtime files');
    else if (old?.managed?.[relativePath(ownerRoot, localIgnore)]) add(localIgnore, localIgnoreContent);
    const agentText = block(agents.original ?? '');
    agentBlock = agentText.slice(...blockRange(agentText));
    writes.push({ p: agents.p, data: agentText, expectedText: agents.original });
    for (const directory of projectDirectoryNames) mkdir(path.join(project, directory));
  } else {
    for (const h of harnesses) {
      const [relative, type] = harnessPaths[h];
      const entry = path.join(base, 'entries', h, type === 'dir' ? 'SKILL.md' : path.basename(relative));
      const body =
        type === 'dir'
          ? skill
          : h === 'gemini'
            ? 'description = "Use PolyForge"\nprompt = ' +
              JSON.stringify(skill + '\nArguments: {{args}}') +
              '\n'
            : '---\ndescription: Use PolyForge\n---\n' + skill + '\nArguments: $ARGUMENTS\n';
      if (exists(entry) && !old?.managed?.[relativePath(ownerRoot, entry)])
        throw Error(`Existing entry is not managed by PolyForge: ${entry}`);
      add(entry, body);
      const destination = path.join(home, relative);
      if (linkMode === 'copy') {
        const destFile = type === 'dir' ? path.join(destination, 'SKILL.md') : destination;
        if (existsLink(destination) && !old?.links?.some((l) => l.p === destination && l.mode === 'copy'))
          throw Error(`Harness entry conflict: ${destination}`);
        add(destFile, body);
        links.push({ p: destination, target: destFile, type, mode: 'copy' });
      } else links.push({ p: destination, target: type === 'dir' ? path.dirname(entry) : entry, type });
    }
  }
  if (out.scope === 'global')
    for (const l of old?.links || [])
      if (!links.some((n) => n.p === l.p)) {
        if (l.mode === 'copy') {
          writes.push({ p: l.target, remove: true });
          delete managed[relativePath(ownerRoot, l.target)];
        } else links.push({ ...l, remove: true });
      }
  const prior = old
    ? {
        release: old.release,
        hashes: old.hashes,
        state: { ...old, previous: null },
        agentsBlock: agents?.current,
        files: Object.fromEntries(
          Object.keys(old.managed || {})
            .filter((p) => exists(managedPath(ownerRoot, p)))
            .map((p) => [p, fs.readFileSync(managedPath(ownerRoot, p)).toString('base64')]),
        ),
        links: old.links || [],
      }
    : null;
  const legacyCodes = legacyConfirmationCodes(out.scope === 'project' ? project : null, old);
  const state = {
    format: 1,
    scope: out.scope === 'project' && old?.scope === 'global' ? 'global' : out.scope,
    sharedStorageVersion: 2,
    linkMode: out.scope === 'global' ? linkMode : undefined,
    release: b.id,
    stacks,
    harnesses,
    nativeHooks,
    hashes: b.hashes,
    harnessConfirmations: nativeHooks.length > 0,
    projectConfirmationReceipts: true,
    ...(legacyCodes.length && { legacyConfirmationCodes: legacyCodes }),
    managed,
    links: links.filter((l) => !l.remove),
    agentsBlockHash: agentBlock ? digest(agentBlock) : null,
    previous: prior,
  };
  writes.push({ p: lock, data: json(state) });
  transaction(
    transactionBase,
    writes,
    links.filter((l) => l.mode !== 'copy'),
    expectedLock,
  );
  console.log(json({ ...plan, status: old?.release === b.id ? 'unchanged release' : 'installed' }));
  if (binding) bindProject(project, binding, b.id);
}
