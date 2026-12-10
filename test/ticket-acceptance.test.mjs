import assert from 'node:assert/strict';
import test from 'node:test';
import { validateDomain } from '../runtime/domain.mjs';
import { readinessIndex, checkReadinessArtifact } from '../shared/adlc/runtime/project-readiness.mjs';
import { pack } from '../shared/adlc/index.mjs';
import { createAdlcHostApi } from '../shared/adlc/runtime/host-api.mjs';
import { checkPlanRevision, checkTicketAcceptance, ticketAcceptanceEnabled } from '../shared/adlc/runtime/ticket-acceptance.mjs';

const graph = pack.graphs.find(g => g.id === 'implementation' && g.version === '0.1.13');
const headSha = 'a'.repeat(40);
const rule = { id: 'lock', metric: 'overrun', unit: 'ms', start: 'queued', stop: 'cancelled', environment: '2 CPUs',
  load: '200 waiters', samples: 4, percentile: 75, limit: 5, maximum: 10 };
const policy = { version: 1 };
const plan = { criteria: [rule], id: 'plan', version: '1', tickets: [{ id: 'T', assignee: 'dev', acceptanceCheck: 'rollback',
  blockedBy: [], likelyFiles: [], contract_pins: [], capacityCriteria: ['lock'] }] };
const ticketPlan = { id: plan.id, version: plan.version };
const ledger = { ticketPlan, done: [{ ticketId: 'T', functional: { outcome: 'pass', evidenceRef: 'functional.log' } }],
  blocked: [], skipped: [], unverified: [], notDone: [] };
const attempt = { headSha, evidenceRef: 'trace', environment: rule.environment, load: rule.load, samples: [6, 4, 5, 5], outcome: 'pass' };
const report = (...attempts) => ({ ticketPlan, headSha, capacityResults: [{ ticketId: 'T', criterionId: 'lock', attempts }] });
const check = value => checkTicketAcceptance('implementation_pr', value, plan, ledger);

test('a single evidence reference completes an ordinary pilot ticket; targeted checks follow the green commit', () => {
  const pilot = { version: 2 };
  const row = { ...ledger.done[0], worktree: 'ticket-T', redCommit: 'b'.repeat(64), greenCommit: 'c'.repeat(64),
    selfReviewRef: ledger.done[0].functional.evidenceRef, selfReviewMs: 3800 };
  const focusedCheck = 'round half a dinar at the KWD boundary';
  const riskPlan = { ...plan, tickets: [{ ...plan.tickets[0], focusedCheck }] };
  const focusedResult = { check: focusedCheck, headSha: row.greenCommit, outcome: 'pass', evidenceRef: 'rounding.log' };
  const assess = (ticketRow, reviewed = plan) =>
    checkTicketAcceptance('completion_ledger', { ...ledger, done: [ticketRow] }, reviewed, undefined, pilot);
  assess(row);
  assess({ ...row, selfReviewMs: null });
  assess({ ...row, focusedResult }, riskPlan);
  assess({ ...row, focusedResult }); // A defect found while checking an ordinary ticket.
  assert.throws(() => assess({ ...row, selfReviewRef: '' }), /self-review/);
  assert.throws(() => assess({ ...row, selfReviewMs: -1 }), /selfReviewMs/);
  assert.throws(() => assess({ ...row, greenCommit: row.redCommit }), /distinct red and green/);
  for (const change of [{ headSha: row.redCommit }, { outcome: 'fail' }, { check: 'unrelated' }, { evidenceRef: '' }])
    assert.throws(() => assess({ ...row, focusedResult: { ...focusedResult, ...change } }, riskPlan), /focused check/);
  assert.throws(() => assess(row, riskPlan), /focused check/);
  assert.throws(() => checkTicketAcceptance('implementation_pr', report(attempt), riskPlan,
    { ...ledger, done: [row] }, pilot), /focused check/);
  checkTicketAcceptance('completion_ledger', ledger, plan, undefined, policy);
});

