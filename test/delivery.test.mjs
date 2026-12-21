import test from 'node:test';
import assert from 'node:assert/strict';
import { coordinate, delivery } from '../runtime/delivery.mjs';
import { metrics, captureRepair, repair, reusable, requireRepair } from '../runtime/delivery-policy.mjs';
import { classifyChecks, createGhRepositoryAdapter } from '../runtime/repository-adapter.mjs';

const sha = 'a'.repeat(40);
const ticket = (id, ...blockedBy) => ({ id, blockedBy, likelyFiles: ['src/' + id] });
function fixture(runId = 'A') {
  const plan = { id: 'plan', version: '1', baseCommit: sha,
    tickets: [ticket('a'), ticket('b'), ticket('c','a'), ticket('d','c')] };
  const state = { runId, revision: 1, project: '.', graphId: 'implementation', graphVersion: '0.1.16',
    completed: { 'plan-tickets': {} }, events: [], reviews: [], artifactHistory: [], artifacts: { technical_tickets: { value: plan } } };
  const view = { action: 'inspect', revision: 1, routes: [{ action: 'dispatch', nodeId: 'build-tickets' }] };
  return { state, view, plan };
}
const pass = job => ({ id: job.id, status: 'done', headSha: job.headSha ?? sha });

test('independent epics keep moving while owners, errors and direct dependencies wait', async () => {
  const runs = [{ runId:'A' },{ runId:'B' },{ runId:'C', dependsOn:['A'] },{ runId:'D' }];
  const read = ({runId}) => {
    const f = fixture(runId);
    if (runId === 'A') f.view.routes[0].owner = 'human-owner';
    if (runId === 'D') throw Error('offline');
    return f;
  };
  const sent = [];
  const results = await delivery({runs}, {apply:'yes'}, read, job => { sent.push(job); return pass(job); });
  assert.deepEqual([...new Set(sent.map(j => j.runId))], ['B']);
  assert.equal(results[0].waits[0].reason, 'wait-human');
  assert.equal(results[2].action,'wait-dependency');
  assert.equal(results[3].action,'error');
  assert.equal(sent.at(-1).phase,'ledger');
  await assert.rejects(delivery({runs:[{runId:'A',dependsOn:['A']}]},{}), /cycle/);
});

test('preview, repeated claims, conflicts, prerequisites and stale receipts', async () => {
  const {state,view,plan} = fixture();
  assert.deepEqual((await coordinate(state,view)).jobs.map(j => j.ticketId),['a','b']);
  plan.tickets[1].likelyFiles = ['src/A'];
  assert.equal((await coordinate(state,view)).jobs.length,1);
  plan.tickets[1].likelyFiles = ['src/b'];
  const send = j => j.ticketId === 'a' && j.phase === 'functional' ? {...pass(j),headSha:'bad'} : pass(j);
  const first = await coordinate(state,view,send);
  assert.ok(first.jobs.some(j => j.status === 'failed'));
  assert.ok(first.jobs.some(j => j.ticketId === 'b' && j.phase === 'self-review'));
  assert.ok(!first.jobs.some(j => j.ticketId === 'c' || j.phase === 'ledger'));
  state.revision = view.revision = 2;
  assert.deepEqual((await coordinate(state,view,send)).jobs, first.jobs);
  plan.tickets[0].blockedPrerequisites = ['DDL'];
  const jobs = [];
  await coordinate(state,view,j => { jobs.push(j); return pass(j); });
  assert.deepEqual(jobs.at(-1).blocked,['a','c','d']);
  assert.deepEqual(jobs.at(-1).tickets.map(t => t.ticketId),['b']);
  state.graphVersion = '0.2.0';
  await assert.rejects(coordinate(state,view),/portable/);
});

test('CI starts alongside independent review and head changes invalidate job IDs', async () => {
  const {state,view} = fixture();
  state.artifacts.implementation_pr = { value:{headSha:sha} };
  view.routes = [{ action:'review', nodeId:'integrate-candidate' }];
  const jobs = (await coordinate(state,view)).jobs;
  assert.deepEqual(jobs.map(j => j.phase),['ci','review']);
  state.artifacts.implementation_pr.value.headSha = 'b'.repeat(40);
  const next = (await coordinate(state,view)).jobs;
  assert.ok(next.every((job,i) => job.id !== jobs[i].id));
});

