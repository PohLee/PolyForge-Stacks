import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { decide } from '../shared/adlc/decision/index.mjs';

const manifest = JSON.parse(readFileSync(new URL('./fixtures/servexa-g2-r4-v13/manifest.json', import.meta.url), 'utf8'));
const efficiencyFixture = new URL('../shared/adlc/efficiency/fixtures/E11.json', import.meta.url);

test('the rework case is a separate fixture from the cost fixture', () => {
  assert.equal(manifest.caseId, 'SERVEXA-G2-R4-V13');
  assert.ok(existsSync(efficiencyFixture), 'the cost fixture still exists and is not this case');
  const cost = JSON.parse(readFileSync(efficiencyFixture, 'utf8').replace(/^\uFEFF/, ''));
  assert.equal(cost.case, 'E11');
  assert.notEqual(cost.case, manifest.caseId);
  assert.ok(!('caseId' in cost), 'the cost fixture has no rework fields');
  assert.match(manifest.notAcceptanceFor, /cost only/);
});

test('the case records only what is known and marks everything else unknown', () => {
  assert.equal(manifest.status, 'summary-only');
  assert.equal(manifest.rawEvents.available, false);
  assert.equal(manifest.rawEvents.count, 0);
  const byId = Object.fromEntries(manifest.aggregates.map(item => [item.id, item.value]));
  assert.deepEqual(byId, { runs: 4, 'requirements-versions': 13, 'committee-reviews': 8, 'challenge-rounds': 4,
    'formal-confirmations-completed': 7, 'formal-confirmations-pending': 1 });
  for (const item of manifest.aggregates) assert.equal(item.evidenceClass, 'summary', item.id);
  assert.equal(manifest.reopenAnalysis.transitions.length, byId['requirements-versions'] - 1);
  for (const transition of manifest.reopenAnalysis.transitions) {
    for (const key of ['triggerNode', 'codePath', 'newEvidenceAdded', 'avoidable']) assert.equal(transition[key], 'unknown', `${transition.from}.${key}`);
  }
  assert.equal(manifest.syntheticCoverage.status, 'none-written');
  assert.ok(!JSON.stringify(manifest).includes('"passed"'), 'no result may be claimed for a case that has not been replayed');
});

// Contract-level check only. It evaluates the authority question at the V13 baseline decision,
// not the workflow, so it proves nothing about the earlier twelve versions.
const baselineInput = (mode, risk, delegation) => ({
  contractVersion: 1, mode, phase: 'decide', now: 1000, project: { id: 'servexa', policyVersion: 'replay-1' }, workItem: { id: 'e11' },
  decision: { type: 'requirements-acceptance' }, action: { kind: 'decide', target: 'e11-prd-v13', candidate: { sha: 'e'.repeat(40) } }, risk: { level: risk },
  facts: { evidenceComplete: true, specialistEvidence: true }, delegations: delegation ? [delegation] : []
});
const delegation = (riskCeiling, exact = false) => ({ id: 'e11-delegation', humanIssued: true, issuer: { id: 'owner', authorityRef: 'roster:owner' },
  scope: 'task', projectId: 'servexa', workItemId: 'e11', issuedAt: 0, expiresAt: 10000, riskCeiling, exact,
  allowedClasses: ['g2-behavior'], allowedActions: ['decide'],
  boundTo: { target: 'e11-prd-v13', candidateSha: 'e'.repeat(40) } });

test('contract-level V13 baseline decision: one interruption in Manual, none in Assisted with enough delegation', () => {
  const [manual, assistedMedium, assistedLow, assistedHighLoose, assistedHighExact] = [
    decide(baselineInput('manual', 'medium', delegation('medium'))),
    decide(baselineInput('assisted', 'medium', delegation('medium'))),
    decide(baselineInput('assisted', 'medium', delegation('low'))),
    decide(baselineInput('assisted', 'high', delegation('high'))),
    decide(baselineInput('assisted', 'high', delegation('high', true)))
  ];
  assert.equal(manual.outcome, 'ask-user');
  assert.equal(manual.interruptions, manifest.fixedComparison.expected.manualInterruptions);
  assert.equal(assistedMedium.outcome, 'proceed');
  assert.equal(assistedMedium.interruptions, manifest.fixedComparison.expected.assistedInterruptionsWithSufficientDelegation);
  assert.equal(assistedLow.outcome, 'ask-user', 'a low ceiling does not cover the medium-risk language preference behavior');
  assert.equal(assistedHighLoose.outcome, 'ask-user', 'invoice total semantics need an exact decision');
  assert.equal(assistedHighExact.outcome, 'proceed');
  assert.equal(manifest.fixedComparison.expected.manualInterruptions, 1);
});
