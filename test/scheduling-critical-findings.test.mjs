import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateCriticalBehavior, checkPreReview, returnId } from '../shared/adlc/scheduling/critical.mjs';
import { appendOriginal, submitVote, applyDisposition, projectForReviewer, completeRound, resumeConvergence } from '../shared/adlc/scheduling/findings.mjs';
const fixture = id => JSON.parse(readFileSync(new URL(`../shared/adlc/scheduling/fixtures/${id}.json`, import.meta.url))).initial;

test('F23: missing caller path blocks review and identifies evidence owner', () => {
 const { ticket } = fixture('F23'); assert(validateCriticalBehavior(ticket, ['BDD-14']).valid);
 const testId = { file:'test.js', name:'pay', contentDigest:'digest' };
 const evidence = [{ pathId:'p1', acceptanceId:'BDD-14', redRunId:'r', greenRunId:'g', test:testId, committedTest:testId, frozenRedUnchanged:true, artifactDigest:'digest', artifactReadable:true, artifactSize:1 }];
 const runnerResults = [{ runId:'r', manifest:'m', exitCode:1, sha:'red', failureCause:'duplicate' }, { runId:'g', manifest:'m', exitCode:0, sha:'green' }];
 const result = checkPreReview({ ticket, candidate:{ sha:'green' }, evidence, runnerResults }); assert.equal(result.status,'fail'); assert.equal(result.paths[0].status,'ok'); assert.equal(result.paths[1].id,'p2'); assert.equal(result.paths[1].status,'missing');
 assert.equal(returnId('I2','rev',['b','a']),returnId('I2','rev',['a','b']));
});
test('F24: independent originals and immutable votes, restricted data excluded', () => {
 const f = fixture('F24'); let state = { originals:[], restricted:[], votes:[] };
 for (const original of f.originals) state = appendOriginal(state, original).state;
 state = submitVote(state, { seat:'a', round:1, candidateId:'c', sha:'s', combined:'rework' }, 'a').state;
 const originalVotes = structuredClone(state.votes);
 const disposition = { type:'deferred', canonicalId:'secret', owner:'pe', reason:'reason', verifiableEvidence:'proof', authority:{ actor:'pe', role:'pe' }, approvalRecord:'approval', followUpTicket:'follow-up', revisitCondition:'later' };
 const context = { requiredSeats:f.seats, firstVerdictArchivedSeats:f.seats, authors:['author'], integrators:['integrator'] };
 assert.equal(applyDisposition(state, { ...disposition, reason:'' }, context).accepted, false);
 state = applyDisposition(state, disposition, context).state; assert.deepEqual(state.votes, originalVotes);
 for (const seat of f.seats) { const projection = projectForReviewer(seat,state); assert(projection.originals.every(o => o.seat === seat)); assert(!JSON.stringify(projection).includes('secret')); }
 assert.equal(submitVote(state, { ...originalVotes[0], combined:'pass' }, 'a').accepted, false);
});
test('F25: no improvement survives restart and only real progress resets', () => {
 let s = fixture('F25'); s = completeRound(s,{ id:1, complete:true, reconciled:true, hasBlockers:true });
 s = completeRound(s,{ id:2, complete:true, reconciled:true, hasBlockers:true });
 s = JSON.parse(JSON.stringify(s)); s = completeRound(s,{ id:3, complete:true, reconciled:true, hasBlockers:true });
 assert.equal(s.status,'paused-convergence'); assert.equal(s.noImprovement,2); assert.equal(resumeConvergence(s,{}).accepted,false);
 const evidence = { at:'event-4', confirmedBlockers:[{ confirmed:true, blocking:true, isNew:true, example:'new' }] };
 const resumed = resumeConvergence(s,{newEvidence:evidence}).state; assert.equal(resumed.noImprovement,0); assert.equal(resumed.examples.length,1);
});