test('repair excludes downstream and overlapping paths, fails closed and revalidates evidence', async () => {
  const {state,view,plan} = fixture();
  const done = plan.tickets.map(t => ({ticketId:t.id,greenCommit:sha,selfReviewRef:'r',functional:{outcome:'pass',evidenceRef:'log'}}));
  state.artifacts.completion_ledger = {value:{done}};
  state.deliveryRepair = captureRepair(state,'ready',1,{ref:'finding',ticketIds:['a']});
  assert.deepEqual([...reusable(state,plan).keys()],['b']);
  assert.equal(reusable(state,{...plan,version:'2'}).size,0);
  const first = await coordinate(state,view,pass);
  assert.ok(!first.jobs.some(j => j.ticketId === 'b' && j.phase === 'develop'));
  const second = await coordinate(state,view,j => j.phase === 'verify-reuse' ? {...pass(j),status:'invalid'} : pass(j));
  assert.ok(second.jobs.some(j => j.ticketId === 'b' && j.phase === 'develop'));
  plan.tickets[1].likelyFiles = ['src/a'];
  assert.equal(reusable(state,plan).size,0);
  state.deliveryRepair = captureRepair(state,'ready',2,{ref:'finding',ticketIds:['unknown']});
  assert.equal(reusable(state,plan).size,0);
  assert.ok(repair(state,'ready').required);
});

test('build review supersedes old gate scope and a failed reuse check invalidates its descendants', async () => {
  const {state,view,plan} = fixture();
  const done = plan.tickets.map(t => ({ticketId:t.id,greenCommit:sha,selfReviewRef:'r',functional:{outcome:'pass',evidenceRef:'log'}}));
  state.artifacts.completion_ledger = {value:{done}};
  state.deliveryRepair = captureRepair(state,'ready',1,{ref:'gate',ticketIds:['a']});
  state.buildRepair = captureRepair(state,'build-tickets',1,{ref:'review',ticketIds:['b']});
  const result = await coordinate(state,view,job => job.phase === 'verify-reuse' && job.ticketId === 'a'
    ? {...pass(job),status:'failed'} : pass(job));
  assert.deepEqual(result.jobs.filter(j => j.phase === 'verify-reuse').map(j => j.ticketId), ['a']);
  assert.deepEqual(result.jobs.filter(j => j.phase === 'develop').map(j => j.ticketId).sort(), ['a','b','c','d']);
});

test('second consecutive rejection requires technical resolution, approval resets the count', () => {
  const {state} = fixture();
  const node = { id:'plan-tickets', produces:['technical_tickets'] };
  for (const attempt of [1,2]) state.reviews.push({nodeId:node.id,attempt,outcome:'rework',evidence:[{kind:'review_findings',summary:'scope'}]});
  state.pendingReview = { [node.id]:{attempt:3} };
  state.artifactHistory = [2,3].map(attempt => ({nodeId:node.id,attempt,name:'technical_tickets',value:attempt}));
  assert.deepEqual(repair(state,node.id).changedArtifacts,['technical_tickets']);
  assert.deepEqual(repair(state,node.id).findings,['scope']);
  assert.throws(() => requireRepair(state,node,{}),/repairDecision/);
  requireRepair(state,node,{technical_tickets:{value:{repairDecision:{rootCause:'x',choice:'y',evidenceRef:'z'}}}});
  state.reviews.push({nodeId:node.id,outcome:'approve'});
  assert.equal(repair(state,node.id),undefined);
});

test('elapsed intervals do not double-count parallel reviews or time after end', () => {
  const events = [{type:'start'},{type:'submit',nodeId:'x',needsReview:true},{type:'submit',nodeId:'y',needsReview:true},
    {type:'review',nodeId:'x',outcome:'rework'},{type:'review',nodeId:'y',outcome:'approve'},
    {type:'submit',nodeId:'x',decisionPending:true},{type:'decision',decisionPending:false,idle:true},{type:'end'}]
    .map((e,i) => ({...e,time:new Date(i*1000).toISOString()}));
  assert.deepEqual(metrics({events}),{workMs:1000,reviewMs:3000,reworkMs:1000,decisionMs:1000,idleMs:1000});
});

test('only named advisory failures are separated, missing and unknown checks block', () => {
  const policy = {required:['build'],advisory:['benchmark']};
  const runs = [{name:'benchmark',status:'completed',conclusion:'failure'}];
  assert.equal(classifyChecks(runs,[],policy).state,'pending');
  const statuses = [{context:'build',state:'success'}];
  const checks = classifyChecks(runs,statuses,policy);
  assert.equal(checks.state,'passing');
  assert.equal(checks.advisory.state,'failing');
  assert.equal(classifyChecks(runs,[...statuses,{context:'new',state:'error'}],policy).state,'failing');
  assert.throws(() => classifyChecks([],[],{...policy,advisory:['build']}),/distinct/);
});

