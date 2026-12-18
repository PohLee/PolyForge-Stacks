// Integration tests for codebase-grooming@0.1.0 on the real Portable engine: signed decisions,
// the project ledger, host-derived revalidation facts and downstream admission.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as f from './helpers/grooming-fixture.mjs';
import { foldLedger, handoffSourceEventId, validateGroomingRequest, approvalSubjectDigest, checkGroomingTransition } from '../shared/adlc/runtime/grooming.mjs';
import { portableRun, portableRevalidationFacts } from '../runtime/grooming-host.mjs';

const { art, BASE, groomingDigest } = f;
const key = { projectId: 'shop', repository: 'org/shop' };

/** Audit, review and select batches, then pin one revision each. Returns the reviewed report. */
function reviewAndSelect(r, project, plan = {}) {
  const audit = f.auditToReviewedReport(r, plan);
  f.prevent(r, { proposals: { ledgerRevision: f.ledgerOf(project).revision, patterns: [] } });
  const reviewed = f.publishReviewed(r, audit);
  r.decide('intent-route', 'le', 'remediate', ['grooming_request']);
  const batchIds = plan.select ?? reviewed.selectableBatches;
  r.decide('select-remedies', 'owner', 'selected', ['reviewed_grooming_report'], { selection: { reportDigest: groomingDigest(reviewed), batchIds } });
  r.submit('revise-remedy', 'le', { remedy_revision: art({ batches: batchIds.map(batchId => ({ batchId, revision: 'r1' })) }) });
  return { ...audit, reviewed, batchIds };
}

const issued = (minutesAgo = 1) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const subjects = r => r.inspect().approvalSubjects;
function approve(r, rows, who = 'pe') {
  const subject = subjects(r);
  const batches = rows.map(row => ({ decision: 'approve', reason: 'Proof reviewed', peRisk: 'low', membershipConfirmed: true, issuedAt: issued(),
    subjectDigest: subject[row.batchId], ...row }));
  const outcome = batches.some(b => b.decision === 'approve') ? 'route' : batches.some(b => b.decision === 'revise') ? 'revise' : 'closed';
  return r.decide('approve-remedy', who, outcome, ['grooming_request'], { batches });
}
function route(r) {
  const inspected = r.inspect();
  return r.decide('route-remedy', 'le', inspected.expectedRoutes['route-remedy'], ['grooming_request'], { routes: inspected.remedyRoutes });
}
/** Record revalidation with exactly the host-derived facts; `observations` are signed by the project attestor. */
function revalidate(r, project, runId, observations) {
  const state = f.readLocalRun(project, runId);
  const request = validateGroomingRequest(state.inputs.grooming_request);
  const outcomes = Object.entries(portableRevalidationFacts(state, observations))
    .map(([batchId, facts]) => ({ batchId, facts, outcome: assessRevalidationNow(facts, request) }));
  const outcome = outcomes.some(o => o.outcome === 'retain') ? 'pass' : outcomes.some(o => o.outcome.startsWith('reopen')) ? 'reopen' : 'hold';
  return { result: r.decide('revalidate-approval', 'le', outcome, ['grooming_request'], { revalidations: outcomes },
    observations ? { claims: { groomingObservations: observations } } : {}), outcomes };
}
import { assessRevalidation } from '../shared/adlc/runtime/grooming.mjs';
const assessRevalidationNow = (facts, request) => assessRevalidation(facts, { settings: request.settings, now: new Date().toISOString() }).outcome;

test('a default audit-only run with zero findings ends with a PE-reviewed report and no delivery writes', t => {
  const { runner, project } = f.groomingProject(t);
  const r = runner('audit-zero');
  const request = f.groomingRequest({ auditIntent: undefined });
  delete request.auditIntent;
  const audit = f.auditToReviewedReport(r, { request, findings: [] });
  // The PE's first review excludes the self-review: status withholds it until first-assessment.
  assert.equal(audit.review.findingDecisions.length, 0);
  f.prevent(r, { proposals: { ledgerRevision: f.ledgerOf(project).revision, patterns: [] } });
  f.publishReviewed(r, audit, { selectable: [] });
  assert.throws(() => r.decide('intent-route', 'le', 'remediate', ['grooming_request']), /must record report-only/);
  const done = r.decide('intent-route', 'le', 'report-only', ['grooming_request']);
  assert.deepEqual(done.ends.map(e => e.nodeId), ['audit-reported']);
  const types = f.ledgerOf(project).events.map(e => e.type);
  assert.deepEqual([...new Set(types)].sort(), ['run-link']);
});

test('status withholds the LE self-review from the PE until the first assessment is recorded', t => {
  const { runner } = f.groomingProject(t);
  const r = runner('withhold');
  r.start('codebase-grooming', { grooming_request: f.groomingRequest() });
  r.decide('entry-route', 'le', 'audit', ['grooming_request']);
  r.submit('inventory', 'le', { audit_scope: art(f.auditScope()) });
  r.submit('inspect', 'le', { check_manifest: art(f.checkManifest()), grooming_candidates: art(f.candidates(['H-01'])) });
  r.submit('confirm', 'le', { grooming_confirmation: art({ findings: [f.strip(f.finding('H-01'))], protected: [], observing: [], unresolved: [], disproved: [] }) });
  const published = f.report([f.finding('H-01')]);
  r.submit('publish-report', 'le', { grooming_report: art(published), le_self_review: art({ reportDigest: groomingDigest(published), notes: ['secret'] }) });
  const view = JSON.stringify(r.status());
  assert.doesNotMatch(view, /secret/);
  assert.match(view, /Withheld until the PE records pe_first_assessment/);
  // The author cannot act as the independent first assessor.
  assert.throws(() => r.submit('first-assessment', 'le', { pe_first_assessment: art({ reportDigest: groomingDigest(published), assessments: [], selfReviewRead: false, coverage: 'complete' }) }),
    /independent|Independent/);
});

test('an incomplete scan cannot report full coverage and the PE cannot upgrade it', t => {
  const { runner } = f.groomingProject(t);
  const r = runner('incomplete');
  r.start('codebase-grooming', { grooming_request: f.groomingRequest() });
  r.decide('entry-route', 'le', 'audit', ['grooming_request']);
  r.submit('inventory', 'le', { audit_scope: art(f.auditScope()) });
  r.submit('inspect', 'le', { check_manifest: art(f.checkManifest({ 'chk-naming': 'failed-to-execute' })), grooming_candidates: art(f.candidates([])) });
  r.submit('confirm', 'le', { grooming_confirmation: art({ findings: [], protected: [], observing: [], unresolved: [], disproved: [] }) });
  const full = f.report([]);
  assert.throws(() => r.submit('publish-report', 'le', { grooming_report: art(full), le_self_review: art({ reportDigest: groomingDigest(full), notes: [] }) }),
    /incomplete scan cannot report full coverage/);
  const partial = f.report([], { coverage: { status: 'incomplete', gaps: ['naming parser failed'], totals: {} } });
  r.submit('publish-report', 'le', { grooming_report: art(partial), le_self_review: art({ reportDigest: groomingDigest(partial), notes: [] }) });
  const first = { reportDigest: groomingDigest(partial), assessments: [], selfReviewRead: false, coverage: 'incomplete' };
  r.submit('first-assessment', 'pe', { pe_first_assessment: art(first) });
  const review = { reportDigest: groomingDigest(partial), firstAssessmentDigest: groomingDigest(first), selfReviewDigest: groomingDigest({ reportDigest: groomingDigest(partial), notes: [] }),
    findingDecisions: [], batches: [], coverage: 'complete' };
  assert.throws(() => r.submit('review-report', 'pe', { pe_report_review: art(review) }), /cannot upgrade incomplete coverage/);
});

