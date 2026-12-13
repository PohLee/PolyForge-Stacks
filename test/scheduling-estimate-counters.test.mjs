import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { estimateTimeline, validateSegmentBoundary, plannedUsage } from '../shared/adlc/scheduling/estimate.mjs';
const fixture = id => JSON.parse(readFileSync(new URL(`../shared/adlc/scheduling/fixtures/${id}.json`,import.meta.url))).initial;
test('F18 five separate waves each take eighty minutes', () => {
 const result=estimateTimeline(fixture('F18'),{maxAgentsPerWave:1});
 assert.equal(result.activeMinutes,400); assert.equal(result.maxGapMinutes,20); assert.equal(result.segments.length,5); assert.equal(result.feasible,true);
});
for (const [id,times,active] of [['F20',[60,95,115],115],['F21',[60,95,130,150],150]]) test(`${id} repair milestones`,()=>{
 const r=estimateTimeline(fixture(id),{maxAgentsPerWave:1}, {limits:{sliceMs:180*60000,idleMs:45*60000}});
 assert.deepEqual(r.milestones.map(m=>m.atMinutes).slice(3),times); assert.equal(r.activeMinutes,active); assert.equal(r.maxGapMinutes,35); assert.equal(r.feasible,true);
});
test('F22 requires a boundary and F16 warns about budget',()=>{
 assert.equal(estimateTimeline(fixture('F22')).feasible,false);
 assert.equal(validateSegmentBoundary({segment:{waves:[]}}).reason,'segment_empty');
 assert.deepEqual(plannedUsage({plannedCandidates:5,approvedExtras:1},{candidateRegressions:5}).warnings,['candidate_regressions_insufficient']);
});

