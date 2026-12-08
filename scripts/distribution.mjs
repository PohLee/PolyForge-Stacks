import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { mapping, read, root } from './contract.mjs';

const bytes = (path) => readFileSync(new URL(path, root));
function tree(prefix) {
  const result = [];
  for (const name of readdirSync(new URL(prefix + '/', root)).sort()) {
    const path = prefix + '/' + name;
    const stat = lstatSync(new URL(path, root));
    if (stat.isDirectory()) result.push(...tree(path));
    else if (stat.isFile()) result.push(path);
    else throw new Error('Unexpected link in distribution ' + path);
  }
  return result;
}

// Include pure cross-domain dependencies without enabling the other stack.
// Restrict executable imports to Node built-ins and literal local modules.
function dependencies(paths) {
  const seen = new Set(paths);
  for (const path of seen) {
    if (!path.endsWith('.mjs')) continue;
    const source = read(path);
    for (const match of source.matchAll(
      /(?:^\s*(?:import|export)\s+(?:[^;'"]*?\s+from\s*)?|\bimport\(\s*)['"]([^'"\n]+)['"]/gm,
    )) {
      const spec = match[1];
      if (spec.startsWith('node:')) continue;
      if (!spec.startsWith('.')) throw new Error('Unexpected external import ' + spec + ' in ' + path);
      const name = posix.join(posix.dirname(path), spec);
      if (!/^(runtime|install|bin|shared)\//.test(name) || name.startsWith('shared/adlc/docs/'))
        throw new Error('Invalid distribution dependency ' + name);
      seen.add(name);
    }
  }
  return [...seen].sort();
}

export function distribution(portable) {
  const version = JSON.parse(read('package.json')).version;
  const common = dependencies([
    'package.json',
    'README.md',
    'LICENSE',
    'shared/LICENSE',
    'shared/adlc-creative-team/LICENSE',
    'shared/adlc-creative-team/third-party-notices.md',
    ...tree('shared/adlc-creative-team/sources'),
    ...tree('runtime'),
    ...tree('bin'),
    ...tree('install'),
    ...tree('docs').filter((path) => !path.includes('phase-02-')),
  ]);
  const digest = (data) => createHash('sha256').update(data).digest('hex');
  const hashes = Object.fromEntries(common.map((path) => [path, digest(bytes(path))]));
  const stacks = {};
  for (const [packId, { stack, directory }] of Object.entries(mapping)) {
    const definition = JSON.parse(portable.get(stack + '/definition.json'));
    const files = { ...hashes };
    const adapterDir = 'shared/' + directory + '/adapters';
    if (existsSync(new URL(adapterDir, root))) {
      for (const path of tree(adapterDir)) files[path] = digest(bytes(path));
    }
    for (const [path, content] of portable)
      if (path.startsWith(stack + '/')) files['dist/portable/' + path] = digest(content);
    stacks[stack] = { packId, version: definition.version, files };
  }
  return JSON.stringify({ format: 1, version, stacks }, null, 2) + '\n';
}
