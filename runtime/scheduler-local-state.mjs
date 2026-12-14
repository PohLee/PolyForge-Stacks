import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sha256 } from '../shared/adlc/scheduling/canonical.mjs';
import { commonRoot } from './project-path.mjs';
import { createLocalCustody } from './scheduler-local-custody.mjs';

// Kept separate from the host so the engine can ask the question without a
// circular import and without creating any state as a side effect.
export const localHostDirectory = (project, home = os.homedir()) =>
  path.join(home, '.polyforge', 'hosts', sha256(commonRoot(project)).slice(7, 23));

export function localSchedulingEnabled(project, runId, home = process.env.POLYFORGE_HOME) {
  const dir = localHostDirectory(project, home), log = path.join(dir, 'custody', 'ledger.jsonl');
  if (!existsSync(log)) return false;
  const custody = createLocalCustody({ dir: path.join(dir, 'custody'), id: `local:${path.basename(dir)}` });
  return !!custody.read().document.enabled?.[runId];
}
