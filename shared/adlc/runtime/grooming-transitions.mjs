import {
  GROOMING_WORKFLOW, MAINTENANCE_WORKFLOW, requireThat, present, isObject, groomingDigest, decisionExpiry, expired, time,
  checkIndependent, stableJson, resolveGroomingSettings,
} from './grooming-policy.mjs';
import {
  validateGroomingRequest, checkGroomingSubmission, checkGroomingDecision, groomingArtifactValidators,
  humanPeReviewRequired, handoffSourceEventId, selectedBatchIds,
} from './grooming-contracts.mjs';
import { foldLedger, preventionCandidates, countPatternOccurrences, occurrenceFingerprint } from './grooming-ledger.mjs';
import {
  validateGroomingHandoff, validateMaintenanceContract, checkMaintenanceCandidate, requireGroomingCapability, isStandaloneMaintenance,
  validateStandaloneMaintenanceContract, checkContractInventory, checkStandaloneChangeEvidence, checkStandaloneAdmissionDecision, STANDALONE_MAINTENANCE,
  groomingCapabilityActive,
} from './grooming-delivery.mjs';

// Host-neutral transition checks. Portable and the Graph Host API both build a run adapter
// with groomingRunAdapter and call checkGroomingTransition before applying a transition and
// groomingLedgerEvents after it has been persisted.

export const isGroomingGraph = graphId => graphId === GROOMING_WORKFLOW || graphId === MAINTENANCE_WORKFLOW;
// Gate decisions downstream of approve-remedy belong to the current approval cycle only.
const cycleNodes = new Set(['route-remedy', 'owner-approval', 'revalidate-approval']);

/**
 * decisions: ordered list of { id, nodeId, outcome, actor, session, kind, roles, grooming }.
 * authors: nodeId -> { id, session } of the latest accepted submission.
 */
export function groomingRunAdapter({ graphId, input, artifacts, authors, decisions, mode, now, runId }) {
  const ordered = [...decisions];
  const lastIndex = nodeId => ordered.findLastIndex(d => d.nodeId === nodeId);
  return {
    graphId, runId, mode, now,
    request: () => validateGroomingRequest(input.grooming_request),
    rawInput: input,
    artifact: kind => artifacts(kind),
    author: nodeId => authors(nodeId),
    decision(nodeId) {
      const index = lastIndex(nodeId);
      if (index < 0) return undefined;
      if (cycleNodes.has(nodeId) && index < lastIndex('approve-remedy')) return undefined;
      return ordered[index];
    },
    decisions: ordered,
  };
}

function maintenanceHandoff(run) {
  return validateGroomingHandoff(run.rawInput.grooming_handoff);
}

