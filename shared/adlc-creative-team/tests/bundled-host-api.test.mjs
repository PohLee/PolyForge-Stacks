import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Core bundles the host API without the Pack's role, skill and policy files.
test('the host API starts runs without importing the file-reading Pack module', async t => {
  const source = fileURLToPath(new URL('..', import.meta.url));
  const copy = await mkdtemp(path.join(os.tmpdir(), 'creative-bundle-'));
  t.after(() => rm(copy, { recursive: true, force: true }));
  for (const name of ['runtime', 'graphs', 'contracts', 'adapters', 'version.mjs']) {
    await cp(path.join(source, name), path.join(copy, name), { recursive: true });
  }
  const { createCreativeHostApi } = await import(pathToFileURL(path.join(copy, 'runtime/host-api.mjs')).href);
  const api = createCreativeHostApi({ engine: {}, runValidationDigest: () => 'digest',
    resolveActor: () => { throw new Error('reached actor resolution'); } });
  await assert.rejects(api.startRun({ packId: 'creative-team', graphId: 'creative-intake' }), /reached actor resolution/);
});
