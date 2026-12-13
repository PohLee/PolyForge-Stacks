import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createHash, sign } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { initializeDelivery, appendContinuityEvent } from '../runtime/continuity-store.mjs';
import { createPortableHandoff, createReceiverJournal, handoffAuthorityMessage } from '../runtime/delivery-handoff.mjs';
import { freezeHandoff, instanceId, createEvent } from '../shared/adlc/continuity/index.mjs';
import { readDocument, writeDocument, schedulingRoot } from '../runtime/scheduler-store.mjs';
const at='2026-12-14T00:00:00.000Z';
function fixture(t) {
 const dir=mkdtempSync(path.join(os.tmpdir(),'portable-handoff-')); t.after(()=>rmSync(dir,{recursive:true,force:true}));
 execFileSync('git',['init','-q',dir]);
 const source=generateKeyPairSync('ed25519'), receiver=generateKeyPairSync('ed25519'), human=generateKeyPairSync('ed25519');
 const aid=instanceId(source.publicKey), bid=instanceId(receiver.publicKey), delivery=path.join(dir,'delivery');
 const binding={projectId:'p',deliveryId:'d',deliveryKey:'key'};
 const owner=initializeDelivery(delivery,binding,{instanceId:aid,sessionId:'s'}).owner;
 const authorityFile=path.join(dir,'authority.json'); writeFileSync(authorityFile,JSON.stringify({project:dir,keys:[{id:'owner',kind:'human',roles:['human-owner'],publicKey:human.publicKey.export({type:'spki',format:'pem'})}]}));
 const spkiDigest=`sha256:${createHash('sha256').update(receiver.publicKey.export({type:'spki',format:'der'})).digest('hex')}`;
 const journal=createReceiverJournal({dir:path.join(dir,'receiver'),ledgerId:'ledger-b',instancePrivateKey:receiver.privateKey,verifyIncoming:({packet})=>({packetVerified:packet?.verified===true,owner:{id:'receiver-owner',kind:'human',roles:['human-owner']}})});
 const trust={[bid]:{publicKey:receiver.publicKey,spkiDigest,ledgerHeadSeen:{seq:0,digest:null}}};
 const host=createPortableHandoff({project:dir,dir:delivery,authorityFile,instancePrivateKey:source.privateKey,receiverTrust:trust,receiverProofService:journal});
 const candidate=freezeHandoff(owner,{instanceId:aid,epoch:1,revision:1,projectId:'p',deliveryId:'d'},bid,'audit','materials');
 const auth=(action,o,f=candidate)=>({keyId:'owner',signature:sign(null,handoffAuthorityMessage(action,binding,o,f),human.privateKey).toString('base64')});
 const freeze=()=>host.freeze({expected:{epoch:1,revision:1},receivingInstanceId:bid,frozenAuditReceiptDigest:'audit',materialsDigest:'materials',authorization:auth('freeze',owner),eventId:'freeze',at});
 return {dir,delivery,binding,source,receiver,human,aid,bid,owner,candidate,auth,freeze,host,journal};
}
test('portable signed freeze, durable refusal and thaw replay with fenced old writer',t=>{
 const f=fixture(t), frozen=f.freeze(), packet={verified:true};
 assert.equal(f.freeze().status,'duplicate');
 const decision=f.journal.decide({freeze:frozen.freeze,packet,decision:'refused',at});
 assert.deepEqual(f.journal.decide({freeze:frozen.freeze,packet,decision:'refused',at}),decision);
 assert.throws(()=>f.journal.decide({freeze:frozen.freeze,packet,decision:'accepted',at}),/receiver_decision_conflict/);
 const proof=f.journal.refusalProof(frozen.freeze,at);
 const opts={expected:{epoch:1,revision:2},proof,authorization:f.auth('thaw',frozen.owner),eventId:'thaw',at};
 const thaw=f.host.thaw(opts); assert.equal(f.host.thaw(opts).status,'duplicate');
 assert.equal(thaw.owner.epoch,2); assert.equal(thaw.owner.revision,3);
 const replay=f.host.read(); assert.equal(replay.state.delivery.writer.epoch,2); assert.ok(replay.state.handoff[frozen.freeze.handoffId].voided);
 const event=createEvent({binding:f.binding,events:replay.events,eventId:'after',type:'delivery.started',epoch:2,actor:{ref:f.aid},body:{},at});
 assert.throws(()=>appendContinuityEvent(f.delivery,{epoch:1,revision:2},f.aid,event,f.host.policy),/stale_writer/);
 assert.equal(appendContinuityEvent(f.delivery,{epoch:2,revision:3},f.aid,event,f.host.policy).status,'appended');
 assert.throws(()=>f.freeze(),/stale_writer/);
});
test('portable rejects missing authority, stale fence, wrong or tampered proof and accepted receiver',t=>{
 const f=fixture(t);
 assert.throws(()=>f.host.freeze({expected:{epoch:1,revision:1},receivingInstanceId:f.bid,frozenAuditReceiptDigest:'audit',materialsDigest:'materials',authorization:true,eventId:'bad',at}),/local_authority_required/);
 assert.throws(()=>f.host.freeze({expected:{epoch:1,revision:0},receivingInstanceId:f.bid,frozenAuditReceiptDigest:'audit',materialsDigest:'materials',authorization:f.auth('freeze',f.owner),eventId:'stale',at}),/stale_writer/);
 const frozen=f.freeze(), auth=f.auth('thaw',frozen.owner), opts={expected:{epoch:1,revision:2},authorization:auth,eventId:'thaw',at};
 assert.throws(()=>f.host.thaw(opts),/refusal_proof_missing/);
 f.journal.decide({freeze:frozen.freeze,packet:{verified:true},decision:'accepted',at});
 assert.throws(()=>f.journal.refusalProof(frozen.freeze,at),/refusal_proof_missing/);
 assert.throws(()=>f.host.thaw({...opts,proof:{receivingInstanceId:'wrong'}}));
 assert.equal(f.host.read().owner.state,'frozen');
});
test('unsettled capacity commitments prevent freeze',t=>{
 const f=fixture(t), file=path.join(schedulingRoot(f.dir),'capacity','entries','entry.json');
 writeDocument(file,{revision:1,deliveryKey:'key',state:'released',commitment:{outstanding:true}},0);
 assert.throws(()=>f.freeze(),/capacity_unsettled/); assert.equal(f.host.read().owner.state,'active');
});
test('signed refusal cannot be altered or substituted and unknown jobs block freeze',t=>{
 const f=fixture(t);
 const event=createEvent({binding:f.binding,events:[],eventId:'job',type:'job.intent_written',epoch:1,actor:{ref:f.aid},body:{operationId:'op',kind:'check'},at});
 appendContinuityEvent(f.delivery,{epoch:1,revision:1},f.aid,event);
 const owner=f.host.read().owner;
 const freeze=freezeHandoff(owner,{instanceId:f.aid,epoch:1,revision:2,projectId:'p',deliveryId:'d'},f.bid,'audit','materials');
 assert.throws(()=>f.host.freeze({expected:{epoch:1,revision:2},receivingInstanceId:f.bid,frozenAuditReceiptDigest:'audit',materialsDigest:'materials',authorization:f.auth('freeze',owner,freeze),eventId:'freeze',at}),/jobs_unsettled/);
});
test('tampered and other-instance refusal leave source frozen',t=>{
 const f=fixture(t), frozen=f.freeze();
 f.journal.decide({freeze:frozen.freeze,packet:{verified:true},decision:'refused',at});
 const proof=f.journal.refusalProof(frozen.freeze,at), opts={expected:{epoch:1,revision:2},authorization:f.auth('thaw',frozen.owner),eventId:'thaw',at};
 assert.throws(()=>f.host.thaw({...opts,proof:{...proof,materialsDigest:'tampered'}}));
 assert.throws(()=>f.host.thaw({...opts,proof:{...proof,receivingInstanceId:'another'}}));
 assert.equal(f.host.read().owner.state,'frozen');
});
test('receiver journal rejects an edited decision even with a valid file checksum',t=>{
 const f=fixture(t), frozen=f.freeze();
 f.journal.decide({freeze:frozen.freeze,packet:{verified:true},decision:'refused',at});
 const file=path.join(f.dir,'receiver','receiver-journal.json'), journal=readDocument(file);
 journal.decisions[frozen.freeze.handoffId].decision='accepted'; journal.revision++;
 writeDocument(file,journal,journal.revision-1);
 assert.throws(()=>f.journal.decide({freeze:frozen.freeze,packet:{verified:true},decision:'accepted',at}),/receiver_journal_invalid/);
 assert.throws(()=>f.journal.refusalProof(frozen.freeze,at),/receiver_journal_invalid/);
});
test('competing receiver processes cannot persist both acceptance and refusal',async t=>{
 const f=fixture(t), frozen=f.freeze(), worker=path.join(f.dir,'receiver-worker.mjs'), input=path.join(f.dir,'receiver-input.json');
 writeFileSync(input,JSON.stringify({dir:path.join(f.dir,'receiver'),freeze:frozen.freeze,privateKey:f.receiver.privateKey.export({type:'pkcs8',format:'pem'})}));
 const moduleUrl=new URL('../runtime/delivery-handoff.mjs',import.meta.url).href;
 writeFileSync(worker,`import {readFileSync} from 'node:fs'; import {createPrivateKey} from 'node:crypto'; import {createReceiverJournal} from ${JSON.stringify(moduleUrl)}; const x=JSON.parse(readFileSync(process.argv[2])); const j=createReceiverJournal({dir:x.dir,ledgerId:'ledger-b',instancePrivateKey:createPrivateKey(x.privateKey),verifyIncoming:()=>({packetVerified:true,owner:{id:'owner',kind:'human',roles:['human-owner']}})}); try { j.decide({freeze:x.freeze,packet:{verified:true},decision:process.argv[3],at:${JSON.stringify(at)}}); process.stdout.write('ok'); } catch(e) { process.stdout.write(e.message); }`);
 const run=promisify(execFile);
 const results=await Promise.all(['accepted','refused'].map(choice=>run(process.execPath,[worker,input,choice])));
 assert.equal(results.filter(r=>r.stdout==='ok').length,1);
 assert.match(results.find(r=>r.stdout!=='ok').stdout,/receiver_decision_conflict|scope is locked/);
 const journal=readDocument(path.join(f.dir,'receiver','receiver-journal.json'));
 assert.equal(journal.entries.length,1); assert.equal(Object.keys(journal.decisions).length,1);
});