test('the author of the report cannot dispose of it and an LE key cannot sign a PE decision', t => {
  const { runner } = f.groomingProject(t);
  const r = runner('self-review');
  r.start('codebase-grooming', { grooming_request: f.groomingRequest() });
  r.decide('entry-route', 'le', 'audit', ['grooming_request']);
  // The PE key's holder authored the inventory, so it cannot dispose of the report.
  r.submit('inventory', 'pe', { audit_scope: art(f.auditScope()) });
  r.submit('inspect', 'le', { check_manifest: art(f.checkManifest()), grooming_candidates: art(f.candidates([])) });
  r.submit('confirm', 'le', { grooming_confirmation: art({ findings: [], protected: [], observing: [], unresolved: [], disproved: [] }) });
  const published = f.report([]);
  const self = { reportDigest: groomingDigest(published), notes: [] };
  r.submit('publish-report', 'le', { grooming_report: art(published), le_self_review: art(self) });
  const first = { reportDigest: groomingDigest(published), assessments: [], selfReviewRead: false, coverage: 'complete' };
  r.submit('first-assessment', 'pe2', { pe_first_assessment: art(first) });
  r.submit('review-report', 'pe2', { pe_report_review: art({ reportDigest: groomingDigest(published), firstAssessmentDigest: groomingDigest(first),
    selfReviewDigest: groomingDigest(self), findingDecisions: [], batches: [], coverage: 'complete' }) });
  assert.throws(() => r.decide('report-disposition', 'le', 'continue', ['pe_report_review']), /not authorized/);
  assert.throws(() => r.decide('report-disposition', 'pe', 'continue', ['pe_report_review']), /independent of the author pe/);
  assert.equal(r.decide('report-disposition', 'pe2', 'continue', ['pe_report_review']).active[0], 'prevent-recurrence');
});

test('PE approval binds the exact selected remedy and delivery plan; revisions change the subject', t => {
  const { runner, project } = f.groomingProject(t);
  const r = runner('subject');
  reviewAndSelect(r, project);
  const subject = subjects(r)['B-H-01'];
  assert.equal(subject, approvalSubjectDigest(portableRun(f.readLocalRun(project, 'subject')), 'B-H-01'));
  assert.throws(() => approve(r, [{ batchId: 'B-H-01', subjectDigest: groomingDigest('anything') }]), /must bind the reviewed remedy, revision and delivery plan/);
  // Return the remedy with a counted reason; the revised plan has a new subject.
  approve(r, [{ batchId: 'B-H-01', decision: 'revise', owner: 'le', revisitCondition: 'Add switch-back', returnReason: 'missing-proof' }]);
  r.submit('revise-remedy', 'le', { remedy_revision: art({ batches: [{ batchId: 'B-H-01', revision: 'r2',
    remedy: f.remedy({ change: 'Await the writer behind a reversible switch' }), deliveryPlan: { stages: ['switch', 'migrate'] } }] }) });
  const revised = subjects(r)['B-H-01'];
  assert.notEqual(revised, subject);
  assert.throws(() => approve(r, [{ batchId: 'B-H-01', subjectDigest: subject }]), /must bind the reviewed remedy/);
  approve(r, [{ batchId: 'B-H-01' }]);
  const ledger = foldLedger(f.ledgerOf(project));
  assert.equal(ledger.returns.filter(row => row.itemId === 'B-H-01' && row.reason === 'missing-proof').length, 1);
});

test('a low-risk batch reaches a downstream run through mandatory host-derived revalidation', t => {
  const { runner, project } = f.groomingProject(t);
  const r = runner('deliver');
  reviewAndSelect(r, project);
  approve(r, [{ batchId: 'B-H-01' }]);
  assert.equal(route(r).active[0], 'revalidate-approval');
  // Facts the decider writes itself are not observations.
  const state = f.readLocalRun(project, 'deliver');
  const { currentShaObserved: _unobserved, ...forged } = { ...portableRevalidationFacts(state)['B-H-01'], externalEvidence: { observedAt: issued(), complete: true } };
  assert.throws(() => r.decide('revalidate-approval', 'le', 'pass', ['grooming_request'], { revalidations: [{ batchId: 'B-H-01', facts: forged, outcome: 'retain' }] }),
    /grooming_facts_untrusted/);
  // Without a signed observation the only valid outcome is hold.
  const unobserved = portableRevalidationFacts(state)['B-H-01'];
  assert.throws(() => r.decide('revalidate-approval', 'le', 'pass', ['grooming_request'], { revalidations: [{ batchId: 'B-H-01', facts: unobserved, outcome: 'retain' }] }),
    /must record hold/);
  const { result } = revalidate(r, project, 'deliver', { 'B-H-01': f.observation() });
  assert.deepEqual(result.active, ['handoff']);
  const handoff = f.handoffDocument(project, 'deliver', { batchId: 'B-H-01', members: ['H-01'] });
  const request = validateGroomingRequest(f.groomingRequest());
  const unit = { batchId: 'B-H-01', status: 'pending', destination: 'request-triage', starterRole: 'human-owner', workRef: 'TICKET-1',
    sourceEventId: handoffSourceEventId(request, 'B-H-01'), owner: 'le', nextAction: 'Start request-triage', handoff };
  // Every field the receiver relies on must equal the approved records.
  for (const tamper of [
    { risk: { ...handoff.risk, peRating: 'medium', effective: 'medium' } },
    { delivery: { ...handoff.delivery, deliveryGroupMembers: [{ memberId: 'H-99', repository: 'org/shop', stage: 1 }] } },
    { risk: { ...handoff.risk, protectedInputDigest: groomingDigest('other') } },
  ]) assert.throws(() => r.submit('handoff', 'le', { grooming_handoffs: art({ units: [{ ...unit, handoff: { ...handoff, ...tamper } }] }) }));
  const done = r.submit('handoff', 'le', { grooming_handoffs: art({ units: [unit] }) });
  assert.deepEqual(done.ends.map(e => e.nodeId), ['remediation-complete']);

  // The receiving run verifies the handoff and records one receipt; a retry adds nothing.
  const triage = runner('triage-1');
  triage.start('request-triage', { source_request: { id: 'TICKET-1', version: '1' }, grooming_handoff: handoff }, 'manual');
  const receipts = () => foldLedger(f.ledgerOf(project)).handoffs[unit.sourceEventId].receipts;
  assert.equal(receipts().length, 1);
  f.engine.recover(triage.opts);
  assert.equal(receipts().length, 1);
  // A handoff naming another destination, or a modified copy, is refused at admission.
  assert.throws(() => runner('arch-1').start('architecture-improvement', { architecture_context: {}, grooming_handoff: handoff }, 'manual'), /grooming_handoff_destination/);
  assert.throws(() => runner('triage-2').start('request-triage', { source_request: { id: 'T', version: '1' },
    grooming_handoff: { ...handoff, delivery: { ...handoff.delivery, scope: 'wider' } } }, 'manual'), /did not record this exact handoff/);
});

