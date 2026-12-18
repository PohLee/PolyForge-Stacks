import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { explainProposal } from '../runtime/harness-confirmation.mjs';
import { renderApprovalBrief } from '../runtime/approval-brief.mjs';
import { offerSyncGrant, checkGrantProposal, proveLocalSync, resolveSyncGrant, revokeSyncGrant } from '../runtime/sync-authorization.mjs';

test('a real clean integration, a modified merge tree and withdrawal of an owner grant', t => {
  const project = mkdtempSync(path.join(tmpdir(), 'polyforge-sync-'));
  t.after(() => rmSync(project, { recursive:true, force:true }));
  const git = (...args) => execFileSync('git', ['-c','user.name=Test','-c','user.email=test@example.invalid',
    '-c','commit.gpgsign=false', ...args], { cwd:project, encoding:'utf8', stdio:['ignore','pipe','pipe'] }).trim();
  const commit = (file, text) => {
    writeFileSync(path.join(project,file), text);
    git('add',file);
    git('commit','-m',text);
    return git('rev-parse','HEAD');
  };
  git('init','-b','main');
  const base = commit('README.md','original');
  git('switch','-c','topic');
  const head = commit('orders.js','work');
  git('switch','main');
  const next = commit('README.md','doc');
  git('switch','topic');
  git('merge','--no-ff','main','-m','sync');
  const updated = git('rev-parse','HEAD');
  const proof = proveLocalSync(project,head,base,updated,next);
  assert.equal(proof.unaffected,true);
  const altered = git('commit-tree',head+'^{tree}','-p',head,'-p',next,'-m','edited');
  assert.throws(()=>proveLocalSync(project,head,base,altered,next),/resolution/);
  const state = (runId, headSha, baseSha) => ({
    graphId:'verification', project, runId, graphVersion:'0.1.12', definitionDigest:'digest', releaseId:'test',
    approvalMode:'harness', mode:'manual', active:['g5'], decisions:[],
    inputs:{pr_head:{repository:'org/shop',pullNumber:1,headSha},contract_pins:[{id:'orders',sha:base}],verification_scope:{cases:['test']}},
    artifacts:{verification_manifest:{value:{id:'qa',version:'1',checkoutSha:headSha}},
      modernize_report:{value:{outcome:'MODERNIZE',baseBranch:'main',baseSha,mergeBaseSha:baseSha,headSha}},
      merge_context:{value:{riskLevel:'low',neverAutoMerge:[],risk:{riskLevel:'low',evidenceComplete:true,neverAutoMerge:[],authorAgentId:'builder'}}}}
  });
  const source = state('original',head,base), current = state('new',updated,next);
  current.syncPredecessor = {runId:source.runId,baseSha:base,headSha:head};
  const read = () => resolveSyncGrant(current,()=>source,20);
  assert.equal(read(),null);
  const actor = {id:'owner',kind:'human',roles:['human-owner']};
  const grant = offerSyncGrant(source,actor.id,10,100);
  const proposal = {nodeId:'g5',outcome:'accept',actor:actor.id,kind:actor.kind,roles:actor.roles,supportingEvidence:{sync_grant:grant}};
  const display = locale => renderApprovalBrief(explainProposal(source,JSON.stringify(proposal),{locale}));
  assert.match(display('en').summary,/one merge of pull request #1/);
  assert.doesNotMatch(display('en').summary,/covers only the version|sha256|[a-f0-9]{40}/);
  assert.match(display('zh').summary,/\u5408\u5e76/);
  assert.ok(display('en').details.includes(grant.id));
  assert.throws(()=>checkGrantProposal(source,proposal,{...actor,kind:'agent'},20));
  checkGrantProposal(source,proposal,actor,20);
  source.decisions.push(proposal);
  const first = read().execution();
  assert.equal(first.grantId,grant.id);
  current.artifacts.verification_manifest.value.version = '2';
  assert.notEqual(read().execution().execution, first.execution);
  assert.equal(resolveSyncGrant(current,()=>source,101),null);
  assert.equal(revokeSyncGrant(source).revoked,grant.id);
  assert.equal(read(),null);
});
