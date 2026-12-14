import os from 'node:os';
import path from 'node:path';
import { canonical, sha256 } from '../shared/adlc/scheduling/canonical.mjs';
import { commonRoot } from './project-path.mjs';
import { readLocalLedger } from './scheduler-local-custody.mjs';

// Kept separate from the host so the engine can ask the question without a
// circular import and without creating any state or taking a lock.
export const localHostDirectory = (project, home = os.homedir()) =>
  path.join(home, '.polyforge', 'hosts', sha256(commonRoot(project)).slice(7, 23));

// True only if this exact run has its own enable record for the current plan.
export function localSchedulingEnabled(project, runId, planDigest, home = process.env.POLYFORGE_HOME) {
  const document = readLocalLedger(path.join(localHostDirectory(project, home), 'custody'));
  const record = document?.enabled && Object.hasOwn(document.enabled, runId) ? document.enabled[runId] : null;
  return !!record && typeof record === 'object' && record.planDigest === planDigest;
}

// Entries of this run that still hold capacity or owe cost settlement.
export function localUnsettledEntries(project, runId, home = process.env.POLYFORGE_HOME) {
  const document = readLocalLedger(path.join(localHostDirectory(project, home), 'custody'));
  return (document?.entries ?? []).filter(entry => entry.runId === runId && (entry.state !== 'released' || entry.commitment?.outstanding === true));
}
