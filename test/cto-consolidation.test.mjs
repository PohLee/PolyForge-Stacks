import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, sign } from 'node:crypto';
import { pack } from '../shared/adlc/index.mjs';
import { createAdlcHostApi } from '../shared/adlc/runtime/host-api.mjs';
import { start, submit, review, recover, decisionSigningMessage } from '../runtime/engine.mjs';
import { selfReviewRounds, supervisorEvidence } from './review-evidence-fixture.mjs';

const role = 'cto-caio';
const oldRole = 'cto';
const actor = { id:'chief', kind:'agent', roles:[role], executionId:'chief-session' };
const oldActor = { ...actor, roles:[oldRole] };
const graph = (id, version) => pack.graphs.find(g => g.id === id && g.version === version);

test('one Chief Technology Officer owns separate technical and merge rules', () => {
  assert.equal(pack.roles[role].name, 'Chief Technology Officer');
  assert.equal(pack.roles[oldRole], undefined);
  assert.equal(pack.roles[role].reportsToRole, 'ceo');
  assert.ok(pack.roles[role].skills.includes('engineering-principles'));
  assert.ok(pack.roles[role].skills.includes('security-audit'));
  for (const type of ['technical-contract-approval','architecture-improvement-authorization']) {
    for (const r of pack.decisionRules.filter(r => r.type === type)) {
      assert.deepEqual(r.allowedRoles,[role]); assert.deepEqual(r.allowedKinds,['agent']);
    }
  }
  const manual = pack.decisionRules.find(r => r.type === 'implementation-merge-approval' && r.mode === 'manual');
  assert.deepEqual(manual.allowedRoles,['human-owner']); assert.deepEqual(manual.allowedKinds,['human']);
  const auto = pack.decisionRules.find(r => r.type === 'implementation-merge-approval' && r.mode === 'autonomous');
  assert.ok(auto.allowedRoles.includes(role)); assert.ok(auto.allowedRoles.includes('human-owner'));
  const task = graph('architecture-improvement','0.1.0').nodes.find(n => n.id === 'prioritize-tech-debt');
  assert.equal(task.role,role); assert.equal(task.review.supervisorRole,'principal-engineer');
  for (const g of pack.graphs) for (const n of g.nodes.filter(n => n.type === 'task' && n.review))
    assert.notEqual(n.role,n.review.supervisorRole,`${g.id}@${g.version}/${n.id}`);
});

test('technical decisions reject the retired role in the host path and recovery', async () => {
  for (const [id, version, nodeId] of [['technical-design','0.1.1','g4'],['architecture-improvement','0.1.0','authorize-tech-debt']]) {
    const g = graph(id,version);
    const run = {id:'run',packId:'adlc',graph:g,mode:'manual',input:{},nodeStates:{}};
    const engine = {getRun:async()=>run,decideNode:async args=>args};
    const api = createAdlcHostApi({engine,resolveActor:({claimedActor})=>claimedActor,runValidationDigest:()=> 'digest'});
    const args={runId:run.id,nodeId,outcome:'accept',actor};
    assert.equal((await api.decideNode(args)).actor.roles[0],role);
    await assert.rejects(api.decideNode({...args,actor:oldActor}), /CTO/);
    const decision={id:'decision',runId:run.id,nodeId,status:'decided',outcome:'accept',actor};
    run.nodeStates[nodeId]={status:'completed',outcome:'accept',attempts:[{decisionId:'decision'}]};
    const good=await api.validateRun({run,decisions:[decision]});
    assert.ok(!good.issues.some(x=>x.code==='decision-route-invalid'),JSON.stringify(good.issues));
    const bad=await api.validateRun({run,decisions:[{...decision,actor:oldActor}]});
    assert.ok(bad.issues.some(x=>x.code==='decision-route-invalid'));
  }
});

test('portable manual prioritization review requires an independent owner with Principal Engineer authority', t => {
  const dir=mkdtempSync(path.join(tmpdir(),'cto-review-')); t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const project=path.join(dir,'project'),release=path.join(dir,'release');
  mkdirSync(project,{recursive:true});mkdirSync(path.join(release,'dist','portable','example'),{recursive:true});
  const source=graph('architecture-improvement','0.1.0').nodes.find(n=>n.id==='prioritize-tech-debt');
  const node={...source,produces:['result'],requiredInputs:[],decisionTraceRequired:false};
  const g={id:'architecture-improvement',version:'1',start:node.id,nodes:[node,{id:'end',type:'end',output:'done'}],edges:[{from:node.id,to:'end'}]};
  const definition={id:'adlc',version:'1',graphs:[g],decisionRules:pack.decisionRules.filter(r=>r.type==='review-disposition')};
  writeFileSync(path.join(release,'dist','portable','example','definition.json'),JSON.stringify(definition));
  const keys=['pe','other'].map(id=>({id,...generateKeyPairSync('ed25519')}));
  const trust=path.join(dir,'trust.json');const previous=process.env.POLYFORGE_AUTHORITY;process.env.POLYFORGE_AUTHORITY=trust;
  t.after(()=>{if(previous===undefined)delete process.env.POLYFORGE_AUTHORITY;else process.env.POLYFORGE_AUTHORITY=previous});
  writeFileSync(trust,JSON.stringify({project,keys:keys.map(k=>({id:k.id,kind:'human',roles:k.id==='pe'?['human-owner','principal-engineer']:['human-owner'],publicKey:k.publicKey.export({type:'spki',format:'pem'})}))}));
  const opts={project,releaseRoot:release,runId:'review'};start({...opts,stack:'example',graphId:g.id,mode:'manual'});
  const artifacts={result:{version:'1',value:{ok:true}}};
  submit(opts,{nodeId:node.id,actor:'chief',session:'chief-session',artifacts,selfReviews:selfReviewRounds(opts,node.id,artifacts)});
  const data={nodeId:node.id,actor:'pe',session:'pe-session',outcome:'approve',rationale:'Independent review',isolationEvidence:'separate execution',evidence:supervisorEvidence(opts,node.id)};
  const signed=(payload,key)=>({...payload,authority:{keyId:key.id,signature:sign(null,Buffer.from(decisionSigningMessage(opts,payload)),key.privateKey).toString('base64')}});
  assert.throws(()=>review(opts,{...data,actor:'chief'}),/distinct actor/);
  assert.throws(()=>review(opts,signed({...data,session:'chief-session'},keys[0])),/distinct actor/);
  assert.throws(()=>review(opts,signed({...data,actor:'other'},keys[1])),/Prioritization review requires the Principal Engineer role/);
  assert.doesNotThrow(()=>review(opts,signed(data,keys[0])));
  const config = JSON.parse(readFileSync(trust, 'utf8'));
  config.keys.find((key) => key.id === 'pe').roles = ['human-owner'];
  writeFileSync(trust, JSON.stringify(config));
  assert.throws(() => recover(opts), /Prioritization review requires the Principal Engineer role/);
});
