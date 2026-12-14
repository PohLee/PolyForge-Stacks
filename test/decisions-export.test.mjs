import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createContinuityHost, initializeDelivery, readDelivery } from '../runtime/continuity-store.mjs';
import { createDecisionsExport, isolationAttestationMessage } from '../runtime/decisions-export.mjs';
import { createEvent } from '../shared/adlc/continuity/index.mjs';
import { readDocument, writeDocument } from '../runtime/scheduler-store.mjs';

// These keys and a simulated deny canary exercise the protocol only. They do
// not establish isolation from a real agent or same-user process.
function fixture(t) {
 // System temporary directories can have symlinked ancestors (for example on
 // macOS). The fixture must provide a physical path to the strict vault API.
 const root=realpathSync.native(mkdtempSync(path.join(os.tmpdir(),'decisions-vault-')));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const workspace=path.join(root,'workspace'),dir=path.join(workspace,'delivery'),vault=path.join(root,'private-vault');
 mkdirSync(dir,{recursive:true});mkdirSync(vault);
 const binding={projectId:'p',deliveryId:'d',deliveryKey:'k'};
 initializeDelivery(dir,binding,{instanceId:'i',sessionId:'s'});
 const isolationKey=generateKeyPairSync('ed25519'),vaultKey=generateKeyPairSync('ed25519');
 const isolationService={attest:({vaultPath})=>{const now=Date.now(),body={kind:'sandbox-deny-canary',vaultPath,result:'denied',checks:{readDenied:true,writeDenied:true,renameDenied:true},canaryDigest:'sha256:'+'a'.repeat(64),restrictedPrincipal:'test-agent',isolationBoundary:'test-only',issuedAt:new Date(now-1000).toISOString(),expiresAt:new Date(now+60000).toISOString()};return {body,keyId:'test-isolator',signature:sign(null,isolationAttestationMessage(body),isolationKey.privateKey).toString('base64')}}};
 const accessService={authenticate:context=>context,ownerPrincipal:()=>({id:'owner',kind:'human',audience:'owner',roles:['human-owner']}),filterDigest:viewer=>`policy-${viewer.id}`,canView:(viewer,_row,key)=>viewer.audience==='owner' || key!=='reason'};
 const config={dir,vaultPath:vault,protectedRoots:[workspace],writerInstanceId:'i',isolationService,isolationBoundary:'test-only',restrictedPrincipals:['test-agent'],isolationKeys:[{id:'test-isolator',kind:'isolation-attestor',roles:['vault-isolation-attestor'],publicKey:isolationKey.publicKey.export({type:'spki',format:'pem'})}],vaultSigningKey:vaultKey.privateKey,accessService};
 const exporter=createDecisionsExport(config),host=createContinuityHost({dir,exportService:exporter,authorizeTakeover:()=>true});
 const row={schemaVersion:1,seq:1,eventId:'row1',decisionId:'D',atUtc:'2026-12-14T00:00:00Z',projectId:'p',deliveryId:'d',actorRef:'a',role:'agent',action:'scope',status:'proposed',reason:'private reason',choice:'approve'};
 function event(events=[],id='decision',type='decision.recorded',body={row},epoch=1) {return createEvent({binding,events,eventId:id,type,epoch,at:'2026-12-14T00:00:00.000Z',actor:{ref:'i'},body});}
 const owner={id:'owner',kind:'human',audience:'owner',roles:['human-owner']}, reviewer={id:'reviewer',kind:'agent',audience:'reviewer',roles:[]};
 return {root,workspace,dir,vault,binding,config,exporter,host,row,event,owner,reviewer};
}
function published(vault){ const root=path.join(vault,readdirSync(vault).find(n=>n.startsWith('delivery-'))),head=JSON.parse(readFileSync(path.join(root,'head.json'),'utf8'));return {root,head,version:path.join(root,'versions',head.version)}; }

