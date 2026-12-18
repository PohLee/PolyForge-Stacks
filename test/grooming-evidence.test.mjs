import test from 'node:test';
import assert from 'node:assert/strict';
import { assessRemovalCandidate, checkFindingProof, checkGroomingSubmission, foldLedger, emptyLedger, appendLedgerEvent } from '../shared/adlc/runtime/grooming.mjs';
import { finding, groomingRequest, candidates } from './helpers/grooming-fixture.mjs';

test('confirmation must reproduce the finding at the frozen audit revision', () => {
  const run = { request: groomingRequest, artifact: () => candidates(['F1']) };
  const f = finding('F1');
  const confirm = () => checkGroomingSubmission(run, 'confirm', { grooming_confirmation: {
    findings: [f], protected: [], observing: [], unresolved: [], disproved: [],
  } });
  confirm();
  f.proof.reproduction.revision = '9'.repeat(40);
  assert.throws(confirm, /baseline/);
});

test('a check marked run needs evidence even when it found nothing', () => {
  const run = { request: groomingRequest, artifact: () => ({ plannedChecks: [{ id: 'scan' }] }) };
  const inspect = evidenceRefs => checkGroomingSubmission(run, 'inspect', {
    check_manifest: { checks: [{ id: 'scan', status: 'run', evidenceRefs }] },
    grooming_candidates: candidates([]),
  });
  inspect(['logs:scan']);
  assert.throws(() => inspect([]), /evidence/);
  assert.throws(() => inspect([' ']), /evidence/);
});

test('empty reproduction fields and whitespace copies of one source cannot establish proof', () => {
  for (const alter of [
    p => { p.reproduction.steps = []; },
    p => { p.reproduction.toolVersion = ' '; },
    p => { p.evidenceRefs = []; },
    p => { p.corroboration.ref = ' ' + p.primary.ref; },
    p => { p.corroboration.analyzerRunId = 'scan '; p.primary.analyzerRunId = 'scan'; },
  ]) {
    const f = finding('F1');
    alter(f.proof);
    assert.throws(() => checkFindingProof(f), /reproduction|evidence|same analyzer/);
  }
});

const now = '2026-12-18T00:00:00Z';
const from = '2026-10-01T00:00:00Z';
const target = { environment: 'prod', consumer: 'api' };
const candidate = {
  symbolId: 'catalog.old', introducedAt: from, firstNonUseObservedAt: from, historicalRecordRef: 'trace:1',
  requiredCoverage: [target], continuity: [{ ...target, from, to: now, sourceRef: 'trace:1' }],
  reachabilityReviewRef: 'callers:1', isolatedRemovalRef: 'build:1', recoveryRehearsalRef: 'rollback:1',
};

test('a blank consumer or environment cannot prove continuous non-use at any grace setting', () => {
  for (const deadCodeGraceDays of [0, 30]) {
    const options = { now, settings: { deadCodeGraceDays } };
    assert.equal(assessRemovalCandidate(candidate, options).status, 'eligible');
    for (const incomplete of [{}, { consumer: 'api' }, { environment: 'prod', consumer: ' ' }]) {
      const verdict = assessRemovalCandidate({ ...candidate, requiredCoverage: [incomplete],
        continuity: [{ ...incomplete, from, to: now, sourceRef: 'trace:1' }] }, options);
      assert.equal(verdict.status, 'hold');
    }
  }
});

test('a dynamic plugin stays unresolved until its registration is excluded with evidence', () => {
  const review = consumer => assessRemovalCandidate({ ...candidate, possibleConsumers: [consumer] },
    { now, settings: { deadCodeGraceDays: 0 } });
  const plugin = { id: 'plugin:catalog', status: 'registered' };
  assert.equal(review(plugin).status, 'unresolved');
  assert.equal(review({ ...plugin, status: 'excluded' }).status, 'unresolved');
  assert.equal(review({ ...plugin, status: 'excluded', evidenceRef: 'registry:retired' }).status, 'eligible');
});

