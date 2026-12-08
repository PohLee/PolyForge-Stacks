import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';

export const localOwner = Object.freeze({ id: 'local-owner', kind: 'human', roles: Object.freeze(['human-owner']) });

export function confirmation(state, message) {
  const { revision } = state;
  const bytes = JSON.stringify({ project: state.project, runId: state.runId, message });
  const digest = createHash('sha256').update(bytes).digest('hex');
  const code = digest.slice(0, 20);
  const directory = path.join(state.project, '.polyforge/local/confirmations');
  const file = path.join(directory, code);
  const receipt = path.join(userInfo().homedir, '.polyforge/confirmations', digest);
  const verdict = () => existsSync(receipt) ? readFileSync(receipt, 'utf8') : undefined;
  return {
    digest,
    accepted: () => verdict() === 'confirm',
    request() {
      if (verdict() === 'decline') throw new Error('The local owner declined this proposal.');
      const lock = path.join(state.project, '.agents/polyforge/stack.lock.json');
      if (existsSync(lock) && !JSON.parse(readFileSync(lock, 'utf8')).harnessConfirmations)
        throw new Error('Enable project prompt hooks with polyforge update --scope project --hooks and reload your harness.');
      mkdirSync(directory, { recursive: true });
      try {
        writeFileSync(file + '.pending', bytes, { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if (error.code !== 'EEXIST' || readFileSync(file + '.pending', 'utf8') !== bytes) throw error;
      }
      return {
        status: 'awaiting-confirmation', runId: state.runId, revision, proposal: JSON.parse(message),
        confirm: 'polyforge confirm ' + code, decline: 'polyforge decline ' + code,
        instruction: 'Show the proposal and both replies to the user. Wait for their chat reply, then retry the same submission.',
      };
    },
  };
}
