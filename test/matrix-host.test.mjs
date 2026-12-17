import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, verify } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMatrixHost, createMatrixJournal } from '../runtime/matrix-host.mjs';
import { readDocument, writeDocument } from '../runtime/scheduler-store.mjs';
import { canonical, sha256 } from '../shared/adlc/scheduling/index.mjs';
import { verifyMatrixBundle } from '../shared/adlc/continuity/matrix.mjs';

// Fake custody, capture, attestation, and resource services test protocol only.
// They do not establish real browser capture, isolation, or host evidence.
function fixture(t,options={}) {
 const directory=mkdtempSync(path.join(os.tmpdir(),'matrix-host-'));t.after(()=>rmSync(directory,{recursive:true,force:true}));
 const journalKey=generateKeyPairSync('ed25519'),executorKey=generateKeyPairSync('ed25519');
 const signer={sign:data=>sign(null,data,journalKey.privateKey).toString('base64'),verify:(data,sig)=>verify(null,data,journalKey.publicKey,Buffer.from(sig,'base64'))};
 const custody={attest:x=>({...x,fixture:'only'}),verify:e=>e.fixture==='only'};
 const journal=createMatrixJournal({directory,projectId:'p',deliveryId:'d',custody,signer});
 const comparison={projectId:'p',deliveryId:'d',base:'a',candidate:'b',buildDigest:'build',subjectVersion:'sha-b',diff:['ui/page']};
 const impact={approvedBy:'owner',digest:'impact',rules:[{glob:'ui/**',class:'frontend',surfaces:['app']},{glob:'src/**',class:'backend'}]};
 const plan={matrixId:'matrix',approvedProviders:['host'],rows:[{rowId:'row1',viewport:{w:10,h:20},dpr:1}],rules:{}};
 const factsService={readComparison:async()=>structuredClone(comparison)};
 const impactService={readApproved:async()=>structuredClone(impact),verifyApproval:()=>true};
 const planService={readApproved:async()=>structuredClone(plan),verifyApproval:()=>true};
 const signingService={keyId:'executor',sign:data=>sign(null,data,executorKey.privateKey).toString('base64'),verify:(data,sig)=>verify(null,data,executorKey.publicKey,Buffer.from(sig,'base64'))};
 const counts={capture:0,reserve:0,release:0,probe:0};
 const result=(binding,fail=false)=>({providerVersion:'v1',files:{png:Buffer.from('fixture-png'),geometry:Buffer.from('fixture-geometry'),events:Buffer.from('fixture-events')},facts:{document:{scrollWidth:fail?20:10,clientWidth:10},clipChecks:[],measurementReliable:true,controls:[],collection:{startedBeforeNavigation:true,completedAtReadiness:true},entries:[]},sessionEvidence:{echoedContextId:binding.contextId,echoedObservationId:binding.observationId,navigationId:binding.navigationId,checkpoint0:'x',checkpoint1:'x',buildDigestObserved:binding.buildDigest,width:binding.viewport.w*binding.dpr,height:binding.viewport.h*binding.dpr}});
 const adapters={host:{probe:async()=>{counts.probe++;return {usable:true,version:'v1'}},capture:async({binding})=>{counts.capture++;return result(binding)}}};
 const reservationService={reserve:async c=>{counts.reserve++;return {id:'r-'+c.attemptId}},verifyReservation:(r,c)=>r.id==='r-'+c.attemptId,release:async c=>{counts.release++;return {id:c.reservation.id}},verifyRelease:(r,c)=>r.id===c.reservation.id,reconcile:async()=>null,verifyReconciliation:()=>false};
 const config={journal,factsService,impactService,planService,adapters,reservationService,signingService,budget:{matrixRuns:2,maxPerBuild:2},projectId:'p',deliveryId:'d',...options};
 return {directory,journal,journalKey,executorKey,comparison,impact,plan,config,adapters,reservationService,signingService,counts,result,host:createMatrixHost(config)};
}
test('fixture protocol: backend and unknown diff never capture or charge',async t=>{
 const f=fixture(t);f.comparison.diff=['src/file'];
 assert.equal((await f.host.run({operationId:'back'})).status,'not-applicable');
 f.comparison.diff=['unknown/file'];assert.equal((await f.host.run({operationId:'unknown'})).status,'hold-pe');
 assert.equal(f.counts.capture,0);assert.equal(f.counts.reserve,0);assert.equal(f.journal.read().starts.length,0);
});
test('fixture protocol: journaled, signed attempts require reservations and finite starts',async t=>{
 const f=fixture(t),result=await f.host.run({operationId:'one'});
 assert.equal(result.status,'completed');assert.equal(result.verdict,'captured');assert.equal(result.certification,'incomplete');
 const state=f.journal.read();assert.equal(state.starts.length,1);assert.equal(state.jobs.length,1);assert.equal(state.attempts[0].state,'completed');assert.equal(state.attempts[0].started,true);assert.ok(state.attempts[0].signature);assert.ok(state.attempts[0].releaseReceipt);assert.equal(f.counts.reserve,1);assert.equal(f.counts.release,1);
 const signed=f.journal.signedSnapshot();assert.equal(verify(null,Buffer.from(`polyforge.matrix-journal/1\n${canonical(signed.body)}`),f.journalKey.publicKey,Buffer.from(signed.signature,'base64')),true);
 assert.equal((await f.host.resume({operationId:'one'})).status,'completed');assert.equal(f.journal.read().starts.length,1);
 assert.equal((await f.host.run({operationId:'two'})).status,'completed');
 assert.equal((await f.host.run({operationId:'three'})).reasonCode,'matrix_budget_exhausted');assert.equal(f.counts.capture,2);
});
test('fixture protocol: a JSON authoritative flag cannot certify even a valid signed bundle',async t=>{
 const f=fixture(t);await f.host.run({operationId:'op'});
 const state=f.journal.read(),job=state.jobs[0],a=state.attempts[0];
 const manifest={schema:'polyforge.matrix-manifest/1',timestamp:a.record.timestamp,executor:{keyId:'executor'},planDigest:job.planDigest,matrixDigest:job.matrixDigest,buildDigest:job.buildDigest,subjectVersion:job.subjectVersion,expectedRows:['row1'],attempts:[a.attemptId],selected:[{rowId:'row1',attemptId:a.attemptId}],rowSignatureRefs:[{attemptId:a.attemptId,signature:a.signature}]};
 const signature=f.signingService.sign(Buffer.from(`polyforge.matrix-manifest/1\n${canonical(manifest)}`));
 const files=Object.fromEntries(Object.entries(a.files).map(([key,value])=>[key,Buffer.from(value.base64,'base64')]));
 const bundle={manifest,signature,attempts:[{record:a.record,signature:a.signature,files,facts:a.facts,binding:a.binding,sessionEvidence:a.sessionEvidence}],authoritativeJournalVerified:true};
 const expected={planDigest:job.planDigest,matrixDigest:job.matrixDigest,buildDigest:job.buildDigest,subjectVersion:job.subjectVersion,rows:['row1'],startedAttemptIds:[a.attemptId],rules:job.plan.rules,authoritativeJournalVerified:true};
 const trust={anchors:[{keyId:'executor',spki:f.executorKey.publicKey,role:'executor',principal:'fixture',validFrom:'2000-01-01T00:00:00Z',validTo:'2100-01-01T00:00:00Z'}]};
 assert.equal(verifyMatrixBundle(bundle,trust,expected).status,'incomplete');
});
test('fixture protocol: same-build retries preserve a correlated failure',async t=>{
 const f=fixture(t);f.adapters.host.capture=async({binding})=>{f.counts.capture++;return f.result(binding,f.counts.capture===1)};
 assert.equal((await f.host.run({operationId:'first'})).verdict,'fail');
 const second=await f.host.run({operationId:'second'});assert.equal(second.verdict,'fail');
 const history=f.journal.read().attempts;assert.equal(history.length,2);assert.equal(second.rows[0].selectedAttemptId,history[0].attemptId);
});

