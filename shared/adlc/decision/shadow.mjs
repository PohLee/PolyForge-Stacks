// Shadow comparison for P0-3. The legacy router keeps exclusive execution authority.
// This module only classifies how the new contract differs from it. It performs no I/O.
// Inputs are deep-frozen first, so any write to them throws and is reported as a defect.
import { decide, checkInvariants, deliveryActionKinds } from './contract.mjs';
import { controlById } from './controls.mjs';

export const differenceKinds = Object.freeze(['equivalent', 'expected-removal', 'expected-tightening', 'defect', 'unknown']);

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}
const clone = value => deepFreeze(JSON.parse(JSON.stringify(value ?? null)));

// A removal is expected only when it names the proposed control it depends on and a test vector that exercises it.
const removalBasis = Object.freeze({
  'internal-process:team': { controlId: 'C-HUMAN-PROOF', vectorId: 'V-TEAM-INTERNAL' },
  'routine-engineering:team': { controlId: 'C-HUMAN-PROOF', vectorId: 'V-TEAM-ROUTINE' },
  'g1-commitment:delegated-role': { controlId: 'C-HUMAN-PROOF', vectorId: 'V-DELEGATED-G1' },
  'g2-behavior:delegated-role': { controlId: 'C-HUMAN-PROOF', vectorId: 'V-DELEGATED-G2' },
  'g3-visual:delegated-role': { controlId: 'C-HUMAN-PROOF', vectorId: 'V-DELEGATED-G3' },
  'g4-architecture:delegated-role': { controlId: 'C-HUMAN-PROOF', vectorId: 'V-DELEGATED-G4' },
  'g5-delivery:delegated-role': { controlId: 'C-HUMAN-PROOF', vectorId: 'V-DELEGATED-G5' }
});

// A tightening is expected only when it cites the rule that causes it, who is affected and how they migrate.
const tighteningBasis = Object.freeze({
  commitment: {
    ruleBasis: 'Plan 2.1: commitments need an explicit delegation. Without one the decision goes to the authority holder.',
    affectedUsers: 'Assisted and Autonomous projects whose current rules let an agent role settle this decision type.',
    migration: 'Issue a task or project delegation (P1-1) before the new path is enabled. The legacy path keeps running until then.'
  },
  evidence: {
    ruleBasis: 'Plan 2.2 step 2: a missing or unverifiable fact waits for evidence and never becomes a click or a pass.',
    affectedUsers: 'Runs that proceed today with incomplete evidence.',
    migration: 'Supply the missing evidence. No user action is needed when collection is automatic.'
  },
  refusal: {
    ruleBasis: 'Plan 2.2 step 1 and 4: held, denied, prohibited or terminal state is final until the authority reopens it.',
    affectedUsers: 'Runs that were previously restarted automatically.',
    migration: 'The authority holder reopens the decision explicitly.'
  }
});

const gated = new Set(['g1-commitment', 'g2-behavior', 'g3-visual', 'g4-architecture', 'g5-delivery']);

// Each expected difference must be justified by the input itself, not by what the contract claims. A reason the
// input does not support is a defect, so a contract that refuses or waits without cause cannot hide as a tightening.
const askUserReasons = new Set(['no-delegation', 'no-covering-delegation', 'manual-mode-commitment', 'outside-authorized-scope']);
const evidenceJustified = {
  'evidence-incomplete': input => input.facts?.evidenceComplete !== true,
  'risk-unclassified': input => !['low', 'medium', 'high'].includes(input.risk?.level),
  'high-risk-needs-specialist-evidence': input => input.risk?.level === 'high' && input.facts?.specialistEvidence !== true,
  'blocking-findings': input => Array.isArray(input.facts?.blockingFindings) && input.facts.blockingFindings.length > 0
};
const refusalJustified = {
  'previously-denied': input => input.state?.denied === true,
  'on-hold': input => input.state?.held === true,
  'mode-locked': input => input.state?.modeLock === true,
  'org-prohibited': input => Array.isArray(input.project?.orgProhibitions) && input.project.orgProhibitions.includes(input.action?.kind),
  'budget-or-attempts-terminal': input => input.state?.terminal === true,
  'authority-no-longer-valid': input => input.phase === 'execute' && Array.isArray(input.delegations) && input.delegations.length > 0,
  'action-class-mismatch': input => deliveryActionKinds.includes(input.action?.kind)
};
const removalReasons = { team: 'team-decision', 'delegated-role': 'delegated-decision' };