const twoBatches = () => [f.finding('H-02', { leRisk: 'low' }), f.finding('H-03', { leRisk: 'high' })];
const ownerBrief = { affectedUsers: 'Old clients', whatCouldBreak: 'Stored string', safestAlternative: 'Map internally', deferralCost: 'Naming drift',
  residualRisk: 'Low after rehearsal', recoveryRehearsal: 'rehearsal:H-03', authorizedScope: 'Rename H-03 only' };

test('a low-risk batch proceeds while a high-risk batch waits for the owner and resumes through a linked run', t => {
  const { runner, project } = f.groomingProject(t);
  const r = runner('mixed');
  const { reviewed } = reviewAndSelect(r, project, { findings: twoBatches(), mode: 'autonomous', peRisk: { 'B-H-03': 'high' } });
  approve(r, [{ batchId: 'B-H-02' }, { batchId: 'B-H-03', peRisk: 'high' }]);
  assert.deepEqual(r.inspect().remedyRoutes, { 'B-H-02': { route: 'revalidate', risk: 'low' }, 'B-H-03': { route: 'owner', risk: 'high' } });
  route(r);
  assert.deepEqual(r.inspect().awaitingOwner, ['B-H-03']);
  const { outcomes } = revalidate(r, project, 'mixed', { 'B-H-02': f.observation() });
  assert.deepEqual(outcomes.map(o => o.batchId), ['B-H-02']);
  const request = validateGroomingRequest(f.groomingRequest());
  const handoff = f.handoffDocument(project, 'mixed', { batchId: 'B-H-02', members: ['H-02'], mode: 'autonomous' });
  const pending = { batchId: 'B-H-02', status: 'pending', destination: 'request-triage', starterRole: 'human-owner', workRef: 'TICKET-2',
    sourceEventId: handoffSourceEventId(request, 'B-H-02'), owner: 'le', nextAction: 'Start triage', handoff };
  const heldWrongOwner = { batchId: 'B-H-03', status: 'held', owner: 'le', reason: 'Owner decision pending', resumeCondition: 'Owner approves' };
  assert.throws(() => r.submit('handoff', 'le', { grooming_handoffs: art({ units: [pending, heldWrongOwner] }) }), /awaits the human owner/);
  r.submit('handoff', 'le', { grooming_handoffs: art({ units: [pending, { ...heldWrongOwner, owner: 'human-owner' }] }) });

  // The owner resumes H-03 later through a linked run that repeats every outstanding gate.
  const source = f.readLocalRun(project, 'mixed');
  const linked = runner('mixed-resume');
  const linkRequest = f.groomingRequest({ linkedReport: { runId: 'mixed', reportDigest: groomingDigest(reviewed), selectedIds: ['B-H-03'],
    originalMode: 'autonomous', originalIntent: 'audit-and-remediate' } });
  linked.start('codebase-grooming', { grooming_request: linkRequest }, 'autonomous');
  linked.decide('entry-route', 'le', 'linked', ['grooming_request']);
  const selection = { reportDigest: groomingDigest(reviewed), ledgerRevision: f.ledgerOf(project).revision, reviewedReport: reviewed,
    report: source.artifacts.grooming_report.value, review: source.artifacts.pe_report_review.value, revalidations: [{ batchId: 'B-H-03', outcome: 'hold' }] };
  // A tampered copy of the source report is refused, even with a consistent digest chain.
  const tampered = { ...selection, review: { ...selection.review, coverage: 'complete', batches: selection.review.batches.map(b => ({ ...b, peRisk: 'low' })) } };
  assert.throws(() => linked.submit('load-linked-report', 'le', { linked_selection: art(tampered) }));
  linked.submit('load-linked-report', 'le', { linked_selection: art(selection) });
  linked.submit('revise-remedy', 'le', { remedy_revision: art({ batches: [{ batchId: 'B-H-03', revision: 'r1' }] }) });
  approve(linked, [{ batchId: 'B-H-03', peRisk: 'high' }]);
  assert.equal(route(linked).active[0], 'owner-approval');
  const peApproval = f.lastDecision(project, 'mixed-resume', 'approve-remedy').grooming.batches[0];
  const ownerRow = { batchId: 'B-H-03', decision: 'approve', reason: 'Impact and recovery proven', subjectDigest: peApproval.subjectDigest, issuedAt: issued(0), brief: ownerBrief };
  // An agent cannot clear high risk, even in autonomous mode.
  assert.throws(() => linked.decide('owner-approval', 'pe2', 'continue', ['grooming_request'], { batches: [ownerRow] }), /not authorized/);
  assert.throws(() => linked.decide('owner-approval', 'owner', 'continue', ['grooming_request'], { batches: [{ ...ownerRow, brief: { ...ownerBrief, residualRisk: undefined } }] }), /residualRisk/);
  linked.decide('owner-approval', 'owner', 'continue', ['grooming_request'], { batches: [ownerRow] });
  const { outcomes: resumed } = revalidate(linked, project, 'mixed-resume', { 'B-H-03': f.observation() });
  assert.equal(resumed[0].outcome, 'retain');
  // The facts include the finding decision of the source run and both approvals of this run.
  assert.deepEqual(resumed[0].facts.decisions.map(d => d.kind).sort(), ['finding', 'owner', 'remedy']);
  const scope = source.artifacts.audit_scope.value;
  const highHandoff = f.handoffDocument(project, 'mixed-resume', { batchId: 'B-H-03', members: ['H-03'], mode: 'autonomous', request: linkRequest,
    risk: 'high', leRating: 'high', peRating: 'high', reportDigest: groomingDigest(reviewed) });
  highHandoff.risk.protectedInputDigest = groomingDigest('another inventory');
  const linkedReq = validateGroomingRequest(linkRequest);
  const unit = { batchId: 'B-H-03', status: 'pending', destination: 'request-triage', starterRole: 'human-owner', workRef: 'TICKET-3',
    sourceEventId: handoffSourceEventId(linkedReq, 'B-H-03'), owner: 'le', nextAction: 'Start triage', handoff: highHandoff };
  assert.throws(() => linked.submit('handoff', 'le', { grooming_handoffs: art({ units: [unit] }) }), /source run protected input inventory/);
  highHandoff.risk.protectedInputDigest = scope.protectedInputs.digest;
  linked.submit('handoff', 'le', { grooming_handoffs: art({ units: [unit] }) });
  const handoffs = foldLedger(f.ledgerOf(project)).handoffs;
  assert.deepEqual(Object.values(handoffs).map(h => h.batchId).sort(), ['B-H-02', 'B-H-03']);
});

