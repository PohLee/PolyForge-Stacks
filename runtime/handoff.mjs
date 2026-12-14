import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { readCheckpoint, freezeForHandoff } from './engine.mjs';

const release = fileURLToPath(new URL('../', import.meta.url));
const sha = (value) => createHash('sha256').update(value).digest('hex');
const bytes = (value) => JSON.stringify(value, null, 2) + '\n';
function check(ok, reason) {
  if (!ok) throw new Error(reason);
}
function id(value, name) {
  check(typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value), 'Invalid ' + name);
  return value;
}
function git(project, ...args) {
  return execFileSync('git', ['-C', project, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}
function root(project) {
  const dir = realpathSync.native(project || process.cwd());
  check(
    realpathSync.native(git(dir, 'rev-parse', '--show-toplevel')) === dir,
    'Use the repository root for a transfer',
  );
  return dir;
}
function local(project, relative) {
  const path = resolve(project, relative);
  check(path.startsWith(project + sep), 'Path escapes the project');
  let part = project;
  for (const name of path.slice(project.length + 1).split(sep)) {
    part = join(part, name);
    if (existsSync(part)) check(!lstatSync(part).isSymbolicLink(), 'Refusing a linked path');
  }
  return path;
}
function material(project, name, head, format) {
  check(
    typeof name === 'string' &&
      name.split('/').every((p) => p && p !== '.' && p !== '..' && !/[\\:\0\r\n]/.test(p)),
    'Use repository-relative material paths',
  );
  check(!/^(?:\.git|\.polyforge|\.agents)(?:\/|$)/i.test(name), 'Transfer published project material only');
  const path = local(project, name);
  check(lstatSync(path).isFile(), 'Expected a regular material file');
  const literal = ':(literal)' + name;
  const index = git(project, 'ls-files', '--stage', '--error-unmatch', '--', literal);
  check(/^100(?:644|755) [a-f0-9]+ 0\t/.test(index), 'Expected a tracked regular material file');
  if (format === 1) {
    check(!git(project, 'status', '--porcelain', '--', literal), 'Commit material changes before transfer');
    return { path: name, sha256: sha(readFileSync(path)) };
  }
  check(!git(project, 'diff', '--cached', '--name-only', head, '--', literal),
    'Commit staged material changes before transfer');
  const blob = git(project, 'rev-parse', '--verify', head + ':' + name);
  check(blob === git(project, 'hash-object', '--path=' + name, '--', path), 'Material differs from the committed Git blob');
  return { path: name, blob };
}
function stageOnce(project, name, body) {
  const path = local(project, '.polyforge/local/handoffs/' + name + '.json');
  mkdirSync(dirname(path), { recursive: true });
  const data = bytes(body);
  const result = { path, digest: sha(data) };
  const verifyExisting = () => {
    check(lstatSync(path).isFile() && readFileSync(path, 'utf8') === data, 'Transfer ID already records different material');
  };
  if (existsSync(path)) {
    verifyExisting();
    return { publish: () => result, discard() {} };
  }
  const tmp = path + '.' + randomUUID();
  writeFileSync(tmp, data, { flag: 'wx', mode: 0o600 });
  return {
    publish() {
      try {
        linkSync(tmp, path);
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
        verifyExisting();
      }
      return result;
    },
    discard() {
      try { unlinkSync(tmp); } catch { /* An unpublished temporary file is safe to remove later. */ }
    },
  };
}
function once(project, name, body) {
  const pending = stageOnce(project, name, body);
  try {
    return pending.publish();
  } finally {
    pending.discard();
  }
}
const identity = (projectId, delivery, runId, target) =>
  sha(JSON.stringify([projectId, delivery, runId, target]));
function summary(state) {
  return {
    stack: state.stack,
    graph: state.graphId,
    version: state.graphVersion,
    definitionDigest: state.definitionDigest,
    revision: state.revision,
    ...(state.handoff?.schedulingStateDigest ? { schedulingStateDigest: state.handoff.schedulingStateDigest } : {}),
    mode: state.mode,
    completed: Object.keys(state.completed),
    pending: state.active,
    ends: state.ends,
    attempts: state.attempts,
    reworks: state.reworks ?? {},
    artifacts: Object.entries(state.artifacts).map(([kind, a]) => ({
      kind,
      id: a.id ?? a.value?.id,
      version: a.version,
      valueDigest: sha(JSON.stringify(a.value)),
    })),
    decisions: state.decisions.map((d) => ({
      node: d.nodeId,
      outcome: d.outcome,
      origin: 'local',
      locallyVerified: d.authorityVerified === true,
    })),
    requiredAction:
      'Revalidate the exact inputs, remaining limits, current candidate and authority in the receiving host.',
    authorization: 'none',
  };
}

// Export freezes the source. No operation here forwards a decision or starts a run.
export async function exportTransfer({
  project,
  projectId,
  delivery,
  runId,
  target,
  files,
  releaseRoot = release,
}) {
  project = root(project);
  id(projectId, 'project identity');
  id(delivery, 'delivery');
  id(runId, 'run');
  check(['paperclip', 'local'].includes(target), 'Specify a receiving host');
  check(files?.length && new Set(files).size === files.length, 'Select distinct committed evidence files');
  const selected = [...files].sort();
  const opts = { project, runId, releaseRoot };
  const before = await readCheckpoint(opts);
  check(
    !before.state.ends.some((e) => e.output === 'backlog_held'),
    'G1 held. No automatic successor or handoff.',
  );
  for (const [key, expected] of [
    ['projectId', projectId],
    ['deliveryId', delivery],
  ]) {
    if (before.state.inputs[key] != null) check(before.state.inputs[key] === expected, 'Wrong ' + key);
  }
  const transferId = identity(projectId, delivery, runId, target);
  const saved = await freezeForHandoff({ ...opts, transferId, expectedRevision: before.state.revision }, (state, isNew) => {
    let packet = state.handoff.packet;
    if (packet) {
      check(JSON.stringify(packet.materials.map((entry) => entry.path)) === JSON.stringify(selected),
        'Retry the frozen transfer with the original material paths');
    } else {
      const format = isNew ? 2 : 1;
      const head = git(project, 'rev-parse', 'HEAD');
      const materials = selected.map((file) => material(project, file, head, format));
      check(head === git(project, 'rev-parse', 'HEAD'), 'Repository head changed during transfer');
      packet = { format, transferId, projectId, delivery, runId, source: 'local', target, head, materials, ...summary(state) };
    }
    return { packet, ...stageOnce(project, 'outgoing/' + transferId, packet) };
  });
  return { ...saved, transferId, authorization: 'none' };
}

export function inspectTransfer(
  { project, projectId, delivery, target, file, digest, releaseRoot = release },
  accept = false,
) {
  project = root(project);
  const data = readFileSync(file);
  check(sha(data) === digest, 'Obtain the expected SHA-256 independently from the sender');
  const p = JSON.parse(data);
  check(
    [1, 2].includes(p.format) && p.source === 'local' && p.authorization === 'none',
    'Unsupported transfer or authority claim',
  );
  const key = p.format === 1 ? 'sha256' : 'blob';
  check(
    p.projectId === id(projectId, 'project identity') &&
      p.delivery === id(delivery, 'delivery') &&
      p.target === target &&
      ['local', 'paperclip'].includes(target),
    'Wrong project, delivery or destination',
  );
  check(
    p.transferId === identity(projectId, delivery, id(p.runId, 'run'), target),
    'Wrong transfer identity',
  );
  check(p.head === git(project, 'rev-parse', 'HEAD'), 'Stale repository head');
  check(
    Array.isArray(p.materials) &&
      p.materials.length &&
      p.materials.every((m) => material(project, m.path, p.head, p.format)[key] === m[key]),
    'Missing or changed material',
  );
  check(p.head === git(project, 'rev-parse', 'HEAD'), 'Repository head changed during transfer');
  const definition = readFileSync(
    join(releaseRoot, 'dist', 'portable', id(p.stack, 'stack'), 'definition.json'),
  );
  check(
    sha(definition) === p.definitionDigest &&
      JSON.parse(definition).graphs.some((g) => g.id === p.graph && g.version === p.version),
    'Unavailable or changed workflow version',
  );
  check(
    Array.isArray(p.ends) && !p.ends.some((e) => e.output === 'backlog_held'),
    'G1 held or missing terminal record',
  );
  const receipt = {
    transferId: p.transferId,
    digest,
    projectId,
    delivery,
    target,
    head: p.head,
    authorization: 'none',
  };
  if (!accept) return { ...receipt, untrustedMaterial: p, accepted: false };
  const saved = once(project, 'received/' + p.transferId, receipt);
  return { ...receipt, accepted: true, receipt: saved.path, dispatched: false };
}

const usage = `handoff export --run ID --project-id ID --delivery ID --target paperclip|local --file PATH [--file PATH ...]
handoff inspect|accept --packet FILE --digest SHA256 --project-id ID --delivery ID --target paperclip|local
Use --project DIR for an explicit repository root. Export freezes the source. Acceptance records material only.`;
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [command, ...args] = process.argv.slice(2);
    if (!command || ['help', '--help'].includes(command)) console.log(usage);
    else {
      check(['export', 'inspect', 'accept'].includes(command), usage);
      const options = Object.fromEntries(
        ['project', 'project-id', 'delivery', 'target', 'run', 'packet', 'digest'].map((k) => [
          k,
          { type: 'string' },
        ]),
      );
      const { values: v } = parseArgs({
        args,
        options: { ...options, file: { type: 'string', multiple: true } },
      });
      const opts = { project: v.project, projectId: v['project-id'], delivery: v.delivery, target: v.target };
      const result =
        command === 'export'
          ? await exportTransfer({ ...opts, runId: v.run, files: v.file })
          : inspectTransfer({ ...opts, file: v.packet, digest: v.digest }, command === 'accept');
      console.log(bytes(result));
    }
  } catch (err) {
    console.error('PolyForge handoff: ' + err.message);
    process.exitCode = 1;
  }
}
