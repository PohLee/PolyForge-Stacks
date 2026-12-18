// The shared Graph host API applies the same activation policy as Portable. The host reports what it
// implements (services.groomingCapabilities) and who and what it is (services.groomingActivation); the
// operator document turns capabilities on. These tests drive createAdlcHostApi with a recording engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAdlcHostApi, pack } from '../shared/adlc/index.mjs';
import { emptyLedger, experimentalGroomingActivation, groomingCapabilityMatrix } from '../shared/adlc/runtime/grooming.mjs';

const names = Object.keys(groomingCapabilityMatrix);
const host = { id: 'paperclip-polyforge-graph', version: '0.4.0', scopeId: 'company-1' };
const lePerson = { id: 'le-1', kind: 'agent', roles: ['lead-engineer'], executionId: 'exec-1' };
const request = { kind: 'grooming-request', version: 1, projectId: 'shop', repository: 'org/shop', baselineSha: 'a'.repeat(40), auditIntent: 'audit-only', requestedBy: 'le-1' };
const supported = Object.fromEntries(names.map(name => [name, { enabled: true, version: '0.1.0' }]));

const activation = (capabilities = names, level = 'experimental') => {
  const document = experimentalGroomingActivation({ scope: host.scopeId, host, pack: { id: pack.id, version: pack.version },
    capabilities: Object.fromEntries(capabilities.map(name => [name, '0.1.0'])), acknowledgedBy: 'operator', acknowledgedAt: '2026-12-01T00:00:00Z' });
  return { ...document, capabilities: Object.fromEntries(capabilities.map(name => [name, { level, version: '0.1.0' }])) };
};

function harness({ document, withActivationService = true, extra = {} } = {}) {
  const calls = { startRun: [], ledgerRead: 0, ledgerAppend: [] };
  const ledger = emptyLedger({ projectId: 'shop', repository: 'org/shop' });
  const engine = { startRun: async args => { calls.startRun.push(args); return { id: 'run-1' }; }, getRun: async () => null, listDecisions: async () => [], getAudit: async () => [], ...extra.engine };
  const services = {
    groomingCapabilities: async () => supported,
    ...(withActivationService && { groomingActivation: async () => ({ host, activation: document }) }),
    groomingLedger: { read: async () => { calls.ledgerRead += 1; return ledger; }, append: async (_key, events) => { calls.ledgerAppend.push(...events); } },
    groomingObservations: async () => [], groomingPrBindings: async () => [], resolveGroomingPeReviewReceipt: async () => undefined,
    activeGroomingReviews: async () => [], observeProtectedInputs: async () => [], ...extra.services,
  };
  const api = createAdlcHostApi({ engine, services, resolveActor: async ({ claimedActor }) => claimedActor, runValidationDigest: () => 'digest' });
  return { api, calls, engine };
}
const startGrooming = (api, input = { grooming_request: request }) => api.startRun({ packId: 'adlc', graphId: 'codebase-grooming', mode: 'assisted', actor: lePerson, input });

test('Graph host API: a host without the activation service cannot start grooming, even when it declares support', async () => {
  const { api, calls } = harness({ withActivationService: false });
  await assert.rejects(startGrooming(api), /grooming_activation_missing/);
  assert.equal(calls.startRun.length, 0);
});

test('Graph host API: no operator document means no grooming, and the message says how to opt in', async () => {
  const { api, calls } = harness({ document: undefined });
  await assert.rejects(startGrooming(api), /grooming_activation_missing.*experimental/s);
  assert.equal(calls.startRun.length, 0);
});

test('Graph host API: production and validated activation are refused while the release has validated nothing', async () => {
  for (const level of ['production', 'validated']) {
    const { api, calls } = harness({ document: activation(names, level) });
    await assert.rejects(startGrooming(api), /grooming_capability_unvalidated/, level);
    assert.equal(calls.startRun.length, 0);
  }
});

test('Graph host API: an experimental activation starts an audit; remediation and downstream need their own opt-in', async () => {
  const audit = harness({ document: activation(['grooming-audit']) });
  assert.deepEqual(await startGrooming(audit.api), { id: 'run-1' });
  assert.equal(audit.calls.startRun.length, 1);
  await assert.rejects(startGrooming(audit.api, { grooming_request: { ...request, auditIntent: 'audit-and-remediate' } }), /grooming_capability_not_activated/);
  assert.equal(audit.calls.startRun.length, 1);
  // Grooming work arriving at an ordinary graph needs the enforcement capabilities, not just the audit.
  const downstream = input => audit.api.startRun({ packId: 'adlc', graphId: 'request-triage', mode: 'assisted', actor: lePerson, input });
  await assert.rejects(downstream({ grooming_handoff: { kind: 'grooming-handoff' } }), /grooming_capability_not_activated: grooming-remediation is not active/);
  assert.equal(audit.calls.startRun.length, 1);
});