test('fixture protocol: changed plan ID cannot wash a failure; a new approved build is rechecked',async t=>{
 const f=fixture(t);let failure=true;
 f.adapters.host.capture=async({binding})=>f.result(binding,failure);
 assert.equal((await f.host.run({operationId:'failed-build'})).verdict,'fail');
 failure=false;f.plan.matrixId='new-plan-id';
 assert.equal((await f.host.run({operationId:'same-build'})).verdict,'fail');
 f.comparison.buildDigest='fixed-build';f.comparison.candidate='fixed-sha';f.comparison.subjectVersion='fixed-version';
 const host=createMatrixHost({...f.config,budget:{matrixRuns:3,maxPerBuild:2}});
 assert.equal((await host.run({operationId:'fixed-build'})).verdict,'captured');
 const history=f.journal.read().attempts;
 assert.equal(history.length,3);assert.equal(history[0].record.checkResults[0].result,'fail');
 assert.equal(f.host.status({operationId:'failed-build'}).verdict,'fail');
});
test('fixture protocol: capability loss after capture never falls back; resume keeps charge and history',async t=>{
 const f=fixture(t);let first=true;f.adapters.host.capture=async({binding})=>{f.counts.capture++;if(first){first=false;throw Error('fixture lost');}return f.result(binding)};
 const initial=await f.host.run({operationId:'op'});assert.equal(initial.status,'interrupted');
 assert.equal((await f.host.resume({operationId:'op'})).reasonCode,'resource_unsettled');
 f.reservationService.reconcile=async()=>({disposition:'stopped',executionStopped:true,reservationReleased:true});f.reservationService.verifyReconciliation=()=>true;
 const resumed=await f.host.resume({operationId:'op',reconcile:true});assert.equal(resumed.status,'completed');assert.equal(resumed.verdict,'captured');
 const state=f.journal.read();assert.equal(state.starts.length,1);assert.deepEqual(state.attempts.map(a=>a.state),['reconciled','completed']);
});
test('fixture protocol: locks end before async capture and competing calls do not recapture',async t=>{
 const f=fixture(t);let started,release;const begun=new Promise(r=>started=r),gate=new Promise(r=>release=r);
 f.adapters.host.capture=async({binding})=>{f.counts.capture++;started();await gate;return f.result(binding)};
 const running=f.host.run({operationId:'op'});await begun;
 assert.equal(f.journal.read().attempts[0].state,'capturing');
 assert.equal((await f.host.run({operationId:'op'})).status,'in_progress');
 release();assert.equal((await running).status,'completed');assert.equal(f.counts.capture,1);
});
test('fixture protocol: a changed build after reservation releases without capturing',async t=>{
 const f=fixture(t);let begun,release;const ready=new Promise(r=>begun=r),gate=new Promise(r=>release=r);
 f.reservationService.reserve=async c=>{begun();await gate;return {id:'r-'+c.attemptId}};
 const running=f.host.run({operationId:'op'});await ready;f.comparison.candidate='changed';release();
 const result=await running;assert.equal(result.status,'interrupted');assert.equal(f.counts.capture,0);assert.equal(f.counts.release,1);
 assert.equal(f.journal.read().attempts[0].state,'cancelled');assert.equal(f.journal.read().starts.length,1);
});
test('fixture protocol: unverified release blocks resume until independent reconciliation',async t=>{
 const f=fixture(t);f.reservationService.verifyRelease=()=>false;
 const result=await f.host.run({operationId:'op'});assert.equal(result.status,'interrupted');assert.equal(f.counts.capture,1);
 assert.equal((await f.host.run({operationId:'other'})).reasonCode,'resource_unsettled');assert.equal(f.journal.read().starts.length,1);
 assert.equal((await f.host.resume({operationId:'op',reconcile:true})).reasonCode,'reconciliation_unverified');
 f.reservationService.reconcile=async()=>({disposition:'settled',executionStopped:true,reservationReleased:true,ref:'fixture-receipt'});f.reservationService.verifyReconciliation=proof=>proof.ref==='fixture-receipt';
 const resumed=await f.host.resume({operationId:'op',reconcile:true});assert.equal(resumed.status,'completed');assert.equal(f.counts.capture,1);
 assert.equal(f.journal.read().starts.length,1);assert.equal(f.journal.read().attempts[0].reconciliation.ref,'fixture-receipt');
});
test('fixture protocol: a late same-build failure stays visible after a retry passes',async t=>{
 const f=fixture(t);let started,release;const begun=new Promise(r=>started=r),gate=new Promise(r=>release=r);let count=0;
 f.adapters.host.capture=async({binding})=>{count++;if(count===1){started();await gate;return f.result(binding,true);}return f.result(binding,false)};
 f.reservationService.reconcile=async()=>({disposition:'stopped',executionStopped:true,reservationReleased:true,ref:'fixture'});f.reservationService.verifyReconciliation=proof=>proof.ref==='fixture';
 const first=f.host.run({operationId:'op'});await begun;
 assert.equal((await f.host.resume({operationId:'op',reconcile:true})).status,'completed');
 release();assert.equal((await first).status,'stale_attempt');
 assert.equal(f.host.status({operationId:'op'}).verdict,'fail');
 assert.equal(f.journal.read().late[0].payload.record.checkResults[0].result,'fail');
});
test('fixture protocol: missing signing, resource proof, or changed basis fail closed',async t=>{
 const f=fixture(t);assert.throws(()=>createMatrixHost({...f.config,reservationService:null}),/matrix_host_unavailable/);
 f.reservationService.verifyReservation=()=>false;
 const denied=await f.host.run({operationId:'denied'});assert.equal(denied.status,'interrupted');assert.equal(f.counts.capture,0);
 f.reservationService.verifyReservation=()=>true;f.comparison.candidate='different';
 assert.equal((await f.host.resume({operationId:'denied'})).reasonCode,'matrix_basis_stale');
 f.reservationService.reconcile=async()=>({disposition:'stopped',executionStopped:true,reservationReleased:true,receipt:'fixture'});f.reservationService.verifyReconciliation=proof=>proof.receipt==='fixture';
 const resumed=await f.host.resume({operationId:'denied',reconcile:true});assert.equal(resumed.status,'interrupted');assert.equal(f.counts.capture,0);
});
test('fixture protocol: unsigned capture cannot establish a row outcome',async t=>{
 const f=fixture(t);let first=true;
 f.adapters.host.capture=async({binding})=>f.result(binding,first);
 const goodSigner=f.signingService.sign;f.signingService.sign=()=>{throw Error('fixture signing lost')};
 assert.equal((await f.host.run({operationId:'one'})).verdict,'unverified');
 first=false;f.signingService.sign=goodSigner;
 assert.equal((await f.host.run({operationId:'two'})).reasonCode,'resource_unsettled');
 assert.equal(f.journal.read().attempts[0].state,'unknown');
});
test('fixture protocol: edited checksummed journal is rejected by independent signature',async t=>{
 const f=fixture(t);await f.host.run({operationId:'op'});
 const file=path.join(f.directory,'matrix-journal.json'),doc=readDocument(file);doc.starts=[];doc.revision++;writeDocument(file,doc,doc.revision-1);
 assert.throws(()=>f.host.status({operationId:'op'}),/journal_tampered/);
});
test('fixture protocol: fallback needs approval and happens before capture only',async t=>{
 const f=fixture(t);f.plan.approvedProviders=['host','codex-capture'];f.plan.capture={provider:'codex-capture',fallback:'host'};
 f.adapters['codex-capture']={probe:async()=>({reason:'not_installed'}),capture:async()=>{throw Error('never')}};
 // Adapter registry is fixed at construction; install a new host with the approved fixtures.
 const host=createMatrixHost(f.config);const r=await host.run({operationId:'fallback'});assert.equal(r.provider,'host');assert.equal(r.requestedProvider,'codex-capture');assert.equal(r.fallbackReason,'not_installed');assert.equal(r.status,'completed');
 const record=f.journal.read().attempts[0].record;assert.equal(record.requestedProvider,'codex-capture');assert.equal(record.actualProvider,'host');assert.equal(record.fallbackReason,'not_installed');
});
test('fixture protocol: model-per-row plans and forged map approval are rejected',async t=>{
 const f=fixture(t);f.plan.rows[0].model='claimed-model';assert.equal((await f.host.run({operationId:'bad'})).reasonCode,'invalid_plan');
 delete f.plan.rows[0].model;f.config.impactService.verifyApproval=()=>false;
 assert.equal((await f.host.run({operationId:'forged'})).reasonCode,'impact_map_unverified');assert.equal(f.counts.capture,0);assert.equal(f.journal.read().starts.length,0);
});