/** Validate one transition. `capabilities` lists the host capabilities that are enabled. */
export function checkGroomingTransition(run, { action, nodeId, outcome, artifacts = {}, actor, decision, ledger, capabilities = {}, evidence = {} }) {
  if (run.graphId === GROOMING_WORKFLOW) {
    if (action === 'start') {
      const request = run.request();
      requireThat(ledger && ledger.projectId === request.projectId && ledger.repository === request.repository,
        'Start requires the current project grooming ledger');
      const previous = foldLedger(ledger).settings.at(-1);
      requireThat(stableJson(resolveGroomingSettings(previous?.to)) === stableJson(request.settingsAuthority.from),
        'previousSettings must match the latest approved project settings');
      if (request.settingsAuthority.changed.length) {
        requireThat(request.settingsChange.decisions.pe.actor !== actor?.id, 'The starter cannot approve their own settings');
        requireThat(time(request.settingsChange.effectiveAt, 'effectiveAt') <= time(run.now, 'now'), 'Settings are not effective yet');
      }
      if (request.linkedReport) requireThat(groomingCapabilityActive(capabilities, 'grooming-remediation'), 'grooming_capability_missing: linked remediation requires the grooming-remediation capability to be active (an activation resolved by the grooming policy)');
      return request;
    }
    if (action === 'submit') {
      for (const [kind, value] of Object.entries(artifacts)) if (groomingArtifactValidators[kind]) groomingArtifactValidators[kind](value);
      if (nodeId === 'prevent-recurrence') checkPreventionAgainstLedger(run, artifacts.prevention_proposals, ledger);
      if (nodeId === 'load-linked-report') requireThat(ledger && artifacts.linked_selection.ledgerRevision === ledger.revision, 'Load the current ledger revision before using prior decisions');
      return checkGroomingSubmission(run, nodeId, artifacts, actor, nodeId === 'confirm' && ledger ? foldLedger(ledger).observations : undefined);
    }
    if (action === 'decide') {
      if (['select-remedies', 'approve-remedy', 'route-remedy', 'owner-approval', 'revalidate-approval'].includes(nodeId))
        requireThat(groomingCapabilityActive(capabilities, 'grooming-remediation'), 'grooming_capability_missing: remediation requires the grooming-remediation capability to be active (an activation resolved by the grooming policy)');
      return checkGroomingDecision(run, nodeId, outcome, decision);
    }
    return true;
  }
  if (run.graphId === MAINTENANCE_WORKFLOW) {
    const handoff = maintenanceHandoff(run);
    if (action === 'start') {
      checkHandoffCurrent(handoff, run.now);
      return handoff;
    }
    const authors = ['prepare-maintenance', 'implement-maintenance'].map(id => run.author(id));
    // Standalone admission is selected by the contract itself and needs its own capability and
    // trusted evidence. `evidence.standalone` carries only host-verified observations.
    const standalone = isStandaloneMaintenance(action === 'submit' && nodeId === 'prepare-maintenance' ? artifacts.maintenance_contract : run.artifact('maintenance_contract'));
    const observed = evidence.standalone ?? {};
    const scope = { projectId: handoff.origin.projectId, repository: handoff.origin.repository, now: run.now, maxAgeHours: observed.maxAgeHours };
    if (standalone && (action !== 'decide' || (nodeId === 'admit-maintenance' && outcome === 'admit')))
      requireGroomingCapability(capabilities, STANDALONE_MAINTENANCE.capability);
    if (action === 'submit' && nodeId === 'prepare-maintenance')
      return standalone ? validateStandaloneMaintenanceContract(artifacts.maintenance_contract, handoff) : validateMaintenanceContract(artifacts.maintenance_contract, handoff);
    if (action === 'submit' && nodeId === 'implement-maintenance') {
      const contract = run.artifact('maintenance_contract');
      const admission = run.decision('admit-maintenance');
      requireThat(admission?.outcome === 'admit' && artifacts.maintenance_candidate.admissionReceipt === admission.id, 'Implementation must cite the admission receipt');
      requireThat(artifacts.maintenance_candidate.contractDigest === groomingDigest(contract), 'Implementation must bind the exact admitted contract digest');
      const candidate = checkMaintenanceCandidate(artifacts.maintenance_candidate, contract);
      if (standalone) {
        // Implementation enforces the PE's standalone admission and the observed actual diff.
        validateStandaloneMaintenanceContract(contract, handoff);
        requireThat(admission.grooming?.standalone?.kind === STANDALONE_MAINTENANCE.kind, 'The PE did not admit this contract on the standalone path');
        checkIndependent({ id: admission.actor, session: admission.session }, [actor], 'Maintenance admission');
        const member = handoff.delivery.deliveryGroupMembers[0];
        requireThat(candidate.repository === member.repository && Number.isSafeInteger(candidate.pullNumber) && candidate.pullNumber > 0 &&
          (member.pullNumber === undefined || candidate.pullNumber === member.pullNumber), 'The maintenance candidate must name the approved delivery member pull request');
        checkStandaloneChangeEvidence(observed.change, { ...scope, candidate, contract });
      }
      return candidate;
    }
    if (action === 'decide' && nodeId === 'admit-maintenance') {
      checkIndependent(decision.actor, authors, 'Maintenance admission');
      if (handoff.origin.humanPeReviewRequired) requireThat(decision.actor.kind === 'human', 'Manual grooming origin requires a human PE admission');
      if (outcome === 'admit') {
        checkHandoffCurrent(handoff, run.now);
        const contract = standalone ? validateStandaloneMaintenanceContract(run.artifact('maintenance_contract'), handoff)
          : validateMaintenanceContract(run.artifact('maintenance_contract'), handoff);
        requireThat(decision.grooming?.contractDigest === groomingDigest(contract), 'Admission binds the exact contract digest');
        if (standalone) {
          requireThat((decision.actor.roles ?? []).includes('principal-engineer'), 'Standalone maintenance needs a principal engineer admission');
          const inventory = checkContractInventory(observed.applicability, { ...scope, commitSha: contract.baselineSha, purpose: 'standalone admission' });
          checkStandaloneAdmissionDecision(decision, inventory);
        } else requireThat(decision.grooming?.standalone === undefined, 'Only a standalone maintenance contract can be admitted on the standalone path');
      }
      return true;
    }
    if (action === 'decide' && nodeId === 'verify-maintenance') {
      const supported = groomingCapabilityActive(capabilities, 'maintenance-admission') && (!standalone || groomingCapabilityActive(capabilities, STANDALONE_MAINTENANCE.capability));
      requireThat(outcome === (supported ? 'verification-requested' : 'held'),
        supported ? 'Request verification for the admitted candidate' : 'maintenance_admission_unsupported: this host does not declare ' +
          (standalone ? 'standalone-maintenance-admission' : 'maintenance-admission') + ', so verification cannot accept a host-verified maintenance receipt. Hold the item.');
      if (supported) requireThat(present(decision.grooming?.verificationRunRef), 'Record the receiving verification run');
      return true;
    }
    return true;
  }
  return true;
}

