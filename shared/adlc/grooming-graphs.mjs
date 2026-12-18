// codebase-grooming@0.1.0 and maintenance-change@0.1.0. See docs/codebase-grooming.md.
// Host routes are decisions whose outcome the trusted host recomputes from the evidence.

const task = (id, role, purpose, produces, requiredInputs, extra = {}) => ({
  id, type: 'task', role, purpose, produces, requiredInputs, decisionTraceRequired: true, ...extra,
});
const gate = (id, role, decisionType, outcomes, purpose, requiredInputs, extra = {}) => ({
  id, type: 'decision', role, decisionType, outcomes, purpose, requiredInputs, ...extra,
});
const end = (id, output) => ({ id, type: 'end', output });
const edges = rows => rows.map(([from, to, when]) => ({ from, to, ...(when ? { when } : {}) }));
const authors = ['inventory', 'inspect', 'confirm', 'publish-report'];
const hostRoute = 'The host recomputes this outcome from the recorded evidence. Record exactly that outcome; the actor only records it.';

export const groomingGraph = {
  id: 'codebase-grooming', version: '0.1.0', start: 'entry-route',
  description: 'Lead Engineer codebase audit with independent Principal Engineer review, recurring-mistake prevention and optional approved remediation handoff.',
  compatibility: { requiredCapabilities: { 'codebase-grooming': '>=0.1.0 <1.0.0' } },
  requiredRunInputs: ['grooming_request'],
  nodes: [
    gate('entry-route', 'lead-engineer', 'grooming-host-route', ['audit', 'linked'],
      hostRoute + ' A linked audit-and-remediate run selects work from a completed report; every other run audits.', ['grooming_request']),
    task('inventory', 'lead-engineer', 'Freeze project, repository, full commit SHA, scope, platforms, build variants, entry points, manifests and lockfiles. Record contract, style, glossary, dependency policy and check configuration versions and missing inputs per check. Build the whole-repository protected input inventory with paths, content digests, discovery rules and coverage, even for a scoped audit. Pin the effective settings. Use a disposable copy for experiments under sandboxed-execution.',
      ['audit_scope'], ['grooming_request']),
    task('inspect', 'lead-engineer', 'Run the planned checks. Record each as run, failed to execute, skipped or inapplicable with reason and evidence in check_manifest. Every tool finding starts as a lead in grooming_candidates.',
      ['check_manifest', 'grooming_candidates'], ['audit_scope']),
    task('confirm', 'lead-engineer', 'Reproduce each lead or demonstrate the rule violation with a pinned primary observation, an independent corroboration of a different fact and a disproof attempt. Apply removal protections and the observation clock. Classify every lead once as confirmed, protected, observing, unresolved or disproved.',
      ['grooming_confirmation'], ['check_manifest', 'grooming_candidates']),
    task('publish-report', 'lead-engineer', 'Deduplicate, rank and publish the frozen grooming_report with coverage gaps, watchlist, evidence, batches and recommended remedies. Refer P0 findings to the incident owner. Submit le_self_review bound to the report digest; the host withholds it from the PE until the first assessment.',
      ['grooming_report', 'le_self_review'], ['grooming_confirmation']),
    task('first-assessment', 'principal-engineer', 'In a fresh execution, independently trace the findings and coverage of the published report before reading the LE self-review.',
      ['pe_first_assessment'], ['grooming_report'], { independentOf: authors, freshContextRequired: true }),
    task('review-report', 'principal-engineer', 'Reconcile the first assessment with the LE self-review. Record a decision for every finding and confirm each delivery batch and group with your risk rating. Zero findings still need coverage review.',
      ['pe_report_review'], ['grooming_report', 'pe_first_assessment', 'le_self_review'], { independentOf: authors }),
    gate('report-disposition', 'principal-engineer', 'grooming-report-disposition', ['continue', 'return'],
      'Return to confirmation when any finding was returned. Count only author errors, omitted fixes and missing proof against the item.', ['pe_report_review'],
      { candidateNodes: ['review-report'], candidateKinds: ['pe_report_review'], reworkTarget: 'confirm', reworkOutcome: 'return', maxReworks: 3 }),
    task('prevent-recurrence', 'lead-engineer', 'Recompute PE-confirmed occurrence counts in the ledger. For each pattern at the threshold, prepare and prove a narrow rule or regression check in isolation.',
      ['prevention_proposals'], ['pe_report_review']),
    gate('prevention-route', 'lead-engineer', 'grooming-host-route', ['review', 'none'], hostRoute, ['prevention_proposals'],
      { candidateNodes: ['prevent-recurrence'], candidateKinds: ['prevention_proposals'] }),
    task('review-prevention', 'principal-engineer', 'Check each proposed rule, count, scope, controls, rollout and rollback. Endorse, revise or withdraw it.',
      ['prevention_review'], ['prevention_proposals'], { independentOf: [...authors, 'prevent-recurrence'] }),
    task('publish-reviewed-report', 'lead-engineer', 'Publish findings, PE dispositions and prevention assessments with the original report, including zero findings or incomplete coverage. List the selectable batches.',
      ['reviewed_grooming_report'], ['pe_report_review']),
    gate('intent-route', 'lead-engineer', 'grooming-host-route', ['report-only', 'remediate'],
      hostRoute + ' audit-only stops here without delivery, backlog writes, PRs or rule activation.', ['reviewed_grooming_report']),
    end('audit-reported', 'grooming_report_published'),
    gate('select-remedies', 'principal-engineer', 'grooming-remedy-selection', ['selected', 'none'],
      'The human operator selects versioned remedies and rules from the reviewed report. Selection permits seeking approvals only.', ['reviewed_grooming_report']),
    end('remediation-not-selected', 'grooming_no_selection'),
    task('load-linked-report', 'lead-engineer', 'Load the selected completed report, its PE disposition and the ledger. Revalidate every prior decision before using it. Preserve the original run, intent and review obligations.',
      ['linked_selection'], ['grooming_request']),
    gate('approve-remedy', 'principal-engineer', 'grooming-remedy-approval', ['route', 'revise', 'closed'],
      'Approve, return, defer or decline every selected batch independently and confirm complete group membership.', ['grooming_request'],
      { reworkTarget: 'revise-remedy', reworkOutcome: 'revise', maxReworks: 2 }),
    task('revise-remedy', 'lead-engineer', 'Pin the initial revision of every selected batch for PE approval. On return, update affected remedies, recovery proof or grouping and preserve the other selected revisions.',
      ['remedy_revision'], ['grooming_request']),
    gate('route-remedy', 'lead-engineer', 'grooming-host-route', ['owner', 'revalidate', 'return'],
      hostRoute + ' Unproven recovery or impact returns to LE and low and medium risk go to revalidation. High risk goes to the owner only when no other batch can proceed; otherwise it is held for the owner and resumes through a linked run, so it never blocks deliverable batches.', ['grooming_request'],
      { reworkTarget: 'revise-remedy', reworkOutcome: 'return', maxReworks: 3 }),
    gate('owner-approval', 'principal-engineer', 'grooming-owner-approval', ['continue', 'redesign', 'closed'],
      'An authenticated human owner inspects each high-risk proposal, alternatives, impact, migration and recovery rehearsal and records a separate decision.', ['grooming_request'],
      { reworkTarget: 'revise-remedy', reworkOutcome: 'redesign', maxReworks: 2 }),
    gate('revalidate-approval', 'lead-engineer', 'grooming-host-route', ['pass', 'reopen', 'hold'],
      hostRoute + ' Revalidate each approved batch against the current target and fresh external evidence.', ['grooming_request'],
      { reworkTarget: 'revise-remedy', reworkOutcome: 'reopen', maxReworks: 5 }),
    task('handoff', 'lead-engineer', 'For each authorized unit record its independent work reference, stable source event, authorized downstream starter, the exact grooming_handoff it hands over and the receipt, or a pending owner and next action. Hold each high-risk batch still awaiting the owner. Account for every selected batch.',
      ['grooming_handoffs'], ['grooming_request']),
    end('remediation-complete', 'grooming_handoff_recorded'),
    end('remediation-closed', 'grooming_remediation_closed'),
    end('remediation-held', 'grooming_remediation_held'),
  ],
  edges: edges([
    ['entry-route', 'inventory', 'audit'], ['entry-route', 'load-linked-report', 'linked'],
    ['inventory', 'inspect'], ['inspect', 'confirm'], ['confirm', 'publish-report'], ['publish-report', 'first-assessment'],
    ['first-assessment', 'review-report'], ['review-report', 'report-disposition'], ['report-disposition', 'prevent-recurrence', 'continue'],
    ['prevent-recurrence', 'prevention-route'], ['prevention-route', 'review-prevention', 'review'],
    ['prevention-route', 'publish-reviewed-report', 'none'], ['review-prevention', 'publish-reviewed-report'],
    ['publish-reviewed-report', 'intent-route'], ['intent-route', 'audit-reported', 'report-only'], ['intent-route', 'select-remedies', 'remediate'],
    ['select-remedies', 'remediation-not-selected', 'none'], ['select-remedies', 'revise-remedy', 'selected'],
    ['load-linked-report', 'revise-remedy'], ['revise-remedy', 'approve-remedy'],
    ['approve-remedy', 'route-remedy', 'route'], ['approve-remedy', 'remediation-closed', 'closed'],
    ['route-remedy', 'owner-approval', 'owner'], ['route-remedy', 'revalidate-approval', 'revalidate'],
    ['owner-approval', 'revalidate-approval', 'continue'], ['owner-approval', 'remediation-closed', 'closed'],
    ['revalidate-approval', 'handoff', 'pass'], ['revalidate-approval', 'remediation-held', 'hold'],
    ['handoff', 'remediation-complete'],
  ]),
};

