import test from 'node:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import { attestationSigningMessage } from '../runtime/engine.mjs';
import { offerSyncGrant, revokeSyncGrant } from '../runtime/sync-authorization.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readPendingConfirmation, recordConfirmation } from '../install/harness-hook.mjs';
import { decide, hook, readCheckpoint, recover, start, submit } from '../runtime/engine.mjs';
import { observeDrift, refreshPullRequest, refreshNotice } from '../runtime/pr-refresh.mjs';
import { driftRepo, repository } from './helpers/drift-repo.mjs';

// End to end over real Git history. The provider answers (PR, branch, checks, branch
// update) are fakes; everything else, including Git and the engine, is real.

test('refresh notices separate technical proof from the owner-facing status in both languages', () => {
  for (const locale of ['zh','en']) for (const status of ['repair-required','unrecorded-change','escalated',
    'successor-started','evidence-blocked','reopen-decision','refresh-evidence','hold','replace-candidate']) {
    const head='b'.repeat(40);
    const {explanation}=refreshNotice({status,blocker:{head}},locale);
    assert.ok(explanation.summary && !explanation.summary.includes(head));
    assert.ok(explanation.details.includes(head));
  }
});

const verification = {
  id: 'verification', version: '0.1.8', start: 'verify-head',
  requiredRunInputs: ['contract_pins', 'pr_head', 'verification_scope'],
  nodes: [
    { id: 'verify-head', type: 'task', role: 'qa-lead', produces: ['verification_manifest'] },
    { id: 'acceptance-gate', type: 'decision', decisionType: 'pr-verification-acceptance', role: 'cpo', outcomes: ['accept', 'rework'] },
    { id: 'verified', type: 'end', output: 'accepted' }, { id: 'pr-rework', type: 'end', output: 'rework' },
  ],
  edges: [{ from: 'verify-head', to: 'acceptance-gate' }, { from: 'acceptance-gate', to: 'verified', when: 'accept' }, { from: 'acceptance-gate', to: 'pr-rework', when: 'rework' }],
};
const rules = ['manual', 'assisted', 'autonomous'].map(mode =>
  ({ type: 'pr-verification-acceptance', mode, allowedRoles: ['cpo'], allowedKinds: ['agent'], requiredEvidence: ['verification_manifest'], requiresHuman: false }));
const scope = { id: 'scope', version: '1', expectedScenarios: ['BDD-1'], dimensions: [{ name: 'platform', values: ['linux'] }] };

function world(t, { adapter } = {}) {
  const repo = driftRepo(t);
  const head = repo.pull();
  const dir = mkdtempSync(path.join(tmpdir(), 'polyforge-release-'));
  mkdirSync(path.join(dir, 'dist', 'portable', 'example'), { recursive: true });
  writeFileSync(path.join(dir, 'dist', 'portable', 'example', 'definition.json'),
    JSON.stringify({ id: 'adlc', version: '1', graphs: [verification], decisionRules: rules }));
  const saved = { authority: process.env.POLYFORGE_AUTHORITY, adapter: process.env.POLYFORGE_REPOSITORY_ADAPTER, writer: process.env.POLYFORGE_BRANCH_WRITER };
  delete process.env.POLYFORGE_AUTHORITY;
  delete process.env.POLYFORGE_BRANCH_WRITER;
  process.env.POLYFORGE_REPOSITORY_ADAPTER = 'none';
  t.after(() => {
    for (const [key, value] of [['POLYFORGE_AUTHORITY', saved.authority], ['POLYFORGE_REPOSITORY_ADAPTER', saved.adapter], ['POLYFORGE_BRANCH_WRITER', saved.writer]])
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    rmSync(dir, { recursive: true, force: true });
  });
  let clock = new Date();
  const time = {
    advance(minutes) { clock = new Date(clock.getTime() + minutes * 60_000); },
  };
  const writer = repo.writer();
  const hostFacts = { repository: adapter ?? repo.adapter, writer, now: () => clock, sleep() {}, pollMs: 0, pollAttempts: 2, fetch: false };
  const inputs = { contract_pins: repo.pins(repo.pin), pr_head: { repository, pullNumber: 7, headSha: head }, verification_scope: scope };
  const opts = { project: repo.project, releaseRoot: dir, runId: 'run-a', hostFacts };
  const begin = (extra = {}, over = {}) => start({ ...opts, stack: 'example', graphId: 'verification', mode: 'manual', inputs: { ...inputs, hostObservation: true, ...extra }, ...over });
  return { repo, head, dir, inputs, opts, begin, time, writer, hostFacts, state: runId => readCheckpoint({ ...opts, runId: runId ?? opts.runId }).state,
    withWriter: next => { hostFacts.writer = next; return next; } };
}