test('unproven or irreversible recovery returns to LE before any owner routing', t => {
  const { runner, project } = f.groomingProject(t);
  const r = runner('irreversible');
  const blocked = f.finding('H-05', { leRisk: 'high', remedy: f.remedy({ rollback: { viable: false } }) });
  reviewAndSelect(r, project, { findings: [blocked], peRisk: { 'B-H-05': 'high' } });
  approve(r, [{ batchId: 'B-H-05', peRisk: 'high' }]);
  assert.equal(r.inspect().remedyRoutes['B-H-05'].route, 'return');
  assert.throws(() => r.decide('route-remedy', 'le', 'owner', ['grooming_request'], { routes: r.inspect().remedyRoutes }), /must record return/);
  const back = route(r);
  assert.deepEqual(back.active, ['revise-remedy']);
});

test('expired approvals reopen the remedy and a flag change on an unchanged SHA reopens the finding', t => {
  const { runner, project } = f.groomingProject(t);
  const r = runner('expiry');
  reviewAndSelect(r, project, { findings: [f.finding('H-06'), f.finding('H-07')] });
  approve(r, [{ batchId: 'B-H-06', issuedAt: issued(15 * 24 * 60) }, { batchId: 'B-H-07' }]);
  route(r);
  const flagged = f.observation({ externalEvidence: { observedAt: issued(), complete: true, flagChanged: true } });
  const { outcomes, result } = revalidate(r, project, 'expiry', { 'B-H-06': f.observation(), 'B-H-07': flagged });
  assert.deepEqual(Object.fromEntries(outcomes.map(o => [o.batchId, o.outcome])), { 'B-H-06': 'reopen-remedy', 'B-H-07': 'reopen-finding' });
  assert.deepEqual(result.active, ['revise-remedy']);
  // A stale observation holds instead of passing, and the recording actor cannot shorten that.
  const s = runner('stale');
  reviewAndSelect(s, project, { findings: [f.finding('H-08')] });
  approve(s, [{ batchId: 'B-H-08' }]);
  route(s);
  const stale = f.observation({ externalEvidence: { observedAt: issued(25 * 60), complete: true } });
  assert.equal(revalidate(s, project, 'stale', { 'B-H-08': stale }).outcomes[0].outcome, 'hold');
});

test('manual grooming needs a human PE for every PE decision', t => {
  const { runner, project } = f.groomingProject(t);
  const r = runner('manual');
  assert.throws(() => f.auditToReviewedReport(r, { mode: 'manual', dispositioner: 'pe' }), /not authorized|human with PE authority/);
  const m = runner('manual-2');
  f.auditToReviewedReport(m, { mode: 'manual', dispositioner: 'hpe' });
  assert.deepEqual(m.status().active ?? f.readLocalRun(project, 'manual-2').active, ['prevent-recurrence']);
});

import { occurrenceFingerprint } from '../shared/adlc/runtime/grooming.mjs';
const lint = (id, construct) => f.finding(id, { category: 'legacy', occurrence: { patternId: 'deprecated-sdk-call', enclosingSymbol: 'upload.send', construct, language: 'js' } });
const fp = construct => occurrenceFingerprint({ repository: 'org/shop', patternId: 'deprecated-sdk-call', enclosingSymbol: 'upload.send', construct });
const scoped = path => f.groomingRequest({ auditIntent: 'audit-only', scope: { kind: 'scoped', paths: [path], exclusions: [] } });

function scopedAudit(runner, project, runId, findings, decisions = {}) {
  const r = runner(runId);
  const request = scoped('src/' + runId);
  f.auditToReviewedReport(r, { request, findings, decisions });
  return r;
}
const proposal = { kind: 'existing-rule', ruleId: 'no-restricted-properties', standardRef: 'style:sdk-2', leRisk: 'low', scope: 'repository',
  rollback: { viable: true, rehearsed: true }, proof: { offending: 'sdk.sendLegacy()', correction: 'sdk.send()', controls: ['adapter shim'],
    baselineScan: 'scan:1', unexpectedMatches: [], cost: '2s' } };

test('separate scoped reviews reach the lint threshold once; duplicates, invented counts and dismissals cannot', t => {
  const { runner, project } = f.groomingProject(t);
  // Two confirmed sites in one scoped audit plus a repeated diagnostic of the first site.
  const a = scopedAudit(runner, project, 'lint-a', [lint('L-1', 'call:1'), lint('L-2', 'call:2'), lint('L-1b', 'call:1')]);
  a.submit('prevent-recurrence', 'le', { prevention_proposals: art({ ledgerRevision: f.ledgerOf(project).revision,
    patterns: [{ patternId: 'deprecated-sdk-call', threshold: 3, count: 2, occurrences: [{ fingerprint: fp('call:1'), peConfirmed: true, status: 'confirmed' }, { fingerprint: fp('call:2'), peConfirmed: true, status: 'confirmed' }] }] }) });
  // A third site in another scoped audit reaches the default threshold of three.
  const b = scopedAudit(runner, project, 'lint-b', [lint('L-3', 'call:3')]);
  const occurrences = ['call:1', 'call:2', 'call:3'].map(c => ({ fingerprint: fp(c), peConfirmed: true, status: 'confirmed' }));
  const revision = f.ledgerOf(project).revision;
  const submitPatterns = patterns => b.submit('prevent-recurrence', 'le', { prevention_proposals: art({ ledgerRevision: revision, patterns }) });
  assert.throws(() => submitPatterns([{ patternId: 'deprecated-sdk-call', threshold: 3, count: 3, occurrences }]), /reached the threshold/);
  assert.throws(() => submitPatterns([{ patternId: 'deprecated-sdk-call', threshold: 3, count: 4,
    occurrences: [...occurrences, { fingerprint: fp('call:9'), peConfirmed: true, status: 'confirmed' }], proposal }]), /not the ledger record|Ledger count differs/);
  submitPatterns([{ patternId: 'deprecated-sdk-call', threshold: 3, count: 3, occurrences, proposal }]);
  assert.equal(b.decide('prevention-route', 'le', 'review', ['grooming_request']).active[0], 'review-prevention');
  const proposals = f.readLocalRun(project, 'lint-b').artifacts.prevention_proposals.value;
  assert.throws(() => b.submit('review-prevention', 'le', { prevention_review: art({ proposalsDigest: groomingDigest(proposals),
    assessments: [{ patternId: 'deprecated-sdk-call', decision: 'endorse', rationale: 'Narrow rule' }] }) }), /independent/i);
  b.submit('review-prevention', 'pe', { prevention_review: art({ proposalsDigest: groomingDigest(proposals),
    assessments: [{ patternId: 'deprecated-sdk-call', decision: 'endorse', rationale: 'Narrow rule with controls' }] }) });

  // A later PE dismissal of one site drops the pattern below threshold, so a proposal is withdrawn.
  const c = scopedAudit(runner, project, 'lint-c', [lint('L-1', 'call:1')], { 'L-1': 'reject' });
  const remaining = foldLedger(f.ledgerOf(project)).occurrences;
  assert.equal(remaining[fp('call:1')].status, 'false-positive');
  const after = ['call:1', 'call:2', 'call:3'].map(cn => ({ fingerprint: fp(cn), peConfirmed: remaining[fp(cn)].peConfirmed, status: remaining[fp(cn)].status }));
  assert.throws(() => c.submit('prevent-recurrence', 'le', { prevention_proposals: art({ ledgerRevision: f.ledgerOf(project).revision,
    patterns: [{ patternId: 'deprecated-sdk-call', threshold: 3, count: 2, occurrences: after, proposal }] }) }), /below threshold/);
  // A returned (not overturned) finding never erases a verified historical occurrence.
  scopedAudit(runner, project, 'lint-d', [lint('L-2', 'call:2')], { 'L-2': 'return' });
  assert.equal(foldLedger(f.ledgerOf(project)).occurrences[fp('call:2')].status, 'confirmed');
});