// The default is three reservation attempts per row per job, separate from job starts.
test('fixture protocol: retries are bounded and all row attempts remain accounted for',async t=>{
 const f=fixture(t);f.adapters.host.capture=async()=>{f.counts.capture++;throw Error('lost')};
 f.reservationService.reconcile=async()=>({disposition:'stopped',executionStopped:true,reservationReleased:true});f.reservationService.verifyReconciliation=()=>true;
 for(let i=0;i<5;i++) { if(i===0) await f.host.run({operationId:'op'});else await f.host.resume({operationId:'op',reconcile:true}); }
 const state=f.journal.read();assert.equal(f.counts.capture,3);assert.equal(state.attempts.length,3);assert.equal(state.starts.length,1);
 assert.equal(f.host.status({operationId:'op'}).reasonCode,'row_attempt_budget_exhausted');
});
test('fixture protocol: signing failure and unsettled release cannot become completed on reconciliation',async t=>{
 const f=fixture(t);const good=f.signingService.sign;f.signingService.sign=()=>{throw Error('lost')};f.reservationService.verifyRelease=()=>false;
 const first=await f.host.run({operationId:'op'});assert.equal(first.verdict,'unverified');
 f.reservationService.reconcile=async()=>({disposition:'settled',executionStopped:true,reservationReleased:true});f.reservationService.verifyReconciliation=()=>true;
 // A subsequent capture can recover only after signing is restored.
 f.signingService.sign=good;f.reservationService.verifyRelease=()=>true;
 const resumed=await f.host.resume({operationId:'op',reconcile:true});const state=f.journal.read();
 assert.deepEqual(state.attempts.map(a=>a.state),['reconciled','completed']);assert.equal(resumed.verdict,'captured');assert.equal(state.attempts[0].captureOutcome,'unverified');assert.equal(state.attempts[0].captureReason,'capture_unverified');
 assert.equal(resumed.rows[0].selectedAttemptId,state.attempts[1].attemptId);assert.equal(state.starts.length,1);assert.equal(f.counts.capture,2);
});
test('fixture protocol: configured attempt cap permits separate successful rows',async t=>{
 const f=fixture(t);f.plan.rows.push({...f.plan.rows[0],rowId:'row2'});
 const host=createMatrixHost({...f.config,budget:{matrixRuns:1,maxAttemptsPerRow:1}});
 assert.equal((await host.run({operationId:'op'})).status,'completed');assert.equal(f.journal.read().attempts.length,2);assert.equal(f.journal.read().starts.length,1);
});

test('fixture protocol: unknown execution prevents another capture until independent settlement',async t=>{
 const f=fixture(t), signer=f.signingService.sign;
 f.signingService.sign=()=>{throw Error('signer unavailable')};
 await f.host.run({operationId:'uncertain'});
 f.signingService.sign=signer;
 const blocked=await f.host.run({operationId:'another'});
 assert.equal(blocked.reasonCode,'resource_unsettled');
 assert.equal(f.counts.capture,1);
});


test('fixture protocol: signed diagnostic-only failure dominates later same-build pass across jobs',async t=>{
 const f=fixture(t);let count=0;
 f.adapters.host.capture=async({binding})=>{const capture=f.result(binding,++count===1);if(count===1) capture.sessionEvidence.checkpoint1='different';return capture};
 assert.equal((await f.host.run({operationId:'first-diagnostic'})).verdict,'fail');
 const second=await f.host.run({operationId:'second-pass'}), attempts=f.journal.read().attempts;
 assert.equal(second.verdict,'fail');assert.equal(second.rows[0].selectedAttemptId,attempts[0].attemptId);
 assert.ok(attempts[0].record.sequence < attempts[1].record.sequence);
});
test('fixture protocol: reconcile null-lease unsigned failure independently before recovery',async t=>{
 const f=fixture(t), sign=f.signingService.sign;f.signingService.sign=()=>{throw Error('offline')};
 f.adapters.host.capture=async({binding})=>f.result(binding,true);
 const first=await f.host.run({operationId:'old'});assert.equal(first.verdict,'unverified');assert.equal(first.attempts[0].checkResults[0].result,'fail');
 const old=f.journal.read().attempts[0];assert.equal(f.journal.read().jobs[0].lease,null);
 f.signingService.sign=sign;f.adapters.host.capture=async({binding})=>f.result(binding);
 assert.equal((await f.host.run({operationId:'new'})).reasonCode,'resource_unsettled');
 assert.equal((await f.host.resume({operationId:'old',reconcile:true})).reasonCode,'reconciliation_unverified');
 assert.equal(f.host.status({operationId:'new'}).status,'not_found');
 f.reservationService.reconcile=async c=>({disposition:'stopped',executionStopped:true,reservationReleased:true,context:c});
 f.reservationService.verifyReconciliation=(proof,c)=>canonical(proof.context)===canonical(c);
 await f.host.resume({operationId:'old',reconcile:true});
 const state=f.journal.read(), settled=state.attempts.find(a=>a.attemptId===old.attemptId);
 assert.equal(settled.state,'reconciled');assert.equal(settled.captureOutcome,'unverified');assert.equal(settled.record.checkResults[0].result,'fail');assert.equal(settled.reconciliation.context.lease,old.lease);
 await f.host.run({operationId:'new'});
 assert.equal(f.host.status({operationId:'new'}).verdict,'captured');
 assert.equal(f.host.status({operationId:'new'}).diagnostics[0].attemptId,old.attemptId);
 assert.equal(f.host.status({operationId:'new'}).diagnostics[0].status,'unverified');
});
test('fixture protocol: attempt probe version must match executing capture version',async t=>{
 const f=fixture(t);let probes=0;f.adapters.host.probe=async()=>({usable:true,version:++probes===1?'v1':'v2'});
 f.adapters.host.capture=async({binding})=>({...f.result(binding),providerVersion:'v2'});
 assert.equal((await f.host.run({operationId:'v2'})).verdict,'captured');assert.equal(f.journal.read().attempts[0].record.providerVersion,'v2');
 f.adapters.host.capture=async({binding})=>({...f.result(binding),providerVersion:'v3'});
 assert.equal((await f.host.run({operationId:'mismatch'})).verdict,'unverified');assert.equal(f.journal.read().attempts[1].captureOutcome,'unverified');
 assert.equal(f.journal.read().attempts[1].record.observedProviderVersion,'v3');
});