test('protocol: fixture resolves a system temp alias before constructing the private vault',t=>{
 const base=realpathSync.native(mkdtempSync(path.join(os.tmpdir(),'vault-temp-alias-')));
 t.after(()=>rmSync(base,{recursive:true,force:true}));
 const physical=path.join(base,'physical'),alias=path.join(base,'system-temp');
 mkdirSync(physical);symlinkSync(physical,alias,process.platform==='win32'?'junction':'dir');
 const original=os.tmpdir;
 let f;
 try {os.tmpdir=()=>alias;f=fixture(t);} finally {os.tmpdir=original;}
 assert.equal(f.root,realpathSync.native(f.root));
 assert.equal(f.host.append({epoch:1,revision:1},'i',f.event()).exportStatus.status,'in_sync');
});
test('protocol: commit automatically publishes a version and applies current cell access',t=>{
 const f=fixture(t), result=f.host.append({epoch:1,revision:1},'i',f.event());
 assert.equal(result.status,'appended');assert.equal(result.exportStatus.status,'in_sync');
 const {head,version}=published(f.vault);assert.equal(head.revision,2);assert.ok(readFileSync(path.join(version,'decisions.tsv'),'utf8').includes('private reason'));
 assert.equal(JSON.parse(readFileSync(path.join(version,'sidecar.json'),'utf8')).status,'in_sync');
 assert.match(f.exporter.view({epoch:1,revision:2},f.owner).bytes,/private reason/);
 const review=f.exporter.view({epoch:1,revision:2},f.reviewer);assert.equal(review.status,'in_sync');assert.doesNotMatch(review.bytes,/private reason/);assert.match(review.bytes,/redacted/);
 assert.throws(()=>f.exporter.view({epoch:1,revision:2},{...f.reviewer,audience:'blind'}),/access_required/);
});
test('protocol: tamper is detected; a later committed action reports out-of-sync and recovery rebuilds',t=>{
 const f=fixture(t);f.host.append({epoch:1,revision:1},'i',f.event());
 const {root,version}=published(f.vault);writeFileSync(path.join(version,'decisions.tsv'),'edited');
 assert.equal(f.exporter.view({epoch:1,revision:2},f.owner).status,'out_of_sync');
 const ledger=readDelivery(f.dir), event=f.event(ledger.events,'start','delivery.started',{});
 const result=f.host.append({epoch:1,revision:2},'i',event);
 assert.equal(result.status,'appended');assert.equal(result.exportStatus.status,'out_of_sync');assert.equal(readDelivery(f.dir).events.length,2);
 assert.equal(f.exporter.recover({epoch:1,revision:3}).status,'in_sync');assert.equal(readdirSync(path.join(root,'quarantine')).length,1);
 assert.match(f.exporter.view({epoch:1,revision:3},f.owner).bytes,/private reason/);
});
test('protocol: export failure cannot turn a committed append into a failed action',t=>{
 const f=fixture(t), host=createContinuityHost({dir:f.dir,exportService:{publish(){throw new Error('disk error')}}});
 const result=host.append({epoch:1,revision:1},'i',f.event());
 assert.equal(result.status,'appended');assert.equal(result.exportStatus.status,'out_of_sync');assert.equal(readDelivery(f.dir).events.length,1);
 assert.equal(f.exporter.recover({epoch:1,revision:2}).status,'in_sync');
});
test('protocol: stale or frozen writers cannot publish or recover',t=>{
 const f=fixture(t);f.host.append({epoch:1,revision:1},'i',f.event());
 const acquired=f.host.takeover({epoch:1,revision:2},{instanceId:'new',sessionId:'s2'},{eventId:'takeover',at:'2026-12-14T00:00:00Z',actor:{ref:'new'}});
 assert.equal(acquired.status,'acquired');assert.equal(acquired.exportStatus.status,'out_of_sync');
 assert.throws(()=>f.exporter.recover({epoch:1,revision:2}),/stale_writer/);
 assert.throws(()=>f.exporter.publish({epoch:2,revision:3}),/stale_writer/);
 const replacement=createDecisionsExport({...f.config,writerInstanceId:'new'});
 assert.equal(replacement.recover({epoch:2,revision:3}).status,'in_sync');
 const file=path.join(f.dir,'ledger.json'),ledger=readDocument(file);ledger.owner.state='frozen';ledger.owner.freeze={handoffId:'h'};ledger.revision++;writeDocument(file,ledger,ledger.revision-1);
 assert.throws(()=>replacement.publish({epoch:2,revision:3}),/stale_writer/);
});
test('protocol: missing or forged isolation and vault path escapes fail closed',t=>{
 const f=fixture(t);
 assert.throws(()=>createDecisionsExport({...f.config,isolationService:null}),/private_vault_unavailable/);
 const forged=createDecisionsExport({...f.config,isolationService:{attest:()=>true}});
 assert.throws(()=>forged.publish({epoch:1,revision:1}),/private_vault_unavailable/);
 const host=createContinuityHost({dir:f.dir,exportService:forged});
 assert.equal(host.append({epoch:1,revision:1},'i',f.event()).exportStatus.status,'unavailable');
 const missingPrincipal=createDecisionsExport({...f.config,restrictedPrincipals:['test-agent','other-agent']});
 assert.throws(()=>missingPrincipal.publish({epoch:1,revision:2}),/private_vault_unavailable/);
 assert.throws(()=>createDecisionsExport({...f.config,vaultPath:f.workspace}),/vault_path_escape/);
});
test('protocol: a symlink vault is rejected',t=>{
 const f=fixture(t), link=path.join(f.root,'vault-link');
 try {symlinkSync(f.vault,link,'junction');} catch(error) {if (['EPERM','EACCES'].includes(error.code)) return t.skip('symlink creation unavailable');throw error;}
 assert.throws(()=>createDecisionsExport({...f.config,vaultPath:link}),/vault_symlink/);
});
test('protocol: an incomplete unreferenced version is never published',t=>{
 const f=fixture(t);f.host.append({epoch:1,revision:1},'i',f.event());
 const {root,head}=published(f.vault), pending=path.join(root,'versions','v-11111111-1111-1111-1111-111111111111');
 mkdirSync(pending);writeFileSync(path.join(pending,'decisions.tsv'),'partial');
 assert.equal(published(f.vault).head.version,head.version);
 assert.match(f.exporter.view({epoch:1,revision:2},f.owner).bytes,/private reason/);
});
test('protocol: modified sidecars and heads cannot authenticate an altered projection',t=>{
 const f=fixture(t);f.host.append({epoch:1,revision:1},'i',f.event());
 const {root,version}=published(f.vault), sidecar=path.join(version,'sidecar.json');
 const data=JSON.parse(readFileSync(sidecar,'utf8'));data.rowCount=0;writeFileSync(sidecar,JSON.stringify(data));
 assert.equal(f.exporter.view({epoch:1,revision:2},f.owner).status,'out_of_sync');
 assert.equal(f.exporter.recover({epoch:1,revision:2}).status,'in_sync');
 const headFile=path.join(root,'head.json'),head=JSON.parse(readFileSync(headFile,'utf8'));head.revision=900;writeFileSync(headFile,JSON.stringify(head));
 assert.equal(f.exporter.view({epoch:1,revision:2},f.owner).status,'out_of_sync');
});
test('protocol: current owner cell policy invalidates and then redacts an old export',t=>{
 const f=fixture(t);f.host.append({epoch:1,revision:1},'i',f.event());
 f.config.accessService.canView=(_viewer,_row,key)=>key!=='reason';
 assert.equal(f.exporter.view({epoch:1,revision:2},f.owner).status,'out_of_sync');
 assert.equal(f.exporter.recover({epoch:1,revision:2}).status,'in_sync');
 const view=f.exporter.view({epoch:1,revision:2},f.owner);
 assert.equal(view.status,'in_sync');assert.doesNotMatch(view.bytes,/private reason/);assert.match(view.bytes,/redacted/);
});