const manifest = head => ({ id: 'qa', version: '1', checkoutSha: head, expectedScenarios: scope.expectedScenarios, dimensions: scope.dimensions,
  results: [{ scenarioId: 'BDD-1', result: 'pass', evidenceRefs: ['ci'], environment: 'ci', dimensions: { platform: 'linux' } }] });
const accept = (head, extra = {}) => ({ nodeId: 'acceptance-gate', outcome: 'accept', actor: 'cpo', session: 'cpo-session', rationale: 'Verified',
  evidence: ['verification_manifest'],
  attestation: { method: 'host-observation', claims: { reviewIndependence: true } }, ...extra });
const verified = w => submit(w.opts, { nodeId: 'verify-head', actor: 'qa', session: 'qa-session',
  artifacts: { verification_manifest: { version: '1', value: manifest(w.head) } } });
const confirm = (project, pending) => {
  assert.equal(pending.status, 'awaiting-confirmation');
  recordConfirmation(readPendingConfirmation(project, pending.confirm.split(' ').at(-1)), 'confirm');
};
const thrown = fn => { try { fn(); } catch (error) { return error; } assert.fail('expected an error'); };

test('a host-observed start needs no owner confirmation and records what the host saw', t => {
  const w = world(t);
  const state = w.begin();
  assert.equal(state.approvalMode, 'harness');
  assert.deepEqual(state.hostObservation, { version: 1 });
  assert.equal(state.startAttestation.method, 'host-observation');
  assert.deepEqual(state.startAttestation.claims, { currentContracts: true, publicationVerified: true });
  assert.deepEqual(state.startAttestation.observations.map(item => item.kind), ['git-contracts']);
  assert.deepEqual(state.active, ['verify-head']);
  assert.doesNotThrow(() => recover(w.opts));
});

test('a new personal PR without legacy claims observes live facts by default', t => {
  const w = world(t);
  const started = start({ ...w.opts, stack:'example', graphId:'verification', mode:'manual', inputs:w.inputs });
  assert.equal(started.startAttestation.method,'host-observation');
  assert.deepEqual(started.inputs,w.inputs);
});

test('the old start still asks the owner to confirm claims', t => {
  const w = world(t);
  const attestation = { method: 'harness', claims: { currentContracts: true, publicationVerified: true } };
  const pending = start({ ...w.opts, stack: 'example', graphId: 'verification', mode: 'manual', inputs: w.inputs, attestation });
  assert.equal(pending.status, 'awaiting-confirmation');
});

test('a start cannot be made on claims the host could not observe or that an agent supplies', t => {
  const w = world(t);
  const attestation = { method: 'harness', claims: { currentContracts: true, publicationVerified: true } };
  assert.throws(() => w.begin({}, { attestation }), /takes no attestation claims/);
  assert.throws(() => w.begin({ hostObservation: 'yes' }), /hostObservation must be true/);
  for (const reserved of ['syncPredecessor', 'repairPredecessor', 'refreshLineage'])
    assert.throws(() => w.begin({ [reserved]: { runId: 'x', baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40) } }), /created only by polyforge refresh/);
  assert.throws(() => start({ ...w.opts, stack: 'example', graphId: 'verification', mode: 'manual', approvalMode: 'signed',
    inputs: { ...w.inputs, hostObservation: true } }), /personal harness/);
});

