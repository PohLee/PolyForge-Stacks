import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { isGitObjectId } from '../shared/adlc-creative-team/contracts/git-object-id.mjs';

const isCommit = value => typeof value === 'string' && isGitObjectId(value.toLowerCase());

export function verifyFrozenRedTests(project, red, proof, candidate) {
  if (!red || !proof || red.redCommit !== proof.redCommit || !isDeepStrictEqual(red.testPaths, proof.testPaths))
    throw new Error('Fix must preserve the recorded red test commit and paths');
  const { redCommit, testPaths } = red;
  const validPath = (file) => typeof file === 'string' &&
    file.split('/').every((part) => part && part !== '..' && part !== '.') && !/[\\:\x00-\x1f]/.test(file);
  if (!isCommit(redCommit) || !Array.isArray(testPaths) || !testPaths.length ||
      !testPaths.every(validPath))
    throw new Error('Invalid frozen red test paths or commit');
  const git = (...args) => spawnSync('git', ['--no-replace-objects', '--literal-pathspecs', ...args], {
    cwd: project, encoding: 'utf8', windowsHide: true, timeout: 10000,
  });
  const format = git('rev-parse', '--show-object-format').stdout?.trim();
  const length = format === 'sha256' ? 64 : format === 'sha1' ? 40 : 0;
  if (redCommit.length !== length) throw new Error('Invalid frozen red test paths or commit');
  if (candidate && (!isCommit(candidate.headSha) || candidate.headSha.length !== length))
    throw new Error('Frozen red tests require the exact PR head commit');

  const tracked = git('ls-tree', '-r', '-z', `${redCommit}^{commit}`, '--', ...testPaths);
  if (tracked.status !== 0) throw new Error('Cannot verify frozen red test files at the recorded commit');
  const regularFiles = new Set();
  for (const entry of tracked.stdout.split('\0')) {
    const separator = entry.indexOf('\t');
    if (/^100(?:644|755) blob /.test(entry.slice(0, separator))) regularFiles.add(entry.slice(separator + 1));
  }
  if (testPaths.some((file) => !regularFiles.has(file)))
    throw new Error('Frozen red test paths must be tracked regular files at the recorded commit');
  const revisions = [`${redCommit}^{commit}`];
  if (candidate) revisions.push(`${candidate.headSha}^{commit}`);
  const diff = git('diff', '--quiet', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', ...revisions, '--', ...testPaths);
  const subject = candidate ? 'PR head' : 'checkout';
  if (diff.status === 1) throw new Error(`The ${subject} changed a frozen red test file`);
  if (diff.status !== 0) throw new Error(`Cannot verify frozen red test files at the ${subject}`);
}