test('fixture protocol: absent attempt or capture provider version stays unverified',async t=>{
 const f=fixture(t);f.adapters.host.probe=async()=>({usable:true});
 assert.equal((await f.host.run({operationId:'missing-probe'})).verdict,'unverified');
 const g=fixture(t);g.adapters.host.probe=async()=>({usable:true,version:'v1'});
 g.adapters.host.capture=async({binding})=>{const result=g.result(binding);delete result.providerVersion;return result};
 assert.equal((await g.host.run({operationId:'missing-capture'})).verdict,'unverified');
 assert.equal(f.journal.read().attempts[0].captureOutcome,'unverified');assert.equal(g.journal.read().attempts[0].captureOutcome,'unverified');
});

test('R6: live journal lease prevents another job capturing until reconciliation',async t=>{
 const f=fixture(t);let started,release;const begun=new Promise(r=>started=r),gate=new Promise(r=>release=r);
 f.adapters.host.capture=async({binding})=>{f.counts.capture++;if(f.counts.capture===1){started();await gate;}return f.result(binding)};
 const first=f.host.run({operationId:'a'});await begun;
 const second=await f.host.run({operationId:'b'});assert.equal(second.reasonCode,'resource_unsettled');assert.equal(f.counts.capture,1);
 release();await first;assert.equal((await f.host.run({operationId:'b'})).verdict,'captured');
});
test('R6: signed historical pass requires version echo and can be recollected',async t=>{
 const f=fixture(t);await f.host.run({operationId:'old'});
 f.journal.transact(s=>{const a=s.attempts[0];delete a.record.observedProviderVersion;a.signature=f.signingService.sign(Buffer.from(`polyforge.matrix-row/1\n${canonical(a.record)}`));});
 assert.equal(f.host.status({operationId:'old'}).verdict,'unverified');
 assert.equal((await f.host.run({operationId:'old'})).verdict,'captured');assert.equal(f.journal.read().starts.length,1);assert.equal(f.counts.capture,2);
});
test('R6: unsigned late failure remains public diagnostic after valid retry',async t=>{
 const f=fixture(t);let started,release;const begun=new Promise(r=>started=r),gate=new Promise(r=>release=r);let count=0;
 f.adapters.host.capture=async({binding})=>{if(++count===1){started();await gate;return {...f.result(binding,true),providerVersion:'wrong'};}return f.result(binding)};
 f.reservationService.reconcile=async c=>({disposition:'stopped',executionStopped:true,reservationReleased:true,context:c});f.reservationService.verifyReconciliation=(p,c)=>canonical(p.context)===canonical(c);
 const first=f.host.run({operationId:'op'});await begun;await f.host.resume({operationId:'op',reconcile:true});release();await first;
 const status=f.host.status({operationId:'op'}),late=f.journal.read().late[0];assert.equal(status.verdict,'captured');assert.equal(status.diagnostics[0].attemptId,late.attemptId);assert.equal(status.diagnostics[0].rowId,'row1');assert.equal(status.diagnostics[0].reasonCode,'capture_unverified');
});

test('R6: grant after an old journal becomes unknown is released before capture and queued job resumes',async t=>{
 const f=fixture(t);await f.host.run({operationId:'a'});let grant,begin;const gate=new Promise(r=>grant=r),begun=new Promise(r=>begin=r);
 f.reservationService.reserve=async c=>{begin();await gate;return {id:'r-'+c.attemptId}};
 const pending=f.host.run({operationId:'b'});await begun;
 f.journal.transact(s=>{const a=s.attempts[0],j=s.jobs[0];a.state='unknown';j.state='interrupted';j.lease=null;});
 grant();assert.equal((await pending).reasonCode,'resource_unsettled');let state=f.journal.read();assert.equal(f.counts.capture,1);assert.equal(state.attempts[1].state,'cancelled');assert.equal(state.starts.length,2);
 f.reservationService.reconcile=async c=>({disposition:'settled',executionStopped:true,reservationReleased:true,context:c});f.reservationService.verifyReconciliation=(p,c)=>canonical(p.context)===canonical(c);
 assert.equal((await f.host.resume({operationId:'a',reconcile:true})).verdict,'captured');
 assert.equal((await f.host.resume({operationId:'b'})).verdict,'captured');assert.equal(f.journal.read().starts.length,2);
});
test('R6: failed release after a late grant remains unsettled',async t=>{
 const f=fixture(t);await f.host.run({operationId:'a'});let grant,begin;const gate=new Promise(r=>grant=r),begun=new Promise(r=>begin=r);
 f.reservationService.reserve=async c=>{begin();await gate;return {id:'r-'+c.attemptId}};
 const pending=f.host.run({operationId:'b'});await begun;f.journal.transact(s=>{s.attempts[0].state='unknown';s.jobs[0].lease=null;});f.reservationService.verifyRelease=()=>false;
 grant();await pending;const state=f.journal.read();assert.equal(state.attempts[1].state,'unsettled');assert.ok(state.jobs[1].lease);assert.equal(f.counts.capture,1);
});
test('R6: stale lease after grant records failed release in late ledger',async t=>{
 const f=fixture(t);let grant,begin;const gate=new Promise(r=>grant=r),begun=new Promise(r=>begin=r);
 f.reservationService.reserve=async c=>{begin();await gate;return {id:'r-'+c.attemptId}};
 const pending=f.host.run({operationId:'a'});await begun;f.journal.transact(s=>{s.jobs[0].lease=null;s.attempts[0].state='reconciled';});f.reservationService.verifyRelease=()=>false;
 grant();assert.equal((await pending).status,'stale_attempt');assert.equal(f.journal.read().late[0].releaseVerified,false);assert.equal((await f.host.run({operationId:'b'})).reasonCode,'resource_unsettled');assert.equal(f.counts.capture,0);
});
test('R6: historical signed failure remains blocking without version echo',async t=>{
 const f=fixture(t);f.adapters.host.capture=async({binding})=>f.result(binding,true);await f.host.run({operationId:'a'});
 f.journal.transact(s=>{const a=s.attempts[0];delete a.record.observedProviderVersion;a.signature=f.signingService.sign(Buffer.from(`polyforge.matrix-row/1\n${canonical(a.record)}`));});
 f.adapters.host.capture=async({binding})=>f.result(binding);assert.equal(f.host.status({operationId:'a'}).verdict,'fail');assert.equal((await f.host.run({operationId:'b'})).verdict,'fail');
});
test('R6: journal save failure leaves live lease blocking other jobs',async t=>{
 const f=fixture(t);let failSave=true;const journal={...f.journal,transact:change=>f.journal.transact(s=>{const r=change(s);if(failSave && s.attempts.some(a=>a.state==='settling'))throw Error('disk failure');return r;})};
 const host=createMatrixHost({...f.config,journal});await assert.rejects(host.run({operationId:'a'}),/disk failure/);assert.equal(f.journal.read().attempts[0].state,'capturing');assert.equal((await host.run({operationId:'b'})).reasonCode,'resource_unsettled');assert.equal(f.counts.capture,1);
 failSave=false;f.reservationService.reconcile=async c=>({disposition:'stopped',executionStopped:true,reservationReleased:true,context:c});f.reservationService.verifyReconciliation=(p,c)=>canonical(p.context)===canonical(c);
 assert.equal((await host.resume({operationId:'a',reconcile:true})).verdict,'captured');assert.equal((await host.run({operationId:'b'})).verdict,'captured');
});

