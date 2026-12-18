import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { pack as product } from '../shared/adlc/index.mjs';
import { pack as creative } from '../shared/adlc-creative-team/index.mjs';
import { buildAttestationBrief, buildDecisionBrief, buildStatusNotice, isOwnerText,
  renderApprovalBrief } from '../runtime/approval-brief.mjs';
import { explainProposal, previewProposal } from '../runtime/harness-confirmation.mjs';
import { ownerCopy } from '../runtime/owner-language.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha = '5489397b0c8e1f26d3a47b95ce60f1d2a8e3b4c7';
const hex = /\b[0-9a-f]{12,}\b/i;
const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

const stateFor = (extra = {}) => ({ project: '/work/project', runId: 'personal', revision: 4, mode: 'manual', stack: 'missing-stack',
  graphId: 'verification', graphVersion: '0.1.12', inputs: {}, ...extra });
const message = (nodeId, outcome, extra = {}) => JSON.stringify({ purpose: 'polyforge-local-decision-v1', checkpoint: sha, nodeId,
  actor: 'local-owner', outcome, rationale: 'Checked', evidence: ['merge_evidence'], subjects: { merge_pr_head: { version: sha } }, ...extra });

for (const locale of ['en', 'zh'])
  test(`every shipped owner decision builds a plain ${locale} explanation from its own outcomes`, () => {
    const copy = ownerCopy(locale);
    for (const pack of [product, creative]) for (const graph of pack.graphs) for (const node of graph.nodes) {
      if (node.type !== 'decision') continue;
      for (const outcome of node.outcomes) {
        const ref = `${graph.id}@${graph.version}/${node.id}/${outcome}`;
        const brief = buildDecisionBrief({ locale, copy, node, outcome, options: node.outcomes, mode: 'manual',
          graph: { id: graph.id, version: graph.version }, details: { proposalCode: 'a'.repeat(20), checkpoint: sha } });
        const { summary, details } = renderApprovalBrief(brief);
        for (const text of [brief.title, brief.lead, brief.why, brief.ifConfirmed, brief.ifDeclined, ...brief.notAuthorized])
          assert.ok(isOwnerText(text), `${ref}: ${text}`);
        assert.doesNotMatch(summary, hex, ref);
        assert.match(details, new RegExp(sha), ref);
      }
    }
  });

test('without the pinned definition the explanation names what it knows and does not guess the rule', () => {
  const brief = explainProposal(stateFor(), message('g5', 'accept'), { code: 'c'.repeat(20), locale: 'en' });
  assert.equal(brief.title, 'Decide whether to request a code merge');
  assert.match(brief.why, /keeps this choice with you/);
  assert.doesNotMatch(brief.why, /No agent role is assigned/);
  assert.match(brief.ifConfirmed, /request a merge of exactly this version/);
  assert.match(brief.ifDeclined, /Nothing is recorded/);
  assert.match(brief.notAuthorized.join(' '), /release, a deployment/);
  assert.equal(brief.details.proposalCode, 'c'.repeat(20));
  assert.equal(brief.details.checkpoint, sha);
  assert.doesNotMatch(renderApprovalBrief(brief).summary, hex);
});

test('the pinned definition decides the reason and the next step of each outcome', t => {
  const file = path.join(root, 'dist/portable/adlc/definition.json');
  if (!fs.existsSync(file)) return t.skip('build the portable definition first');
  const bytes = fs.readFileSync(file);
  const state = stateFor({ stack: 'adlc', definitionDigest: hash(bytes) });
  const brief = explainProposal(state, message('g5', 'hold'), { code: 'd'.repeat(20), locale: 'en' });
  assert.match(brief.why, /In manual mode the rule for this decision requires a person/);
  assert.match(brief.ifConfirmed, /Nothing is merged and the pull request stays open/);
  // A definition that no longer matches the run is not trusted for the reason.
  const stale = explainProposal({ ...state, definitionDigest: '0'.repeat(64) }, message('g5', 'hold'), { code: 'd'.repeat(20), locale: 'en' });
  assert.match(stale.why, /keeps this choice with you/);
  const escalated = explainProposal({ ...state, escalated: { g5: true } }, message('g5', 'hold'), { code: 'd'.repeat(20), locale: 'en' });
  assert.match(escalated.why, /escalated this decision to you/);
  const rework = explainProposal({ ...state, graphId: 'implementation', graphVersion: '0.2.0' },
    message('implementation-gate', 'rework'), { code: 'e'.repeat(20), locale: 'en' });
  assert.match(rework.ifConfirmed, /Sends the implementation back/);
});