test('portable and hosted submission and recovery enforce the focused check only on pilot runs', async () => {
  const current = pack.graphs.find(g => g.id === 'implementation' && g.version === '0.1.14');
  const node = current.nodes.find(n => n.id === 'plan-tickets');
  const invalidPlan = { ...plan, tickets: [{ ...plan.tickets[0], focusedCheck: '' }] };
  const artifacts = { technical_tickets: { nodeId: node.id, version: '1', value: invalidPlan } };
  const actor = { id: 'lead', kind: 'agent', roles: ['lead-engineer'], executionId: 'session' };
  const refs = [{ kind: 'technical_tickets', ...ticketPlan }];
  const payloads = { technical_tickets: invalidPlan };
  const output = { adlcProductMethods: payloads };
  for (const version of [1, 2]) {
    const inputs = { ticketAcceptance: { version }, contract_pins: [] };
    const state = { runId: 'run', inputs, artifacts, completed: { [node.id]: true } };
    for (const action of ['submit', 'recover']) {
      const { errors } = validateDomain({ definition: pack, graph: current, state, node, action, payload: { artifacts } });
      assert.equal(errors.some(e => e.includes('focused check')), version === 2);
    }
    const run = { id: 'run', packId: 'adlc', graph: current, input: inputs, nodeStates: {} };
    const api = createAdlcHostApi({ engine: { getRun: async () => run, submitNode: async x => x },
      resolveActor: () => actor, runValidationDigest: () => 'fixture' });
    if (version === 2) await assert.rejects(api.submitNode({ runId: run.id, nodeId: node.id, actor, artifacts: refs, payloads }), /focused check/);
    run.nodeStates[node.id] = { status: 'completed', artifacts: refs, output, attempts: [{ actor, artifacts: refs, output }] };
    const { issues } = await api.validateRun({ run, decisions: [] });
    assert.equal(issues.some(i => i.message.includes('focused check')), version === 2);
  }
});

test('a shared dependency holds only its consumers, including downstream tickets', () => {
  const catalog = { path: 'catalog.json', sha256: 'a'.repeat(64) };
  const entry = { id: 'role.metadata', kind: 'ddl', owner: 'platform', trackingRef: 'schema/2',
    status: 'deferred', evidence: [catalog] };
  const inputs = { projectReadiness: { version: 1, baseCommit: headSha, catalog, entries: [entry] }, implementationPrerequisites: [] };
  const index = readinessIndex(graph, inputs);
  const tickets = { baseCommit: headSha, catalogPath: catalog.path, tickets: [
    { id: 'B', blockedBy: ['A'], requires: [], blockedPrerequisites: [] },
    { id: 'A', blockedBy: [], requires: [entry.id], blockedPrerequisites: [entry.id] },
    { id: 'C', blockedBy: [], requires: [], blockedPrerequisites: [] }] };
  checkReadinessArtifact(inputs,index,'technical_tickets',tickets);
  const held = { blocked: [{ ticketId: 'A' },{ ticketId: 'B' }], done: [{ ticketId: 'C' }] };
  checkReadinessArtifact(inputs,index,'completion_ledger',held,tickets);
  assert.throws(() => checkReadinessArtifact(inputs,index,'completion_ledger',{ ...held, blocked: [held.blocked[0]] },tickets), /blocked: B/);
  assert.throws(() => checkReadinessArtifact(inputs,index,'implementation_pr',{},tickets), /before integration/);
  inputs.implementationPrerequisites.push(entry.id);
  assert.throws(() => checkReadinessArtifact(inputs,index,'spike_readiness',{ baseCommit: headSha, outcome:'skip', prerequisites:[] }), /shared prerequisite/);
  tickets.tickets[1].blockedPrerequisites = [];
  assert.throws(() => checkReadinessArtifact(inputs,index,'technical_tickets',tickets), /deferred prerequisite/);
});

test('review can revise a proposed plan, while measured standards retain their history', () => {
  const changed = { ...plan, criteria: [{ ...rule, maximum: 25 }] };
  assert.throws(() => checkPlanRevision(changed, [plan], []), /new revision/);
  const v2 = { ...changed, version: '2' };
  checkPlanRevision(v2, [plan], []);
  assert.throws(() => checkPlanRevision(v2, [plan], [ledger]), /already reported/);
  checkPlanRevision(plan, [structuredClone(plan)], [ledger]);
});

