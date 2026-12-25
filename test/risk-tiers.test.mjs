import test from 'node:test';
import assert from 'node:assert/strict';
import { pack, assessDeterministicRisk, reviewTierForRisk } from '../shared/adlc/index.mjs';
import { assessSmallChangeAdmission } from '../shared/adlc/runtime/small-change.mjs';

const findGraph = (id, version) => pack.graphs.find(graph => graph.id === id && graph.version === version);
const base = 'a'.repeat(40);
const noRisks = {
  permissions: false,
  sensitiveData: false,
  migration: false,
  sharedContract: false,
  externalIntegration: false,
  productionOperation: false
};

test('reviewTierForRisk maps deterministic risk floors and neverAutoMerge flags', () => {
  const lowRisk = assessDeterministicRisk({
    changes: [{ path: 'docs/guide.md' }],
    dependencyChanges: []
  });
  assert.deepEqual(reviewTierForRisk(lowRisk), {
    tier: 'low',
    maxSelfReviews: 1,
    councilSeats: 0,
    mechanicalChecksOnly: ['format', 'schema', 'links', 'digest'],
    skipShadowReview: true,
    combineReviews: true
  });

  const mediumRisk = assessDeterministicRisk({
    changes: [{ path: 'src/auth/login.mjs' }],
    dependencyChanges: []
  });
  assert.deepEqual(reviewTierForRisk(mediumRisk), {
    tier: 'medium',
    maxSelfReviews: 2,
    councilSeats: 1,
    mechanicalChecksOnly: ['format', 'schema', 'links', 'digest'],
    skipShadowReview: false,
    combineReviews: false
  });

  const migrationRisk = assessDeterministicRisk({
    changes: [{ path: 'db/migrations/001.sql' }],
    dependencyChanges: []
  });
  assert.equal(migrationRisk.floor, 'medium');
  assert.ok(migrationRisk.neverAutoMerge.length > 0);
  assert.deepEqual(reviewTierForRisk(migrationRisk), {
    tier: 'high',
    maxSelfReviews: 5,
    councilSeats: 3,
    mechanicalChecksOnly: [],
    skipShadowReview: false,
    combineReviews: false
  });

  assert.deepEqual(reviewTierForRisk({ floor: 'high', neverAutoMerge: [] }), {
    tier: 'high',
    maxSelfReviews: 5,
    councilSeats: 3,
    mechanicalChecksOnly: [],
    skipShadowReview: false,
    combineReviews: false
  });

  assert.throws(() => reviewTierForRisk({ floor: 'unknown', neverAutoMerge: [] }), /risk\.floor/);
});

test('request-triage@0.2.3 and product-discovery@0.2.4 lower maxSelfReviews without altering prior versions', () => {
  const oldTriage = findGraph('request-triage', '0.2.2');
  const newTriage = findGraph('request-triage', '0.2.3');
  assert.ok(oldTriage && newTriage);
  for (const node of oldTriage.nodes.filter(item => item.review)) {
    assert.equal(node.review.maxSelfReviews, 5);
  }
  for (const node of newTriage.nodes.filter(item => item.review)) {
    assert.equal(node.review.maxSelfReviews, 1);
  }

  const oldDiscovery = findGraph('product-discovery', '0.2.3');
  const newDiscovery = findGraph('product-discovery', '0.2.4');
  assert.ok(oldDiscovery && newDiscovery);
  for (const node of oldDiscovery.nodes.filter(item => item.review)) {
    assert.equal(node.review.maxSelfReviews, 5);
  }
  assert.equal(newDiscovery.nodes.find(node => node.id === 'synthesize-discovery').review.maxSelfReviews, 5);
  for (const id of ['frame-discovery', 'internal-research', 'external-research', 'grill-discovery', 'prepare-admission', 'apply-backlog']) {
    assert.equal(newDiscovery.nodes.find(node => node.id === id).review.maxSelfReviews, 1, id);
  }
});

test('small-change@0.2.2 enables assisted and guarded autonomous mode while keeping 0.2.1 manual-only', async () => {
  assert.ok(findGraph('small-change', '0.2.1'));
  assert.ok(findGraph('small-change', '0.2.2'));

  const makeRequest = (overrides = {}, inputOverrides = {}) => ({
    mode: 'manual',
    input: {
      versioned_requirement: { id: 'REQ-1', version: 'v1' },
      acceptance_criteria: [{ id: 'AC-1' }],
      product_decision_refs: ['PD-1'],
      pilot_scope: {
        kind: 'scoped-change',
        rollback: 'single-commit',
        reviewer: 'pe-1',
        checkId: 'unit',
        approvalId: 'PD-1',
        baseSha: base,
        paths: ['src/a.mjs'],
        risks: { ...noRisks }
      },
      ...inputOverrides
    },
    ...overrides
  });
  const inspect = async () => ({
    key: 'repo-1',
    head: base,
    allowedPaths: ['src/a.mjs'],
    checkId: 'unit',
    reviewerId: 'pe-1'
  });

  // 0.2.1 stays strictly manual-only.
  assert.equal((await assessSmallChangeAdmission(makeRequest({ graphVersion: '0.2.1', mode: 'assisted' }), inspect)).outcome, 'standard');
  assert.equal((await assessSmallChangeAdmission(makeRequest({ graphVersion: '0.2.1', mode: 'autonomous' }), inspect)).outcome, 'standard');

  // 0.2.2 allows assisted mode.
  assert.equal((await assessSmallChangeAdmission(makeRequest({ graphVersion: '0.2.2', mode: 'assisted' }), inspect)).outcome, 'eligible');
  // Explicit allowNonManual option also enables assisted mode.
  assert.equal((await assessSmallChangeAdmission(makeRequest({ mode: 'assisted' }), inspect, { allowNonManual: true })).outcome, 'eligible');

  // Autonomous mode still requires explicit approval.
  assert.equal((await assessSmallChangeAdmission(makeRequest({ graphVersion: '0.2.2', mode: 'autonomous' }), inspect)).outcome, 'standard');
  assert.equal((await assessSmallChangeAdmission(
    makeRequest({ graphVersion: '0.2.2', mode: 'autonomous' }, { autonomous_approval: { decisionId: 'dec-auto-1' } }),
    inspect
  )).outcome, 'standard');
  assert.equal((await assessSmallChangeAdmission(
    makeRequest({ graphVersion: '0.2.2', mode: 'autonomous' }),
    inspect,
    { autonomousApproved: true }
  )).outcome, 'eligible');
});