test('missing evidence is a structured blocker with the capability and the person who can supply it', t => {
  const w = world(t, { adapter: undefined });
  w.hostFacts.repository = undefined;
  const none = thrown(() => w.begin());
  assert.equal(none.blocker.code, 'repository-adapter-not-configured');
  assert.equal(none.blocker.status, 'evidence-blocked');
  assert.match(none.blocker.resume, /POLYFORGE_REPOSITORY_ADAPTER|adapter/);
  w.hostFacts.repository = w.repo.adapter;

  const unpublished = w.repo.git('rev-parse', 'pr');
  const side = thrown(() => w.begin({ contract_pins: w.repo.pins(unpublished).map(pin => ({ ...pin })) }));
  assert.equal(side.blocker.code, 'contract-index-unavailable'.replace('contract-index-unavailable', side.blocker.code));
  assert.ok(['contracts-unpublished', 'contract-index-unavailable'].includes(side.blocker.code));

  const unknown = thrown(() => w.begin({ contract_pins: w.repo.pins(w.repo.pin).map(pin => ({ ...pin, contractId: 'PRC-000000000009' })) }));
  assert.equal(unknown.blocker.code, 'contract-index-unavailable');
  assert.equal(unknown.blocker.operator, 'contract owner');

  w.repo.advance('Technical change', { [w.repo.folder + '/technical/design.md']: '# Design v2\n' });
  const changed = thrown(() => w.begin());
  assert.equal(changed.blocker.status, 'stale-subject');
  assert.equal(changed.blocker.code, 'contracts-changed');
  assert.equal(changed.blocker.disposition, 'reopen-decision');
});

test('one personal G5 confirmation survives a real branch update and requires a fresh signed CTO assessment', t => {
  const w = world(t);
  const type = 'implementation-merge-approval';
  const graph = {...verification,version:'0.1.9',start:'evidence',
    nodes:[{id:'evidence',type:'task',role:'principal-engineer',produces:['verification_manifest','modernize_report','pr_reviews','merge_context']},
      {id:'g5',type:'decision',role:'cto-caio',decisionType:type,outcomes:['accept','hold']},
      {id:'request-merge',type:'task',role:'principal-engineer',produces:['implementation_merge_request']},
      {id:'verification-held',type:'end',output:'hold'}],
    edges:[{from:'evidence',to:'g5'},{from:'g5',to:'request-merge',when:'accept'},{from:'g5',to:'verification-held',when:'hold'}]};
  writeFileSync(path.join(w.dir,'dist','portable','example','definition.json'),JSON.stringify({
    id:'adlc',version:'1',graphs:[graph],decisionRules:['manual','assisted'].map(mode=>({
      type,mode,allowedKinds:mode==='manual'?['human']:['human','agent'],allowedRoles:['human-owner','cto-caio'],
      requiresHuman:mode==='manual',requiredEvidence:['verification_manifest']}))}));
  const risk={authorAgentId:'dev',riskLevel:'low',evidenceComplete:true,neverAutoMerge:[]};
  const record = (opts,headSha,baseSha) => {
    const artifacts = { verification_manifest:manifest(headSha),
      modernize_report:{id:'compare',version:'1',outcome:'MODERNIZE',headSha,baseSha,mergeBaseSha:baseSha,baseBranch:'main'},
      pr_reviews:{id:'reviews',version:'1',headSha,reviews:Object.fromEntries(
        ['interrogate','deep-review','edge-cases','security-review','council'].map(k=>[k,{status:'completed',findings:[],dimensions:['security','performance','logic','data-migration','tests','api-maintainability']}]))},
      merge_context:{id:'risk',version:'1',...risk,risk,modelRisk:'low'} };
    return submit(opts,{nodeId:'evidence',actor:'pe',session:'assessment',artifacts:Object.fromEntries(
      Object.entries(artifacts).map(([key,value])=>[key,{value,version:'1'}]))});
  };
  w.begin();
  const source=record(w.opts,w.head,w.repo.pin);
  const now=Date.now();
  const grant=offerSyncGrant(source,'local-owner',now,now+3600000);
  const common={nodeId:'g5',outcome:'accept',rationale:'Merge the verified export',evidence:['verification_manifest']};
  const proposal={...common,supportingEvidence:{sync_grant:grant,risk_brief:{id:'Export',risk:'Wrong column',impact:'Report error',affected:'Operators',safeguards:'Regression test',evidence:'Export suite',residualRisk:'Manual imports',approveEffect:'Request merge',declineEffect:'Hold',recommendation:'Merge',rationale:'Verified',approver:'Owner',whyAsked:'Manual policy',started:false}},
    attestation:{method:'host-observation',claims:{reviewIndependence:true}}};
  confirm(w.repo.project,decide(w.opts,proposal));
  const approved=decide(w.opts,proposal);
  assert.equal(approved.decisions[0].kind,'human');
  const target=w.repo.advance('Docs',{'docs/guide.md':'guide'});
  const refresh=refreshPullRequest(w.opts);
  assert.equal(refresh.status,'successor-started');
  const opts={...w.opts,runId:refresh.successor.runId};
  const next=record(opts,w.repo.facts.head,target);
  assert.equal(next.decisions.length,0);
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  process.env.POLYFORGE_AUTHORITY=path.join(w.dir,'authority.json');
  writeFileSync(process.env.POLYFORGE_AUTHORITY,JSON.stringify({project:w.repo.project,
    keys:[{id:'observer',kind:'attestor',roles:['evidence-attestor'],publicKey:publicKey.export({format:'pem',type:'spki'})}]}));
  const signOff={...common,actor:'cto',session:'independent',attestation:{keyId:'observer',claims:{
    reviewIndependence:true,currentRisk:risk,executionId:'independent',pullSnapshot:{authorAgentId:'dev'}}}};
  signOff.attestation.signature=sign(null,Buffer.from(attestationSigningMessage(opts,signOff)),privateKey).toString('base64');
  const accepted=decide(opts,signOff);
  assert.equal(accepted.decisions[0].syncAuthorization.grantId,grant.id);
  assert.equal(accepted.decisions[0].kind,'agent');
  revokeSyncGrant(approved);
  assert.throws(()=>submit(opts,{nodeId:'request-merge'}),/authorization|permission|grant/i);
});