import { sign } from 'node:crypto';
import { validatePortableDownstream, recordPeReviewReceipt, peReceiptSigningMessage } from '../runtime/grooming-host.mjs';

/** Run a single-batch remediation to a pending handoff for `destination`. */
function deliver(t, { mode = 'assisted', destination = 'verification', group = false } = {}) {
  const env = f.groomingProject(t);
  const { runner, project } = env;
  const r = runner('source');
  const pe = mode === 'manual' ? 'hpe' : 'pe';
  const findings = group ? [f.finding('H-10'), f.finding('H-11')] : [f.finding('H-10')];
  const batches = group ? [{ id: 'G-1', kind: 'group', members: ['H-10', 'H-11'] }] : undefined;
  reviewAndSelect(r, project, { mode, findings, dispositioner: pe, reportOverrides: batches ? { batches } : {} });
  const batchId = group ? 'G-1' : 'B-H-10';
  approve(r, [{ batchId }], pe);
  route(r);
  revalidate(r, project, 'source', { [batchId]: f.observation() });
  const handoff = f.handoffDocument(project, 'source', { batchId, members: group ? ['H-10', 'H-11'] : ['H-10'], destination, mode, group });
  const request = validateGroomingRequest(f.groomingRequest());
  r.submit('handoff', 'le', { grooming_handoffs: art({ units: [{ batchId, status: 'pending', destination, starterRole: 'human-owner', workRef: 'TICKET-10',
    sourceEventId: handoffSourceEventId(request, batchId), owner: 'le', nextAction: 'Start ' + destination, handoff }] }) });
  return { ...env, handoff, pe };
}

const pull = { repository: 'org/shop', pullNumber: 7, headSha: f.HEAD };
function receipt(env, who, overrides = {}) {
  const { handoff } = env;
  const body = { kind: 'grooming_pe_review_receipt', handoffId: handoff.id, handoffRevision: handoff.revision, ...pull,
    groomingRunId: 'source', subjectDigest: handoff.authority.decisions[0].subjectDigest, groupRevision: handoff.revision, outcome: 'approve',
    reviewer: { id: who, kind: f.people[who].kind, roles: f.people[who].roles }, executionId: 'review-' + who, evidenceRef: 'review:' + who,
    reviewedAt: issued(), ...overrides };
  return { ...body, signature: sign(null, Buffer.from(peReceiptSigningMessage(env.project, body)), env.keys[who]).toString('base64') };
}
// G5 runs through the Portable domain hook with the engine's verified decision fields.
function g5(env, { claims, who = { kind: 'human', roles: ['human-owner'] }, pr = pull, handoff = env.handoff } = {}) {
  const state = { project: env.project, runId: 'verify-1', graphId: 'verification', approvalMode: 'signed', decisions: [], artifacts: {},
    inputs: { grooming_handoff: handoff, pr_head: pr } };
  const payload = { outcome: 'accept', ...who, ...(claims && { attestation: { keyId: 'observer' }, attestationVerified: true, attestorRoles: ['evidence-attestor'], verifiedClaims: claims }) };
  return validatePortableDownstream({ state, graph: { id: 'verification' }, node: { id: 'g5' }, action: 'decide', payload });
}
const merge = (risk = 'low', headSha = f.HEAD) => ({ groomingRevalidation: { ...f.observation({ currentSha: headSha }), verificationRisk: { headSha, riskLevel: risk },
  comparisons: [{ check: 'original reproduction on candidate', result: 'pass' }], equivalenceProven: true } });

test('G5 on Portable needs signed observations and a signed PE receipt for the exact head', t => {
  const env = deliver(t);
  assert.throws(() => g5(env), /evidence attestor must sign/);
  assert.throws(() => g5(env, { claims: merge(), who: { kind: 'agent', roles: ['cto-caio'] } }), /exact G5 decision by the human owner/);
  assert.throws(() => g5(env, { claims: merge() }), /grooming_pe_receipt_missing/);
  // Receipts that are unsigned, signed by another key or by a non-PE are refused at record time.
  const good = receipt(env, 'pe2');
  assert.throws(() => recordPeReviewReceipt(env.project, { ...good, signature: undefined }), /grooming_pe_receipt_unverified/);
  assert.throws(() => recordPeReviewReceipt(env.project, { ...good, reviewer: { ...good.reviewer, id: 'pe' } }), /grooming_pe_receipt_unverified/);
  assert.throws(() => recordPeReviewReceipt(env.project, receipt(env, 'rogue')), /grooming_pe_receipt_unverified/);
  assert.throws(() => recordPeReviewReceipt(env.project, receipt(env, 'pe2', { subjectDigest: groomingDigest('other') })), /approved subject/);
  // A receipt for the previous head does not cover a new head.
  recordPeReviewReceipt(env.project, receipt(env, 'pe2', { headSha: 'c'.repeat(40) }));
  assert.throws(() => g5(env, { claims: merge() }), /grooming_pe_receipt_missing/);
  recordPeReviewReceipt(env.project, good);
  assert.equal(recordPeReviewReceipt(env.project, good).appended.length, 0);
  assert.equal(g5(env, { claims: merge() }), undefined);
  // Rising Verification risk, a flag change and stale evidence each block the merge.
  assert.throws(() => g5(env, { claims: merge('medium') }), /Risk rose to medium/);
  assert.throws(() => g5(env, { claims: { groomingRevalidation: { ...merge().groomingRevalidation, externalEvidence: { observedAt: issued(), complete: true, flagChanged: true } } } }), /reopen-finding/);
  assert.throws(() => g5(env, { claims: { groomingRevalidation: { ...merge().groomingRevalidation, externalEvidence: { observedAt: issued(25 * 60), complete: true } } } }), /recorded hold/);
  // The head must be the one the attestor observed risk for.
  assert.throws(() => g5(env, { claims: merge('low', 'd'.repeat(40)) }), /grooming_pe_receipt_missing|Verified risk evidence/);
});