test('R8: reconciliation cannot clear a lease after an attempt appears',async t=>{
 const f=fixture(t);let enter,go,proofReady,prove;const entered=new Promise(r=>enter=r),gate=new Promise(r=>go=r),proof=new Promise(r=>proofReady=r),proofGate=new Promise(r=>prove=r);let reads=0;
 f.config.factsService.readComparison=async()=>{if(++reads===2){enter();await gate;}return structuredClone(f.comparison)};
 f.reservationService.reconcile=async c=>{proofReady();await proofGate;return {disposition:'never_started',executionStopped:true,reservationReleased:true,context:c}};f.reservationService.verifyReconciliation=(p,c)=>canonical(p.context)===canonical(c);
 let reserveEntered,reserveGo;const reserving=new Promise(r=>reserveEntered=r),reserveGate=new Promise(r=>reserveGo=r);f.reservationService.reserve=async c=>{reserveEntered();await reserveGate;return {id:'r-'+c.attemptId}};
 const running=f.host.run({operationId:'op'});await entered;const resumed=f.host.resume({operationId:'op',reconcile:true});await proof;go();await reserving;prove();assert.equal((await resumed).status,'stale_attempt');reserveGo();assert.equal((await running).status,'completed');
});

test('R8: pass reuse requires the same approved scope',async t=>{
 const f=fixture(t);await f.host.run({operationId:'old'});let enter,go;const entered=new Promise(r=>enter=r),gate=new Promise(r=>go=r);f.reservationService.reserve=async c=>{enter();await gate;return {id:'r-'+c.attemptId}};
 const same=f.host.run({operationId:'same'});await entered;assert.equal(f.host.status({operationId:'same'}).rows[0].result,'unverified');go();await same;assert.equal(f.host.status({operationId:'same'}).rows[0].result,'pass');
 f.journal.transact(s=>{for(const a of s.attempts){delete a.record.sequence;delete a.record.observedProviderVersion;a.signature=f.signingService.sign(Buffer.from(`polyforge.matrix-row/1\n${canonical(a.record)}`));}});
 assert.equal(f.host.status({operationId:'old'}).verdict,'unverified');
 f.plan.rows[0].viewport.w=99;const host=createMatrixHost({...f.config,budget:{matrixRuns:3,maxPerBuild:3}});let enter2,go2;const entered2=new Promise(r=>enter2=r),gate2=new Promise(r=>go2=r);f.reservationService.reserve=async c=>{enter2();await gate2;return {id:'r-'+c.attemptId}};
 const changed=host.run({operationId:'changed'});await entered2;assert.equal(host.status({operationId:'changed'}).rows[0].result,'unverified');go2();assert.equal((await changed).verdict,'captured');assert.equal(host.status({operationId:'old'}).verdict,'unverified');
});

test('R8: independently settle a late reservation for a completed job',async t=>{
 const f=fixture(t);let grant,begin;const gate=new Promise(r=>grant=r),begun=new Promise(r=>begin=r);let calls=0;
 f.reservationService.reserve=async c=>{if(++calls===1){begin();await gate;}return {id:'r-'+c.attemptId}};
 f.reservationService.reconcile=async c=>({disposition:'stopped',executionStopped:true,reservationReleased:true,context:c});f.reservationService.verifyReconciliation=(p,c)=>canonical(p.context)===canonical(c);
 const first=f.host.run({operationId:'op'});await begun;assert.equal((await f.host.resume({operationId:'op',reconcile:true})).status,'completed');f.reservationService.verifyRelease=()=>false;grant();await first;
 const late=f.journal.read().late[0];assert.equal(late.releaseVerified,false);assert.equal((await f.host.run({operationId:'other'})).reasonCode,'resource_unsettled');
 f.reservationService.reconcile=async c=>({disposition:'settled',executionStopped:true,reservationReleased:true,context:{...c,reservationId:'wrong'}});assert.equal((await f.host.resume({operationId:'op',reconcile:true})).reasonCode,'reconciliation_unverified');assert.equal(f.journal.read().late[0].releaseVerified,false);
 let entered,continueProof;const pendingProof=new Promise(r=>entered=r),proofGate=new Promise(r=>continueProof=r);let proofs=0;
 f.reservationService.reconcile=async c=>{if(++proofs===1){entered();await proofGate;}return {disposition:'settled',executionStopped:true,reservationReleased:true,context:c}};
 const stale=f.host.resume({operationId:'op',reconcile:true});await pendingProof;assert.equal((await f.host.resume({operationId:'op',reconcile:true})).status,'completed');continueProof();assert.equal((await stale).status,'stale_attempt');assert.equal(f.journal.read().late[0].reconciliation.context.reservationId,late.reservationId);assert.equal((await f.host.resume({operationId:'op',reconcile:true})).status,'completed');f.reservationService.verifyRelease=()=>true;assert.equal((await f.host.run({operationId:'other'})).status,'completed');
});

test('R8: invalid granted reservations are released and verified before clearing',async t=>{
 for(const mode of ['false','throw','unsettled']){const f=fixture(t);f.reservationService.verifyReservation=()=>{if(mode==='throw')throw Error('bad');return false};if(mode==='unsettled')f.reservationService.verifyRelease=()=>false;
 const result=await f.host.run({operationId:'op'});const state=f.journal.read();assert.equal(result.status,'interrupted');assert.equal(f.counts.capture,0);assert.equal(f.counts.release,1);assert.equal(state.attempts[0].state,mode==='unsettled'?'unsettled':'cancelled');assert.equal(!!state.jobs[0].lease,mode==='unsettled');}
});

