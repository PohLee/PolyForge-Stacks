// Lifecycle decision contract v1 (P0-2). Pure functions only: no clock, no I/O, no
// mutation of the input. Both hosts feed it local facts and execute the outcome.
// This contract is observed in shadow mode (P0-3). It does not yet grant authority.
import { createHash } from 'node:crypto';
import { classifyDecisionType, commitmentClasses, teamClasses } from './classes.mjs';

export const DECISION_CONTRACT_VERSION = 1;
export const supportedContractVersions = Object.freeze([1]);
export const modes = Object.freeze(['manual', 'assisted', 'autonomous']);
export const riskLevels = Object.freeze(['low', 'medium', 'high']);
export const outcomes = Object.freeze(['proceed', 'internal-fix', 'wait-evidence', 'ask-user', 'deny', 'stop']);
// Actions that no delegation can cover. A person with the matching authority decides each one personally.
export const nonDelegableActions = Object.freeze([
  'payment', 'grant-permission', 'expand-permission', 'destructive-production',
  'unverified-baseline-claim', 'change-governance', 'approve-control-exception'
]);
// Side effects that deliver or publish a candidate. They belong to g5-delivery decisions only.
export const deliveryActionKinds = Object.freeze(['merge', 'release', 'deploy', 'deploy-production', 'publish', 'accept-candidate']);
// Default ceiling when a delegation names none. Absence of a delegation never creates authority.
export const defaultRiskCeiling = 'low';

const rank = level => riskLevels.indexOf(level);
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.trim().length > 0;
const identifier = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const list = value => (Array.isArray(value) ? value : []);