test('manual grooming origins need a human PE receipt for each new head', t => {
  const env = deliver(t, { mode: 'manual' });
  assert.equal(env.handoff.origin.humanPeReviewRequired, true);
  assert.throws(() => recordPeReviewReceipt(env.project, receipt(env, 'pe2')), /fresh human PE review/);
  assert.throws(() => g5(env, { claims: merge() }), /grooming_human_pe_receipt_missing.*human PE review/);
  recordPeReviewReceipt(env.project, receipt(env, 'hpe'));
  assert.equal(g5(env, { claims: merge() }), undefined);
  const next = { ...pull, headSha: 'e'.repeat(40) };
  assert.throws(() => g5(env, { claims: merge('low', next.headSha), pr: next }), /grooming_human_pe_receipt_missing/);
});

test('ordered multi-PR groups block at G5 on Portable', t => {
  const env = deliver(t, { group: true });
  recordPeReviewReceipt(env.project, receipt(env, 'pe2'));
  assert.throws(() => g5(env, { claims: merge() }), /grooming_group_observation_missing/);
});

test('a pull request bound to grooming work cannot proceed without its handoff', t => {
  const env = deliver(t, { destination: 'request-triage' });
  const triage = env.runner('triage-pr');
  triage.start('request-triage', { source_request: { id: 'T', version: '1' }, grooming_handoff: env.handoff, pr_head: pull }, 'manual');
  assert.equal(Object.keys(foldLedger(f.ledgerOf(env.project)).prBindings).length, 1);
  assert.throws(() => env.runner('bypass').start('request-triage', { source_request: { id: 'T2', version: '1' }, pr_head: pull }, 'manual'), /grooming_handoff_required/);
});

import { supervisorEvidence } from './review-evidence-fixture.mjs';
import { answerOffer, listOffers } from '../runtime/grooming-host.mjs';

function architectureRun(env, runId, outcome) {
  const a = env.runner(runId);
  const review = (nodeId, who) => {
    const data = { nodeId, actor: who, session: 'review-' + who, isolationEvidence: 'separate context', outcome: 'approve', rationale: 'Checked', evidence: supervisorEvidence(a.opts, nodeId) };
    return f.engine.review(a.opts, { ...data, authority: { keyId: who, signature: sign(null, Buffer.from(f.engine.decisionSigningMessage(a.opts, data)), env.keys[who]).toString('base64') } });
  };
  a.start('architecture-improvement', { architecture_context: { id: 'ctx', version: '1' }, projectId: 'shop', repository: 'org/shop' }, 'assisted');
  a.submit('select-candidates', 'pe', { tech_debt_items: art({ items: [{ type: 'tech-debt', id: 'TD-1', title: 'Split upload', sourceEventId: 'ev-' + runId }] }) });
  review('select-candidates', 'cto');
  a.submit('prioritize-tech-debt', 'cto', { architecture_authorization: art({ itemId: 'TD-1', invariantIds: ['INV-1'], regressionStandards: ['replay'], priority: 1, capacityShare: 0.2 }) });
  review('prioritize-tech-debt', 'pe');
  return a.decide('authorize-tech-debt', 'cto', outcome, ['architecture_authorization']);
}

test('both architecture outcomes offer grooming once per completed run; answers are idempotent', t => {
  const env = f.groomingProject(t);
  const held = architectureRun(env, 'arch-held', 'hold');
  const offer = held.groomingOffer;
  assert.match(offer.prompt, /architecture-work-held/);
  assert.equal(offer.holdBinding, 'The architecture hold remains binding.');
  f.engine.recover(env.runner('arch-held').opts);
  architectureRun(env, 'arch-ok', 'accept');
  assert.deepEqual(listOffers(env.project).map(o => o.outcome).sort(), ['architecture-work-authorized', 'architecture-work-held']);
  const later = answerOffer({ project: env.project, offerId: offer.offerId, answer: { answerId: 'a1', choice: 'later' }, start: f.engine.start });
  assert.equal(later.status, 'later');
  assert.equal(listOffers(env.project).length, 2);
  const start = answer => answerOffer({ project: env.project, offerId: offer.offerId, start: f.engine.start,
    answer: { answerId: 'a2', choice: 'start-full', baselineSha: BASE, mode: 'assisted', ...answer } });
  const started = start();
  assert.equal(started.status, 'started');
  // A retried answer reuses the run; a different answer after the start changes nothing.
  assert.equal(start().runId, started.runId);
  assert.equal(answerOffer({ project: env.project, offerId: offer.offerId, answer: { answerId: 'a3', choice: 'skip' }, start: f.engine.start }).runId, started.runId);
  const run = f.readLocalRun(env.project, started.runId);
  assert.equal(run.inputs.grooming_request.auditIntent, 'audit-only');
  assert.equal(foldLedger(f.ledgerOf(env.project)).runs.filter(x => x.runId === started.runId).length, 1);
  // A skipped offer dismisses only that completion.
  const other = listOffers(env.project)[0];
  assert.equal(answerOffer({ project: env.project, offerId: other.offerId, answer: { answerId: 'b1', choice: 'skip' }, start: f.engine.start }).status, 'skipped');
  assert.deepEqual(listOffers(env.project), []);
  architectureRun(env, 'arch-again', 'hold');
  assert.equal(listOffers(env.project).length, 1);
  // Offer runs start only through offer-answer.
  assert.throws(() => env.runner('forged').start('codebase-grooming', { grooming_request: { ...run.inputs.grooming_request } }), /only through polyforge grooming offer-answer/);
});

import { execFileSync } from 'node:child_process';
import { lintCi, ledgerView } from '../runtime/grooming-automation.mjs';
import { appendLedger } from '../runtime/grooming-host.mjs';
import { exemptionNoticeAt } from '../shared/adlc/runtime/grooming.mjs';

