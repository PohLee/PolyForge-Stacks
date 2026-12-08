import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
    request(replyContext) {
      if (replyContext !== undefined && !/^[0-9a-f]{64}$/.test(replyContext))
        throw new Error('Invalid harness reply context');
      if (verdict() === 'decline') throw new Error('The local owner declined this proposal.');
      const lock = path.join(state.project, '.agents/polyforge/stack.lock.json');
      const hooksEnabled = !existsSync(lock) || JSON.parse(readFileSync(lock, 'utf8')).harnessConfirmations;
      if (!hooksEnabled) replyContext = undefined;
      else if (!replyContext && process.env.CODEX_THREAD_ID) {
        const chat = createHash('sha256').update('codex:' + process.env.CODEX_THREAD_ID).digest('hex');
        if (existsSync(path.join(directory, 'sessions', chat))) replyContext = chat;
      }
      mkdirSync(directory, { recursive: true });
      try {
        writeFileSync(file + '.pending', bytes, { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if (error.code !== 'EEXIST' || readFileSync(file + '.pending', 'utf8') !== bytes) throw error;
      }
      if (replyContext) {
        const chats = path.join(directory, 'chats');
        mkdirSync(chats, { recursive: true });
        appendFileSync(path.join(chats, replyContext), code + '\n', { mode: 0o600 });
      }
      const dispatcher = fileURLToPath(new URL('../bin/polyforge.mjs', import.meta.url));
      return {
        status: 'awaiting-confirmation', runId: state.runId, revision, proposal: JSON.parse(message),
        confirm: 'polyforge confirm ' + code, decline: 'polyforge decline ' + code,
        terminal: {
          directory: state.project,
          confirm: ['node', dispatcher, 'confirm', code, '--project', '.'],
          decline: ['node', dispatcher, 'decline', code, '--project', '.'],
        },
        ...(replyContext && { shortReplies: { confirm: '\u786e\u8ba4', decline: '\u62d2\u7edd' } }),
        instruction: replyContext
          ? 'Show the proposal and ask for a short reply. Retry the same submission. If it is still pending after a reply, show the user the terminal commands to run from terminal.directory.'
          : 'Show the proposal and format terminal.confirm and terminal.decline for the user to run in their own terminal from terminal.directory. Retry the same submission after the user records their choice.',
      };
    },
  };
}