test('Graph host API: the host services each capability uses are checked before it is active', async () => {
  const { api, calls } = harness({ document: activation(), extra: { services: { groomingObservations: undefined } } });
  await assert.rejects(startGrooming(api), /grooming_host_service_missing.*groomingObservations/s);
  assert.equal(calls.startRun.length, 0);
});

const architectureRun = { id: 'arch-1', packId: 'adlc', status: 'completed', graph: { id: 'architecture-improvement' }, input: { projectId: 'shop', repository: 'org/shop' },
  nodeStates: { 'architecture-work-authorized': { status: 'completed' }, 'authorize-tech-debt': { attempts: [{ decisionId: 'd-1' }] } }, completedAt: '2026-12-10T00:00:00Z' };

test('Graph host API: an inactive offer leaves architecture completion untouched; an active one records exactly one offer', async () => {
  const off = harness({ document: activation(['grooming-audit']), extra: { engine: { getRun: async () => architectureRun } } });
  assert.equal(await off.api.recordArchitectureCompletion({ runId: 'arch-1' }), null);
  assert.equal(off.calls.ledgerRead, 0);
  assert.deepEqual(off.calls.ledgerAppend, []);
  const noService = harness({ withActivationService: false, extra: { engine: { getRun: async () => architectureRun } } });
  assert.equal(await noService.api.recordArchitectureCompletion({ runId: 'arch-1' }), null);
  const on = harness({ document: activation(['grooming-audit', 'architecture-grooming-offer']), extra: { engine: { getRun: async () => architectureRun } } });
  const offer = await on.api.recordArchitectureCompletion({ runId: 'arch-1' });
  assert.ok(offer);
  assert.equal(on.calls.ledgerAppend.filter(event => event.type === 'architecture-offer').length, 1);
  await assert.rejects(off.api.answerGroomingOffer({ projectId: 'shop', repository: 'org/shop', offerId: 'x', answer: { answerId: 'a', choice: 'skip' }, actor: { id: 'h', kind: 'human', roles: ['human-owner'], executionId: null } }),
    /grooming_capability_not_activated|grooming_capability_dependency/);
});

test('Graph host API: recovery of a grooming run reports an inactive capability instead of resuming silently', async () => {
  const graph = pack.graphs.find(g => g.id === 'codebase-grooming');
  const run = { id: 'g-1', packId: 'adlc', graph, input: { grooming_request: request }, nodeStates: Object.fromEntries(graph.nodes.map(node => [node.id, { status: 'pending', attempts: [] }])) };
  const off = harness({ document: undefined });
  const result = await off.api.validateRun({ run, decisions: [] });
  assert.ok(result.issues.some(issue => issue.code === 'grooming-capability-inactive' && /grooming_activation_missing/.test(issue.message)), JSON.stringify(result.issues));
  const on = harness({ document: activation() });
  assert.equal((await on.api.validateRun({ run, decisions: [] })).issues.some(issue => issue.code === 'grooming-capability-inactive'), false);
});

test('Graph host API: empty pins require both the standalone admission and its authenticated handoff', async () => {
  const { api, calls } = harness({ document: activation() });
  const input = { projectId: 'shop', contract_pins: [], pr_head: { repository: 'org/shop', pullNumber: 7, headSha: 'd'.repeat(40) },
    verification_scope: { id: 'scope', version: '1', dimensions: [], expectedScenarios: ['AC-1'] } };
  const start = extra => api.startRun({ packId: 'adlc', graphId: 'verification', graphVersion: '0.1.12', mode: 'manual',
    actor: { id: 'owner', kind: 'human', roles: ['human-owner'], executionId: null }, input: { ...input, ...extra } });
  await assert.rejects(start({}), /pin/i);
  const admission = { standalone_maintenance_admission: { kind: 'standalone-maintenance-admission', version: 1 } };
  await assert.rejects(start(admission), /needs the grooming_handoff/);
  for (const key of ['contract_merge_receipt', 'initial_contract_baseline', 'local_contract_revision'])
    await assert.rejects(start({ ...admission, [key]: {} }), new RegExp(key));
  assert.equal(calls.startRun.length, 0);
});

test('Graph host API: hosts that offer no grooming services behave exactly as before', async () => {
  const calls = [];
  const api = createAdlcHostApi({ engine: { startRun: async args => { calls.push(args); return { id: 'r' }; }, getRun: async () => null, listDecisions: async () => [], getAudit: async () => [] },
    services: {}, resolveActor: async ({ claimedActor }) => claimedActor, runValidationDigest: () => 'digest' });
  assert.equal(await api.recordArchitectureCompletion({ runId: 'x' }), null);
  await assert.rejects(startGrooming(api), /grooming_host_service_missing/);
  assert.equal(calls.length, 0);
});
