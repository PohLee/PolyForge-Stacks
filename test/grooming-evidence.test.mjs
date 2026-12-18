import test from 'node:test';
import assert from 'node:assert/strict';
import { assessRemovalCandidate, checkFindingProof, checkGroomingSubmission } from '../shared/adlc/runtime/grooming.mjs';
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
  requiredCoverage: [target], continuity: [{ ...target, from, to: now }],
  reachabilityReviewRef: 'callers:1', isolatedRemovalRef: 'build:1', recoveryRehearsalRef: 'rollback:1',
};

test('a blank consumer or environment cannot prove continuous non-use at any grace setting', () => {
  for (const deadCodeGraceDays of [0, 30]) {
    const options = { now, settings: { deadCodeGraceDays } };
    assert.equal(assessRemovalCandidate(candidate, options).status, 'eligible');
    for (const incomplete of [{}, { consumer: 'api' }, { environment: 'prod', consumer: ' ' }]) {
      const verdict = assessRemovalCandidate({ ...candidate, requiredCoverage: [incomplete],
        continuity: [{ ...incomplete, from, to: now }] }, options);
      assert.equal(verdict.status, 'hold');
    }
  }
});

test('a release date without evidence cannot lift a rollback or experiment protection', () => {
  const protection = { kind: 'experiment', releaseCondition: 'retired', releasedAt: from };
  const review = p => assessRemovalCandidate({ ...candidate, protections: [p] }, { now });
  assert.equal(review(protection).status, 'hold');
  assert.equal(review({ ...protection, releaseEvidenceRef: 'experiment:retired' }).status, 'eligible');
  assert.notEqual(review({ ...protection, releaseEvidenceRef: 'plan', releasedAt: '2027-01-01T00:00:00Z' }).status, 'eligible');
});