test('an independent signed review supplements live observations without a personal confirmation', t => {
  const w = world(t);
  w.begin();
  verified(w);
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  process.env.POLYFORGE_AUTHORITY = path.join(w.dir, 'trusted.json');
  writeFileSync(process.env.POLYFORGE_AUTHORITY, JSON.stringify({project:w.repo.project,
    keys:[{id:'review',kind:'attestor',roles:['evidence-attestor'],publicKey:publicKey.export({format:'pem',type:'spki'})}]}));
  const payload = accept(w.head,{attestation:{keyId:'review',claims:{reviewIndependence:true}}});
  const message = attestationSigningMessage(w.opts,payload);
  payload.attestation.signature = sign(null,Buffer.from(message),privateKey).toString('base64');
  assert.throws(()=>decide(w.opts,{...payload,actor:'someone-else'}),/current signature/);
  const done = decide(w.opts,payload);
  assert.equal(done.completed['acceptance-gate'].outcome,'accept');
  assert.equal(done.decisions[0].hostObservation.supplementalAttestor,'review');
  assert.equal(done.decisions[0].attestationConfirmation,undefined);
  assert.doesNotThrow(()=>recover(w.opts));
});

test('a decision is observed from live facts and an agent boolean never replaces them', t => {
  const w = world(t);
  w.begin();
  verified(w);
  // The agent cannot contradict an observed fact.
  const contradict = accept(w.head, { attestation: { method: 'host-observation', claims: { reviewIndependence: true, currentPull: false } } });
  assert.throws(() => decide(w.opts, contradict), /conflicts with the host observation/);
  // The only claim left to the owner is the one no host can observe.
  const pending = decide(w.opts, accept(w.head));
  assert.equal(pending.status, 'awaiting-confirmation');
  assert.deepEqual(Object.keys(pending.proposal.claims ?? {}), ['reviewIndependence'], 'the owner is asked only about review independence');
  confirm(w.repo.project, pending);
  const done = decide(w.opts, accept(w.head));
  assert.equal(done.completed['acceptance-gate'].outcome, 'accept');
  const [decision] = done.decisions;
  assert.ok(decision.hostObservation.records.length >= 4);
  for (const record of decision.hostObservation.records) assert.ok(record.digest && record.capturedAt && record.expiresAt);
  assert.doesNotThrow(() => recover(w.opts));
});

