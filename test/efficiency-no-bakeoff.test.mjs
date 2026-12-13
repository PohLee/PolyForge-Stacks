import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanNoBakeoff } from '../scripts/check-no-bakeoff.mjs';
import { adlcProjectConfigSchema } from '../shared/adlc/product-method-contracts.mjs';

test('static scan detects planted forbidden identifiers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'efficiency-scan-'));
  try {
    mkdirSync(join(dir, 'phase'));
    writeFileSync(join(dir, 'phase', 'example.mjs'), 'export const safe = true;');
    assert.deepEqual(scanNoBakeoff(dir, ['phase']), []);
    writeFileSync(join(dir, 'phase', 'example.mjs'), 'export const experimentArm = true;');
    assert.equal(scanNoBakeoff(dir, ['phase']).length, 1);
    assert.deepEqual(scanNoBakeoff(), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('efficiency schema rejects unrecognized experiment fields', () => {
  const schema = adlcProjectConfigSchema.properties.efficiency;
  assert.equal(schema.additionalProperties, false);
  assert.equal(Object.hasOwn(schema.properties, 'bakeoff'), false);
  assert.equal(Object.hasOwn(schema.properties, 'arms'), false);
});