test('lint CI blocks new and touched expired violations, warns unrelated work and records one cleanup item', t => {
  const env = f.groomingProject(t);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: env.project, encoding: 'utf8' }).trim();
  git('init', '-q'); git('commit', '-q', '--allow-empty', '-m', 'base');
  const head = git('rev-parse', 'HEAD');
  const day = 86_400_000;
  const at = offset => new Date(Date.now() + offset).toISOString();
  // Historical grants still affect CI after an upgrade. New grants need a verified installation.
  const grants = [
    { type: 'exemption', eventId: 'x-old', exemptionId: 'X-old', at: at(0), record: { ruleId: 'no-legacy', fingerprint: 'fp-old', owner: 'le', grantedAt: at(-20 * day), expiresAt: at(-day) } },
    { type: 'exemption', eventId: 'x-soon', exemptionId: 'X-soon', at: at(0), record: { ruleId: 'no-legacy', fingerprint: 'fp-soon', owner: 'le', grantedAt: at(-day), expiresAt: at(6 * day) } },
  ];
  appendLedger(env.project, key, grants.map(e => ({ ...e, record: { ...e.record, noticeAt: exemptionNoticeAt(e.record) } })), 0);
  // The owner is warned seven days before expiry under the default settings.
  assert.deepEqual(ledgerView(env.project, key).due.filter(d => d.kind === 'exemption-notice').map(d => d.recordId), ['X-soon']);
  const digest = s => groomingDigest(s);
  const row = (fingerprint, construct = 'same') => ({ ruleId: 'no-legacy', fingerprint, constructDigest: digest(construct), renameDisputed: false });
  const pr = (violations, baseViolations) => lintCi(env.project, { ...key, scan: 'pr', ruleIds: ['no-legacy'], headSha: head, baseSha: BASE,
    expectedRevision: f.ledgerOf(env.project).revision, violations, baseViolations });
  const action = (result, fp) => result.diagnostics.find(d => d.fingerprint === fp).action;
  const unrelated = pr([row('fp-old'), row('fp-soon')], [row('fp-old'), row('fp-soon')]);
  assert.equal(action(unrelated, 'fp-old'), 'warn');
  assert.equal(unrelated.blocked, false);
  assert.equal(action(pr([row('fp-old', 'edited'), row('fp-soon')], [row('fp-old'), row('fp-soon')]), 'fp-old'), 'block');
  const added = pr([row('fp-old'), row('fp-soon'), row('fp-new')], [row('fp-old'), row('fp-soon')]);
  assert.equal(action(added, 'fp-new'), 'block');
  assert.equal(added.blocked, true);
  const fixed = pr([row('fp-soon')], [row('fp-old'), row('fp-soon')]);
  assert.equal(action(fixed, 'fp-old'), 'require-exemption-removal');
  const full = () => lintCi(env.project, { ...key, scan: 'full', ruleIds: ['no-legacy'], headSha: head, expectedRevision: f.ledgerOf(env.project).revision,
    violations: [row('fp-old'), row('fp-soon')] });
  full(); full();
  assert.equal(ledgerView(env.project, key).due.filter(d => d.kind === 'exemption-cleanup').length, 1);
});

import { assessRemovalCandidate, settingsChangeAuthority, checkSettingsChange } from '../shared/adlc/runtime/grooming.mjs';

test('the removal clock holds new methods, flags inside the window and gaps even with zero grace', () => {
  const now = '2026-12-18T00:00:00Z';
  const day = d => new Date(Date.parse(now) - d * 86_400_000).toISOString();
  const base = { symbolId: 'upload.formatLegacy', introducedAt: day(200), integrationStatus: 'documented', lastKnownUseAt: day(37), firstNonUseObservedAt: day(37), historicalRecordRef: 'usage-log',
    requiredCoverage: [{ environment: 'prod', consumer: 'api' }], continuity: [{ environment: 'prod', consumer: 'api', from: day(40), to: now, sourceRef: 'usage-log' }],
    reachabilityReviewRef: 'r', isolatedRemovalRef: 'i', recoveryRehearsalRef: 'h' };
  assert.equal(assessRemovalCandidate(base, { now }).status, 'eligible');
  assert.equal(assessRemovalCandidate({ ...base, lastKnownUseAt: day(18) }, { now }).status, 'observing');
  assert.equal(assessRemovalCandidate({ ...base, newUseAt: day(1) }, { now }).status, 'cancelled');
  assert.equal(assessRemovalCandidate({ ...base, continuity: [{ ...base.continuity[0], from: day(40), to: day(10) }] }, { now }).status, 'hold');
  const zero = { deadCodeGraceDays: 0 };
  assert.equal(assessRemovalCandidate({ ...base, introducedAt: day(3), integrationStatus: undefined }, { now, settings: zero }).status, 'unresolved');
  assert.equal(assessRemovalCandidate({ ...base, possibleConsumers: [{ id: 'open PR #9', status: 'open' }] }, { now, settings: zero }).status, 'unresolved');
  assert.equal(assessRemovalCandidate({ ...base, protections: [{ kind: 'rollback path', owner: 'release', purposeRef: 'runbook', reviewAt: day(-30), releaseCondition: 'retired' }] },
    { now, settings: zero }).status, 'protected');
  // A shorter grace period cannot accelerate an existing candidate.
  const previous = { observedFrom: day(10), eligibleAt: day(-20) };
  assert.equal(assessRemovalCandidate({ ...base, lastKnownUseAt: day(10) }, { now, settings: { deadCodeGraceDays: 5 }, previous }).status, 'observing');
});

test('settings that weaken safeguards need an independent PE and a human owner decision', () => {
  assert.deepEqual(settingsChangeAuthority({}, { lintOccurrenceThreshold: 4 }).humanReasons, ['raised lint threshold']);
  assert.deepEqual(settingsChangeAuthority({}, { externalEvidenceMaxAgeHours: 48 }).humanReasons, ['extended external evidence validity']);
  assert.equal(settingsChangeAuthority({}, { lintOccurrenceThreshold: 2 }).requiresHuman, false);
  const change = { from: {}, to: { lintOccurrenceThreshold: 4 }, effectiveAt: '2026-12-01T00:00:00Z', justification: 'Noise',
    decisions: { pe: { actor: 'pe', ref: 'd1', roles: ['principal-engineer'], decidedAt: '2026-12-01T00:00:00Z' } } };
  assert.throws(() => checkSettingsChange(change, { requester: 'le' }), /human owner decision/);
  assert.throws(() => checkSettingsChange({ ...change, decisions: { ...change.decisions, owner: { kind: 'human', actor: 'o', ref: 'd2', decidedAt: '2026-12-01T00:00:00Z' } } }, { requester: 'pe' }),
    /cannot approve its own/);
  assert.ok(checkSettingsChange({ ...change, decisions: { ...change.decisions, owner: { kind: 'human', actor: 'o', ref: 'd2', decidedAt: '2026-12-01T00:00:00Z' } } }, { requester: 'le' }));
});

test('a receiver rejects a handoff whose external evidence went stale or whose approval was superseded', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-18T09:00:00Z') });
  const env = deliver(t, { destination: 'request-triage' });
  const startTriage = runId => env.runner(runId).start('request-triage', { source_request: { id: runId, version: '1' }, grooming_handoff: env.handoff }, 'manual');
  t.mock.timers.tick(25 * 3_600_000);
  assert.throws(() => startTriage('late'), /grooming_evidence_stale/);
  t.mock.timers.tick(15 * 86_400_000);
  assert.throws(() => startTriage('expired'), /grooming_approval_stale.*expired/);
});

