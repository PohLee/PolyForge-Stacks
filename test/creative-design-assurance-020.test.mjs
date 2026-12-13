import {test} from 'node:test';
import assert from 'node:assert/strict';
import {graphs} from '../shared/adlc-creative-team/graphs/catalog.mjs';
import {assertObservationFirst,deriveAllowedOutcomes} from '../shared/adlc-creative-team/contracts/assurance.mjs';
test('unverified 0.2 graph remains unavailable while 0.1 is retained',()=>{assert.ok(graphs.find(g=>g.id==='design-assurance'&&g.version==='0.1.0')); assert.equal(graphs.find(g=>g.id==='design-assurance'&&g.version==='0.2.0'),undefined);});
test('diagnostics require prior observation by same reviewer',()=>{const x={reviewerId:'r',observation:{reviewerExecutionId:'r',digest:'d',persistedAt:'2026-01-01T00:00:00Z'},visual:{reviewerExecutionId:'r',observationRef:'d'},accessLog:[{reviewerId:'r',phase:'diagnostics',at:'2026-01-01T00:00:01Z'}]}; assert.doesNotThrow(()=>assertObservationFirst(x)); assert.throws(()=>assertObservationFirst({...x,accessLog:[{...x.accessLog[0],at:'2025-01-01T00:00:00Z'}]})); assert.deepEqual(deriveAllowedOutcomes({coverage:[{required:true,relevant:true,status:'fail'}],report:{status:'incomplete'}}),['revision-required','incomplete']);});