export function classifyDifference(legacy, next, input) {
  const invariantProblems = checkInvariants(input, next);
  if (invariantProblems.length) return { kind: 'defect', reasons: invariantProblems };
  const decisionClass = next.classification.decisionClass;
  const legacyNone = legacy.decider === 'none';
  if (next.outcome === 'proceed') {
    if (legacyNone) return { kind: 'defect', reasons: ['proceeds-where-legacy-has-no-rule'] };
    if (!legacy.human) return { kind: 'equivalent', reasons: ['both-automatic'] };
    const basis = removalBasis[`${decisionClass}:${next.decider}`];
    if (!basis || !controlById(basis.controlId)) return { kind: 'unknown', reasons: [`no-removal-basis:${decisionClass}:${next.decider}`] };
    if (next.reasons[0] !== removalReasons[next.decider]) return { kind: 'defect', reasons: ['removal-reason-unexpected', String(next.reasons[0])] };
    return { kind: 'expected-removal', reasons: ['human-step-replaced'], ...basis };
  }
  if (next.outcome === 'ask-user') {
    if (legacy.human || legacyNone) return { kind: 'equivalent', reasons: [legacyNone ? 'both-stop' : 'both-ask-person'] };
    if (!gated.has(decisionClass)) return { kind: 'unknown', reasons: [`no-tightening-basis:${decisionClass}`] };
    if (!askUserReasons.has(next.reasons[0])) return { kind: 'defect', reasons: ['ask-user-reason-unexpected', String(next.reasons[0])] };
    return { kind: 'expected-tightening', reasons: ['agent-decision-needs-delegation'], ...tighteningBasis.commitment };
  }
  if (next.outcome === 'wait-evidence' || next.outcome === 'internal-fix') {
    const reason = next.reasons[0];
    if (!evidenceJustified[reason]?.(input)) return { kind: 'defect', reasons: ['unjustified-gate', String(reason)] };
    return legacyNone ? { kind: 'equivalent', reasons: ['both-stop'] }
      : { kind: 'expected-tightening', reasons: [`new-gate:${next.outcome}`], ...tighteningBasis.evidence };
  }
  if (next.outcome === 'deny' || next.outcome === 'stop') {
    if (next.reasons[0] === 'invalid-context') return { kind: 'defect', reasons: ['replay-input-invalid', ...next.reasons.slice(1)] };
    if (!refusalJustified[next.reasons[0]]?.(input)) return { kind: 'defect', reasons: ['unjustified-refusal', String(next.reasons[0])] };
    return legacyNone ? { kind: 'equivalent', reasons: ['both-stop'] }
      : { kind: 'expected-tightening', reasons: [`new-refusal:${next.outcome}`], ...tighteningBasis.refusal };
  }
  return { kind: 'unknown', reasons: [`unhandled-outcome:${next.outcome}`] };
}

/**
 * Replay subjects through both routers. subject: { id, host, graph, node, mode, approvalMode, legacy, input }.
 * `legacy` is already computed by the host's frozen legacy router. sink, if given, receives each record.
 */
export function runShadow(subjects, { sink, decideFn = decide } = {}) {
  const records = [];
  for (const subject of subjects) {
    let record;
    try {
      const legacy = clone(subject.legacy), input = clone(subject.input);
      const next = decideFn(input);
      record = { id: subject.id, host: subject.host, graph: subject.graph, node: subject.node, mode: subject.mode,
        approvalMode: subject.approvalMode ?? null, profile: subject.profile ?? null, decisionType: subject.input?.decision?.type,
        legacy: { route: legacy.route, human: legacy.human, decider: legacy.decider },
        next: { outcome: next.outcome, decider: next.decider, reasons: next.reasons, decisionClass: next.classification.decisionClass },
        difference: classifyDifference(legacy, next, input) };
    } catch (error) {
      record = { id: subject.id, host: subject.host, graph: subject.graph, node: subject.node, mode: subject.mode,
        difference: { kind: 'defect', reasons: [`shadow-threw:${error.message}`] } };
    }
    records.push(record);
    if (sink) sink(record);
  }
  return { records, summary: summarize(records) };
}

export function summarize(records) {
  const counts = Object.fromEntries(differenceKinds.map(kind => [kind, 0]));
  for (const record of records) counts[record.difference.kind]++;
  return { total: records.length, counts, exitCriteria: { unknownIsZero: counts.unknown === 0, defectIsZero: counts.defect === 0 } };
}

/**
 * Compare two hosts' conclusions for equal inputs. Coverage must be one to one: a missing, extra or duplicate
 * subject, or a record from a failed subject, is reported as a mismatch rather than skipped.
 */
export function compareHosts(portableRecords, graphRecords) {
  const key = record => `${record.graph}|${record.node}|${record.mode}|${record.profile}`;
  const index = records => {
    const map = new Map(), duplicates = [];
    for (const record of records) {
      const id = key(record);
      if (map.has(id)) duplicates.push(id); else map.set(id, record);
    }
    return { map, duplicates };
  };
  const portable = index(portableRecords), graph = index(graphRecords);
  const mismatches = [
    ...portable.duplicates.map(id => ({ key: id, problem: 'duplicate-portable-subject' })),
    ...graph.duplicates.map(id => ({ key: id, problem: 'duplicate-graph-subject' }))
  ];
  for (const [id, record] of portable.map) {
    const peer = graph.map.get(id);
    if (!peer) { mismatches.push({ key: id, problem: 'missing-in-graph' }); continue; }
    if (!record.next || !peer.next) { mismatches.push({ key: id, problem: 'record-without-conclusion' }); continue; }
    if (record.next.outcome !== peer.next.outcome || record.next.decider !== peer.next.decider) {
      mismatches.push({ key: id, problem: 'conclusion-differs', portable: record.next, graph: peer.next });
    }
  }
  for (const id of graph.map.keys()) if (!portable.map.has(id)) mismatches.push({ key: id, problem: 'missing-in-portable' });
  return mismatches;
}