test('functional acceptance can finish before a valid integrated-head capacity rerun', () => {
  assert.equal(ticketAcceptanceEnabled(graph, policy), true);
  assert.equal(ticketAcceptanceEnabled(graph, undefined), false);
  assert.throws(() => ticketAcceptanceEnabled({ ...graph, version: '0.1.12' }, policy), /0.1.13/);
  checkTicketAcceptance('technical_tickets', plan);
  checkTicketAcceptance('completion_ledger', ledger, plan);
  const incomplete = { ...attempt, samples: [1], outcome: 'invalid' };
  const wrongLoad = { ...attempt, load: '1 waiter', outcome: 'invalid' };
  const failed = { ...attempt, samples: [1, 3, 5, 14], outcome: 'fail' };
  const badPercentile = { ...attempt, samples: [1, 2, 6, 7], outcome: 'fail' };
  check(report(incomplete, wrongLoad, failed, badPercentile, attempt));
  for (const last of [incomplete, wrongLoad, failed, badPercentile, { ...attempt, headSha: 'b'.repeat(40) }]) {
    assert.throws(() => check(report(last)), /integrated head/);
  }
  assert.throws(() => check(report({ ...failed, outcome: 'pass' })), /disagrees/);
  assert.throws(() => check({ ...report(attempt), ticketPlan: { ...ticketPlan, version: 'old' } }), /exact reviewed/);
  assert.throws(() => checkTicketAcceptance('technical_tickets', { ...plan,
    tickets: [{ ...plan.tickets[0], capacityCriteria: [] }] }), /every preregistered/);
  assert.throws(() => checkTicketAcceptance('completion_ledger', { ...ledger, done: [
    { ticketId: 'T', functional: { outcome: 'fail', evidenceRef: 'red' } }] }, plan), /done requires a pass/);
});

test('portable submit and recover enforce acceptance only for opted-in inputs', () => {
  const node = graph.nodes.find(n => n.id === 'plan-tickets');
  const oldPlan = structuredClone(plan);
  delete oldPlan.tickets[0].capacityCriteria;
  const artifacts = { technical_tickets: { nodeId: node.id, version: '1', value: oldPlan } };
  function errors(action, optedIn) {
    const state = { runId: 'run', inputs: optedIn ? { ticketAcceptance: policy } : {}, artifacts, completed: { [node.id]: true } };
    return validateDomain({ definition: pack, graph, state, node, action, payload: { artifacts } }).errors;
  }
  for (const action of ['submit', 'recover']) {
    assert.ok(errors(action, true).some(e => e.includes('capacityCriteria')));
    assert.ok(!errors(action, false).some(e => e.includes('capacityCriteria')));
  }
});

test('hosted submissions and recovered attempts enforce the same reviewed criteria', async () => {
  const actor = { id: 'lead', kind: 'agent', roles: ['lead-engineer'], executionId: 'lead-session' };
  const run = { id: 'run', graph, packId: 'adlc', input: { ticketAcceptance: policy, contract_pins: [] }, nodeStates: {} };
  const api = createAdlcHostApi({ engine: { getRun: async () => run, submitNode: async x => x },
    resolveActor: () => actor, runValidationDigest: () => 'fixture' });
  const oldPlan = structuredClone(plan);
  delete oldPlan.tickets[0].capacityCriteria;
  const artifacts = [{ kind: 'technical_tickets', ...ticketPlan }];
  const payloads = { technical_tickets: oldPlan };
  await assert.rejects(api.submitNode({ runId: run.id, nodeId: 'plan-tickets', actor, artifacts, payloads }), /capacityCriteria/);
  const output = { adlcProductMethods: payloads };
  run.nodeStates['plan-tickets'] = { status: 'completed', artifacts, output, attempts: [{ actor, artifacts, output }] };
  const validate = async () => (await api.validateRun({ run, decisions: [] })).issues.some(i => i.message.includes('capacityCriteria'));
  assert.equal(await validate(), true);
  delete run.input.ticketAcceptance;
  assert.equal(await validate(), false);
});