test('file aliases serialize dispatch and ambiguous ledgers never qualify for reuse', async () => {
  const {state,view,plan} = fixture();
  const [a,b] = plan.tickets;
  a.likelyFiles = ['src/dir/'];
  b.likelyFiles = ['./src//dir/file'];
  assert.deepEqual((await coordinate(state,view)).jobs.map(j => j.ticketId),['a']);
  const done = plan.tickets.map(t => ({ticketId:t.id,greenCommit:sha,selfReviewRef:'r',functional:{outcome:'pass',evidenceRef:'log'}}));
  state.deliveryRepair = {plan,done,scope:{ticketIds:['a']}};
  assert.equal(reusable(state,plan).size,0);
  b.likelyFiles = ['b'];
  done.push({ticketId:'b',greenCommit:'BAD'});
  assert.equal(reusable(state,plan).size,0);
});

test('ready successors start before unrelated checks finish and a rejected check reaches the lead', async () => {
  const {state,view} = fixture();
  const jobs = [];
  let release;
  const slow = new Promise(resolve => { release = resolve; });
  await coordinate(state,view,async j => {
    jobs.push(j);
    if (j.ticketId === 'b') await slow;
    if (j.ticketId === 'c') release();
    if (j.ticketId === 'c' && j.phase === 'functional') return {...pass(j),status:'failed'};
    return pass(j);
  });
  assert.equal(jobs.at(-1).phase,'ledger');
  assert.deepEqual(jobs.at(-1).blocked,['d']);
  assert.equal(jobs.at(-1).notDone[0].ticketId,'c');
});

test('gate findings compare against the approved artifact and time includes the rebuild', () => {
  const {state} = fixture();
  const nodeId = 'assess-spike-readiness';
  state.deliveryRepair = {target:nodeId,rounds:2};
  state.decisions = [{nodeId:'implementation-gate',outcome:'rework',rationale:'ordering',supportingEvidence:{reworkScope:{ref:'issue'}}}];
  state.reviews = [{nodeId,attempt:1,outcome:'approve'}];
  state.pendingReview = {[nodeId]:{attempt:2}};
  state.artifactHistory = [1,2].map(attempt => ({nodeId,attempt,name:'readiness',value:1}));
  assert.deepEqual(repair(state,nodeId).changedArtifacts,[]);
  assert.deepEqual(repair(state,nodeId).findings,['ordering','issue']);
  state.completed[nodeId] = {};
  assert.equal(repair(state,nodeId),undefined);
  state.events = [...state.decisions,{nodeId,type:'submit'},{nodeId:'integrate-candidate',type:'submit'}]
    .map((e,i) => ({...e,time:new Date(i*1000).toISOString()}));
  assert.equal(metrics(state,3000).reworkMs,2000);
});

test('only host policy can separate checks and protected checks cannot be advisory', () => {
  const run = (_,args) => ({status:0,stdout:JSON.stringify(args.at(-1).includes('check-runs')
    ? {total_count:1,check_runs:[{id:1,name:'bench',status:'completed',conclusion:'failure'}]}
    : {total_count:1,sha,state:'success',statuses:[{context:'build',state:'success'}]})});
  const input = {repository:'Org/Repo',branch:'Main',sha};
  const checkPolicy = ({repository,branch}) => {
    assert.equal(repository,'org/repo');
    assert.equal(branch,'Main');
    return {required:['build'],advisory:['bench'],protectedChecks:['build']};
  };
  assert.equal(createGhRepositoryAdapter('.', {run}).checks(input).state,'failing');
  assert.equal(createGhRepositoryAdapter('.', {run,checkPolicy}).checks(input).state,'passing');
  assert.throws(() => createGhRepositoryAdapter('.', {run,checkPolicy:() => ({
    required:['build'],advisory:['bench'],protectedChecks:['bench']
  })}).checks(input), /protected/);
});

test('reversing receipt order cannot start two writers across passes', async () => {
  const {state,view,plan} = fixture();
  plan.tickets[3] = {...ticket('d','b'),likelyFiles:['src/c']};
  const run = round => coordinate(state,view,async job => {
    if (round === 2 && job.ticketId === 'a') await new Promise(resolve => setImmediate(resolve));
    if ((round === 1 && job.ticketId === 'b') || (round < 3 && job.ticketId === 'c'))
      return {id:job.id,status:'running'};
    return pass(job);
  });
  for (const round of [1,2]) {
    const {jobs} = await run(round);
    assert.ok(jobs.some(j => j.ticketId === 'c'));
    assert.ok(!jobs.some(j => j.ticketId === 'd'));
  }
  assert.ok((await run(3)).jobs.some(j => j.ticketId === 'd'));
});

