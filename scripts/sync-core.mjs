import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
const [, , source, mode] = process.argv;
if (!source || !['--check', '--write'].includes(mode))
  throw Error('Usage: node scripts/sync-core.mjs CORE_ROOT --check|--write');
for (const [name, target] of [
  ['evidence-contracts', 'shared/adlc/evidence-contracts.mjs'],
  ['workflow-contracts', 'shared/workflow-contracts.mjs'],
]) {
  const file = new URL('../' + target, import.meta.url);
  const normalize = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
  const upstream = normalize(resolve(source, 'src/core', name + '.mjs'));
  if (upstream === normalize(file)) continue;
  if (mode === '--check') throw Error('Core contract differs: ' + target);
  writeFileSync(file, upstream);
  console.log('Review changes and tests for ' + target);
}
