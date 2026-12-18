import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { commonRoot, runStorage, worktreeKey } from '../runtime/project-path.mjs';
import { readRunFile, withRunLocks } from '../runtime/run-files.mjs';
import { isRunId } from '../runtime/run-id.mjs';

const keyPattern = /^[a-f0-9]{64}$/;
const stat = file => lstatSync(file, { throwIfNoEntry: false });

function entries(directory) {
  const info = stat(directory);
  if (!info) return [];
  if (!info.isDirectory()) throw Error('Expected storage directory: ' + directory);
  return readdirSync(directory).sort();
}

function regularFile(file) {
  const info = stat(file);
  if (!info?.isFile()) throw Error('Expected regular storage file: ' + file);
  return info.size;
}

function checkpoints(root, key) {
  const directory = path.join(root, 'runs');
  const rows = [];
  for (const name of entries(directory)) {
    if (!name.endsWith('.json')) continue;
    const runId = name.slice(0, -5);
    if (!isRunId(runId)) continue;
    const file = path.join(directory, name);
    try {
      const bytes = regularFile(file);
      const state = readRunFile(file, runId);
      if (!path.isAbsolute(state.project) || worktreeKey(state.project) !== key ||
          !Array.isArray(state.active) || !Array.isArray(state.ends))
        throw Error('Invalid checkpoint or project binding');
      rows.push({ file, runId, bytes, state });
    } catch (error) {
      rows.push({ file, runId, error: error.message });
    }
  }
  return rows;
}

function referencedBy(source, other) {
  if (Object.values(other.children ?? {}).includes(source.runId))
    return true;
  const input = other.inputs?.workflowInput ?? other.inputs ?? {};
  return [input.architecture_context, input.previous_architecture, input.technical_design_context]
    .some(ref => ref?.runId === source.runId ||
      (ref?.decisionId && source.decisions?.some(decision => decision.id === ref.decisionId)));
}

// A receipt filename is the digest of the exact proposal bytes. Never infer
// ownership from a short code or remove a whole confirmations directory.
function confirmationFiles(root, state) {
  const directory = path.join(root, 'confirmations');
  const proposals = entries(directory);
  const receipts = path.join(directory, 'receipts');
  const info = stat(receipts);
  if (info && !info.isDirectory()) throw Error('Invalid receipt directory');
  const files = [];
  for (const name of proposals) {
    if (!/^[0-9a-f]{20}\.pending$/.test(name)) continue;
    const file = path.join(directory, name);
    regularFile(file);
    const bytes = readFileSync(file);
    const proposal = JSON.parse(bytes);
    if (proposal.runId !== state.runId || proposal.project !== state.project) continue;
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (!name.startsWith(digest.slice(0, 20))) throw Error('Confirmation digest mismatch');
    const receipt = path.join(receipts, digest);
    if (stat(receipt)) files.push({ file: receipt, bytes: regularFile(receipt) });
    files.push({ file, bytes: bytes.length });
    // The explanation written beside a proposal belongs to the same run.
    const explanation = path.join(directory, name.slice(0, 20) + '.brief.json');
    if (stat(explanation)) files.push({ file: explanation, bytes: regularFile(explanation) });
  }
  return files;
}

function inspect(root, key, rows, row, options, locked = false) {
  const { state, runId, file, bytes } = row;
  if (row.error) return { key, runId, blocked: row.error };
  const project = state.project;
  const present = !!stat(project);
  const completed = !state.active.length && !!state.ends.length;
  const result = { key, runId, project, present, completed, checkpointBytes: bytes };
  if (!locked && stat(file + '.lock')) result.blocked = 'Run is locked';
  else if (!completed && (present || !options.abandoned))
    result.blocked = present ? 'Run is not complete' : 'Missing project with unfinished run. Requires --abandoned';
  else if (state.handoff && !state.childOf) result.blocked = 'Run is frozen for handoff';
  else if (rows.some(other => other.error)) result.blocked = 'Cannot check references in a damaged store';
  else if (rows.some(other => other !== row && referencedBy(state, other.state)))
    result.blocked = 'Referenced by another run';
  else if (present) {
    const legacy = path.join(project, '.polyforge/local/runs', runId + '.json');
    if (stat(legacy) || (!locked && stat(legacy + '.lock'))) result.blocked = 'Legacy checkpoint or lock still exists';
  }
  if (options.preview && !result.blocked) {
    result.files = [...confirmationFiles(root, state), { file, bytes }];
    result.bytes = result.files.reduce((sum, item) => sum + item.bytes, 0);
  }
  return result;
}

