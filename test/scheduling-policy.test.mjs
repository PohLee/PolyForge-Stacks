import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizePolicy, effectivePolicy, validateShares, PolicyError, classifyChange } from '../shared/adlc/scheduling/policy.mjs';
const fixture = JSON.parse(readFileSync(new URL('../shared/adlc/scheduling/fixtures/F10.json', import.meta.url)));
test('F10: layers tighten and invalid settings are rejected', () => {
  assert.equal(effectivePolicy(fixture.initial.layers).value, fixture.initial.expected);
  assert.equal(validateShares({ maxAgents: 3, maxStartsPerMinute: 3 }, [{ maxAgents: 2, maxStartsPerMinute: 2 }, { maxAgents: 1, maxStartsPerMinute: 1 }]), true);
  assert.throws(() => validateShares({ maxAgents: 2, maxStartsPerMinute: 3 }, [{ maxAgents: 3, maxStartsPerMinute: 1 }]), PolicyError);
  assert.throws(() => normalizePolicy({ legacy: { parallelAgents: 6 } }), PolicyError);
  assert.equal(classifyChange({}, { maxAgentsPerProject: 2 }), 'lower');
});
