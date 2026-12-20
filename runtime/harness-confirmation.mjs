import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readConfirmation } from '../install/harness-hook.mjs';
import path from 'node:path';
import { runStorage } from './project-path.mjs';
import { fileURLToPath } from 'node:url';

export const localOwner = Object.freeze({ id: 'local-owner', kind: 'human', roles: Object.freeze(['human-owner']) });

import { riskSummary } from './risk-brief.mjs';
import { ownerLanguage, ownerHints, ownerCopy, replyLabels } from './owner-language.mjs';
import { buildAttestationBrief, buildDecisionBrief, renderApprovalBrief } from './approval-brief.mjs';
const askOwner = ownerLanguage + ' Pause only this run and its dependents. Continue other authorized Epics in separate sessions. ' +
  'If your harness has a nonblocking question tool with options or this session is dedicated to the affected run and has a question tool with options, show the full proposal and its evidence in chat first, ' +
  'then ask with exactly two options labeled with shortReplies.confirm and shortReplies.decline. Translate both labels into the conversation language. Keep the proposal code and outcome in the details. ' +
  'Treat any other answer as the owner\'s comment: record no verdict, address the comment and ask again. ' +
  'Without such a tool, ask for the reply in chat.';
const showExplanation = 'Lead with explanation.summary in the owner\'s language: the decision, what accepting and declining each do, why it is theirs and what stays unverified. ' +
  'Never ask the owner to approve a hash, a code or a bare fact, and keep explanation.details out of the question. ';

// The pinned definition says who may answer. Without it the explanation says less instead of guessing.
function pinnedDefinition(state) {
  try {
    if (typeof state.stack !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(state.stack)) return null;
    const bytes = readFileSync(fileURLToPath(new URL('../dist/portable/' + state.stack + '/definition.json', import.meta.url)));
    if (state.definitionDigest && createHash('sha256').update(bytes).digest('hex') !== state.definitionDigest) return null;
    return JSON.parse(bytes);
  } catch {
    return null;
  }
}

const matches = (when, outcome) => Array.isArray(when) ? when.includes(outcome) : when === outcome;

// The explanation of one request: decision, consequences, reason and supporting details.
export function explainProposal(state, message, { code, revision = state.revision, locale } = {}) {
  const msg = JSON.parse(message);
  const copy = ownerCopy(locale);
  const definition = pinnedDefinition(state);
  const graph = definition?.graphs?.find(g => g.id === state.graphId && (!state.graphVersion || g.version === state.graphVersion));
  const node = graph?.nodes?.find(n => n.id === msg.nodeId);
  const supporting = msg.supportingEvidence ?? {};
  const base = { graph: { id: state.graphId, version: state.graphVersion }, node: { id: msg.nodeId, type: node?.type, role: node?.type === 'task' ? node.review?.supervisorRole : node?.role },
    locale, copy, ownerBrief: supporting.owner_brief };
  const details = { proposalCode: code, runId: state.runId, revision, checkpoint: msg.checkpoint, outcome: msg.outcome,
    actor: msg.actor, session: msg.session, subjects: msg.subjects, evidence: msg.evidence, graphVersion: state.graphVersion, mode: state.mode,
    ...(msg.grooming && { grooming: msg.grooming }) };
  if (msg.purpose === 'polyforge-refresh-resume-v1') {
    const label = copy.text('Resume branch updates', '\u6062\u590d\u5206\u652f\u66f4\u65b0');
    return buildDecisionBrief({ ...base, copy: { ...copy, title: () => label },
      outcome: 'resume', labels: { resume: label },
      reason: copy.text('Repeated failures stopped automatic retries. Only you can restart them.', '\u8fde\u7eed\u5931\u8d25\u540e\u5df2\u6682\u505c\u81ea\u52a8\u91cd\u8bd5\uff0c\u53ea\u6709\u4f60\u53ef\u4ee5\u6062\u590d\u3002'),
      effects: { resume: copy.text('Reset the retry budget for pull request #' + msg.subject.pullNumber +
        ' and allow branch updates and verification to resume. This grants no merge permission.',
        '\u91cd\u7f6e\u7b2c ' + msg.subject.pullNumber + ' \u53f7\u53d8\u66f4\u7684\u91cd\u8bd5\u6b21\u6570\uff0c\u6062\u590d\u5206\u652f\u540c\u6b65\u548c\u9a8c\u8bc1\u3002\u6b64\u64cd\u4f5c\u4e0d\u6388\u6743\u5408\u5e76\u3002') },
      details: { ...details, subject: msg.subject, escalation: msg.escalation, reason: msg.reason } });
  }
  if (msg.purpose === 'polyforge-harness-attestation-v1')
    return buildAttestationBrief({ ...base, claims: msg.claims, outcome: msg.outcome,
      details: { ...details, claims: msg.claims, definitionDigest: msg.definitionDigest, inputsDigest: msg.inputsDigest } });
  const type = node?.type === 'task' ? node.review?.decisionType : node?.decisionType;
  const rules = definition ? (definition.decisionRules ?? []).filter(rule => rule.mode === state.mode && rule.type === type) : undefined;
  const risk = state.riskBriefVersion === 1 ? supporting.risk_brief : undefined;
  const edges = graph?.edges?.filter(edge => edge.from === msg.nodeId);
  const options = node?.type === 'task' ? ['approve', 'rework'] : node?.outcomes ?? [];
  const grant = supporting.sync_grant;
  const expires = grant && new Date(grant.expiresAt).toISOString();
  return buildDecisionBrief({ ...base, outcome: msg.outcome, options, mode: state.mode, rules,
    ...(grant && {
      labels: { accept: copy.text('Allow one merge after clean updates', '\u5141\u8bb8\u5728\u4e3b\u5e72\u540c\u6b65\u540e\u5408\u5e76\u4e00\u6b21') },
      effects: { accept: copy.text(
        'Allow one merge of pull request #' + grant.subject.number + ' until ' + expires + '. After unrelated documentation updates on main, independent reviewers and the CTO may approve a newly tested low-risk version without asking you again. Repairs, exceptions and releases are excluded. To approve only this version, decline and request an exact-version approval.',
        '\u6388\u6743\u5728 ' + expires + ' \u524d\u5408\u5e76\u7b2c ' + grant.subject.number + ' \u53f7\u53d8\u66f4\u4e00\u6b21\u3002\u4e3b\u5e72\u4ec5\u6709\u65e0\u5173\u6587\u6863\u66f4\u65b0\u65f6\uff0c\u72ec\u7acb\u8bc4\u5ba1\u548c\u6280\u672f\u8d1f\u8d23\u4eba\u53ef\u5728\u91cd\u65b0\u6d4b\u8bd5\u540e\u6279\u51c6\u4f4e\u98ce\u9669\u7684\u65b0\u7248\u672c\uff0c\u65e0\u9700\u518d\u6b21\u8be2\u95ee\u4f60\u3002\u6388\u6743\u4e0d\u542b\u4fee\u590d\u3001\u8c41\u514d\u548c\u53d1\u5e03\u3002\u5982\u53ea\u6279\u51c6\u5f53\u524d\u7248\u672c\uff0c\u8bf7\u62d2\u7edd\u6b64\u9009\u9879\u5e76\u8981\u6c42\u5355\u72ec\u5ba1\u6279\u5f53\u524d\u7248\u672c\u3002') }
    }),
    escalated: Boolean(state.escalated?.[msg.nodeId]), claims: msg.confirmsClaims,
    riskText: risk ? riskSummary(risk, locale) : undefined,
    nextByOutcome: edges && Object.fromEntries(options.map(id => [id, edges.find(edge => matches(edge.when, id))?.to ??
      (node.reworkTarget && id === (node.reworkOutcome ?? 'rework') ? node.reworkTarget : undefined)])),
    details: { ...details, confirmedClaims: msg.confirmsClaims, ...(grant && { syncGrant: grant }) } });
}

