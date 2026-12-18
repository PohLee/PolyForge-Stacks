// The shared pieces of standalone maintenance that a host such as Graph relies on (docs/grooming-activation.md,
// "Standalone maintenance observations"). The end-to-end behavior on a real engine is tested by the host
// (Paperclip-PolyForge-Graph tests/plugin/grooming-standalone.test.mjs); these tests pin the shared contract:
// empty pins exist only for a standalone run, and every ordinary check keeps its non-empty requirement.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { samePins, validateStandaloneVerificationInputs, validateTechnicalInputs } from '../shared/adlc/runtime/technical-workflow.mjs';

const pins = [{ contractId: 'C-1', section: 'product', commit: 'a'.repeat(40) }, { contractId: 'C-2', section: 'technical', commit: 'b'.repeat(40) }];
const head = { repository: 'org/shop', pullNumber: 7, headSha: 'd'.repeat(40) };
const scope = { id: 'scope', version: '1', dimensions: [], expectedScenarios: ['AC-1'] };
const input = (extra = {}) => ({ pr_head: head, verification_scope: scope, contract_pins: [], ...extra });

test('samePins keeps rejecting empty pins unless the run is standalone, and then only when both sides are empty', () => {
  assert.throws(() => samePins([], []), /contract_pins/);
  assert.throws(() => samePins([], pins), /contract_pins/);
  assert.equal(samePins(pins, pins), true);
  assert.equal(samePins(pins, [...pins].reverse()), true);
  assert.equal(samePins([], [], { standalone: true }), true);
  assert.equal(samePins(pins, [], { standalone: true }), false);
  assert.equal(samePins([], pins, { standalone: true }), false);
  assert.equal(samePins(undefined, [], { standalone: true }), false);
  // The flag does not loosen ordinary comparison of non-empty pins.
  assert.equal(samePins(pins, pins.slice(0, 1), { standalone: false }), false);
});

test('standalone verification inputs take empty pins and no contract bindings; ordinary verification still needs pins', () => {
  assert.doesNotThrow(() => validateStandaloneVerificationInputs(input()));
  assert.throws(() => validateStandaloneVerificationInputs(input({ contract_pins: pins })), /requires empty contract_pins/);
  assert.throws(() => validateStandaloneVerificationInputs({ pr_head: head, verification_scope: scope }), /requires empty contract_pins/);
  for (const key of ['contract_merge_receipt', 'initial_contract_baseline', 'local_contract_revision'])
    assert.throws(() => validateStandaloneVerificationInputs(input({ [key]: {} })), new RegExp(key));
  assert.throws(() => validateStandaloneVerificationInputs(input({ pr_head: { ...head, headSha: 'short' } })));
  // The ordinary validation is unchanged: empty pins never satisfy it, whatever else the input carries.
  assert.throws(() => validateTechnicalInputs('verification', input()), /contract_pins/);
  assert.throws(() => validateTechnicalInputs('verification', input({ standalone_maintenance_admission: { kind: 'standalone-maintenance-admission', version: 1 } })), /contract_pins/);
  assert.throws(() => validateTechnicalInputs('code-delivery', input()), /contract_pins/);
});
