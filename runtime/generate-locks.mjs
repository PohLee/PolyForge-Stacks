import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { contractGit, generateScopedContractLocks, readTree } from './initial-contract-baseline.mjs';

function patchLines(text, prefix) {
  if (!text) return [];
  const lines = text.split('\n');
  if (text.endsWith('\n')) lines.pop();
  return lines.map(line => prefix + line);
}

// Apply the whole change set together. Git checks every preimage before writing.
export function generateLocks({ project = process.cwd(), commit, root, contractId }) {
  const checkout = realpathSync.native(project);
  const git = contractGit(checkout);
  if (git(['rev-parse', '--show-prefix']).toString().trim() ||
      git(['rev-parse', 'HEAD']).toString().trim() !== commit)
    throw new Error('Generate locks from the exact HEAD commit at the project root');
  const { locks } = generateScopedContractLocks({ project: checkout, commit, root, contractId });
  const tree = readTree(git, commit);
  const changed = [];
  const patch = [];
  for (const { path, content } of locks) {
    const file = join(checkout, path);
    const tracked = tree.has(path);
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (realpathSync.native(dirname(file)) !== dirname(file) ||
        (tracked && tree.get(path).mode !== '100644') || (info && !info.isFile()))
      throw new Error('Expected a regular contract lock: ' + path);
    const old = info ? readFileSync(file, 'utf8').replaceAll('\r\n', '\n') : '';
    if (old === content) continue;
    if ((!tracked && info) || git(['status', '--porcelain', '--untracked-files=all', '--ignored', '--', path]).length)
      throw new Error('Preserve pending changes or non-regular lock before generation: ' + path);
    changed.push(path);
    const before = patchLines(old, '-');
    const after = patchLines(content, '+');
    patch.push('diff --git a/' + path + ' b/' + path);
    if (!tracked) patch.push('new file mode 100644');
    patch.push(tracked ? '--- a/' + path : '--- /dev/null', '+++ b/' + path,
      '@@ -' + (before.length ? 1 : 0) + ',' + before.length + ' +1,' + after.length + ' @@', ...before);
    if (old && !old.endsWith('\n')) patch.push('\\ No newline at end of file');
    patch.push(...after);
  }
  if (changed.length) {
    if (git(['rev-parse', 'HEAD']).toString().trim() !== commit) throw new Error('HEAD changed during generation');
    git(['apply', '--whitespace=nowarn', '-'], patch.join('\n') + '\n');
  }
  return { commit, changed };
}
