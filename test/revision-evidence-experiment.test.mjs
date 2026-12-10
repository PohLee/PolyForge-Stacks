import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../scripts/revision-evidence-experiment.mjs', import.meta.url));
const hash = value => createHash('sha256').update(value).digest('hex');
for (const format of ['sha1','sha256']) test('functional evidence across a direct contract revision, ' + format, t => {
  const cwd = mkdtempSync(join(tmpdir(), 'revision-evidence-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const write = (path, bytes) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), bytes);
  };
  const commit = () => { git('add','.'); git('commit','-qm','fixture'); return git('rev-parse','HEAD'); };
  git('init','-q','--object-format=' + format);
  git('config','user.name','Pilot'); git('config','user.email','fixture@example.invalid'); git('config','core.autocrlf','false');
  const id = 'PRC-000000000001', folder = 'knowledge/contracts/2026/12/orders', lock = folder + '/contract.lock.json';
  const scope = { kind: 'functional', ticketId: 'A', contractId: id, acceptanceCheck: 'check refund', evidenceName: 'refund.log',
    contractFiles: [folder + '/product/refund.md'], implementationFiles: ['src/refund'], testFiles: ['tests/refund'], environmentFiles: ['env.lock'] };
  const ticket = { id: 'A', blockedBy: [], assignee: 'developer', acceptanceCheck: scope.acceptanceCheck, reuseScope: 'scope.json' };
  write('scope.json',JSON.stringify(scope));
  for (const path of [...scope.implementationFiles, ...scope.testFiles, ...scope.environmentFiles]) write(path, 'immutable');
  function revision(previous, refund, catalog) {
    const docs = [['product/refund.md',refund], ['product/catalog.md',catalog]];
    for (const [path, body] of docs) write(folder + '/' + path, body);
    const manifest = {kind:'local-contract-revision', id:'revision', revisionId: previous ? '2' : '1', contractId:id, supersedes: previous};
    if (previous) {
      write('knowledge/contracts/local-revisions/' + id + '/revision.json',JSON.stringify(manifest));
      write('knowledge/contracts/local-revisions/' + id + '/approval.json','fixture approval, validated separately on run admission');
    }
    write(lock, JSON.stringify({ contractId:id, epic:'feat-orders', backlogItemRef:'order', supersedes:previous,
      approvalManifest: {id:'revision',revisionId:manifest.revisionId,digest:hash(JSON.stringify(manifest))},
      files: docs.map(([path, body]) => ({path, section:'product', digest:hash(body)})) }));
    return commit();
  }
  const old = revision(null,'refund v1','catalog v1');
  const latest = revision(old,'refund v1','catalog v2');
  const ledger = (run,pin,baseCommit = pin, ticketInputs = ticket) => {
    const tickets = [{...ticketInputs, contract_pins:[{contractId:id, section:'product', commit:pin}]}];
    const bytes = Buffer.from(JSON.stringify({tickets, baseCommit}));
    return {run, planBase64:bytes.toString('base64'), planSha256:hash(bytes), tickets, events:[]};
  };
  const source = ledger('old-run',old), target = ledger('new-run',latest);
  const proof = 'observed refund output';
  source.events = ['green','review','merge'].map((kind,i) => ({eventId:kind,ticketId:'A',kind,commit:old,
    actor:kind === 'review' ? 'reviewer' : 'developer',observedAt:new Date(1000*i).toISOString(),evidence:[{name:'refund.log',sha256:hash(proof)}]}));
  function compare(head = latest, newer = target, bytes = proof) {
    write('.git/source.json',JSON.stringify(source)); write('.git/target.json',JSON.stringify(newer)); write('.git/proof',bytes);
    return JSON.parse(execFileSync(process.execPath,[cli,'--source','.git/source.json','--target','.git/target.json',
      '--evidence','.git/proof','--ticket','A','--lock',lock,'--head',head],{cwd,encoding:'utf8'}));
  }
  assert.equal(compare().evidenceSha256, hash(proof));
  assert.equal(compare().status,'candidate-for-independent-review');
  assert.equal(compare(latest, target,'altered bytes').status,'rerun');
  assert.equal(compare(latest,{...target,run:source.run}).status,'rerun');
  assert.equal(compare(latest,{...target,events:[{kind:'dispatch'}]}).status,'rerun');
  const changed = ledger('new-run',latest,latest,{...ticket,acceptanceCheck:'relaxed criterion'});
  assert.equal(compare(latest,changed).status,'rerun');
  assert.equal(compare(latest,{...target,planSha256:'0'.repeat(64)}).status,'rerun');
  write('env.lock','different runner'); const envHead = commit();
  assert.match(compare(envHead,ledger('new-run',latest,envHead)).reason,/environmentFiles/);
  write('env.lock','immutable'); write('unclassified-input','new'); const unknown = commit();
  assert.match(compare(unknown,ledger('new-run',latest,unknown)).reason,/Unclassified/);
  const third = revision(latest,'new refund semantics','catalog v2');
  assert.match(compare(third,ledger('third',third)).reason,/direct revision/);
  git('switch','--detach',old);
  const affected = revision(old,'refund v2','catalog v1');
  assert.match(compare(affected,ledger('affected',affected)).reason,/contractFiles/);
});