function checkHandoffCurrent(handoff, now) {
  for (const d of handoff.authority.decisions)
    requireThat(!expired(d.expiresAt, now) && !d.revoked, 'Grooming decision ' + d.id + ' expired or was revoked. Renew it before resuming.');
}

/** Counts in the proposals must equal the ledger, and every qualifying pattern gets a proposal. */
export function checkPreventionAgainstLedger(run, proposals, ledger) {
  requireThat(ledger, 'grooming_ledger_unavailable: prevention needs the project ledger');
  requireThat(proposals.ledgerRevision === ledger.revision, 'Recompute counts against ledger revision ' + ledger.revision);
  const state = foldLedger(ledger);
  const settings = run.request().settings;
  for (const p of proposals.patterns) {
    requireThat(p.count === countPatternOccurrences(state.occurrences, p.patternId), 'Ledger count differs for ' + p.patternId);
    // Each listed occurrence must be the ledger's record of it, so counts cannot be padded
    // with invented fingerprints or with a confirmation the ledger does not hold.
    for (const o of p.occurrences) {
      const stored = state.occurrences[o.fingerprint];
      requireThat(stored && stored.patternId === p.patternId && stored.peConfirmed === o.peConfirmed && (stored.status ?? undefined) === (o.status ?? stored.status),
        'Occurrence ' + o.fingerprint + ' of ' + p.patternId + ' is not the ledger record');
    }
  }
  for (const c of preventionCandidates(state.occurrences, settings).filter(c => c.qualifies))
    requireThat(proposals.patterns.some(p => p.patternId === c.patternId && (p.proposal || present(p.activeRuleRef))),
      'Pattern ' + c.patternId + ' reached the threshold. Prepare and prove a proposal or cite the active rule.');
  return true;
}

/**
 * Ledger events implied by an applied transition. Event IDs are stable, so a replay or a
 * repair sync appends nothing new.
 */