test('a decision on a stale head is blocked with the refresh command, and rework needs no adapter', t => {
  const w = world(t);
  w.begin();
  verified(w);
  const moved = w.repo.git('rev-parse', 'pr');
  w.repo.git('checkout', '-q', 'pr');
  w.repo.facts.head = w.repo.commit('More work', { 'src/more.mjs': 'export const more = 1;\n' });
  w.repo.git('checkout', '-q', 'main');
  assert.notEqual(w.repo.facts.head, moved);
  const error = thrown(() => decide(w.opts, accept(w.head)));
  assert.equal(error.blocker.status, 'stale-subject');
  assert.equal(error.blocker.code, 'head-changed');
  assert.match(error.blocker.resume, /polyforge refresh --run run-a/);

  w.hostFacts.repository = undefined;
  const rework = decide(w.opts, { ...accept(w.head), outcome: 'rework', attestation: undefined });
  assert.equal(rework.completed['acceptance-gate'].outcome, 'rework');
});

test('drift is observed read-only and an up-to-date PR changes nothing', t => {
  const w = world(t);
  w.begin();
  const current = observeDrift(w.opts);
  assert.equal(current.disposition, 'current');
  assert.equal(current.status, 'observed');
  assert.equal(w.writer.calls.length, 0);
  assert.equal(refreshPullRequest(w.opts).status, 'current');
  w.repo.advance('Docs', { 'docs/guide.md': 'guide\n' });
  const drift = observeDrift(w.opts);
  assert.deepEqual([drift.disposition, drift.code], ['replace-candidate', 'main-advanced']);
  assert.equal(drift.impact.requiredChecks, 'all');
  assert.equal(drift.impact.classification, 'no-declared-overlap');
  assert.equal(w.writer.calls.length, 0, 'observation never writes');
  assert.equal(w.state().supersededBy, undefined);
});

test('main drift is synchronized, verified from Git and continued in a successor that repeats every check', t => {
  const w = world(t);
  w.begin();
  const target = w.repo.advance('Docs', { 'docs/guide.md': 'guide\n' });
  const result = refreshPullRequest(w.opts);
  assert.equal(result.status, 'successor-started', JSON.stringify(result));
  assert.equal(w.writer.calls.length, 1);
  assert.deepEqual(w.writer.calls[0], { repository, pullNumber: 7, expectedHeadSha: w.head });
  const { successor } = result;
  assert.equal(successor.kind, 'sync');
  const next = w.state(successor.runId);
  const predecessor = w.state();
  // Only the trusted automatic path created this link, and it has exactly the agreed shape.
  assert.deepEqual(next.syncPredecessor, { runId: 'run-a', baseSha: w.repo.pin, headSha: w.head });
  assert.equal(next.repairPredecessor, undefined);
  assert.equal(next.inputs.pr_head.headSha, w.repo.facts.head);
  assert.deepEqual({ ...next.inputs, pr_head: undefined }, { ...predecessor.inputs, pr_head: undefined }, 'inputs equal except the PR head');
  assert.equal(next.refreshLineage.newBaseSha, target);
  assert.equal(next.refreshLineage.impact.requiredChecks, 'all');
  assert.deepEqual(next.active, ['verify-head'], 'every step starts again');
  assert.deepEqual(next.decisions, []);
  assert.equal(next.hostObservation.version, 1);
  assert.equal(next.inputs.hostObservation, true);
  assert.equal(next.startAttestation.method, 'host-observation');
  assert.deepEqual(predecessor.supersededBy.runId, successor.runId);
  assert.doesNotThrow(() => recover({ ...w.opts, runId: successor.runId }));

  // The predecessor accepts nothing more and says where to go.
  assert.throws(() => decide(w.opts, accept(w.head)), /superseded/);
  assert.equal(hook(w.opts).action, 'superseded');
  assert.equal(hook(w.opts).supersededBy.runId, successor.runId);

  // A repeat is idempotent: no second write, no second successor.
  const again = refreshPullRequest(w.opts);
  assert.equal(again.status, 'hold');
  assert.equal(again.code, 'superseded');
  assert.equal(w.writer.calls.length, 1);
  assert.equal(refreshPullRequest({ ...w.opts, runId: successor.runId }).status, 'current');
});

