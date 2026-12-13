import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
// Only Phase 03 implementation files are in scope, not historical or unrelated features.
const paths = ['shared/adlc/efficiency', 'runtime/efficiency', 'runtime/efficiency-host.mjs', 'scripts/efficiency-parity.mjs'];
const forbidden = /bakeoff|experimentArm|controlGroup|shadowSeat|randomAssign/i;
export function scanNoBakeoff(base = root, entries = paths) {
  const failures = [];
  function scan(path) {
    if (!existsSync(path)) return;
    const entries = readdirSync(path, { withFileTypes: true });
    for (const entry of entries) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) scan(child);
      else if (entry.isFile() && /\.(?:mjs|js|json|mts)$/.test(entry.name) && forbidden.test(readFileSync(child, 'utf8'))) failures.push(relative(base, child));
    }
  }
  for (const entry of entries) {
    const path = resolve(base, entry);
    if (!existsSync(path)) continue;
    if (/\.(?:mjs|js|json|mts)$/.test(path)) { if (forbidden.test(readFileSync(path, 'utf8'))) failures.push(relative(base, path)); }
    else scan(path);
  }
  return failures;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const failures = scanNoBakeoff();
  if (failures.length) { console.error('Forbidden Phase 03 identifiers: ' + failures.join(', ')); process.exitCode = 1; }
  else console.log('Phase 03 static scan passed.');
}