test('a harness attestation asks for an action and discloses what the harness could not verify', () => {
  const claims = { currentContracts: true, initialBaselineReviewed: true, reviewedScope: { commit: sha, version: 2 }, contractId: 'REQ-14' };
  const attestation = JSON.stringify({ purpose: 'polyforge-harness-attestation-v1', nodeId: 'start', outcome: 'start', revision: 0,
    runId: 'personal', graphId: 'implementation', graphVersion: '0.2.0', claims, definitionDigest: sha });
  const brief = explainProposal(stateFor({ graphId: 'implementation', graphVersion: '0.2.0' }), attestation, { code: 'f'.repeat(20), locale: 'en' });
  const { summary, details } = renderApprovalBrief(brief);
  assert.equal(brief.kind, 'attestation');
  assert.match(summary, /Start this workflow on the contracts you reviewed\?/);
  assert.match(summary, /Not verified by the system/);
  assert.match(summary, /Check the version in the supporting record yourself, or ask an operator to configure signed verification/);
  for (const raw of ['currentContracts', 'initialBaselineReviewed', 'true', sha, 'REQ-14']) assert.ok(!summary.includes(raw), raw);
  assert.match(details, new RegExp(sha));
  assert.match(details, /proposalCode = f{20}/);
});

test('an owner review also lists the claims it confirms as plain statements', () => {
  const claims = { currentContracts: true, localRevisionReviewed: true, reviewedRevision: { head: sha } };
  const brief = explainProposal(stateFor(), message('g5', 'accept', { confirmsClaims: claims }), { code: 'a'.repeat(20), locale: 'en' });
  assert.ok(brief.statements.some(row => /You reviewed the local revision/.test(row)));
  assert.ok(brief.unverified.length >= 3);
  assert.doesNotMatch(renderApprovalBrief(brief).summary, hex);
});

test('a risk brief is carried into the explanation and requires the exception authority', () => {
  const risk = { id: 'T1', risk: 'Contact details may appear in events', impact: 'Unintended disclosure', affected: 'Customers',
    safeguards: 'Event field allowlist', evidence: 'Privacy test report', residualRisk: 'Old events unchecked',
    approveEffect: 'Skip the regression check', declineEffect: 'Revise the plan', recommendation: 'Keep the check',
    rationale: 'Coverage is missing', approver: 'Lead engineer', whyAsked: 'The plan assigns this to you', started: false };
  const brief = explainProposal(stateFor({ riskBriefVersion: 1 }), message('verification-exception', 'accept',
    { supportingEvidence: { risk_brief: risk, owner_brief: { recommendation: 'Keep the check', checksMissing: ['Historical replay'] } } }),
  { code: 'b'.repeat(20), locale: 'en' });
  const { summary } = renderApprovalBrief(brief);
  assert.match(brief.why, /accepting a risk or an exception/);
  assert.match(summary, /Unintended disclosure/);
  assert.match(summary, /Recommendation: Keep the check/);
  assert.match(summary, /- Historical replay/);
});