export function normalizeMode(value) {
  const mode = value === 'full-auto' ? 'autonomous' : value;
  if (!modes.includes(mode)) throw new Error(`Unknown automation mode: ${String(value)}`);
  return mode;
}

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (plain(value)) {
    return `{${Object.keys(value).filter(key => value[key] !== undefined).sort()
      .map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export const digestOf = value => `sha256:${createHash('sha256').update(canonicalJson(value)).digest('hex')}`;

const timeOf = value => (typeof value === 'number' ? value : Date.parse(value));

function matchesObject(delegation, action) {
  const bound = delegation.boundTo ?? {};
  if (bound.target !== undefined && bound.target !== action.target) return 'target-mismatch';
  if (bound.environment !== undefined && bound.environment !== action.environment) return 'environment-mismatch';
  if (bound.candidateSha !== undefined && bound.candidateSha !== action.candidate?.sha) return 'candidate-changed';
  if (bound.decisionVersion !== undefined && bound.decisionVersion !== action.decisionVersion) return 'decision-version-changed';
  return null;
}

/** Return why a delegation cannot cover the action, or null when it can. */
export function delegationRejection(delegation, ctx) {
  const { mode, workItem, project, action, now, revoked, decisionType, risk, decisionClass } = ctx;
  if (!plain(delegation) || !text(delegation.id)) return 'malformed';
  if (delegation.humanIssued !== true) return 'not-human-issued';
  if (!text(delegation.issuer?.id) || !text(delegation.issuer?.authorityRef)) return 'issuer-unverified';
  // When the host reports a revocation version, a grant that does not carry a version at least that new is treated as revoked.
  if (revoked.has(delegation.id) || (Number.isInteger(ctx.revocationVersion) &&
      !(Number.isInteger(delegation.revocationVersion) && delegation.revocationVersion >= ctx.revocationVersion))) return 'revoked';
  const issued = timeOf(delegation.issuedAt), expires = timeOf(delegation.expiresAt);
  if (!Number.isFinite(issued) || !Number.isFinite(expires)) return 'no-validity-window';
  if (now < issued) return 'not-yet-valid';
  if (now >= expires) return 'expired';
  if (delegation.projectId !== project.id) return 'project-mismatch';
  if (mode === 'assisted' && !(delegation.scope === 'task' && delegation.workItemId === workItem.id)) {
    return delegation.scope === 'task' ? 'work-item-mismatch' : 'assisted-requires-task-scope';
  }
  if (!['task', 'project'].includes(delegation.scope)) return 'invalid-scope';
  if (delegation.scope === 'task' && delegation.workItemId !== workItem.id) return 'work-item-mismatch';
  const forbidden = list(delegation.forbiddenActions);
  if (forbidden.includes(action.kind)) return 'action-forbidden';
  const allowedClasses = list(delegation.allowedClasses), allowedTypes = list(delegation.allowedDecisionTypes);
  if (!allowedClasses.includes(decisionClass) && !allowedTypes.includes(decisionType)) return 'class-not-covered';
  // Every class needs the action named. A grant for one action never covers another side effect.
  if (!list(delegation.allowedActions).includes(action.kind)) return 'action-not-covered';
  if (list(delegation.environments).length && !list(delegation.environments).includes(action.environment)) return 'environment-not-covered';
  if (nonDelegableActions.includes(action.kind)) return 'non-delegable';
  const ceiling = delegation.riskCeiling ?? defaultRiskCeiling;
  if (rank(ceiling) < 0 || rank(risk) > rank(ceiling)) return 'risk-exceeds-delegation';
  // Deliveries and exact (high risk) grants must name the object they cover. An empty binding covers nothing.
  const needsBinding = decisionClass === 'g5-delivery' || delegation.exact === true;
  if (needsBinding) {
    const bound = delegation.boundTo ?? {};
    if (!text(bound.target) || !text(bound.candidateSha) || (decisionClass === 'g5-delivery' && !text(bound.environment))) return 'binding-incomplete';
  }
  const mismatch = matchesObject(delegation, action);
  if (mismatch) return mismatch;
  if (rank(risk) === rank('high') && delegation.exact !== true) return 'high-risk-needs-exact-decision';
  if (delegation.quota && !(delegation.quota.remaining > 0)) return 'quota-exhausted';
  return null;
}

function result(base, ctx, extra = {}) {
  const out = {
    contractVersion: DECISION_CONTRACT_VERSION,
    outcome: base.outcome,
    decider: base.decider ?? 'none',
    reasons: base.reasons,
    delegationId: base.delegationId ?? null,
    suspends: base.suspends ?? null,
    nextStep: base.nextStep,
    resumeWhen: base.resumeWhen ?? null,
    interruptions: base.outcome === 'ask-user' ? 1 : 0,
    classification: { decisionClass: ctx.decisionClass, stage: ctx.stage, risk: ctx.risk },
    policyVersion: ctx.project?.policyVersion ?? null,
    ...extra
  };
  return out;
}

function invalid(reason) {
  return { contractVersion: DECISION_CONTRACT_VERSION, outcome: 'deny', decider: 'none', reasons: ['invalid-context', reason],
    delegationId: null, suspends: 'action', nextStep: 'Repair the decision context before retrying.', resumeWhen: 'context-valid',
    interruptions: 0, classification: { decisionClass: null, stage: null, risk: null }, policyVersion: null };
}

/**
 * Decide who may settle a decision. Follows the section 2.2 order:
 * context, verifiable facts, risk, intersection of limits, then authority.
 */
export function decide(input) {
  if (!plain(input)) return invalid('input-not-object');
  if (!supportedContractVersions.includes(input.contractVersion)) return invalid('unsupported-contract-version');
  let mode;
  try { mode = normalizeMode(input.mode); } catch { return invalid('unknown-mode'); }
  const phase = input.phase ?? 'decide';
  if (!['decide', 'execute'].includes(phase)) return invalid('unknown-phase');
  const { project, workItem, decision, action } = input;
  if (!plain(project) || !text(project.id)) return invalid('project-missing');
  if (!plain(workItem) || !text(workItem.id)) return invalid('work-item-missing');
  if (!plain(decision) || !text(decision.type)) return invalid('decision-type-missing');
  if (!plain(action) || !text(action.kind)) return invalid('action-missing');
  const delegations = list(input.delegations);
  if (delegations.length && !Number.isFinite(timeOf(input.now))) return invalid('clock-missing');
  // Two grants with one id make "which grant decided" ambiguous, so the request is refused.
  const ids = delegations.filter(item => plain(item) && text(item.id)).map(item => item.id);
  if (new Set(ids).size !== ids.length) return invalid('duplicate-delegation-id');
  if (input.revocationVersion !== undefined && !(Number.isInteger(input.revocationVersion) && input.revocationVersion >= 0)) return invalid('revocation-version-malformed');

  const { decisionClass, stage } = classifyDecisionType(decision.type);
  const given = input.risk?.level;
  const risk = riskLevels.includes(given) ? given : 'unknown';
  const ctx = { mode, project, workItem, action, decisionClass, stage, risk, decisionType: decision.type,
    now: timeOf(input.now), revoked: new Set(list(input.revokedDelegationIds)), revocationVersion: input.revocationVersion };
  const facts = plain(input.facts) ? input.facts : {};
  const say = (outcome, reasons, more = {}) => result({ outcome, reasons, ...more }, ctx);

  // Step 1: identity of the request, then explicit limits. Refusals outrank everything else.
  if (input.state?.denied === true) return say('deny', ['previously-denied'], { suspends: 'action', nextStep: 'Keep the denial. Ask the authority holder to reopen it.', resumeWhen: 'authority-reopens' });
  if (input.state?.held === true) return say('deny', ['on-hold'], { suspends: 'action', nextStep: 'Remain on hold. Do not restart automatically.', resumeWhen: 'authority-releases-hold' });
  // A mode lock means the pack declares no rule for this decision type in this mode. It is never lifted automatically.
  if (input.state?.modeLock === true) return say('deny', ['mode-locked'], { suspends: 'action', nextStep: 'Keep the lock. Start the work in a mode that has a rule for it.', resumeWhen: 'rule-published-for-mode' });
  if (list(project.orgProhibitions).includes(action.kind)) return say('deny', ['org-prohibited'], { suspends: 'action', nextStep: 'No individual decision can override an organization prohibition.' });
  if (input.state?.terminal === true) return say('stop', ['budget-or-attempts-terminal'], { suspends: 'branch', nextStep: 'Stop the loop and report the remaining problems once.', resumeWhen: 'owner-grants-bounded-extension' });

  // Step 2: a verifiable fact is never turned into a human click.
  if (facts.evidenceComplete !== true) {
    // Only identifier-shaped names reach the reasons. Free text never lands in an outcome or an audit entry.
    const missing = list(facts.missing).map(item => (typeof item === 'string' && identifier.test(item) ? `missing:${item}` : 'missing:unnamed'));
    return say('wait-evidence', ['evidence-incomplete', ...missing], { suspends: 'action',
      nextStep: 'Collect the missing evidence automatically. Assign a maintainer if collection fails.', resumeWhen: 'evidence-verified' });
  }

  // Step 3: risk. Unknown risk widens verification and never passes.
  if (risk === 'unknown') return say('wait-evidence', ['risk-unclassified'], { suspends: 'action',
    nextStep: 'Classify the impact by rule and widen verification.', resumeWhen: 'risk-classified' });

  // Step 4: the unconditional human boundary. A delivery side effect is never settled through a non-delivery decision type,
  // whatever that type's class is, so the mismatch is refused before the class-specific rules.
  if (deliveryActionKinds.includes(action.kind) && decisionClass !== 'g5-delivery') {
    return say('deny', ['action-class-mismatch'], { suspends: 'action',
      nextStep: 'Submit the delivery action under a delivery decision type.', resumeWhen: 'request-corrected' });
  }
  if (nonDelegableActions.includes(action.kind) || decisionClass === 'governance') {
    return say('ask-user', ['non-delegable'], { decider: 'owner-personal', suspends: 'action',
      nextStep: 'The person holding this authority decides personally.', resumeWhen: 'authority-holder-decides' });
  }

  if (decisionClass === 'unclassified') {
    return say('ask-user', ['unclassified-decision-type'], { decider: 'authority-holder', suspends: 'action',
      nextStep: 'Classify this decision type before any automatic handling.', resumeWhen: 'type-classified' });
  }

  // Step 5a: team-internal work.
  if (teamClasses.includes(decisionClass)) {
    if (list(facts.blockingFindings).length) return say('internal-fix', ['blocking-findings'], { decider: 'team',
      nextStep: 'Route the findings to the responsible role and re-verify only what changed.', resumeWhen: 'findings-closed' });
    if (risk === 'high' && facts.specialistEvidence !== true) return say('wait-evidence', ['high-risk-needs-specialist-evidence'],
      { suspends: 'action', nextStep: 'Complete the specialist verification before deciding.', resumeWhen: 'specialist-evidence-verified' });
    return say('proceed', ['team-decision'], { decider: 'team', nextStep: 'Continue.' });
  }

  // Step 5b: commitments and deliveries need an authority that covers this exact action.
  const known = commitmentClasses.includes(decisionClass) || decisionClass === 'g5-delivery';
  if (!known) return say('ask-user', ['unclassified-decision-type'], { decider: 'authority-holder', suspends: 'action' });
  // Open blocking findings go back to the team before anyone, human or delegated, is asked to commit.
  if (list(facts.blockingFindings).length) return say('internal-fix', ['blocking-findings'], { decider: 'team',
    nextStep: 'Route the findings to the responsible role and re-verify only what changed.', resumeWhen: 'findings-closed' });
  // High risk always needs specialist verification first, so a person is never asked to vouch for an unverified claim.
  if (risk === 'high' && facts.specialistEvidence !== true) {
    return say('wait-evidence', ['high-risk-needs-specialist-evidence'], { suspends: 'action',
      nextStep: 'Complete the specialist verification before deciding.', resumeWhen: 'specialist-evidence-verified' });
  }
  if (mode === 'manual') {
    return say('ask-user', ['manual-mode-commitment'], { decider: 'authority-holder', suspends: 'action',
      nextStep: 'Present one batched decision with options, a recommendation and the impact of waiting.', resumeWhen: 'authority-holder-decides' });
  }
  if (facts.outOfScope === true) {
    return say('ask-user', ['outside-authorized-scope'], { decider: 'authority-holder', suspends: 'action',
      nextStep: 'Suspend the affected action only and hand it to the authority holder.', resumeWhen: 'authority-holder-decides' });
  }
  // Execution runs under the grant that accepted the decision. Another grant never takes over silently.
  const accepted = text(input.accepted?.delegationId) ? input.accepted.delegationId : null;
  if (phase === 'execute' && !accepted) {
    return say('deny', ['execution-needs-accepted-decision'], { suspends: 'action',
      nextStep: 'Record the accepted decision and its grant before executing.', resumeWhen: 'decision-recorded' });
  }
  const rejections = [];
  for (const delegation of delegations) {
    const name = plain(delegation) && typeof delegation.id === 'string' && identifier.test(delegation.id) ? delegation.id : 'unnamed';
    const reason = delegationRejection(delegation, ctx) ?? (phase === 'execute' && delegation.id !== accepted ? 'not-the-accepted-grant' : null);
    if (!reason) {
      return say('proceed', ['delegated-decision'], { decider: 'delegated-role', delegationId: delegation.id,
        nextStep: phase === 'execute' ? 'Execute. Recheck state again immediately before the side effect.' : 'Continue and record the audit entry.' });
    }
    rejections.push(`${name}:${reason}`);
  }
  if (phase === 'execute') {
    return say('deny', ['authority-no-longer-valid', ...rejections], { suspends: 'action',
      nextStep: 'Block the pending action. Re-decide with current authority.', resumeWhen: 'new-authority-issued' });
  }
  return say('ask-user', [delegations.length ? 'no-covering-delegation' : 'no-delegation', ...rejections], {
    decider: 'authority-holder', suspends: 'action',
    nextStep: 'Present one decision with options, a recommendation and the impact of waiting.', resumeWhen: 'authority-holder-decides' });
}

function delegationContext(input, risk, decisionClass) {
  return { mode: normalizeMode(input.mode), workItem: input.workItem, project: input.project, action: input.action, now: timeOf(input.now),
    revoked: new Set(list(input.revokedDelegationIds)), revocationVersion: input.revocationVersion,
    decisionType: input.decision?.type, risk, decisionClass };
}

/** The risk level the contract acts on, derived from the input alone. */
export const riskOf = input => (riskLevels.includes(input?.risk?.level) ? input.risk.level : 'unknown');

/** Ids of the delegations that cover this input. Class and risk come from the input, never from a result. */
export function coveringDelegationIds(input) {
  const { decisionClass } = classifyDecisionType(input.decision?.type);
  const ctx = delegationContext(input, riskOf(input), decisionClass);
  return list(input.delegations).filter(item => plain(item) && !delegationRejection(item, ctx)).map(item => item.id);
}

/**
 * Invariants every outcome must satisfy, independent of the path that produced it. Class and risk are recomputed
 * from the input, so a result that misreports them is itself a problem.
 */
export function checkInvariants(input, out) {
  const problems = [];
  if (out.outcome !== 'proceed') return problems;
  const { decisionClass } = classifyDecisionType(input.decision?.type);
  const risk = riskOf(input);
  const facts = plain(input.facts) ? input.facts : {};
  if (out.classification?.decisionClass !== decisionClass) problems.push('reported-class-differs-from-input');
  if (out.classification?.risk !== risk) problems.push('reported-risk-differs-from-input');
  if (risk === 'unknown') problems.push('proceed-with-unknown-risk');
  if (facts.evidenceComplete !== true) problems.push('proceed-without-evidence');
  if (nonDelegableActions.includes(input.action?.kind)) problems.push('proceed-on-non-delegable-action');
  if (decisionClass === 'governance' || decisionClass === 'unclassified') problems.push(`proceed-on-${decisionClass}`);
  if (risk === 'high' && facts.specialistEvidence !== true) problems.push('proceed-at-high-risk-without-specialist-evidence');
  if (list(facts.blockingFindings).length) problems.push('proceed-with-blocking-findings');
  const commitment = commitmentClasses.includes(decisionClass) || decisionClass === 'g5-delivery';
  if (commitment) {
    if (!out.delegationId) problems.push('commitment-without-delegation');
    if (normalizeMode(input.mode) === 'manual') problems.push('commitment-proceeded-in-manual');
    if (facts.outOfScope === true) problems.push('commitment-proceeded-out-of-scope');
  }
  if (out.decider === 'team' && !teamClasses.includes(decisionClass)) problems.push('team-decider-outside-team-class');
  if (out.decider === 'delegated-role' && !out.delegationId) problems.push('delegated-role-without-delegation');
  if (input.state?.denied === true || input.state?.held === true || input.state?.modeLock === true || input.state?.terminal === true) problems.push('proceed-while-held-denied-locked-or-terminal');
  if (list(input.project?.orgProhibitions).includes(input.action?.kind)) problems.push('proceed-on-org-prohibited-action');
  if (deliveryActionKinds.includes(input.action?.kind) && decisionClass !== 'g5-delivery') problems.push('delivery-action-outside-delivery-class');
  if (out.delegationId) {
    // Re-verify the grant independently of the path that produced the outcome.
    const delegation = list(input.delegations).find(item => plain(item) && item.id === out.delegationId);
    if (!delegation) problems.push('delegation-not-in-input');
    else {
      const reason = delegationRejection(delegation, delegationContext(input, risk, decisionClass));
      if (reason) problems.push(`delegation-not-valid:${reason}`);
      if (input.phase === 'execute' && input.accepted?.delegationId !== out.delegationId) problems.push('execution-under-unaccepted-grant');
    }
  }
  return problems;
}

/**
 * Count votes for one decision version.
 * policy: { kind: 'single' | 'any' | 'joint', quorum, eligible: [voterIds] }
 * votes: [{ voter, vote: 'approve' | 'reject', seq, batch?, revoked? }]
 * Same batch with approve and reject: reject wins. Votes after a terminal state never count.
 */
export function tallyVotes(policy, votes) {
  const eligible = new Set(list(policy?.eligible));
  const kind = policy?.kind ?? 'single';
  const quorum = kind === 'joint' ? policy.quorum : 1;
  if (!['single', 'any', 'joint'].includes(kind) || !Number.isInteger(quorum) || quorum < 1 || !eligible.size ||
      (kind === 'joint' && quorum > eligible.size) || (kind === 'single' && eligible.size !== 1)) {
    return { state: 'pending', counted: [], ignored: [], error: 'invalid-policy' };
  }
  const counted = [], ignored = [], approvers = new Set(), seen = new Set();
  // A vote without a finite sequence number has no place in the order, so it never counts.
  const ordered = [];
  for (const vote of list(votes)) {
    if (!plain(vote) || !Number.isFinite(vote.seq)) ignored.push({ voter: plain(vote) ? vote.voter : null, reason: 'invalid-seq' });
    else if (vote.batch !== undefined && vote.batch !== null && !['string', 'number'].includes(typeof vote.batch)) ignored.push({ voter: vote.voter, reason: 'invalid-batch' });
    else ordered.push(vote);
  }
  // A batch is atomic: every vote with the same batch key forms one unit, placed at its earliest sequence number.
  // Ties break on batch key, then voter, so the result never depends on the order of the input array.
  const grouped = new Map();
  for (const vote of ordered) {
    // Explicit and generated keys live in separate namespaces, and every key is a string.
    const key = vote.batch === undefined || vote.batch === null ? `s:${vote.seq}` : `b:${typeof vote.batch}:${String(vote.batch)}`;
    const group = grouped.get(key) ?? { key, first: vote.seq, votes: [] };
    group.first = Math.min(group.first, vote.seq);
    group.votes.push(vote);
    grouped.set(key, group);
  }
  const batches = [...grouped.values()].sort((a, b) => a.first - b.first || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  for (const batch of batches) batch.votes.sort((a, b) => (a.vote === 'reject' ? 0 : 1) - (b.vote === 'reject' ? 0 : 1) || (a.seq - b.seq) ||
    String(a.voter).localeCompare(String(b.voter)) || String(a.vote).localeCompare(String(b.vote)));
  let state = 'pending';
  for (const batch of batches) {
    if (state !== 'pending') { batch.votes.forEach(vote => ignored.push({ voter: vote.voter, reason: 'after-terminal-state' })); continue; }
    const valid = [];
    for (const vote of batch.votes) {
      if (vote.revoked === true) ignored.push({ voter: vote.voter, reason: 'revoked' });
      else if (!eligible.has(vote.voter)) ignored.push({ voter: vote.voter, reason: 'not-eligible' });
      else if (seen.has(vote.voter)) ignored.push({ voter: vote.voter, reason: 'duplicate-voter' });
      else if (!['approve', 'reject'].includes(vote.vote)) ignored.push({ voter: vote.voter, reason: 'invalid-vote' });
      else { seen.add(vote.voter); valid.push(vote); }
    }
    const reject = valid.find(vote => vote.vote === 'reject');
    if (reject) {
      counted.push({ voter: reject.voter, vote: 'reject' });
      valid.filter(vote => vote !== reject).forEach(vote => ignored.push({ voter: vote.voter, reason: 'reject-wins-in-batch' }));
      state = 'rejected';
      continue;
    }
    for (const vote of valid) {
      counted.push({ voter: vote.voter, vote: 'approve' });
      approvers.add(vote.voter);
      if (state === 'pending' && approvers.size >= quorum) state = 'approved';
    }
  }
  return { state, counted, ignored, required: quorum, approvals: approvers.size };
}

/** Pick the newest contract version both sides support. Anything else keeps the legacy path. */
export function negotiateContract(producerVersions, consumerVersions) {
  const common = list(producerVersions).filter(version => list(consumerVersions).includes(version) && supportedContractVersions.includes(version));
  if (!common.length) return { ok: false, route: 'legacy', reason: 'no-common-contract-version' };
  return { ok: true, route: 'contract', version: Math.max(...common) };
}

/** Deterministic audit entry. It stores identifiers and digests, never raw evidence text. */
export function auditRecord(input, out, { at, supersedes = null } = {}) {
  let mode = input.mode;
  try { mode = normalizeMode(input.mode); } catch { /* keep the raw value so a bad input stays visible */ }
  const subject = { mode, project: input.project?.id, workItem: input.workItem?.id,
    decisionType: input.decision?.type, action: input.action?.kind, target: input.action?.target ?? null,
    environment: input.action?.environment ?? null, candidateSha: input.action?.candidate?.sha ?? null,
    risk: out.classification?.risk ?? null, policyVersion: out.policyVersion };
  const body = {
    schema: 'polyforge.decision-audit/1',
    contractVersion: DECISION_CONTRACT_VERSION,
    at: at ?? null,
    subject,
    inputDigest: digestOf(input),
    outcome: out.outcome, decider: out.decider, reasons: out.reasons, delegationId: out.delegationId,
    supersedes
  };
  // The record digest commits to every field above, so two records for different inputs never share an identity.
  return { ...body, digest: digestOf(body) };
}
