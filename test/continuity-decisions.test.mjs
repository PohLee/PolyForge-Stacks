import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DECISION_COLUMNS, encodeDecisionsTsv, buildExport, verifyExport, resolveAuthority, filterRows } from '../shared/adlc/continuity/decisions.mjs';
test('example TSV is encoded with the specified 21 columns', () => {
  const example=readFileSync(new URL('../docs/delivery-optimization/examples/decisions.tsv',import.meta.url),'utf8').replaceAll('\r\n','\n');
  const [header,...lines]=example.trimEnd().split('\n'); assert.deepEqual(header.split('\t'),DECISION_COLUMNS);
  const rows=lines.map(line => Object.fromEntries(line.split('\t').map((value,i)=>[DECISION_COLUMNS[i],value.replaceAll('\\n','\n')])));
  assert.equal(encodeDecisionsTsv(rows).bytes,example);
  const scope={kind:'owner',audience:'owner',filterDigest:'digest'};
  const output=buildExport(rows,{deliveryId:'delivery-1',scope,decisionChainDigest:'chain',generatedAt:'2026-01-01T00:00:00Z',canView:()=>true});
  assert.equal(verifyExport(output.bytes,output.sidecar,output).status,'in_sync');
  assert.equal(verifyExport(output.bytes+'edit',output.sidecar,output).status,'out_of_sync');
  assert.equal(resolveAuthority('approval:A1',null,{}),false);
});
test('cells escape control characters and spreadsheet formulas', () => {
  const row={schemaVersion:1,seq:1,eventId:'E',decisionId:'D',atUtc:'2026-01-01T00:00:00Z',projectId:'p',deliveryId:'d',actorRef:'a',role:'agent',modelRef:'unknown',action:'check-order',status:'proposed',choice:'  =1+1',reason:'a\tb\nc',alternative:''};
  const text=encodeDecisionsTsv([row]).bytes; assert.match(text,/'  =1\+1/); assert.ok(text.includes('a\\tb\\nc'));
});

test('access projection denies async callbacks and redacts individual cells',()=>{
 const row={schemaVersion:1,seq:1,eventId:'E',decisionId:'D',atUtc:'2026-01-01T00:00:00Z',projectId:'p',deliveryId:'d',actorRef:'a',role:'agent',action:'scope',status:'proposed',reason:'secret'};
 assert.deepEqual(filterRows([row],'reviewer',async()=>false),[]);
 const out=buildExport([row],{deliveryId:'d',scope:{kind:'filtered',audience:'reviewer',filterDigest:'x'},decisionChainDigest:'d',generatedAt:'now',canView:(_a,_r,key)=>key!=='reason'});
 assert.equal(out.sidecar.rowCount,1); assert.ok(!out.bytes.includes('secret')); assert.ok(out.bytes.includes('redacted'));
});