test('an incomplete explanation is refused before any request is written', () => {
  const base = { code: 'a'.repeat(20), locale: 'en' };
  for (const owner_brief of [{ recommendation: `Approve ${sha}` }, { recommendation: 'Set headSha to true' }, { checksDone: 'CI passed' }])
    assert.throws(() => explainProposal(stateFor(), message('g5', 'accept', { supportingEvidence: { owner_brief } }), base),
      /plain language|must be a list/);
  assert.throws(() => explainProposal(stateFor(), message('', 'accept'), base), /decision step is missing/);
  assert.throws(() => buildAttestationBrief({ locale: 'en', copy: ownerCopy('en'), node: { id: 'start' }, claims: {}, details: { a: 1 } }),
    /claims to confirm are missing/);
});

test('a status update has no approval choices', () => {
  const notice = buildStatusNotice({ locale: 'zh', headline: '\u4e3b\u5206\u652f\u5df2\u66f4\u65b0', happened: '\u5df2\u540c\u6b65\u5206\u652f\u5e76\u91cd\u65b0\u8fd0\u884c\u68c0\u67e5\u3002' });
  assert.deepEqual(notice.choices, []);
  assert.doesNotMatch(renderApprovalBrief(notice).summary, /\u786e\u8ba4|\u62d2\u7edd/);
});

// The same flow through the real command line: request, list, hook listing and cleanup.
function personal(t, env = {}) {
  const project = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'polyforge-explain-')));
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  const environment = { ...process.env, ...env };
  for (const key of ['POLYFORGE_AUTHORITY', 'POLYFORGE_RUN_ID', 'PAPERCLIP_RUN_ID', 'PAPERCLIP_TASK_ID']) delete environment[key];
  const invoke = (args) => spawnSync(process.execPath, args, { cwd: project, encoding: 'utf8', env: environment });
  const run = (...args) => invoke([path.join(root, 'bin/polyforge.mjs'), ...args, '--project', project]);
  const cli = (...args) => {
    const result = run(...args);
    if (result.status !== 0) throw Error(result.stderr);
    return JSON.parse(result.stdout);
  };
  const write = (name, value) => fs.writeFileSync(path.join(project, name), JSON.stringify(value));
  cli('init', '--scope', 'project', '--stacks', 'adlc-creative');
  write('inputs.json', { scope: 'none', surfaceMode: 'none', explorationMode: 'none' });
  const id = ['--run', 'personal'];
  cli('start', ...id, '--stack', 'adlc-creative', '--graph', 'creative-intake', '--mode', 'manual', '--inputs', 'inputs.json');
  for (const [nodeId, kind, value] of [
    ['read-context', 'context_inventory', { summary: 'No surface change', sources: ['brief'] }],
    ['clarify-brief', 'clarification_record', { questions: ['Design needed?'], knownAnswers: ['No'] }],
    ['synthesize-brief', 'creative_brief', { objective: 'No visual changes', audience: 'maintainers' }],
  ]) {
    write('task.json', { nodeId, actor: 'worker', session: nodeId, artifacts: { [kind]: { version: '1', value } } });
    cli('submit', ...id, '--data', 'task.json');
  }
  const proposal = { nodeId: 'route-work', outcome: 'no-design-work', rationale: 'No design requested',
    evidence: ['creative_brief', 'scope', 'surfaceMode', 'explorationMode'] };
  write('decision.json', proposal);
  const folder = path.join(project, '.polyforge/local/confirmations');
  return { project, cli, run, write, id, proposal, decide: () => cli('decide', ...id, '--data', 'decision.json'), folder };
}