test('R9: reuse follows destination execution version, not its initial selection',async t=>{
 for(const sourceVersion of ['v1','v2']) {
  const f=fixture(t);let probes=0;f.adapters.host.probe=async()=>({usable:true,version:++probes===1?'v1':probes===2?'v2':sourceVersion});
  let captures=0;f.adapters.host.capture=async({binding})=>{const capture=f.result(binding);capture.providerVersion=++captures===1?'v2':sourceVersion;if(captures===1)capture.facts.measurementReliable=false;return capture};
  assert.equal((await f.host.run({operationId:'destination'})).verdict,'unverified');
  assert.equal((await f.host.run({operationId:'source'})).verdict,'captured');
  const destination=f.host.status({operationId:'destination'});
  assert.equal(destination.verdict,sourceVersion==='v2'?'captured':'unverified');
 }
});
test('R9: missing or contradictory destination execution versions forbid cross-job pass reuse',async t=>{
 const f=fixture(t);await f.host.run({operationId:'source'});let entered,release;const begun=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
 f.reservationService.reserve=async c=>{entered();await gate;return {id:'r-'+c.attemptId}};
 const pending=f.host.run({operationId:'destination'});await begun;
 assert.equal(f.host.status({operationId:'destination'}).rows[0].result,'unverified');
 release();await pending;
 f.journal.transact(s=>{const a=s.attempts[1];a.record.checkResults.forEach(c=>c.result='unverified');a.executingProviderVersion=null;a.signature=f.signingService.sign(Buffer.from(`polyforge.matrix-row/1\n${canonical(a.record)}`));});
 assert.equal(f.host.status({operationId:'destination'}).rows[0].result,'unverified');
 f.journal.transact(s=>{const a=s.attempts[1];a.executingProviderVersion='v1';s.attempts.push({...structuredClone(a),attemptId:'conflicting',executingProviderVersion:'v2',record:{...structuredClone(a.record),attemptId:'conflicting',providerVersion:'v2',observedProviderVersion:'v2'}});});
 assert.equal(f.host.status({operationId:'destination'}).rows[0].result,'unverified');
});
test('R9: destination execution echo must agree before another job can supply a pass',async t=>{
 for(const echo of ['v2',null]) {
  const f=fixture(t);await f.host.run({operationId:'source'});
  f.adapters.host.capture=async({binding})=>({...f.result(binding),providerVersion:echo});
  const destination=await f.host.run({operationId:'destination'});
  assert.equal(destination.rows[0].result,'unverified');
 }
});
test('R9: throwing reconciliation verification preserves the journal and projection',async t=>{
 const f=fixture(t);f.adapters.host.capture=async()=>{throw Error('lost')};await f.host.run({operationId:'op'});
 f.reservationService.reconcile=async()=>({disposition:'stopped',executionStopped:true,reservationReleased:true});f.reservationService.verifyReconciliation=()=>{throw Error('verifier unavailable')};
 const before=f.journal.read(),status=f.host.status({operationId:'op'});
 assert.deepEqual(await f.host.resume({operationId:'op',reconcile:true}),{status:'in_progress',reasonCode:'reconciliation_unverified'});
 assert.deepEqual(f.journal.read(),before);assert.deepEqual(f.host.status({operationId:'op'}),status);
});

test('R10: combined late and main reconciliation commits only after every proof validates',async t=>{
 const f=fixture(t);let grant,entered;const gate=new Promise(r=>grant=r),begun=new Promise(r=>entered=r);let reserves=0;
 f.reservationService.reserve=async c=>{if(++reserves===1){entered();await gate;}return {id:'r-'+c.attemptId}};
 f.adapters.host.capture=async()=>{throw Error('lost')};
 f.reservationService.reconcile=async c=>({disposition:'stopped',executionStopped:true,reservationReleased:true,context:c});
 f.reservationService.verifyReconciliation=(p,c)=>canonical(p.context)===canonical(c);
 const first=f.host.run({operationId:'op'});await begun;await f.host.resume({operationId:'op',reconcile:true});
 f.reservationService.verifyRelease=()=>false;grant();await first;
 const before=f.journal.read(),projection=f.host.status({operationId:'op'}),late=before.late[0];
 assert.equal(late.releaseVerified,false);
 f.reservationService.verifyReconciliation=(p,c)=>{if(c.reservationId===late.reservationId)return canonical(p.context)===canonical(c);throw Error('main verifier failed')};
 assert.equal((await f.host.resume({operationId:'op',reconcile:true})).reasonCode,'reconciliation_unverified');
 assert.deepEqual(f.journal.read(),before);assert.deepEqual(f.host.status({operationId:'op'}),projection);
 f.reservationService.verifyReconciliation=(p,c)=>{assert.equal(f.journal.read().revision,before.revision);return canonical(p.context)===canonical(c)};
 f.reservationService.verifyRelease=()=>true;f.adapters.host.capture=async({binding})=>f.result(binding);
 assert.equal((await f.host.resume({operationId:'op',reconcile:true})).verdict,'captured');
 assert.equal(f.journal.read().late[0].releaseVerified,true);
});

test('R10: source execution contradictions cannot supply passes but preserve historical failures',async t=>{
 const f=fixture(t);let captures=0;f.adapters.host.capture=async({binding})=>{const value=f.result(binding);if(++captures===1)value.facts.measurementReliable=false;return value};
 await f.host.run({operationId:'destination'});await f.host.run({operationId:'source'});
 assert.equal(f.host.status({operationId:'destination'}).verdict,'captured');
 f.journal.transact(s=>{s.attempts[1].executingProviderVersion='v2'});
 assert.equal(f.host.status({operationId:'source'}).verdict,'unverified');assert.equal(f.host.status({operationId:'destination'}).verdict,'unverified');
 f.journal.transact(s=>{delete s.attempts[1].executingProviderVersion});
 assert.equal(f.host.status({operationId:'source'}).verdict,'captured');assert.equal(f.host.status({operationId:'destination'}).verdict,'captured');
 f.journal.transact(s=>{const a=s.attempts[1];a.executingProviderVersion='v2';a.record.checkResults[0].result='fail';a.signature=f.signingService.sign(Buffer.from(`polyforge.matrix-row/1\n${canonical(a.record)}`));});
 assert.equal(f.host.status({operationId:'destination'}).verdict,'fail');
});

test('R11: late passes resolve the original job lease attempt and execution version',async t=>{
 const f=fixture(t);let captures=0,entered,finish;const begun=new Promise(r=>entered=r),gate=new Promise(r=>finish=r);
 f.adapters.host.capture=async({binding})=>{const result=f.result(binding);if(++captures===1)result.facts.measurementReliable=false;else{entered();await gate;}return result};
 await f.host.run({operationId:'destination'});const pending=f.host.run({operationId:'source'});await begun;
 f.reservationService.reconcile=async c=>({disposition:'stopped',executionStopped:true,reservationReleased:true,context:c});f.reservationService.verifyReconciliation=(p,c)=>canonical(p.context)===canonical(c);
 f.adapters.host.probe=async()=>({usable:false});await f.host.resume({operationId:'source',reconcile:true});finish();await pending;
 assert.equal(f.host.status({operationId:'destination'}).verdict,'captured');
 const origin=f.journal.read().attempts[1],envelope=f.journal.read().late[0];
 f.journal.transact(s=>{s.attempts[1].executingProviderVersion='v2'});
 assert.equal(f.host.status({operationId:'source'}).rows[0].result,'unverified');assert.equal(f.host.status({operationId:'destination'}).verdict,'unverified');
 f.journal.transact(s=>{delete s.attempts[1].executingProviderVersion});assert.equal(f.host.status({operationId:'destination'}).verdict,'captured');
 for(const key of ['lease','attemptId','jobId']) {
  f.journal.transact(s=>{s.late[0][key]='wrong'});assert.equal(f.host.status({operationId:'destination'}).verdict,'unverified');
  f.journal.transact(s=>{s.late[0][key]=envelope[key]});
 }
 f.journal.transact(s=>{s.attempts[1].executingProviderVersion='v2';const a=s.late[0].payload;a.record.checkResults[0].result='fail';a.signature=f.signingService.sign(Buffer.from(`polyforge.matrix-row/1\n${canonical(a.record)}`));});
 assert.equal(f.host.status({operationId:'destination'}).verdict,'fail');assert.equal(origin.lease,envelope.lease);
});

