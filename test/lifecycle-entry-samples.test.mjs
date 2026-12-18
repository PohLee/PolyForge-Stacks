import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { automationMode } from '../shared/adlc/runtime/technical-workflow.mjs';
import { pack as adlc } from '../shared/adlc/index.mjs';
import { pack as creative } from '../shared/adlc-creative-team/index.mjs';

const samples = JSON.parse(readFileSync(new URL('../docs/delivery-optimization/lifecycle-p0/entry-mode-samples.json', import.meta.url), 'utf8')).samples;
const resolve = (fn, sample) => { try { return fn(sample.requestedMode ?? undefined, sample.project); } catch { return 'THROWS'; } };

test('Portable mode resolution matches the frozen entry samples', () => {
  for (const sample of samples) assert.equal(resolve(automationMode, sample), sample.expect.portable, sample.id);
});

test('the creative host keeps a private copy of the same mode resolution (gap G-05)', () => {
  // runtime/host-api.mjs defines its own non-exported copy. Compare its source text so a drift is noticed.
  const source = text => text.match(/function automationMode\(mode, project = \{\}\) \{[\s\S]*?\n\}/)?.[0].replace(/\s+/g, ' ');
  const engineering = source(readFileSync(new URL('../shared/adlc/runtime/technical-workflow.mjs', import.meta.url), 'utf8').replace('export function', 'function'));
  const creativeCopy = source(readFileSync(new URL('../shared/adlc-creative-team/runtime/host-api.mjs', import.meta.url), 'utf8'));
  assert.ok(engineering && creativeCopy);
  assert.equal(creativeCopy, engineering);
});

test('graphs that only the human owner can start are exactly the ones recorded in the matrix', () => {
  const matrix = JSON.parse(readFileSync(new URL('../docs/delivery-optimization/lifecycle-p0/human-touchpoint-matrix.json', import.meta.url), 'utf8'));
  const restricted = Object.entries({ ...adlc.graphStartRoles, ...(creative.graphStartRoles ?? {}) })
    .filter(([, roles]) => roles.length === 1 && roles[0] === 'human-owner').map(([id]) => id).sort();
  assert.deepEqual(restricted, matrix.startRestrictedToHumanOwner);
});
