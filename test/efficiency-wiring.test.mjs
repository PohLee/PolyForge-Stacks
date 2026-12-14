import test from 'node:test';
import assert from 'node:assert/strict';
import * as kernel from '../shared/adlc/efficiency/index.mjs';
import { proveSeatIndependence } from '../runtime/seats.mjs';

test('efficiency entry point exposes Graph adapters and all feature modules', () => {
  for (const name of ['explainSeats', 'resolveExecutedIdentity', 'proveTeamIndependence', 'normalizeEfficiencyPolicy', 'adviseQuota', 'buildContextPack', 'computeMetrics', 'buildReport', 'escalationDecision']) assert.equal(typeof kernel[name], 'function', name);
  assert.deepEqual(kernel.explainSeats({}), kernel.routeSeats({}));
});

test('Portable independence requires an enabled identity capability and isolated executions', () => {
  const identity = (provider, source, state) => ({ ref: provider + '/model', provider, family: provider, version: '1', source, state, reasons: source === 'operator-binding' ? ['identity_operator_attested'] : [] });
  const declarations = [{ name: 'a' }, { name: 'b' }];
  const state = { assignments: Object.fromEntries(['a', 'b'].map((id, i) => [id, { actor: id, executionId: `execution-${id}`, session: id, isolationEvidence: 'separate', seat: { name: id, provenance: { executed: identity(id, 'harness-receipt', 'verified') } } }])) };
  assert.equal(proveSeatIndependence(state, ['a', 'b']).status, 'unproven');
  assert.equal(proveSeatIndependence(state, ['a', 'b'], { executedModelReceipt: true, executionReceiptsVerified: true, currentExecution: { agentId: 'a', executionId: 'execution-a' }, authorAgentId: 'author' }, declarations).status, 'proven');
  for (const assignment of Object.values(state.assignments)) assignment.seat.provenance.executed = identity(assignment.seat.name, 'operator-binding', 'mapped-unverified');
  assert.equal(proveSeatIndependence(state, ['a', 'b'], { executedModelReceipt: true }, declarations).status, 'unproven');
  const proof = proveSeatIndependence(state, ['a', 'b'], { acceptOperatorBinding: true, executionReceiptsVerified: true, currentExecution: { agentId: 'a', executionId: 'execution-a' }, authorAgentId: 'author' }, declarations);
  assert.equal(proof.status, 'proven');
  assert.ok(proof.seats.every(seat => seat.reasons.includes('identity_operator_attested')));
  state.assignments.b.session = 'a';
  assert.notEqual(proveSeatIndependence(state, ['a', 'b'], { acceptOperatorBinding: true, executionReceiptsVerified: true, currentExecution: { agentId: 'a', executionId: 'execution-a' }, authorAgentId: 'author' }, declarations).status, 'proven');
  assert.equal(proveSeatIndependence(state, [], { acceptOperatorBinding: true }, declarations).status, 'unproven');
});