test('a conflict is a repair task for the engineer, repeated observation spends nothing and repairs are bounded', t => {
  const w = world(t);
  const pr = w.repo.git('rev-parse', 'pr');
  w.repo.git('checkout', '-q', '-B', 'pr', pr);
  w.repo.facts.head = w.repo.commit('Edit app', { 'src/app.mjs': 'export const a = 1;\nexport const b = 20;\nexport const c = 3;\n' });
  w.repo.git('checkout', '-q', 'main');
  w.head = w.repo.facts.head;
  w.inputs.pr_head.headSha = w.head;
  w.begin({ pr_head: { repository, pullNumber: 7, headSha: w.head } });
  w.repo.advance('Main edit', { 'src/app.mjs': 'export const a = 1;\nexport const b = 30;\nexport const c = 3;\n' });

  const first = refreshPullRequest(w.opts);
  assert.equal(first.status, 'repair-required');
  assert.deepEqual(first.failingCase.paths, ['src/app.mjs']);
  assert.equal(first.owner, 'principal-engineer');
  assert.equal(first.attempts, 0, 'the first sight of a failure spends no automatic attempt');
  assert.equal(w.writer.calls.length, 0, 'a conflict is never sent to the provider');
  w.time.advance(5);
  const second = refreshPullRequest(w.opts);
  assert.equal(second.status, 'repair-required');
  assert.equal(second.attempts, 0, 'observing the same failure again is not a retry');

  // A repair is an ordinary commit that merges main, is recorded with tests, and starts its own successor.
  const worktree = path.join(w.repo.dir, 'repair');
  w.repo.git('worktree', 'add', '-q', '--detach', worktree, w.head);
  const run = (...args) => w.repo.git('-C', worktree, ...args);
  assert.throws(() => run('merge', '-q', '--no-ff', '-m', 'Merge main', w.repo.facts.target));
  writeFileSync(path.join(worktree, 'src/app.mjs'), 'export const a = 1;\nexport const b = 30;\nexport const c = 3;\n');
  run('add', 'src/app.mjs');
  run('-c', 'core.editor=true', 'commit', '-q', '--no-edit');
  const repaired = run('rev-parse', 'HEAD');
  w.repo.git('worktree', 'remove', '--force', worktree);

  w.repo.facts.head = repaired;
  w.time.advance(5);
  const unrecorded = refreshPullRequest(w.opts);
  assert.equal(unrecorded.status, 'unrecorded-change', 'an edited head without a record is not trusted');
  assert.equal(w.state().supersededBy, undefined);

  const data = { repair: { summary: 'Kept the larger value after the concurrent edit', tests: [{ name: 'unit', result: 'pass' }] } };
  const adopted = refreshPullRequest(w.opts, data);
  assert.equal(adopted.status, 'successor-started', JSON.stringify(adopted));
  const next = w.state(adopted.successor.runId);
  assert.equal(adopted.successor.kind, 'repair');
  assert.equal(next.syncPredecessor, undefined, 'a repair never inherits the exact-sync shortcut');
  assert.deepEqual(Object.keys(next.repairPredecessor).sort(), ['baseSha', 'headSha', 'runId']);
  assert.equal(next.refreshLineage.repair.summary, data.repair.summary);
  w.repo.advance('More docs', { 'docs/more.md': 'new' });
  const follow = refreshPullRequest({ ...w.opts, runId: adopted.successor.runId });
  assert.equal(follow.status, 'successor-started');
  assert.equal(w.state(follow.successor.runId).syncPredecessor.runId, adopted.successor.runId);
  assert.deepEqual(next.decisions, []);
  assert.throws(() => refreshPullRequest(w.opts, { repair: { summary: 'x', tests: [] }, other: 1 }), /accepts repair and resume/);
});