export function groomingLedgerEvents(run, { action, nodeId, outcome, decisionId, attempt, at }) {
  if (run.graphId !== GROOMING_WORKFLOW) return [];
  const request = run.request();
  const id = suffix => [run.runId, nodeId ?? 'start', decisionId ?? attempt ?? 0, suffix].join(':');
  const base = type => ({ type, at });
  const events = [];
  if (action === 'start') {
    events.push({ ...base('run-link'), eventId: id('run'), record: { runId: run.runId, auditIntent: request.auditIntent, mode: run.mode,
      humanPeReviewRequired: humanPeReviewRequired(request, run.mode), scope: request.scope, baselineSha: request.baselineSha,
      source: request.source ?? { kind: 'on-demand' }, linkedReport: request.linkedReport ? { runId: request.linkedReport.runId, reportDigest: request.linkedReport.reportDigest } : undefined } });
    if (request.settingsAuthority.changed.length)
      events.push({ ...base('settings-change'), eventId: id('settings'), record: { ...request.settingsChange, runId: run.runId } });
    return events;
  }
  if (action === 'decide' && nodeId === 'report-disposition' && outcome === 'continue') {
    const review = run.artifact('pe_report_review'), report = run.artifact('grooming_report'), confirmation = run.artifact('grooming_confirmation');
    for (const d of review.findingDecisions) {
      const finding = report.findings.find(f => f.id === d.findingId);
      const status = { confirm: 'confirmed', reject: 'rejected', return: 'returned', unresolved: 'unresolved' }[d.decision];
      events.push({ ...base('finding-recorded'), eventId: id('finding:' + d.findingId), findingId: d.findingId,
        record: { runId: run.runId, status, category: finding?.category, priority: finding?.priority, owner: 'lead-engineer', baselineSha: request.baselineSha,
          reportDigest: groomingDigest(report), symbols: finding?.symbols ?? [], decision: { by: decisionId, reason: d.reason } } });
    }
    // Repeated diagnostics of one occurrence count once: one event per fingerprint, confirmed
    // when the PE confirmed any of them and a false positive only when every one was rejected.
    const byFingerprint = new Map();
    for (const d of review.findingDecisions) {
      const occurrence = report.findings.find(f => f.id === d.findingId)?.occurrence;
      if (!occurrence) continue;
      const fingerprint = occurrenceFingerprint({ repository: request.repository, ...occurrence });
      const row = byFingerprint.get(fingerprint) ?? { occurrence, findingIds: [], decisions: [] };
      row.findingIds.push(d.findingId); row.decisions.push(d.decision);
      byFingerprint.set(fingerprint, row);
    }
    for (const [fingerprint, { occurrence, findingIds, decisions }] of byFingerprint) {
      const confirmed = decisions.includes('confirm');
      const status = confirmed ? 'confirmed' : decisions.every(x => x === 'reject') ? 'false-positive' : 'unresolved';
      events.push({ ...base('occurrence'), eventId: id('occurrence:' + fingerprint), fingerprint,
        record: { patternId: occurrence.patternId, findingId: findingIds[0], findingIds, runId: run.runId, peConfirmed: confirmed, status,
          language: occurrence.language, sourceFingerprint: occurrence.sourceFingerprint } });
    }
    for (const o of confirmation.observing)
      events.push({ ...base('observation'), eventId: id('observation:' + o.id), symbolId: o.symbolId ?? o.id,
        record: { status: 'observing', observedFrom: o.observedFrom, eligibleAt: o.eligibleAt, nextReviewAt: o.nextReviewAt, runId: run.runId } });
    for (const p of confirmation.protected)
      events.push({ ...base('observation'), eventId: id('protected:' + p.id), symbolId: p.symbolId ?? p.id,
        record: { status: 'protected', owner: p.owner, nextReviewAt: p.reviewAt, releaseCondition: p.releaseCondition, runId: run.runId } });
    for (const r of report.incidentReferrals)
      events.push({ ...base('incident-referral'), eventId: id('incident:' + r.findingId), record: { ...r, runId: run.runId } });
    for (const d of review.findingDecisions.filter(d => d.decision === 'return'))
      events.push({ ...base('return'), eventId: id('return:' + d.findingId), record: { itemId: d.findingId, type: 'return', reason: d.returnReason, runId: run.runId } });
  }
  if (action === 'decide' && ['approve-remedy', 'owner-approval'].includes(nodeId)) {
    const decision = run.decision(nodeId);
    for (const b of decision?.grooming?.batches ?? []) {
      const kind = nodeId === 'owner-approval' ? 'owner' : 'remedy';
      const expiresAt = b.decision === 'approve' ? decisionExpiry({ kind: 'remedy', issuedAt: b.issuedAt }, request.settings) : undefined;
      events.push({ ...base('decision-recorded'), eventId: id('batch:' + b.batchId), decision: { id: decisionId + ':' + b.batchId, kind, batchId: b.batchId,
        decision: b.decision, subjectDigest: b.subjectDigest, issuedAt: b.issuedAt, expiresAt, actor: decision.actor, runId: run.runId, reason: b.reason,
        owner: b.owner, revisitCondition: b.revisitCondition ?? b.resumeCondition } });
      if (b.decision === 'revise' || b.decision === 'redesign')
        events.push({ ...base('return'), eventId: id('return:' + b.batchId), record: { itemId: b.batchId, type: 'return', reason: b.returnReason ?? 'redesign-other', runId: run.runId } });
    }
  }
  if (action === 'decide' && nodeId === 'revalidate-approval') {
    for (const r of run.decision(nodeId)?.grooming?.revalidations ?? [])
      events.push({ ...base('revalidation'), eventId: id('revalidation:' + r.batchId), record: { batchId: r.batchId, outcome: r.outcome, facts: r.facts, runId: run.runId, decisionId } });
  }
  if (action === 'submit' && nodeId === 'handoff') {
    for (const u of run.artifact('grooming_handoffs').units) {
      if (!['handed-off', 'pending'].includes(u.status)) {
        events.push({ ...base('decision-recorded'), eventId: id('disposition:' + u.batchId), decision: { id: run.runId + ':' + u.batchId + ':' + u.status, kind: 'disposition',
          batchId: u.batchId, decision: u.status, owner: u.owner, reason: u.reason, resumeCondition: u.resumeCondition, runId: run.runId } });
        continue;
      }
      // The work reference is keyed by the stable source event, so a retried handoff reuses the item.
      const proposals = run.artifact('prevention_proposals') ?? run.artifact('linked_selection')?.preventionProposals;
      const rules = proposals?.patterns.filter(p => p.proposal && u.handoff.origin.subjectIds.includes(p.patternId))
        .map(p => ({ patternId: p.patternId, ruleId: p.proposal.ruleId }));
      const prevention = rules?.length ? { rules, proposalsDigest: groomingDigest(proposals),
        humanPeReviewRequired: u.handoff.origin.humanPeReviewRequired, risk: u.handoff.risk.effective,
        decisions: u.handoff.authority.decisions } : undefined;
      events.push({ ...base('handoff'), eventId: 'handoff:' + u.sourceEventId, workRef: u.sourceEventId,
        record: { batchId: u.batchId, destination: u.destination, starterRole: u.starterRole, workItem: u.workRef,
          ...(prevention && { prevention }) } });
      if (u.receipt) events.push({ ...base('handoff-receipt'), eventId: 'handoff-receipt:' + u.sourceEventId + ':' + (u.receipt.runId ?? u.receipt.ref),
        workRef: u.sourceEventId, receipt: u.receipt });
    }
  }
  return events;
}

export { selectedBatchIds, handoffSourceEventId, time, stableJson, isObject };
