import {test} from 'node:test';
import assert from 'node:assert/strict';
import {decideApplicability,createRunPlan,decideProvider,classifyImage,chargeMatrixStart,evaluateRules,selectAttempt,verifyMatrixBundle} from '../shared/adlc/continuity/matrix.mjs';
const impactMap={approvedBy:'pe',digest:'map',rules:[{glob:'ui/**',class:'frontend',surfaces:['app']},{glob:'docs/**',class:'docs'}]};
test('only confirmed frontend scope can create a plan',()=>{const x={base:'a',candidate:'b',diff:['docs/x'],impactMap}; const record=decideApplicability(x); assert.equal(record.decision,'not-applicable'); assert.throws(()=>createRunPlan(record,x,{rows:[1]})); assert.equal(decideApplicability({...x,diff:['other']}).decision,'hold-pe'); const ui={...x,diff:['ui/a']}; assert.equal(createRunPlan(decideApplicability(ui),ui,{rows:[1]}).rows.length,1); assert.throws(()=>createRunPlan(decideApplicability(ui),{...ui,candidate:'c'},{rows:[1]}));});
test('fallback only for pre-capture capability failures',()=>{const p={requested:'codex-capture',fallback:'host',approvedProviders:['host','codex-capture'],probe:{reason:'not_installed',hostUsable:true}}; assert.equal(decideProvider(p).actual,'host'); assert.equal(decideProvider({...p,phase:'during-capture'}).status,'unverified'); assert.equal(decideProvider({...p,probe:{reason:'invalid_signature',hostUsable:true}}).actual,null);});
test('correlation and independent job charges',()=>{const b={contextId:'c',observationId:'o',navigationId:'n',buildDigest:'b',viewport:{w:10,h:20},dpr:2}; const i={echoedContextId:'c',echoedObservationId:'o',navigationId:'n',checkpoint0:'x',checkpoint1:'x',buildDigestObserved:'b',width:20,height:40}; assert.equal(classifyImage(i,b),'correlated'); assert.equal(classifyImage({...i,checkpoint1:'y'},b),'diagnostic_only'); let state={starts:[]}; state=chargeMatrixStart(state,{matrixId:'m',operationId:'1',buildDigest:'b'},{maxStartsPerDelivery:4}).state; state=chargeMatrixStart(state,{matrixId:'m',operationId:'1',buildDigest:'b'},{maxStartsPerDelivery:4}).state; assert.equal(state.starts.length,1); state=chargeMatrixStart(state,{matrixId:'m',operationId:'2',buildDigest:'b'},{maxStartsPerDelivery:4}).state; assert.equal(state.starts.length,2);});
test('failures persist across same-build retries and missing facts stay unverified',()=>{const failed={attemptId:'1',attemptNo:1,buildDigest:'a',correlated:true,checkResults:[{result:'fail'}]}, pass={...failed,attemptId:'2',attemptNo:2,checkResults:[{result:'pass'}]}; assert.equal(selectAttempt([failed,pass]).attemptId,'1'); assert.deepEqual(evaluateRules({}).map(x=>x.result),['unverified','unverified','unverified']); assert.equal(verifyMatrixBundle({manifest:{schema:'polyforge.matrix-manifest/1'}},{anchors:[]},{rows:[]}).status,'rejected');});

test('signed diagnostic failures dominate in either random-ID order', () => {
  for (const ids of [['ma_a', 'ma_z'], ['ma_z', 'ma_a']]) {
    const failure = { attemptId: ids[0], attemptNo: 1, sequence: 1, buildDigest: 'same', correlated: false, checkResults: [{ result: 'fail' }] };
    const pass = { ...failure, attemptId: ids[1], sequence: 2, correlated: true, checkResults: [{ result: 'pass' }] };
    assert.equal(selectAttempt([failure, pass]).attemptId, failure.attemptId);
    assert.equal(selectAttempt([pass, failure]).attemptId, failure.attemptId);
    const earlierPass = { ...failure, correlated: true, checkResults: [{ result: 'pass' }] };
    assert.equal(selectAttempt([pass, earlierPass]).sequence, 2);
  }
});

import { generateKeyPairSync, createHash } from 'node:crypto';
import { sha256 } from '../shared/adlc/scheduling/canonical.mjs';
import { signRecord } from '../shared/adlc/continuity/matrix.mjs';
test('signed bundle remains incomplete pending authoritative proof and rejects substitution', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const bytes = Buffer.from('evidence'); const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  const facts = { document:{scrollWidth:10,clientWidth:10}, clipChecks:[], measurementReliable:true, controls:[], collection:{startedBeforeNavigation:true,completedAtReadiness:true}, entries:[] };
  const binding={rowId:'row',attemptId:'attempt',contextId:'c',observationId:'o',navigationId:'n',buildDigest:'build',viewport:{w:10,h:10},dpr:1};
  const sessionEvidence={echoedContextId:'c',echoedObservationId:'o',navigationId:'n',checkpoint0:'x',checkpoint1:'x',buildDigestObserved:'build',width:10,height:10};
  const row={schema:'polyforge.matrix-row/1',rowId:'row',attemptId:'attempt',attemptNo:1,buildDigest:'build',matrixDigest:'matrix',subjectVersion:'v',timestamp:'2026-01-01T00:00:00Z',executor:{keyId:'key'},pngDigest:digest,geometryDigest:digest,eventsDigest:digest,sessionEvidenceDigest:sha256(sessionEvidence),checkResults:evaluateRules(facts)};
  const rowSignature=signRecord('polyforge.matrix-row/1',row,privateKey);
  const manifest={schema:'polyforge.matrix-manifest/1',timestamp:row.timestamp,executor:{keyId:'key'},planDigest:'plan',matrixDigest:'matrix',buildDigest:'build',subjectVersion:'v',expectedRows:['row'],attempts:['attempt'],selected:[{rowId:'row',attemptId:'attempt'}],rowSignatureRefs:[{attemptId:'attempt',signature:rowSignature}]};
  const bundle={manifest,signature:signRecord('polyforge.matrix-manifest/1',manifest,privateKey),attempts:[{record:row,signature:rowSignature,files:{png:bytes,geometry:bytes,events:bytes},facts,binding,sessionEvidence}]};
  const trust={anchors:[{keyId:'key',spki:publicKey,role:'executor',principal:'reviewer',validFrom:'2025-01-01T00:00:00Z',validTo:'2027-01-01T00:00:00Z'}]};
  const expected={planDigest:'plan',matrixDigest:'matrix',buildDigest:'build',subjectVersion:'v',rows:['row'],startedAttemptIds:['attempt']};
  assert.equal(verifyMatrixBundle(bundle,trust,expected).status,'incomplete');
  bundle.attempts[0].files.png=Buffer.from('altered');
  assert.equal(verifyMatrixBundle(bundle,trust,expected).status,'rejected');
});