export const maintenanceGraph = {
  id: 'maintenance-change', version: '0.1.0', start: 'prepare-maintenance',
  description: 'Behavior-preserving delivery of an approved grooming remedy or project lint rule under a versioned maintenance contract.',
  compatibility: { requiredCapabilities: { 'codebase-grooming': '>=0.1.0 <1.0.0', 'maintenance-admission': '>=0.1.0 <1.0.0' } },
  requiredRunInputs: ['grooming_handoff'],
  nodes: [
    task('prepare-maintenance', 'lead-engineer', 'Submit the versioned maintenance_contract bound to the authenticated grooming handoff: approved findings or rule, baseline, allowed and excluded paths, preserved behavior, consumers, compatibility obligations, acceptance IDs, regression checks, risk and rollback proof.',
      ['maintenance_contract'], ['grooming_handoff']),
    gate('admit-maintenance', 'principal-engineer', 'maintenance-admission', ['admit', 'return', 'hold'],
      'Verify scope and behavior preservation. The host checks decision authority, the exact contract digest, group membership and current approvals. Return material changes to grooming review.', ['maintenance_contract'],
      { candidateNodes: ['prepare-maintenance'], candidateKinds: ['maintenance_contract'] }),
    task('implement-maintenance', 'lead-engineer', 'Implement against the admitted contract. Record the admission receipt, exact candidate head, actual diff and check evidence. Stop on scope expansion.',
      ['maintenance_candidate'], ['maintenance_contract']),
    gate('verify-maintenance', 'lead-engineer', 'maintenance-host-route', ['verification-requested', 'held'],
      hostRoute + ' Request verification only when both implementation and verification accept a host-verified maintenance contract; otherwise hold the item.', ['maintenance_candidate'],
      { candidateNodes: ['implement-maintenance'], candidateKinds: ['maintenance_candidate'] }),
    end('maintenance-returned', 'maintenance_returned_to_grooming'),
    end('maintenance-held', 'maintenance_held'),
    end('maintenance-verification-requested', 'maintenance_verification_requested'),
  ],
  edges: edges([
    ['prepare-maintenance', 'admit-maintenance'], ['admit-maintenance', 'implement-maintenance', 'admit'],
    ['admit-maintenance', 'maintenance-returned', 'return'], ['admit-maintenance', 'maintenance-held', 'hold'],
    ['implement-maintenance', 'verify-maintenance'], ['verify-maintenance', 'maintenance-verification-requested', 'verification-requested'],
    ['verify-maintenance', 'maintenance-held', 'held'],
  ]),
};