function prune(root, key, row, options, noSymlinkParents) {
  const { runId, state } = row;
  const present = !!stat(state.project);
  let roots = [root];
  if (present) {
    // Never create a lock in a project supplied by a checkpoint unless Git
    // independently resolves it back to this repository and storage key.
    noSymlinkParents(path.join(state.project, '.polyforge/local/runs'), true);
    const storage = runStorage(state.project);
    if (storage.primary !== root) throw Error('Project no longer belongs to this worktree store');
    roots = storage.roots;
  }
  return withRunLocks(roots, runId, () => {
    const rows = checkpoints(root, key);
    const current = rows.find(item => item.runId === runId);
    if (!current?.state || current.state.checksum !== row.state.checksum)
      throw Error('Checkpoint changed. Inspect storage again.');
    const plan = inspect(root, key, rows, current, options, true);
    if (plan.blocked) throw Error(plan.blocked);
    if (plan.present !== present) throw Error('Project changed. Inspect storage again.');
    for (const { file } of plan.files) unlinkSync(file);
    return { ...plan, removed: true };
  });
}

export function manageStorage(args, resolveProject, noSymlinkParents) {
  const [action, ...flags] = args;
  if (!['list', 'prune'].includes(action)) throw Error('Expected storage list or storage prune');
  const { values, tokens } = parseArgs({ args: flags, tokens: true, options: {
    project: { type: 'string' }, run: { type: 'string' }, key: { type: 'string' },
    'dry-run': { type: 'boolean' }, abandoned: { type: 'boolean' },
  } });
  const names = tokens.filter(token => token.kind === 'option').map(token => token.name);
  if (names.length !== new Set(names).size) throw Error('Duplicate storage option');
  const { run, key, abandoned } = values;
  const preview = action === 'prune';
  const remove = preview && !values['dry-run'];
  if (run !== undefined && !isRunId(run)) throw Error('Invalid run ID');
  if (key !== undefined && !keyPattern.test(key)) throw Error('Invalid worktree key');
  if (remove && !run) throw Error('Deletion requires --run ID. Use --dry-run to preview.');
  if (!preview && (abandoned || values['dry-run'])) throw Error('Use storage prune for cleanup options');
  const directory = path.join(commonRoot(resolveProject(values.project)), '.polyforge/local/worktrees');
  noSymlinkParents(directory, true);
  const options = { preview, abandoned };
  const matches = [];
  for (const name of entries(directory)) {
    if (!keyPattern.test(name) || (key && key !== name)) continue;
    const root = path.join(directory, name);
    if (!stat(root)?.isDirectory()) throw Error('Invalid worktree storage directory');
    const rows = checkpoints(root, name);
    for (const row of rows) {
      if (!run || row.runId === run) matches.push({ root, key: name, row, rows });
    }
  }
  if (run && !matches.length) throw Error('No matching shared run');
  if (!remove) return matches.map(m => inspect(m.root, m.key, m.rows, m.row, options));
  if (matches.length !== 1) throw Error('Ambiguous run ID. Select a worktree with --key.');
  const match = matches[0];
  const plan = inspect(match.root, match.key, match.rows, match.row, options);
  if (plan.blocked) throw Error(plan.blocked);
  const result = prune(match.root, match.key, match.row, options, noSymlinkParents);
  // Only remove empty directories of a missing checkout. Never recurse.
  if (!result.present) {
    for (const dir of ['confirmations/receipts', 'confirmations', 'runs', '']) {
      noSymlinkParents(path.join(match.root, dir), true);
      try { rmdirSync(path.join(match.root, dir)); }
      catch (error) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error; }
    }
  }
  return result;
}
