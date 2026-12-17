import assert from 'node:assert/strict';
import test from 'node:test';
import { riskSummary } from '../runtime/risk-brief.mjs';

const item = {
  id: 'T1', risk: 'Contact details may appear in events', impact: 'Unintended disclosure',
  affected: 'Customers whose contacts are edited', safeguards: 'Event field allowlist',
  evidence: 'Privacy test report #42', residualRisk: 'Historical events were not checked',
  approveEffect: 'Omit the separate regression check', declineEffect: 'Revise the test plan',
  recommendation: 'Keep the check', rationale: 'Historical coverage is missing',
  approver: 'Lead engineer', whyAsked: 'The plan assigns this review to you', started: false,
};

test('a classification alone cannot stand in for an impact assessment', () => {
  for (const field of Object.keys(item)) assert.throws(() => riskSummary({ ...item, [field]: undefined }), /brief/);
  assert.throws(() => riskSummary({ ...item, impact: 'TBD' }), /impact/);
  assert.match(riskSummary(item, 'zh-CN'), /Unintended disclosure/);
});

test('late approvals must account for work already done and follow-up verification', () => {
  const late = { ...item, started: true };
  assert.throws(() => riskSummary(late), /workDone, missedApprovalImpact, retest/);
  assert.match(riskSummary({ ...late, workDone: 'Code merged', missedApprovalImpact: 'Missing review',
    retest: 'Replay historical data' }), /Replay historical data/);
});

import { normalTicketIds, checkBatch } from '../runtime/risk-brief.mjs';
test('risk checks cover scheduler medium tickets alongside normal-risk tickets', () => {
  const ids = normalTicketIds({ tickets: [
    { id: 'A', risk: 'medium' }, { id: 'B', riskLevel: 'normal' }, { id: 'C', risk: 'low' },
  ] });
  assert.deepEqual(ids, ['A', 'B']);
  assert.throws(() => checkBatch({ count: 1, items: [{ ...item, id: 'B' }] }, ids), /Missing: A/);
});
test('match the entire normal-risk scope, including identities and total', () => {
  const items = Array.from({ length: 20 }, (_, i) => ({ ...item, id: 'T' + (i + 1) }));
  const tickets = items.map(({ id }) => ({ id, riskLevel: 'normal' }));
  const ids = normalTicketIds({ tickets: [...tickets, { id: 'H', riskLevel: 'high' }] });
  assert.throws(() => checkBatch({ count: 17, items: items.slice(0, 17) }, ids), /Expected 20.*T18, T19, T20/);
  assert.throws(() => checkBatch({ count: 20, items: [...items.slice(1), items[1]] }, ids), /Missing: T1/);
  assert.throws(() => checkBatch({ count: 17, items }, ids), /declared count/);
  assert.throws(() => normalTicketIds({ tickets: [...tickets, tickets[0]] }), /unique/);
  const result = checkBatch({ count: 20, items, choices: { T1: 'decline' } }, ids);
  assert.equal(result.items[0].choice, 'decline');
  assert.equal(result.items[1].choice, 'pending');
  assert.throws(() => checkBatch({ count: 20, items, choices: { H: 'accept' } }, ids), /planned IDs/);
  assert.equal(result.approved, false);
  assert.equal(result.items.length, 20);
});