test('the request, the listing and the hook all show the same plain explanation', { timeout: 120000 }, (t) => {
  const { cli, decide, folder, write, proposal } = personal(t, { POLYFORGE_OWNER_LOCALE: 'en' });
  const pending = decide();
  const code = pending.confirm.split(' ').at(-1);
  const { title, summary, details } = pending.explanation;
  assert.equal(title, 'Choose the design work needed');
  assert.match(summary, /Why this needs you: In manual mode the rule for this decision requires a person/);
  assert.match(summary, /If you confirm: Records .No design needed. as your decision/);
  assert.match(summary, /If you decline: Nothing is recorded/);
  assert.match(summary, /This does not authorize:/);
  assert.doesNotMatch(summary, new RegExp(code));
  assert.doesNotMatch(summary, hex);
  assert.match(details, new RegExp('proposalCode = ' + code));
  assert.match(details, /checkpoint = [0-9a-f]{64}/);
  assert.match(pending.instruction, /Never ask the owner to approve a hash, a code or a bare fact/);
  assert.match(pending.instruction, /question tool with options.*shortReplies\.confirm and shortReplies\.decline.*record no verdict.*Without such a tool, ask for the reply in chat/);
  assert.deepEqual(pending.shortReplies, { confirm: 'Confirm', decline: 'Decline' });

  const [listed] = cli('confirmations');
  assert.deepEqual(listed.explanation, { title, summary, details });
  assert.equal(listed.explanationMissing, undefined);

  // An explanation that names another proposal is never shown, and a missing one is called out.
  const sidecar = path.join(folder, code + '.brief.json');
  const original = fs.readFileSync(sidecar, 'utf8');
  fs.writeFileSync(sidecar, JSON.stringify({ ...JSON.parse(original), digest: '0'.repeat(64) }));
  assert.equal(cli('confirmations')[0].explanation, null);
  assert.match(cli('confirmations')[0].explanationMissing, /no plain-language explanation/);
  fs.unlinkSync(sidecar);
  assert.equal(cli('confirmations')[0].explanation, null);
  assert.deepEqual(decide().explanation, pending.explanation, 'a repeated request restores it');
  assert.deepEqual(cli('confirmations')[0].explanation, listed.explanation);

  // A request carrying machine wording is refused and writes nothing.
  const before = fs.readdirSync(folder).sort();
  write('decision.json', { ...proposal, rationale: 'Another disposition', supportingEvidence: { owner_brief: { recommendation: `Approve ${sha}` } } });
  assert.throws(decide, /plain language/);
  assert.deepEqual(fs.readdirSync(folder).sort(), before);
  write('decision.json', { ...proposal, rationale: 'Another disposition',
    supportingEvidence: { owner_brief: { recommendation: 'Choose no design work', checksDone: ['Brief reviewed'] } } });
  const detailed = decide();
  assert.match(detailed.explanation.summary, /Recommendation: Choose no design work/);
  assert.match(detailed.explanation.summary, /- Brief reviewed/);
});

test('the explanation follows the owner language and a stale reply is reported as history', { timeout: 120000 }, (t) => {
  const { cli, run, decide, id } = personal(t, { POLYFORGE_OWNER_LOCALE: 'zh-CN' });
  const pending = decide();
  assert.match(pending.explanation.summary, /\u4e3a\u4ec0\u4e48\u9700\u8981\u4f60/);
  assert.match(pending.explanation.summary, /\u5982\u679c\u4f60\u786e\u8ba4/);
  assert.match(pending.explanation.summary, /\u8fd9\u4e0d\u4f1a\u6388\u6743/);
  assert.doesNotMatch(pending.explanation.summary, hex);
  cli('recover', ...id);
  const code = pending.confirm.split(' ').at(-1);
  const stale = run('confirm', code);
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /stale/);
  assert.match(stale.stderr, /kept as history and nothing was applied/);
  assert.deepEqual(cli('confirmations'), []);
});

test('a signed flow can preview the same explanation before it signs exact bytes', () => {
  const preview = previewProposal(stateFor({ approvalMode: 'signed' }), message('g5', 'accept'), { locale: 'en' });
  assert.match(preview.summary, /Lets the system request a merge of exactly this version/);
  assert.doesNotMatch(preview.summary, hex);
  assert.match(preview.details, new RegExp(sha));
  assert.equal(preview.brief.form, 'confirm');
});
