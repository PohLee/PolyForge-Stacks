import { foldDelivery } from '../shared/adlc/continuity/index.mjs';

// Future host runners consume these same fixtures and compare their structured results.
export const referenceRunner = fixture => foldDelivery(fixture.events, fixture.binding);
export function runParity(fixtures, runner = referenceRunner) {
  return fixtures.map(fixture => {
    const expected = referenceRunner(fixture);
    const actual = runner(fixture);
    return { id: fixture.id, matches: JSON.stringify(actual) === JSON.stringify(expected) };
  });
}
if (process.argv[1] && import.meta.url === new URL(`file:///${process.argv[1].replaceAll('\\', '/')}`).href) {
  const results = runParity([]);
  process.stdout.write(`Continuity parity: ${results.length} fixtures\n`);
}