// The same explanation for a signed flow, so a signer sees plain wording before signing exact bytes.
export function previewProposal(state, message, { locale = process.env.POLYFORGE_OWNER_LOCALE ?? state.inputs?.locale ?? 'zh', code } = {}) {
  const brief = explainProposal(state, message, { code, locale });
  return { ...renderApprovalBrief(brief), brief };
}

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
      const locale = process.env.POLYFORGE_OWNER_LOCALE ?? state.inputs?.locale ?? 'zh';
      // An owner never receives a request that lacks a plain-language explanation. Check it before writing anything.
      const brief = explainProposal(state, message, { code, revision, locale });
      const explanation = renderApprovalBrief(brief);
      const directory = path.join(runStorage(state.project, { create: true }).primary, 'confirmations');
      const file = path.join(directory, code);
      mkdirSync(directory, { recursive: true });
      try {
        writeFileSync(file + '.pending', bytes, { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if (error.code !== 'EEXIST' || readFileSync(file + '.pending', 'utf8') !== bytes) throw error;
      }
      // The proposal bytes fix the code, so the explanation sits beside them and names the digest it explains.
      writeFileSync(file + '.brief.json', JSON.stringify({ version: 1, code, digest, locale: brief.locale, ...explanation }), { mode: 0o600 });
      const dispatcher = fileURLToPath(new URL('../bin/polyforge.mjs', import.meta.url));
      return {
        status: 'awaiting-confirmation', runId: state.runId, revision, proposal: JSON.parse(message),
        explanation: { ...explanation, brief },
        confirm: 'polyforge confirm ' + code, decline: 'polyforge decline ' + code,
        terminal: {
          directory: state.project,
          confirm: [process.execPath, dispatcher, 'confirm', code, '--project', '.'],
          decline: [process.execPath, dispatcher, 'decline', code, '--project', '.'],
        },
        shortReplies: replyLabels(locale),
        ...(risk && { riskSummary: riskSummary(risk, locale) }),
        ownerHints: ownerHints(JSON.parse(message).nodeId),
        instruction: showExplanation + 'Show the exact proposal and its evidence in chat. ' + askOwner + ' Record only an explicit reply to that proposal after it was shown. Reuse that reply if this exact proposal is still pending. Execute the matching terminal.confirm or terminal.decline in terminal.directory. After confirmation, retry the original submission.',
        ...(replay && state.confirmationReplay && {
          confirm: 'polyforge confirm-apply --run ' + state.runId + ' --code ' + code,
          terminal: { directory: state.project,
            confirm: [process.execPath, dispatcher, 'confirm-apply', '--run', state.runId, '--code', code, '--project', '.'],
            decline: [process.execPath, dispatcher, 'decline', code, '--project', '.'] },
          instruction: showExplanation + 'Show the exact proposal and evidence to the owner. ' + askOwner + ' Only after explicit acceptance execute terminal.confirm to record and apply this proposal. Use terminal.decline for an explicit rejection.'
        }),
      };
    },
  };
}