test('R11: multiple late and main proofs reject invalid or stale sets without partial settlement',async t=>{
 const f=fixture(t,{budget:{matrixRuns:2,maxPerBuild:2,maxAttemptsPerRow:4}});let begin1,begin2,grant1,grant2,reserves=0;
 const started1=new Promise(r=>begin1=r),started2=new Promise(r=>begin2=r),gate1=new Promise(r=>grant1=r),gate2=new Promise(r=>grant2=r);
 f.reservationService.reserve=async c=>{if(++reserves===1){begin1();await gate1;}else if(reserves===2){begin2();await gate2;}return {id:'r-'+c.attemptId}};
 f.reservationService.reconcile=async c=>({disposition:'stopped',executionStopped:true,reservationReleased:true,context:c});f.reservationService.verifyReconciliation=(p,c)=>canonical(p.context)===canonical(c);f.adapters.host.capture=async()=>{throw Error('lost')};
 const first=f.host.run({operationId:'op'});await started1;const second=f.host.resume({operationId:'op',reconcile:true});await started2;await f.host.resume({operationId:'op',reconcile:true});
 f.reservationService.verifyRelease=()=>false;grant1();await first;grant2();await second;
 const before=f.journal.read();assert.equal(before.late.length,2);
 f.reservationService.verifyReconciliation=(p,c)=>c.reservationId!==before.late[1].reservationId && canonical(p.context)===canonical(c);
 assert.equal((await f.host.resume({operationId:'op',reconcile:true})).reasonCode,'reconciliation_unverified');assert.deepEqual(f.journal.read(),before);
 let entered,finish,count=0;const enteredProof=new Promise(r=>entered=r),proofGate=new Promise(r=>finish=r);f.reservationService.verifyReconciliation=(p,c)=>canonical(p.context)===canonical(c);
 f.reservationService.reconcile=async c=>{if(++count===3){entered();await proofGate;}return {disposition:'stopped',executionStopped:true,reservationReleased:true,context:c}};
 const stale=f.host.resume({operationId:'op',reconcile:true});await enteredProof;f.journal.transact(s=>{s.attempts[2].reasonCode='external-change'});const changed=f.journal.read();finish();assert.equal((await stale).status,'stale_attempt');assert.deepEqual(f.journal.read(),changed);
 f.adapters.host.capture=async({binding})=>f.result(binding);f.reservationService.verifyRelease=()=>true;
 assert.equal((await f.host.resume({operationId:'op',reconcile:true})).verdict,'captured');assert.ok(f.journal.read().late.every(x=>x.releaseVerified===true));assert.equal(f.journal.read().starts.length,1);
});

test('R12: missing or contradictory late provenance never supplies a pass',async t=>{
 const f=fixture(t);let captures=0;f.adapters.host.capture=async({binding})=>{const value=f.result(binding);if(++captures===1)value.facts.measurementReliable=false;return value};
 await f.host.run({operationId:'destination'});await f.host.run({operationId:'source'});
 f.journal.transact(s=>{const a=s.attempts[1],payload=structuredClone(a);delete a.record;delete a.signature;s.late.push({jobId:a.jobId,matrixId:a.matrixId,attemptId:a.attemptId,lease:a.lease,payload,reasonCode:'late_capture'});});
 assert.equal(f.host.status({operationId:'destination'}).verdict,'captured');const pristine=f.journal.read();
 const cases=[
  s=>{delete s.attempts[1].sequence},
  s=>{delete s.attempts[1].lease;delete s.late[0].lease},
  s=>{delete s.attempts[1].matrixId;delete s.late[0].matrixId},
  s=>{s.attempts[1].matrixId='other';s.late[0].matrixId='other'},
  s=>{s.jobs[1].matrixId='other'},
  s=>{delete s.attempts[1].attemptNo},
  s=>{s.attempts[1].sequence=0},
  s=>{s.attempts[1].lease='';s.late[0].lease=''},
  s=>{delete s.attempts[1].binding},
  s=>{delete s.attempts[1].binding.viewport},
  s=>{s.late[0].payload.sessionEvidence=null},
  s=>{s.late[0].payload.binding.contextId='other-context'},
  s=>{s.late[0].payload.executingProviderVersion='v2'},
  s=>{s.attempts.push(structuredClone(s.attempts[1]))},
  s=>{s.attempts[1].sequence++},
  s=>{s.attempts[1].attemptNo++},
  s=>{s.attempts[1].lease='different-lease'},
  s=>{s.attempts[1].matrixId='different-matrix'},
  s=>{s.attempts[1].binding.dpr=2;s.late[0].payload.binding.dpr=2},
  s=>{s.attempts[1].binding.viewport.w=9;s.late[0].payload.binding.viewport.w=9},
  s=>{s.late[0].payload.record.sessionEvidenceDigest='wrong'},
  s=>{const a=s.late[0].payload;a.sessionEvidence.echoedContextId='wrong';a.record.sessionEvidenceDigest=sha256(a.sessionEvidence)},
  s=>{s.jobs.push(structuredClone(s.jobs[1]))},
  s=>{s.attempts.push({...structuredClone(s.attempts[1]),lease:'different-lease'})},
  s=>{s.attempts.push({...structuredClone(s.attempts[1]),jobId:'different-job'})},
  s=>{s.late[0].payload.record.subjectVersion='wrong'},
  s=>{s.late[0].payload.record.matrixDigest='wrong'},
 ];
 for(const mutate of cases){f.journal.transact(s=>{Object.assign(s,structuredClone(pristine));mutate(s);const a=s.late[0].payload;a.signature=f.signingService.sign(Buffer.from(`polyforge.matrix-row/1\n${canonical(a.record)}`))});assert.equal(f.host.status({operationId:'destination'}).verdict,'unverified');}
 f.journal.transact(s=>{Object.assign(s,structuredClone(pristine));delete s.attempts[1].executingProviderVersion;delete s.late[0].payload.executingProviderVersion});
 assert.equal(f.host.status({operationId:'destination'}).verdict,'captured');
 f.journal.transact(s=>{delete s.attempts[1].sequence;const a=s.late[0].payload;a.record.checkResults[0].result='fail';a.signature=f.signingService.sign(Buffer.from(`polyforge.matrix-row/1\n${canonical(a.record)}`));});
 assert.equal(f.host.status({operationId:'destination'}).verdict,'fail');
});

// Pass evidence is retained either as an ordinary attempt or as a late-ledger payload. Both
// must meet the same source-plan integrity rules, so every R13 case below runs in both modes.
const evidenceModes=['ordinary','late'];
async function retainedFixture(t,mode='late') {
 const f=fixture(t);let captures=0;f.adapters.host.capture=async({binding})=>{const value=f.result(binding);if(++captures===1)value.facts.measurementReliable=false;return value};
 await f.host.run({operationId:'destination'});await f.host.run({operationId:'source'});
 if(mode==='late')f.journal.transact(s=>{const a=s.attempts[1],payload=structuredClone(a);delete a.record;delete a.signature;s.late.push({jobId:a.jobId,matrixId:a.matrixId,attemptId:a.attemptId,lease:a.lease,payload,reasonCode:'late_capture'});});
 f.carrier=s=>mode==='late'?s.late[0].payload:s.attempts[1];
 f.resign=a=>{a.signature=f.signingService.sign(Buffer.from(`polyforge.matrix-row/1\n${canonical(a.record)}`))};
 f.verdict=()=>f.host.status({operationId:'destination'}).verdict;
 return f;
}

