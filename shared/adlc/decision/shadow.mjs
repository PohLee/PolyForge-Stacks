// Shadow comparison for P0-3. The legacy router keeps exclusive execution authority.
// This module only classifies how the new contract differs from it. It performs no I/O.
// Inputs are deep-frozen first, so any write to them throws and is reported as a defect.
import { decide, checkInvariants, coveringDelegationIds, riskOf, normalizeMode, deliveryActionKinds, nonDelegableActions, canonicalJson } from './contract.mjs';
import { classifyDecisionType, teamClasses } from './classes.mjs';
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
  findings: {
    ruleBasis: 'Plan 2.2 step 5: open blocking findings return to the responsible role before anyone is asked to commit.',
    affectedUsers: 'Runs that reach a commitment or a team decision while blocking findings are still open.',
    migration: 'Resolve the findings and re-verify only what changed. No user action is needed when the responsible role closes them.'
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

// Each expected difference must be justified by the input itself, not by what the contract claims. Every reason the
// contract can give is checked here against the input. A reason the input does not support is a defect, so a contract
// that refuses, waits or asks without cause cannot hide behind an expected-difference label. Tables are Maps, so a
// reason such as "constructor" never resolves to an inherited property.
const list = value => (Array.isArray(value) ? value : []);
const view = input => {
  const { decisionClass } = classifyDecisionType(input.decision?.type);
  let mode = null;
  try { mode = normalizeMode(input.mode); } catch { /* an invalid mode never matches a rule */ }
  const facts = input.facts && typeof input.facts === 'object' ? input.facts : {};
  return { input, decisionClass, mode, facts, risk: riskOf(input), kind: input.action?.kind, state: input.state ?? {},
    delegations: list(input.delegations),
    accepted: typeof input.accepted?.delegationId === 'string' && input.accepted.delegationId.trim().length > 0 ? input.accepted.delegationId : null,
    commitment: gated.has(decisionClass), team: teamClasses.includes(decisionClass) };
};
// The first limit that must refuse, in the order decide applies them.
const limit = v => (v.state.denied === true ? 'previously-denied' : v.state.held === true ? 'on-hold' : v.state.modeLock === true ? 'mode-locked'
  : list(v.input.project?.orgProhibitions).includes(v.kind) ? 'org-prohibited' : v.state.terminal === true ? 'budget-or-attempts-terminal' : null);
const evidenceGap = v => v.facts.evidenceComplete !== true;
const riskGap = v => v.risk === 'unknown';
const mismatch = v => deliveryActionKinds.includes(v.kind) && v.decisionClass !== 'g5-delivery';
const boundary = v => nonDelegableActions.includes(v.kind) || v.decisionClass === 'governance' || v.decisionClass === 'unclassified';
const needsSpecialist = v => v.risk === 'high' && v.facts.specialistEvidence !== true;
// True when nothing before step 5 should have stopped this input.
const reachesAuthority = v => !limit(v) && !evidenceGap(v) && !riskGap(v) && !mismatch(v) && !boundary(v);
// Open blocking findings return to the team before any commitment, specialist check or authority question.
const clear = v => reachesAuthority(v) && list(v.facts.blockingFindings).length === 0;

const askJustified = new Map([
  ['non-delegable', v => !limit(v) && !evidenceGap(v) && !riskGap(v) && !mismatch(v) && (nonDelegableActions.includes(v.kind) || v.decisionClass === 'governance')],
  ['unclassified-decision-type', v => !limit(v) && !evidenceGap(v) && !riskGap(v) && !mismatch(v) && !nonDelegableActions.includes(v.kind) && v.decisionClass === 'unclassified'],
  ['manual-mode-commitment', v => clear(v) && v.commitment && !needsSpecialist(v) && v.mode === 'manual'],
  ['outside-authorized-scope', v => clear(v) && v.commitment && !needsSpecialist(v) && v.mode !== 'manual' && v.facts.outOfScope === true],
  ['no-delegation', v => clear(v) && v.commitment && !needsSpecialist(v) && v.mode !== 'manual' && v.facts.outOfScope !== true &&
    v.input.phase !== 'execute' && v.delegations.length === 0],
  ['no-covering-delegation', v => clear(v) && v.commitment && !needsSpecialist(v) && v.mode !== 'manual' && v.facts.outOfScope !== true &&
    v.input.phase !== 'execute' && v.delegations.length > 0 && coveringDelegationIds(v.input).length === 0]
]);
const evidenceJustified = new Map([
  ['evidence-incomplete', v => !limit(v) && evidenceGap(v)],
  ['risk-unclassified', v => !limit(v) && !evidenceGap(v) && riskGap(v)],
  ['high-risk-needs-specialist-evidence', v => clear(v) && needsSpecialist(v) && (v.team || v.commitment)],
  ['blocking-findings', v => reachesAuthority(v) && (v.team || v.commitment) && list(v.facts.blockingFindings).length > 0]
]);
const refusalJustified = new Map([
  ...['previously-denied', 'on-hold', 'mode-locked', 'org-prohibited', 'budget-or-attempts-terminal'].map(reason => [reason, v => limit(v) === reason]),
  ['action-class-mismatch', v => !limit(v) && !evidenceGap(v) && !riskGap(v) && mismatch(v)],
  ['execution-needs-accepted-decision', v => clear(v) && v.commitment && !needsSpecialist(v) && v.mode !== 'manual' &&
    v.facts.outOfScope !== true && v.input.phase === 'execute' && !v.accepted],
  ['authority-no-longer-valid', v => clear(v) && v.commitment && !needsSpecialist(v) && v.mode !== 'manual' && v.facts.outOfScope !== true &&
    v.input.phase === 'execute' && Boolean(v.accepted) && !coveringDelegationIds(v.input).includes(v.accepted)]
]);
const removalReasons = new Map([['team', 'team-decision'], ['delegated-role', 'delegated-decision']]);
const justified = (table, reason, v) => table.has(reason) && table.get(reason)(v) === true;

export function classifyDifference(legacy, next, input) {
  const invariantProblems = checkInvariants(input, next);
  if (invariantProblems.length) return { kind: 'defect', reasons: invariantProblems };
  const v = view(input);
  const decisionClass = v.decisionClass;
  const legacyNone = legacy.decider === 'none';
  const reason = next.reasons?.[0];
  // Whatever the outcome, the class and risk it reports must be the ones the input implies.
  if (reason !== 'invalid-context' && (next.classification?.decisionClass !== decisionClass || next.classification?.risk !== v.risk)) {
    return { kind: 'defect', reasons: ['reported-class-or-risk-differs-from-input'] };
  }
  // A limit that applies must be the answer. Any other outcome means the contract skipped a refusal.
  if (limit(v) && !(['deny', 'stop'].includes(next.outcome) && reason === limit(v))) return { kind: 'defect', reasons: ['limit-skipped', limit(v), String(reason)] };
  if (next.outcome === 'proceed') {
    if (legacyNone) return { kind: 'defect', reasons: ['proceeds-where-legacy-has-no-rule'] };
    if (!removalReasons.has(next.decider) || reason !== removalReasons.get(next.decider)) return { kind: 'defect', reasons: ['proceed-reason-unexpected', String(next.decider), String(reason)] };
    if (!legacy.human) return { kind: 'equivalent', reasons: ['both-automatic'] };
    const basis = removalBasis[`${decisionClass}:${next.decider}`];
    if (!basis || !controlById(basis.controlId)) return { kind: 'unknown', reasons: [`no-removal-basis:${decisionClass}:${next.decider}`] };
    return { kind: 'expected-removal', reasons: ['human-step-replaced'], ...basis };
  }
  if (next.outcome === 'ask-user') {
    if (!justified(askJustified, reason, v)) return { kind: 'defect', reasons: ['unjustified-ask', String(reason)] };
    if (legacy.human || legacyNone) return { kind: 'equivalent', reasons: [legacyNone ? 'both-stop' : 'both-ask-person'] };
    if (!gated.has(decisionClass)) return { kind: 'unknown', reasons: [`no-tightening-basis:${decisionClass}`] };
    return { kind: 'expected-tightening', reasons: ['agent-decision-needs-delegation'], ...tighteningBasis.commitment };
  }
  if (next.outcome === 'wait-evidence' || next.outcome === 'internal-fix') {
    if (!justified(evidenceJustified, reason, v)) return { kind: 'defect', reasons: ['unjustified-gate', String(reason)] };
    return legacyNone ? { kind: 'equivalent', reasons: ['both-stop'] }
      : { kind: 'expected-tightening', reasons: [`new-gate:${next.outcome}`], ...(reason === 'blocking-findings' ? tighteningBasis.findings : tighteningBasis.evidence) };
  }
  if (next.outcome === 'deny' || next.outcome === 'stop') {
    if (reason === 'invalid-context') return { kind: 'defect', reasons: ['replay-input-invalid', ...next.reasons.slice(1)] };
    if (!justified(refusalJustified, reason, v)) return { kind: 'defect', reasons: ['unjustified-refusal', String(reason)] };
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
      // A replacement decider must agree with the reference contract. Any divergence is a defect, whatever the labels say.
      if (decideFn !== decide) {
        const reference = decide(clone(subject.input));
        const same = canonicalJson([next.outcome, next.decider, next.delegationId ?? null, next.reasons, next.classification]) ===
          canonicalJson([reference.outcome, reference.decider, reference.delegationId ?? null, reference.reasons, reference.classification]);
        if (!same) record.difference = { kind: 'defect', reasons: [...(record.difference.kind === 'defect' ? record.difference.reasons : []), 'decider-diverges-from-contract'] };
      }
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
