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
// Default ceiling when a delegation names none. Absence of a delegation never creates authority.
export const defaultRiskCeiling = 'low';

const rank = level => riskLevels.indexOf(level);
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.trim().length > 0;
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
  if (revoked.has(delegation.id) || (Number.isInteger(delegation.revocationVersion) &&
      Number.isInteger(ctx.revocationVersion) && ctx.revocationVersion > delegation.revocationVersion)) return 'revoked';
  const issued = timeOf(delegation.issuedAt), expires = timeOf(delegation.expiresAt);
  if (!Number.isFinite(issued) || !Number.isFinite(expires)) return 'no-validity-window';
  if (now < issued) return 'not-yet-valid';
  if (now >= expires) return 'expired';
  if (delegation.projectId !== project.id) return 'project-mismatch';
  if (mode === 'assisted' && !(delegation.scope === 'task' && delegation.workItemId === workItem.id)) {
    return delegation.scope === 'task' ? 'work-item-mismatch' : 'assisted-requires-task-scope';
  }
  if (mode === 'autonomous' && delegation.scope === 'task' && delegation.workItemId !== workItem.id) return 'work-item-mismatch';
  const forbidden = list(delegation.forbiddenActions);
  if (forbidden.includes(action.kind)) return 'action-forbidden';
  const allowedClasses = list(delegation.allowedClasses), allowedTypes = list(delegation.allowedDecisionTypes);
  if (!allowedClasses.includes(decisionClass) && !allowedTypes.includes(decisionType)) return 'class-not-covered';
  if (decisionClass === 'g5-delivery' && !list(delegation.allowedActions).includes(action.kind)) return 'action-not-covered';
  if (list(delegation.environments).length && !list(delegation.environments).includes(action.environment)) return 'environment-not-covered';
  if (nonDelegableActions.includes(action.kind)) return 'non-delegable';
  const ceiling = delegation.riskCeiling ?? defaultRiskCeiling;
  if (rank(ceiling) < 0 || rank(risk) > rank(ceiling)) return 'risk-exceeds-delegation';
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
    return say('wait-evidence', ['evidence-incomplete', ...list(facts.missing).map(item => `missing:${item}`)], { suspends: 'action',
      nextStep: 'Collect the missing evidence automatically. Assign a maintainer if collection fails.', resumeWhen: 'evidence-verified' });
  }

  // Step 3: risk. Unknown risk widens verification and never passes.
  if (risk === 'unknown') return say('wait-evidence', ['risk-unclassified'], { suspends: 'action',
    nextStep: 'Classify the impact by rule and widen verification.', resumeWhen: 'risk-classified' });

  // Step 4: the unconditional human boundary.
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
  const rejections = [];
  for (const delegation of delegations) {
    const reason = delegationRejection(delegation, ctx);
    if (!reason) {
      return say('proceed', ['delegated-decision'], { decider: 'delegated-role', delegationId: delegation.id,
        nextStep: phase === 'execute' ? 'Execute. Recheck state again immediately before the side effect.' : 'Continue and record the audit entry.' });
    }
    rejections.push(`${delegation.id ?? 'unnamed'}:${reason}`);
  }
  if (phase === 'execute' && delegations.length) {
    return say('deny', ['authority-no-longer-valid', ...rejections], { suspends: 'action',
      nextStep: 'Block the pending action. Re-decide with current authority.', resumeWhen: 'new-authority-issued' });
  }
  return say('ask-user', [delegations.length ? 'no-covering-delegation' : 'no-delegation', ...rejections], {
    decider: 'authority-holder', suspends: 'action',
    nextStep: 'Present one decision with options, a recommendation and the impact of waiting.', resumeWhen: 'authority-holder-decides' });
}

/** Invariants every outcome must satisfy, independent of the inputs. Shadow runs use it to catch defects. */
export function checkInvariants(input, out) {
  const problems = [];
  if (out.outcome !== 'proceed') return problems;
  const { decisionClass } = out.classification;
  if (out.classification.risk === 'unknown') problems.push('proceed-with-unknown-risk');
  if (input.facts?.evidenceComplete !== true) problems.push('proceed-without-evidence');
  if (nonDelegableActions.includes(input.action?.kind)) problems.push('proceed-on-non-delegable-action');
  if (decisionClass === 'governance' || decisionClass === 'unclassified') problems.push(`proceed-on-${decisionClass}`);
  if (commitmentClasses.includes(decisionClass) || decisionClass === 'g5-delivery') {
    if (!out.delegationId) problems.push('commitment-without-delegation');
    if (normalizeMode(input.mode) === 'manual') problems.push('commitment-proceeded-in-manual');
  }
  if (input.state?.denied === true || input.state?.held === true || input.state?.modeLock === true) problems.push('proceed-while-held-denied-or-locked');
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
      (kind === 'joint' && quorum > eligible.size)) {
    return { state: 'pending', counted: [], ignored: [], error: 'invalid-policy' };
  }
  const ordered = [...list(votes)].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  const batches = [];
  for (const vote of ordered) {
    const key = vote.batch ?? `seq:${vote.seq}`;
    const last = batches[batches.length - 1];
    if (last && last.key === key) last.votes.push(vote); else batches.push({ key, votes: [vote] });
  }
  const counted = [], ignored = [], approvers = new Set(), seen = new Set();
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
  const subject = { mode: input.mode, project: input.project?.id, workItem: input.workItem?.id,
    decisionType: input.decision?.type, action: input.action?.kind, target: input.action?.target ?? null,
    environment: input.action?.environment ?? null, candidateSha: input.action?.candidate?.sha ?? null,
    risk: out.classification?.risk ?? null, policyVersion: out.policyVersion };
  return {
    schema: 'polyforge.decision-audit/1',
    contractVersion: DECISION_CONTRACT_VERSION,
    at: at ?? null,
    subject,
    inputDigest: digestOf(input),
    outcome: out.outcome, decider: out.decider, reasons: out.reasons, delegationId: out.delegationId,
    supersedes,
    digest: digestOf({ subject, outcome: out.outcome, decider: out.decider, reasons: out.reasons, delegationId: out.delegationId, supersedes })
  };
}