test('R13: coordinated viewport and DPR drift cannot reuse the pinned matrix signature',async t=>{
 for(const mode of evidenceModes){
  const f=await retainedFixture(t,mode);assert.equal(f.verdict(),'captured',mode);
  f.journal.transact(s=>{const row=s.jobs[1].plan.rows[0];row.viewport={w:5,h:10};row.dpr=2;for(const b of [s.attempts[1].binding,s.late[0]?.payload.binding])if(b){b.viewport={w:5,h:10};b.dpr=2}});
  assert.equal(f.verdict(),'unverified',mode);
 }
});

const rehash=job=>{job.matrixDigest=sha256(job.plan.rows);job.planDigest=sha256(job.plan)};
const retainedPlanCases={
 'row viewport removed':s=>{delete s.jobs[1].plan.rows[0].viewport},
 'row viewport changed without rehash':s=>{s.jobs[1].plan.rows[0].viewport={w:11,h:20}},
 'row viewport changed and rehashed':s=>{s.jobs[1].plan.rows[0].viewport={w:11,h:20};rehash(s.jobs[1])},
 'row dpr invalid':s=>{s.jobs[1].plan.rows[0].dpr=0},
 'row replaced by null':s=>{s.jobs[1].plan.rows=[null]},
 'rows null':s=>{s.jobs[1].plan.rows=null},
 'rows not an array':s=>{s.jobs[1].plan.rows='bad'},
 'rows empty':s=>{s.jobs[1].plan.rows=[];rehash(s.jobs[1])},
 'plan null':s=>{s.jobs[1].plan=null},
 'plan array':s=>{s.jobs[1].plan=[]},
 'row unsafe id':s=>{s.jobs[1].plan.rows[0].rowId='bad id';rehash(s.jobs[1])},
 'duplicate row ids':s=>{const j=s.jobs[1];j.plan.rows.push(structuredClone(j.plan.rows[0]));rehash(j)},
 'row id changed and rehashed':s=>{s.jobs[1].plan.rows[0].rowId='row2';rehash(s.jobs[1])},
 'plan matrix id changed':s=>{s.jobs[1].plan.matrixId='other'},
 'job matrix id changed':s=>{s.jobs[1].matrixId='other'},
 'plan digest missing':s=>{delete s.jobs[1].planDigest},
 'plan digest changed':s=>{s.jobs[1].planDigest='sha256:wrong'},
 'matrix digest missing':s=>{delete s.jobs[1].matrixDigest},
 'matrix digest changed':s=>{s.jobs[1].matrixDigest='sha256:wrong'},
 'plan extended after approval':s=>{s.jobs[1].plan.rules={extra:true}},
 'source build digest missing':s=>{delete s.jobs[1].buildDigest},
 'source subject version missing':s=>{delete s.jobs[1].subjectVersion},
 'source comparison missing':s=>{delete s.jobs[1].comparison},
 'source provider missing':s=>{delete s.jobs[1].provider},
 'source job id duplicated':s=>{s.jobs.push(structuredClone(s.jobs[1]))},
 'destination row drift':s=>{s.jobs[0].plan.rows[0].viewport={w:11,h:20}},
 'destination plan digest missing':s=>{delete s.jobs[0].planDigest},
};

test('R13: malformed or drifted retained plans refuse passes for ordinary and late attempts',async t=>{
 for(const mode of evidenceModes){
  const f=await retainedFixture(t,mode),pristine=f.journal.read();assert.equal(f.verdict(),'captured',mode);
  for(const [name,mutate] of Object.entries(retainedPlanCases)){
   f.journal.transact(s=>{Object.assign(s,structuredClone(pristine));mutate(s)});
   assert.equal(f.verdict(),'unverified',`${mode}: ${name}`);
  }
 }
});

test('R13: malformed or drifted retained plans never hide authenticated failures',async t=>{
 for(const mode of evidenceModes){
  const f=await retainedFixture(t,mode),pristine=f.journal.read();
  for(const [name,mutate] of Object.entries(retainedPlanCases)){
   f.journal.transact(s=>{Object.assign(s,structuredClone(pristine));mutate(s);const a=f.carrier(s);a.record.checkResults[0].result='fail';f.resign(a)});
   assert.equal(f.verdict(),'fail',`${mode}: ${name}`);
  }
 }
});

test('R13: malformed retained plans keep unsigned failures as diagnostics only',async t=>{
 for(const mode of evidenceModes){
  const f=await retainedFixture(t,mode);
  f.journal.transact(s=>{const a=f.carrier(s);a.captureOutcome='unverified';a.captureReason='capture_unverified';a.record.checkResults[0].result='fail'});
  const unsigned=f.journal.read(),attemptId=f.carrier(unsigned).record.attemptId;
  for(const [name,mutate] of [['intact',()=>{}],...Object.entries(retainedPlanCases)]) {
   f.journal.transact(s=>{Object.assign(s,structuredClone(unsigned));mutate(s)});
   const status=f.host.status({operationId:'destination'});
   assert.notEqual(status.verdict,'fail',`${mode}: ${name}`);
   assert.notEqual(status.verdict,'captured',`${mode}: ${name}`);
   if(!name.startsWith('destination'))assert.ok(status.diagnostics.some(d=>d.attemptId===attemptId&&d.status==='unverified'&&d.checkResults.some(c=>c.result==='fail')),`${mode}: ${name}`);
  }
 }
});

test('R13: historical pass records without an execution echo keep reusing an intact plan',async t=>{
 for(const mode of evidenceModes){
  const f=await retainedFixture(t,mode);
  f.journal.transact(s=>{delete s.attempts[1].executingProviderVersion;if(mode==='late')delete s.late[0].payload.executingProviderVersion});
  assert.equal(f.verdict(),'captured',mode);
  f.journal.transact(s=>{delete s.jobs[1].plan.rows[0].viewport});
  assert.equal(f.verdict(),'unverified',mode);
 }
});

test('R13: querying a damaged job itself cannot pass on missing or empty rows',async t=>{
 for(const mode of evidenceModes){
  const f=await retainedFixture(t,mode),pristine=f.journal.read();
  const status=()=>f.host.status({operationId:'source'});
  for(const name of ['plan null','rows empty','rows null','row replaced by null','row id changed and rehashed']){
   f.journal.transact(s=>{Object.assign(s,structuredClone(pristine));retainedPlanCases[name](s)});
   const before=f.journal.signedSnapshot();
   assert.equal(status().verdict,'unverified',`${mode}: ${name}`);
   assert.deepEqual(f.journal.signedSnapshot(),before);
   f.journal.transact(s=>{const a=f.carrier(s);a.record.checkResults[0].result='fail';f.resign(a)});
   assert.equal(status().verdict,'fail',`${mode}: ${name}`);
  }
 }
});