test('unsupported intervals cannot fill a gap in deployment evidence', () => {
  const left = '2026-11-01T00:00:00Z', right = '2026-11-02T00:00:00Z';
  const review = sourceRef => assessRemovalCandidate({ ...candidate, continuity: [
    { ...target, from, to: left, source: 'history:october' },
    { ...target, from: left, to: right, sourceRef },
    { ...target, from: right, to: now, source: 'history:november' },
  ] }, { now });
  assert.equal(review(' ').status, 'hold');
  assert.equal(review('deployment:backfill').status, 'eligible');
});

test('an experiment enabled on day 10 and retired on day 18 restarts the full 30 days', () => {
  const day = n => new Date(Date.parse(from) + n * 86_400_000).toISOString();
  const history = observationHistory([from, { status: 'observing', observedFrom: from }],
    [day(10), { status: 'protected', releaseCondition: 'experiment retired' }]);
  const released = { ...candidate, protections: [{ releaseCondition: 'experiment retired', releasedAt: day(18),
    releaseEvidenceRef: 'experiment:retired' }] };
  const review = n => assessRemovalCandidate(released, { previous: history, now: day(n) });
  assert.equal(review(30).status, 'observing');
  assert.equal(review(30).eligibleAt, day(48));
  assert.equal(review(48).status, 'eligible');
});

test('a release date without evidence cannot lift a rollback or experiment protection', () => {
  const protection = { kind: 'experiment', releaseCondition: 'retired', releasedAt: from };
  const review = p => assessRemovalCandidate({ ...candidate, protections: [p] }, { now });
  assert.equal(review(protection).status, 'hold');
  assert.equal(review({ ...protection, releaseEvidenceRef: 'experiment:retired' }).status, 'eligible');
  assert.notEqual(review({ ...protection, releaseEvidenceRef: 'plan', releasedAt: '2027-01-01T00:00:00Z' }).status, 'eligible');
});

function observationHistory(...records) {
  let ledger = emptyLedger({ projectId: 'shop', repository: 'org/shop' });
  for (const [at, record] of records) {
    ledger = appendLedgerEvent(ledger, { type: 'observation', at, record,
      eventId: 'scan-' + ledger.revision, symbolId: candidate.symbolId }).ledger;
  }
  return foldLedger(ledger).observations[candidate.symbolId];
}

test('a new use invalidates pre-cancellation observations even after another scan replays them', () => {
  const old = { status: 'observing', observedFrom: from, eligibleAt: '2026-10-31T00:00:00Z' };
  const use = '2026-12-16T00:00:00Z';
  const scan = '2026-12-17T00:00:00Z';
  const history = [[from, old], [use, { status: 'cancelled' }]];
  for (const previous of [observationHistory(...history), observationHistory(...history, [scan, old])]) {
    const restarted = assessRemovalCandidate(candidate, { now, previous });
    assert.equal(restarted.status, 'observing');
    assert.equal(restarted.observedFrom, new Date(now).toISOString());
    const fresh = assessRemovalCandidate({ ...candidate, firstNonUseObservedAt: scan, historicalRecordRef: 'trace:2' }, { now, previous });
    assert.equal(fresh.eligibleAt, '2027-01-16T00:00:00.000Z');
  }
});

test('a rescan cannot silently remove an active protection or backdate its release', () => {
  const previous = observationHistory([from, { status: 'observing', observedFrom: from }],
    ['2026-12-15T00:00:00Z', { status: 'protected', releaseCondition: 'migration retired' }],
    ['2026-12-16T00:00:00Z', { status: 'observing', observedFrom: from }]);
  assert.equal(assessRemovalCandidate(candidate, { now, previous }).status, 'hold');
  const release = releasedAt => assessRemovalCandidate({ ...candidate, protections: [
    { releaseCondition: 'migration retired', releasedAt, releaseEvidenceRef: 'migration:complete' },
  ] }, { now, previous });
  assert.equal(release(from).status, 'hold');
  assert.equal(release('2026-12-17T00:00:00Z').eligibleAt, '2027-01-16T00:00:00.000Z');
});
