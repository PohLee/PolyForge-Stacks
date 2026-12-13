import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { explore, replay } from '../shared/adlc/scheduling/explore.mjs';
import { evaluateInvariants } from '../shared/adlc/scheduling/invariants.mjs';
import { reduce } from '../shared/adlc/scheduling/ledger.mjs';
import { releaseTwice } from '../shared/adlc/scheduling/controls/release-twice.mjs';

const property = JSON.parse(readFileSync(new URL('../shared/adlc/scheduling/properties/duplicate-release.json', import.meta.url)));
property.initial.ledger[0].exitVerified = true;
const actions = state => [{ ...property.actions[0], eventId: `receipt-${Object.keys(state.events ?? {}).length + 1}` }];
const kernel = (state, action) => reduce(state, action).state;
const invariant = state => evaluateInvariants(state).filter(item => item.invId === property.invId);

test('duplicate release is idempotent and faulty control has a shortest replay', async () => {
  const spec = { ...property, actions, invariant };
  assert.equal(explore({ ...spec, transition: kernel }).violations.length, 0);
  const control = explore({ ...spec, transition: releaseTwice });
  assert.equal(control.violations[0].trace.length, 2);
  let state = property.initial;
  const result = await replay(control.violations[0].trace, {
    apply(event) { state = releaseTwice(state, event); },
    observe() { return state; },
  }, { initial: property.initial, transition: releaseTwice });
  assert.deepEqual(result, { ok: true, steps: 2 });
});
