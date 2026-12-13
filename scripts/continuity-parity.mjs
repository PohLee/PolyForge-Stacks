import { foldDelivery } from '../shared/adlc/continuity/index.mjs';

// Future host runners consume these same fixtures and compare their structured results.
export const referenceRunner = fixture => foldDelivery(fixture.events, fixture.binding);
export function runParity(fixtures, runner) {
  if (!Array.isArray(fixtures)) throw new TypeError('Fixture array required');
  if (fixtures.length && (typeof runner !== 'function' || runner === referenceRunner)) throw new Error('Independent host runner required');
  return fixtures.map(fixture => {
    const expected = referenceRunner(fixture);
    const actual = runner(fixture);
    return { id: fixture.id, matches: JSON.stringify(actual) === JSON.stringify(expected) };
  });
}
if (process.argv[1] && import.meta.url === new URL(`file:///${process.argv[1].replaceAll('\\', '/')}`).href) {
  process.stderr.write('Continuity parity requires independently executed host traces; no CLI runner is configured.\n');
  process.exitCode = 1;
}