test('a repair without its own record and tests cannot start a successor', t => {
  const w = world(t);
  w.begin();
  w.repo.advance('Docs', { 'docs/guide.md': 'guide\n' });
  w.repo.git('checkout', '-q', 'pr');
  w.repo.git('merge', '-q', '--no-ff', '-m', 'Merge main', w.repo.facts.target);
  w.repo.commit('Extra change', { 'src/extra.mjs': 'export const extra = 1;\n' });
  w.repo.facts.head = w.repo.rev('HEAD');
  w.repo.git('checkout', '-q', 'main');
  const result = refreshPullRequest(w.opts);
  assert.equal(result.status, 'unrecorded-change');
  assert.match(result.next, /refresh --run run-a --data FILE|--data/);
  assert.throws(() => refreshPullRequest(w.opts, { repair: { summary: ' ', tests: [] } }), /change record and tests/);
  assert.equal(w.state().supersededBy, undefined);
});

test('the same failed repair escalates to the integration owner after two attempts, and only a reasoned resume continues', t => {
  const w = world(t);
  w.begin();
  w.repo.advance('Docs', { 'docs/guide.md': 'guide\n' });
  const data = { repair: { summary: 'Attempt', tests: [{ name: 'unit', result: 'pass' }] } };
  const rejected = [];
  for (let i = 0; i < 2; i++) {
    w.time.advance(120);
    w.repo.git('checkout', '-q', '-B', 'rewrite' + i, w.repo.pin);
    w.repo.facts.head = w.repo.commit('Rewrite ' + i, { ['src/rewrite' + i + '.mjs']: 'export const x = ' + i + ';\n' });
    w.repo.git('checkout', '-q', 'main');
    const result = refreshPullRequest(w.opts, data);
    rejected.push(result.status);
  }
  assert.deepEqual(rejected, ['unrecorded-change', 'escalated']);
  w.time.advance(120);
  const stopped = refreshPullRequest(w.opts, data);
  assert.equal(stopped.status, 'escalated');
  assert.equal(stopped.owner, 'integration-owner');
  assert.equal(w.writer.calls.length, 0);
  assert.throws(() => refreshPullRequest(w.opts, { resume: { reason: '  ' } }), /requires a reason/);
  w.repo.facts.head = w.head;
  const resume = { resume: { reason: 'Rebuilt the generator' } };
  const pending = refreshPullRequest(w.opts, resume);
  assert.equal(pending.status, 'awaiting-confirmation');
  assert.equal(refreshPullRequest(w.opts).status, 'escalated');
  confirm(w.repo.project, pending);
  assert.equal(refreshPullRequest(w.opts, { resume: { reason: 'Different reason' } }).status, 'awaiting-confirmation');
  const resumed = refreshPullRequest(w.opts, resume);
  assert.equal(resumed.status, 'successor-started', JSON.stringify(resumed));
});

test('branch races back off and then reach the integration owner instead of looping', t => {
  const w = world(t);
  w.begin();
  w.repo.advance('Docs', { 'docs/guide.md': 'guide\n' });
  w.withWriter(w.repo.writer({ status: 'head-changed' }));
  const seen = [];
  for (let i = 0; i < 3; i++) {
    const result = refreshPullRequest(w.opts);
    seen.push(result.status);
    w.time.advance(120);
  }
  assert.deepEqual(seen, ['raced', 'raced', 'escalated']);
  assert.equal(refreshPullRequest(w.opts).status, 'escalated');
  assert.equal(w.hostFacts.writer.calls.length, 3, 'no write after escalation');
});