test('a later decision for the same batch supersedes an older handoff on resume', t => {
  const env = deliver(t, { destination: 'request-triage' });
  env.runner('triage-ok').start('request-triage', { source_request: { id: 'T', version: '1' }, grooming_handoff: env.handoff }, 'manual');
  // A linked run renews B-H-10; the original handoff is no longer current anywhere.
  const source = f.readLocalRun(env.project, 'source');
  const reviewed = source.artifacts.reviewed_grooming_report.value;
  const linked = env.runner('renew');
  linked.start('codebase-grooming', { grooming_request: f.groomingRequest({ linkedReport: { runId: 'source', reportDigest: groomingDigest(reviewed),
    selectedIds: ['B-H-10'], originalMode: 'assisted', originalIntent: 'audit-and-remediate' } }) });
  linked.decide('entry-route', 'le', 'linked', ['grooming_request']);
  linked.submit('load-linked-report', 'le', { linked_selection: art({ reportDigest: groomingDigest(reviewed), ledgerRevision: f.ledgerOf(env.project).revision,
    reviewedReport: reviewed, report: source.artifacts.grooming_report.value, review: source.artifacts.pe_report_review.value, revalidations: [{ batchId: 'B-H-10', outcome: 'hold' }] }) });
  linked.submit('revise-remedy', 'le', { remedy_revision: art({ batches: [{ batchId: 'B-H-10', revision: 'r1' }] }) });
  approve(linked, [{ batchId: 'B-H-10', decision: 'decline', reason: 'Superseded by redesign' }]);
  assert.throws(() => f.engine.recover(env.runner('triage-ok').opts), /superseded/);
});

test('a private cleanup with a maintenance contract is admitted and scoped; it cannot route verification to an unverified run', t => {
  const env = deliver(t, { destination: 'maintenance-change' });
  const m = env.runner('maint');
  m.start('maintenance-change', { grooming_handoff: env.handoff });
  const contract = { kind: 'maintenance-contract', version: 1, id: 'mc-1', revision: '1', handoffDigest: groomingDigest(env.handoff), changeKind: 'proven-private-deletion',
    baselineSha: BASE, subjectIds: ['H-10'], allowedPaths: ['src/upload'], excludedPaths: ['src/upload/public'], preservedBehavior: ['upload response'],
    consumers: [], compatibilityObligations: [], acceptanceIds: ['AC-1'], regressionChecks: ['replay'], risk: 'low', rollbackProof: 'rehearsal:1' };
  assert.throws(() => m.submit('prepare-maintenance', 'le', { maintenance_contract: art({ ...contract, changeKind: 'behavior-change' }) }), /behavior-preserving/);
  assert.throws(() => m.submit('prepare-maintenance', 'le', { maintenance_contract: art({ ...contract, risk: 'medium' }) }), /handed-off effective risk/);
  m.submit('prepare-maintenance', 'le', { maintenance_contract: art(contract) });
  assert.throws(() => m.decide('admit-maintenance', 'pe', 'admit', ['maintenance_contract'], { contractDigest: groomingDigest({ ...contract, id: 'x' }) }), /exact contract digest/);
  const admitted = m.decide('admit-maintenance', 'pe', 'admit', ['maintenance_contract'], { contractDigest: groomingDigest(contract) });
  const admission = f.lastDecision(env.project, 'maint', 'admit-maintenance');
  const candidate = { headSha: f.HEAD, repository: 'org/shop', pullNumber: 7, admissionReceipt: admission.id, contractDigest: groomingDigest(contract),
    changedPaths: ['src/upload/format.mjs'], checks: [{ id: 'replay', result: 'pass' }] };
  assert.deepEqual(admitted.active, ['implement-maintenance']);
  assert.throws(() => m.submit('implement-maintenance', 'le', { maintenance_candidate: art({ ...candidate, changedPaths: ['src/upload/public/api.mjs'] }) }), /Scope expansion/);
  assert.throws(() => m.submit('implement-maintenance', 'le', { maintenance_candidate: art({ ...candidate, changedPaths: ['src/upload/../billing.mjs'] }) }), /canonical/);
  m.submit('implement-maintenance', 'le', { maintenance_candidate: art(candidate) });
  // Portable supports maintenance admission, so the host route is verification. A reference to a
  // run that does not carry this exact receipt is refused; see grooming-verification.test.mjs.
  assert.throws(() => m.decide('verify-maintenance', 'le', 'verification-requested', ['maintenance_contract'], { verificationRunRef: 'verify-1' }), /grooming_maintenance_unverified/);
  assert.throws(() => m.decide('verify-maintenance', 'le', 'held', ['maintenance_contract']), /Request verification for the admitted candidate/);
  // A host without maintenance-admission must hold the item instead.
  const run = portableRun(f.readLocalRun(env.project, 'maint'));
  const route = outcome => checkGroomingTransition(run, { action: 'decide', nodeId: 'verify-maintenance', outcome, capabilities: {},
    decision: { actor: { id: 'le', session: 's' }, grooming: { verificationRunRef: 'verify-1' } } });
  assert.throws(() => route('verification-requested'), /maintenance_admission_unsupported/);
  assert.equal(route('held'), true);
  // The candidate's pull request is bound to the handoff as soon as it is recorded.
  assert.equal(foldLedger(f.ledgerOf(env.project)).prBindings['org/shop#7'].handoffId, env.handoff.id);
});

test('drift returns consume no attempt and a second counted rejection defers the batch', t => {
  const { runner, project } = f.groomingProject(t);
  const r = runner('attempts');
  reviewAndSelect(r, project);
  const back = reason => ({ batchId: 'B-H-01', decision: 'revise', owner: 'le', revisitCondition: 'Revised proof', returnReason: reason });
  approve(r, [back('missing-proof')]);
  r.submit('revise-remedy', 'le', { remedy_revision: art({ batches: [{ batchId: 'B-H-01', revision: 'r2' }] }) });
  approve(r, [back('target-drift')]);
  r.submit('revise-remedy', 'le', { remedy_revision: art({ batches: [{ batchId: 'B-H-01', revision: 'r3' }] }) });
  assert.throws(() => approve(r, [back('author-error')]), /two counted rejections\. Defer it/);
  const closed = approve(r, [{ batchId: 'B-H-01', decision: 'defer', owner: 'le', revisitCondition: 'New design proposal' }]);
  assert.deepEqual(closed.ends.map(e => e.nodeId), ['remediation-closed']);
  const returns = foldLedger(f.ledgerOf(project)).returns.map(row => row.reason);
  assert.deepEqual(returns, ['missing-proof', 'target-drift']);
});
