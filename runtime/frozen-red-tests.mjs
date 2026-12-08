import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';

export function verifyFrozenRedTests(project, red, proof) {
  if (!red || !proof || red.redCommit !== proof.redCommit || !isDeepStrictEqual(red.testPaths, proof.testPaths))
    throw new Error('Fix must preserve the recorded red test commit and paths');
  const { redCommit, testPaths } = red;
  const validPath = (file) => typeof file === 'string' &&
    file.split('/').every((part) => part && part !== '..' && part !== '.') && !/[\\:\x00-\x1f]/.test(file);
  if (!/^[0-9a-f]{40}$/i.test(redCommit) || !Array.isArray(testPaths) || !testPaths.length ||
      !testPaths.every(validPath))
    throw new Error('Invalid frozen red test paths or commit');

  const git = (...args) => spawnSync('git', ['--literal-pathspecs', ...args], {
    cwd: project, encoding: 'utf8', windowsHide: true, timeout: 10000,
  });
  const tracked = git('ls-tree', '-r', '--name-only', '-z', `${redCommit}^{commit}`, '--', ...testPaths);
  const trackedPaths = new Set(tracked.stdout?.split('\0'));
  if (tracked.status !== 0 || testPaths.some((file) => !trackedPaths.has(file)))
    throw new Error('Cannot verify frozen red test files at the recorded commit');
  const diff = git('diff', '--quiet', '--no-ext-diff', '--no-textconv', redCommit, '--', ...testPaths);
  if (diff.status === 1) throw new Error('The checkout changed a frozen red test file');
  if (diff.status !== 0) throw new Error('Cannot verify frozen red test files in the checkout');
}
