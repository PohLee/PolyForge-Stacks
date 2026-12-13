import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateRules, classifyImage, verifyMatrixBundle } from '../shared/adlc/continuity/matrix.mjs';

const facts = () => ({ document:{scrollWidth:390,clientWidth:390},clipChecks:[],measurementReliable:true,
  controls:[{enabled:true,visible:true,width:24,height:24}],collection:{startedBeforeNavigation:true,completedAtReadiness:true},entries:[] });
const result = (input, rules) => evaluateRules(input,rules).map(row=>row.result);

test('missing or malformed measured dimensions cannot silently pass', () => {
  assert.deepEqual(result(facts()),['pass','pass','pass']);
  for (const value of [undefined,null,'24',NaN,Infinity,-1]) {
    const f=facts(); f.controls[0].width=value;
    assert.equal(result(f)[1],'unverified');
  }
  const f=facts();f.controls[0].width=0;
  assert.equal(result(f)[1],'fail');
  f.controls[0].enabled=false;
  assert.equal(result(f)[1],'pass');
  for (const clips of [[null],[{}],[{clipped:'false'}]]) assert.equal(result({...facts(),clipChecks:clips})[0],'unverified');
  for (const width of [0,-1,NaN]) assert.equal(result({...facts(),document:{scrollWidth:390,clientWidth:width}})[0],'unverified');
});

test('invalid rule thresholds cannot disable a required check', () => {
  for(const tolerancePx of [-1,NaN,Infinity,'1']) assert.equal(result(facts(),{overflow:{tolerancePx}})[0],'unverified');
  for(const minPx of [0,23,NaN,Infinity,'24']) assert.equal(result(facts(),{smallTarget:{minPx}})[1],'unverified');
  assert.equal(result(facts(),{smallTarget:{minPx:44}})[1],'fail');
});

test('console exemption requires an exception in the pinned rule set', () => {
  const f=facts();f.entries=[{type:'console.error',exempt:true,exceptionRef:'approved-error'}];
  assert.equal(result(f)[2],'fail');
  assert.equal(result(f,{consoleErrors:{approvedExceptionIds:['other-error']}})[2],'fail');
  assert.equal(result(f,{consoleErrors:{approvedExceptionIds:['approved-error']}})[2],'pass');
  f.entries=[null];assert.equal(result(f)[2],'unverified');
});

test('correlation needs nonempty native bindings and actual numeric viewport measurements', () => {
  const binding={contextId:'c',observationId:'o',navigationId:'n',buildDigest:'b',viewport:{w:10,h:20},dpr:2};
  const image={echoedContextId:'c',echoedObservationId:'o',navigationId:'n',checkpoint0:'x',checkpoint1:'x',buildDigestObserved:'b',width:20,height:40};
  assert.equal(classifyImage(image,binding),'correlated');
  assert.equal(classifyImage(image,{...binding,viewport:{w:'10',h:20}}),'diagnostic_only');
  assert.equal(classifyImage({...image,echoedContextId:''},{...binding,contextId:''}),'diagnostic_only');
});

test('malformed untrusted bundle produces a rejected verdict instead of escaping verification', () => {
  for(const bundle of [null,{}, {manifest:{schema:'polyforge.matrix-manifest/1',selected:{}}}, {manifest:{schema:'polyforge.matrix-manifest/1'},attempts:[null]}]) {
    assert.equal(verifyMatrixBundle(bundle,{anchors:[]},{rows:['r'],startedAttemptIds:[]}).status,'rejected');
  }
});
