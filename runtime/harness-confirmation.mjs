import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readConfirmation } from '../install/harness-hook.mjs';
import path from 'node:path';
import { runStorage } from './project-path.mjs';
import { fileURLToPath } from 'node:url';

export const localOwner = Object.freeze({ id: 'local-owner', kind: 'human', roles: Object.freeze(['human-owner']) });

import { riskSummary } from './risk-brief.mjs';
import { ownerLanguage, ownerHints, replyLabels } from './owner-language.mjs';
const askOwner = ownerLanguage + ' ' + 'If your harness has a question tool with options, show the full proposal and its evidence in chat first, ' +
  'then ask with exactly two options labeled with shortReplies.confirm and shortReplies.decline. Translate both labels into the conversation language. Keep the proposal code and outcome in the details. ' +
  'Treat any other answer as the owner\'s comment: record no verdict, address the comment and ask again. ' +
  'Without such a tool, ask for the reply in chat.';

export function confirmation(state, message, { recorded = false, replay = true } = {}) {
  const { revision } = state;
  const bytes = JSON.stringify({ project: state.project, runId: state.runId, message });
  const digest = createHash('sha256').update(bytes).digest('hex');
  const code = digest.slice(0, 20);
  const verdict = () => readConfirmation(state, digest, { recorded });
  return {
    digest,
    accepted: () => verdict() === 'confirm',
    request(replyContext) {
      if (replyContext !== undefined && !/^[0-9a-f]{64}$/.test(replyContext))
        throw new Error('Invalid harness reply context');
      if (verdict() === 'decline') throw new Error('The local owner declined this proposal.');
      const risk = state.riskBriefVersion === 1 && JSON.parse(message).supportingEvidence?.risk_brief;
      const directory = path.join(runStorage(state.project, { create: true }).primary, 'confirmations');
      const file = path.join(directory, code);
      mkdirSync(directory, { recursive: true });
      try {
        writeFileSync(file + '.pending', bytes, { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if (error.code !== 'EEXIST' || readFileSync(file + '.pending', 'utf8') !== bytes) throw error;
      }
      const dispatcher = fileURLToPath(new URL('../bin/polyforge.mjs', import.meta.url));
      return {
        status: 'awaiting-confirmation', runId: state.runId, revision, proposal: JSON.parse(message),
        confirm: 'polyforge confirm ' + code, decline: 'polyforge decline ' + code,
        terminal: {
          directory: state.project,
          confirm: [process.execPath, dispatcher, 'confirm', code, '--project', '.'],
          decline: [process.execPath, dispatcher, 'decline', code, '--project', '.'],
        },
        shortReplies: replyLabels(process.env.POLYFORGE_OWNER_LOCALE ?? state.inputs?.locale ?? 'zh'),
        ...(risk && { riskSummary: riskSummary(risk, process.env.POLYFORGE_OWNER_LOCALE ?? state.inputs?.locale ?? 'zh') }),
        ownerHints: ownerHints(JSON.parse(message).nodeId),
        instruction: 'Show the exact proposal and its evidence in chat. ' + askOwner + ' Record only an explicit reply to that proposal after it was shown. Reuse that reply if this exact proposal is still pending. Execute the matching terminal.confirm or terminal.decline in terminal.directory. After confirmation, retry the original submission.',
        ...(replay && state.confirmationReplay && {
          confirm: 'polyforge confirm-apply --run ' + state.runId + ' --code ' + code,
          terminal: { directory: state.project,
            confirm: [process.execPath, dispatcher, 'confirm-apply', '--run', state.runId, '--code', code, '--project', '.'],
            decline: [process.execPath, dispatcher, 'decline', code, '--project', '.'] },
          instruction: 'Show the exact proposal and evidence to the owner. ' + askOwner + ' Only after explicit acceptance execute terminal.confirm to record and apply this proposal. Use terminal.decline for an explicit rejection.'
        }),
      };
    },
  };
}