test('contradictory ledger groups and unsafe path segments disable reuse', async () => {
  const {state,view,plan} = fixture();
  const done = plan.tickets.map(t => ({ticketId:t.id,greenCommit:sha,selfReviewRef:'r',functional:{outcome:'pass',evidenceRef:'log'}}));
  for (const key of ['notDone','skipped','blocked','unverified']) {
    state.artifacts.completion_ledger = {value:{done,[key]:[{ticketId:'b'}]}};
    assert.equal(captureRepair(state,'ready',1,{ref:'r',ticketIds:['a']}).scope,undefined);
  }
  state.deliveryRepair = {plan,done,scope:{ticketIds:['a']}};
  for (const file of ['src/a ','src /a',123]) {
    plan.tickets[1].likelyFiles = [file];
    assert.equal(reusable(state,plan).size,0);
    assert.deepEqual((await coordinate(state,view)).jobs.map(j=>j.ticketId),['a']);
  }
});

test('failed checks for a wrong or missing commit cannot produce notDone', async () => {
  const {state,view} = fixture();
  for (const headSha of [undefined,'b'.repeat(40)]) {
    const {jobs} = await coordinate(state,view,j => j.phase === 'functional' && j.ticketId === 'a'
      ? {id:j.id,status:'failed',headSha} : pass(j));
    assert.ok(jobs.some(j=>j.error?.includes('stale')));
    assert.ok(!jobs.some(j=>j.phase === 'ledger'));
  }
});

test('model discovery holds only seats', async () => {
  const {state,view} = fixture();
  view.modelDiscovery = 'discover';
  view.routes = [{nodeId:'seat',seat:true,action:'dispatch'},{nodeId:'other',action:'dispatch'}];
  const result = await coordinate(state,view);
  assert.deepEqual(result.jobs.map(j=>j.nodeId),['other']);
  assert.deepEqual(result.waits,[{nodeId:'seat',reason:'discover'}]);
});

test('reuse failure propagates in both file directions and through downstream writers only', async () => {
  for (const status of ['invalid','failed']) for (const rejected of ['x','y']) {
    const {state,view,plan} = fixture();
    plan.tickets = [ticket('scope'), ticket('parent'), ticket('x'), ticket('y','parent'),
      ticket('otherWriter'), ticket('z','y'), ticket('leaf','otherWriter'), ticket('independent')];
    plan.tickets[2].likelyFiles = ['src/shared/'];
    plan.tickets[3].likelyFiles = ['src/shared/a'];
    plan.tickets[4].likelyFiles = ['src/z'];
    const done = plan.tickets.map(t => ({ticketId:t.id,greenCommit:sha,selfReviewRef:'r',functional:{outcome:'pass',evidenceRef:'e'}}));
    state.deliveryRepair = {plan,done,scope:{ticketIds:['scope']}};
    const jobs = [];
    await coordinate(state,view,async j => {
      jobs.push(j);
      if (j.phase === 'verify-reuse' && j.ticketId === rejected) {
        await new Promise(resolve => setImmediate(resolve));
        return {...pass(j),status};
      }
      if (j.phase === 'develop') return {...pass(j),headSha:'b'.repeat(40)};
      return pass(j);
    });
    const probes = jobs.filter(j=>j.phase === 'verify-reuse').map(j=>j.ticketId);
    assert.equal(probes.length,new Set(probes).size);
    const ledger = jobs.at(-1);
    assert.equal(ledger.phase,'ledger');
    assert.deepEqual(ledger.tickets.filter(t=>t.reused).map(t=>t.ticketId),['parent','independent']);
    assert.ok(ledger.tickets.every(t=>t.reused || t.headSha === 'b'.repeat(40)));
  }
});

test('pending overlap verification holds only the affected receipts', async () => {
  const {state,view,plan} = fixture();
  plan.tickets = [ticket('scope'),ticket('x'),ticket('y'),ticket('z','x'),ticket('free')];
  plan.tickets[2].likelyFiles = ['src/x'];
  const done = plan.tickets.map(t => ({ticketId:t.id,greenCommit:sha,selfReviewRef:'r',functional:{outcome:'pass',evidenceRef:'e'}}));
  state.deliveryRepair = {plan,done,scope:{ticketIds:['scope']}};
  const {jobs} = await coordinate(state,view,j => j.ticketId === 'y' ? {...pass(j),status:'running'} : pass(j));
  assert.ok(jobs.some(j=>j.ticketId === 'free' && j.status === 'done'));
  assert.ok(!jobs.some(j=>j.phase === 'ledger' || j.ticketId === 'z'));
  assert.deepEqual(jobs.filter(j=>j.phase === 'develop').map(j=>j.ticketId),['scope']);
});