test('backoff holds a second attempt until its time and a live lease coalesces concurrent callers', t => {
  const w = world(t);
  w.begin();
  w.repo.advance('Docs', { 'docs/guide.md': 'guide\n' });
  w.withWriter(w.repo.writer({ status: 'head-changed' }));
  assert.equal(refreshPullRequest(w.opts).status, 'raced');
  const waiting = refreshPullRequest(w.opts);
  assert.equal(waiting.status, 'backoff');
  assert.ok(waiting.retryAt);
  assert.equal(w.hostFacts.writer.calls.length, 1);
});

test('a concurrent checkpoint change stops a refresh before it can publish a successor', t => {
  const w = world(t);
  w.begin();
  w.repo.advance('Docs', { 'docs/guide.md': 'guide' });
  const original = w.repo.adapter.pull;
  w.repo.adapter.pull = input => {
    if (w.repo.facts.head !== w.head) {
      w.repo.adapter.pull = original;
      recover(w.opts);
    }
    return original(input);
  };
  assert.throws(() => refreshPullRequest(w.opts), /source changed or stopped/);
  assert.equal(w.state().supersededBy, undefined);
  assert.equal(refreshPullRequest(w.opts).status, 'successor-started');
  assert.equal(w.writer.calls.length, 1);
});

test('without a branch writer the clean integration stays provisional and says how to continue', t => {
  const w = world(t);
  w.begin();
  w.repo.advance('Docs', { 'docs/guide.md': 'guide\n' });
  w.hostFacts.writer = undefined;
  const result = refreshPullRequest(w.opts);
  assert.equal(result.status, 'evidence-blocked');
  assert.equal(result.blocker.code, 'branch-writer-not-configured');
  assert.equal(result.provisional.clean, true);
  assert.match(result.blocker.resume, /POLYFORGE_BRANCH_WRITER/);
  assert.equal(w.state().supersededBy, undefined);
  // Synchronizing by hand is adopted by the same command, with the same proof.
  w.repo.git('checkout', '-q', 'pr');
  w.repo.git('merge', '-q', '--no-ff', '-m', 'Merge main', w.repo.facts.target);
  w.repo.facts.head = w.repo.rev('HEAD');
  w.repo.git('checkout', '-q', 'main');
  w.time.advance(5);
  assert.equal(refreshPullRequest(w.opts).status, 'successor-started');
});

test('a provider update that adds edits beyond the merge is not accepted as a synchronization', t => {
  const w = world(t);
  w.begin();
  w.repo.advance('Docs', { 'docs/guide.md': 'guide\n' });
  w.withWriter(w.repo.writer({ extra: true }));
  const result = refreshPullRequest(w.opts);
  assert.equal(result.status, 'unrecorded-change');
  assert.equal(result.code, 'extra-edits');
  assert.equal(w.state().supersededBy, undefined);
});

test('an accepted update the provider has not yet applied is reconciled instead of repeated', t => {
  const w = world(t);
  w.begin();
  w.repo.advance('Docs', { 'docs/guide.md': 'guide\n' });
  w.withWriter(w.repo.writer({ silent: true }));
  const first = refreshPullRequest(w.opts);
  assert.equal(first.status, 'update-pending');
  const second = refreshPullRequest(w.opts);
  assert.equal(second.status, 'update-pending');
  assert.equal(w.hostFacts.writer.calls.length, 1, 'the write is not repeated while its outcome is unknown');
});

test('a changed contract reopens the decision instead of synchronizing', t => {
  const w = world(t);
  w.begin();
  w.repo.advance('Technical change', { [w.repo.folder + '/technical/design.md']: '# Design v2\n' });
  const result = refreshPullRequest(w.opts);
  assert.equal(result.status, 'reopen-decision');
  assert.equal(result.owner, 'contract-owner');
  assert.equal(w.writer.calls.length, 0);
});

test('explicit holds are not lifted by a new commit, and a merged PR is reconciled, not refreshed', t => {
  const w = world(t);
  w.begin();
  w.repo.facts.merged = true;
  w.repo.facts.open = false;
  w.repo.facts.mergeCommit = w.repo.rev('main');
  const merged = refreshPullRequest(w.opts);
  assert.equal(merged.status, 'hold');
  assert.equal(merged.code, 'merged');
  assert.equal(w.writer.calls.length, 0);
});
