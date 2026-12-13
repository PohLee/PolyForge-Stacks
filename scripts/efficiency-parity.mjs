import * as kernel from '../shared/adlc/efficiency/index.mjs';

// Future host runners consume the same operation fixtures as this in-memory reference.
const operations = Object.freeze({ bucketOf: kernel.bucketOf, comparable: kernel.comparable, explain: kernel.explain });
export function referenceRunner(fixture) {
  if (!Object.hasOwn(operations, fixture.operation)) throw new Error('Unknown parity operation');
  return operations[fixture.operation](...(fixture.args ?? []));
}
export function runParity(fixtures, runner = referenceRunner) {
  return fixtures.map(fixture => ({ id: fixture.id, matches: JSON.stringify(referenceRunner(fixture)) === JSON.stringify(runner(fixture)) }));
}
