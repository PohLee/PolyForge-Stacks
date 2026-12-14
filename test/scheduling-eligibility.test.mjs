import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { pack } from '../shared/adlc/index.mjs';
import { sha256 } from '../shared/adlc/scheduling/canonical.mjs';
import { resolveBaseline } from '../shared/adlc/scheduling/baseline-sources.mjs';
import { deriveEligibility } from '../shared/adlc/scheduling/eligibility.mjs';
import { compareBaseline, extractObligations } from '../shared/adlc/scheduling/baseline.mjs';
import { readFileSync } from 'node:fs';
const pin = { packId: 'adlc', packVersion: '1.1.0', graphId: 'implementation', graphVersion: '0.2.0', graphDigest: 'sha256:fa243a6977aa88fe5a6b527f2c4656fb18e6f376dc4bf090bb88231b0aad5382' };
const plan = { tickets: [{ id: 'T1', deliverable: 'feature', owner: 'dev', risk: 'low', verification: 'test', blockers: [], review: { scope: 'ticket', seats: 3 } }] };
const baseline = { ...resolveBaseline({ pin }).baseline, plan };
const proposal = { pack, graphId: 'implementation', graphVersion: '0.2.0', plan };
const mappings = extractObligations(baseline).map(({ id }) => ({ baseline: id, target: id, claim: id === 'contract:graphTopology' ? 'stronger' : 'equal' }));
test('published scheduled graph retains baseline with checkpoint explicitly blocked pending continuation', () => {
  const result = compareBaseline({ baseline, proposal, mappings });
  assert.equal(result.status, 'accept');
  assert.equal(result.checkpointPrerequisite, 'linked_continuation_with_parent_obligations_and_budgets');
  for (const mutate of [g => g.edges.push({ from: 'ticket-route', to: 'implementation-complete', when: 'segment' }), g => g.edges = g.edges.filter(e => e.to !== 'implementation-gate'), g => g.nodes.find(n => n.id === 'segment-complete').output = 'implementation_acceptance']) {
    const changed = structuredClone(proposal); mutate(changed.pack.graphs.find(g => g.id === 'implementation' && g.version === '0.2.0'));
    assert.equal(compareBaseline({ baseline, proposal: changed, mappings }).status, 'reject');
  }
  assert.equal(compareBaseline({ baseline, proposal, mappings: [...mappings, mappings[0]] }).status, 'reject');
  const changed = structuredClone(proposal); changed.plan.tickets[0].review.scope = 'candidate';
  assert.equal(compareBaseline({ baseline, proposal: changed, mappings }).status, 'reject');
});
test('immutable release pin and continuation fail closed', () => {
  assert.equal(resolveBaseline({ pin }).baseline.pack.version, '1.0.4');
  const artifact = JSON.parse(readFileSync(new URL('../shared/adlc/scheduling/baselines/implementation-0.1.14.json', import.meta.url)));
  artifact.pack.version = '1.1.0';
  assert.equal(resolveBaseline({ pin, artifact }).reason, 'baseline_artifact_invalid');
  assert.equal(resolveBaseline({ pin: { ...pin, graphVersion: 'unknown' } }).reason, 'unknown_graph_pin');
  assert.equal(resolveBaseline({ pin: { ...pin, graphId: 'implementation-continue' } }).reason, 'parent_obligation_state_and_inherited_budgets_required');
});
test('eligibility derives only from bound host facts', () => {
  const digest = sha256(plan), request = { requestId: 'r', ticketId: 'T1', projectId: 'p', role: 'development' };
  const facts = { binding: { requestId: 'r', ticketId: 'T1', projectId: 'p', planDigest: digest, planRevision: 1, graphDigest: pin.graphDigest }, approvedPlan: { revision: 1, digest, baselineDigest: digest }, pin, proposalPack: pack, projectConfig: {}, deliveryLimits: {}, impact: { ticketId: 'T1', planDigest: digest, risk: 'low' }, completedIds: [], promotedIds: [], accessibleIds: [], activeTickets: [], seat: { requestId: 'r', planDigest: digest, graphDigest: pin.graphDigest, status: 'available' } };
  const result = deriveEligibility({ request, plan, facts });
  assert.equal(result.trusted, true); assert.equal(result.baselineReport.status, 'accept'); assert.equal(result.dependenciesSatisfied, true); assert.equal(result.seatResolvable, true);
  assert.equal(deriveEligibility({ request, plan, facts: { trusted: true } }).trusted, false);
  assert.equal(deriveEligibility({ request, plan, facts: { ...facts, impact: {} } }).trusted, false);
  assert.equal(deriveEligibility({ request, plan, facts: { ...facts, binding: { ...facts.binding, planRevision: 2 } } }).trusted, false);
  for(const activeTickets of [new Array(1), [{id:'other',writes:new Array(1)}], [{id:'other',writes:[null]}]]) {
    const invalid=deriveEligibility({request,plan,facts:{...facts,activeTickets}});
    assert.equal(invalid.trusted,false);assert.equal(invalid.baselineReport.reason,'dependency_facts_missing');
  }
  assert.equal(deriveEligibility({request,plan,facts:{...facts,activeTickets:[{id:'other',writes:[]}]}}).trusted,true);
});