export const groomingGraphs = [groomingGraph, maintenanceGraph];

export const groomingStartRoles = {
  'codebase-grooming': ['lead-engineer', 'principal-engineer', 'human-owner'],
  'maintenance-change': ['principal-engineer', 'human-owner'],
};

const modes = ['manual', 'assisted', 'autonomous'];
const humanOnly = evidence => modes.map(mode => ({ mode, allowedRoles: ['human-owner'], allowedKinds: ['human'], requiresHuman: true, requiredEvidence: [evidence] }));
const peReview = evidence => modes.map(mode => mode === 'manual'
  ? { mode, allowedRoles: ['principal-engineer', 'human-owner'], allowedKinds: ['human'], requiresHuman: true, requiredEvidence: [evidence] }
  : { mode, allowedRoles: ['principal-engineer'], allowedKinds: ['agent', 'human'], requiresHuman: false, requiredEvidence: [evidence] });
const recorded = evidence => modes.map(mode => ({ mode, allowedRoles: ['lead-engineer', 'principal-engineer', 'human-owner'], allowedKinds: ['agent', 'human'], requiresHuman: false, requiredEvidence: [evidence] }));

export const groomingDecisionRules = Object.entries({
  'grooming-host-route': recorded('grooming_request'),
  'grooming-report-disposition': peReview('pe_report_review'),
  'grooming-remedy-selection': humanOnly('reviewed_grooming_report'),
  'grooming-remedy-approval': peReview('grooming_request'),
  'grooming-owner-approval': humanOnly('grooming_request'),
  'maintenance-admission': peReview('maintenance_contract'),
  'maintenance-host-route': recorded('maintenance_contract'),
}).flatMap(([type, rows]) => rows.map(row => ({ type, ...row })));
