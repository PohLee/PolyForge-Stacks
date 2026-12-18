import { createHash } from 'node:crypto';

// Pure policy for codebase-grooming@0.1.0 and maintenance-change@0.1.0.
// Portable and Graph hosts call these functions; neither may relax them.

export const GROOMING_WORKFLOW = 'codebase-grooming';
export const MAINTENANCE_WORKFLOW = 'maintenance-change';
export const groomingVersions = Object.freeze({ [GROOMING_WORKFLOW]: '0.1.0', [MAINTENANCE_WORKFLOW]: '0.1.0' });
export const auditIntents = Object.freeze(['audit-only', 'audit-and-remediate']);
export const riskLevels = Object.freeze(['low', 'medium', 'high']);
export const priorities = Object.freeze(['P0', 'P1', 'P2', 'P3']);
export const findingCategories = Object.freeze([
  'workaround', 'maintainability', 'dead-code', 'legacy', 'defect', 'coding-standard', 'naming', 'additional',
]);

export const groomingSettingDefaults = Object.freeze({
  deadCodeGraceDays: 30,
  lintOccurrenceThreshold: 3,
  newSymbolReviewDays: 30,
  findingApprovalMaxAgeDays: 30,
  remediationApprovalMaxAgeDays: 14,
  externalEvidenceMaxAgeHours: 24,
  syncGrantMaxAgeHours: 24,
  lintExemptionNoticeDays: 7,
});

const DAY = 86_400_000;
const HOUR = 3_600_000;

export class GroomingBlocked extends Error {
  constructor(code, message, details = {}) {
    super(code + ': ' + message);
    this.code = code;
    this.blocker = { status: 'blocked', code, message, ...details };
  }
}

export const fail = message => { throw new Error(message); };
export const requireThat = (ok, message) => { if (!ok) fail(message); };
export const present = value => typeof value === 'string' && value.trim() !== '';
export const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
export const unique = values => new Set(values).size === values.length;

export function stableJson(value) {
  return JSON.stringify(value, (_key, item) => isObject(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
}
export const groomingDigest = value =>
  'sha256:' + createHash('sha256').update(typeof value === 'string' ? value : stableJson(value)).digest('hex');

export function time(value, name) {
  const at = typeof value === 'number' ? value : Date.parse(value);
  requireThat(Number.isFinite(at) && (typeof value === 'number' || /Z$|[+-]\d\d:\d\d$/.test(value)),
    name + ' must be an explicit UTC timestamp');
  return at;
}
export const iso = ms => new Date(ms).toISOString();

/** Resolve and validate project grooming settings. Missing settings use the defaults. */
export function resolveGroomingSettings(overrides = {}) {
  requireThat(isObject(overrides), 'Grooming settings must be an object');
  for (const key of Object.keys(overrides))
    requireThat(Object.hasOwn(groomingSettingDefaults, key), 'Unknown grooming setting ' + key);
  const settings = { ...groomingSettingDefaults, ...overrides };
  for (const [key, value] of Object.entries(settings)) {
    requireThat(Number.isSafeInteger(value), key + ' must be a whole number');
    if (key === 'deadCodeGraceDays') requireThat(value >= 0, key + ' cannot be negative');
    else if (key === 'lintOccurrenceThreshold') requireThat(value >= 2, key + ' must be at least 2');
    else requireThat(value > 0, key + ' must be positive');
  }
  requireThat(settings.syncGrantMaxAgeHours <= 24, 'syncGrantMaxAgeHours cannot exceed 24');
  return Object.freeze(settings);
}

/** Classify the authority a settings change needs relative to the previous effective settings. */
export function settingsChangeAuthority(previous = groomingSettingDefaults, next = groomingSettingDefaults) {
  const from = resolveGroomingSettings(previous), to = resolveGroomingSettings(next);
  const changed = Object.keys(to).filter(key => to[key] !== from[key]);
  const humanReasons = [];
  if (to.deadCodeGraceDays === 0 && from.deadCodeGraceDays !== 0) humanReasons.push('zero dead-code grace');
  if (to.lintOccurrenceThreshold > from.lintOccurrenceThreshold) humanReasons.push('raised lint threshold');
  if (to.remediationApprovalMaxAgeDays > from.remediationApprovalMaxAgeDays) humanReasons.push('extended approval validity');
  if (to.syncGrantMaxAgeHours > from.syncGrantMaxAgeHours) humanReasons.push('extended grant validity');
  if (to.externalEvidenceMaxAgeHours > from.externalEvidenceMaxAgeHours) humanReasons.push('extended external evidence validity');
  return { changed, requiresPe: changed.length > 0, requiresHuman: humanReasons.length > 0, humanReasons, from, to };
}

/**
 * Check a recorded settings change. The record binds old and new values, the effective
 * date, the justification and the decision references. The requester can never be the PE.
 */
export function checkSettingsChange(record, { previous = groomingSettingDefaults, requester } = {}) {
  requireThat(isObject(record), 'Settings change record is required');
  const authority = settingsChangeAuthority(previous, record.to ?? {});
  requireThat(stableJson(resolveGroomingSettings(record.from ?? {})) === stableJson(authority.from),
    'Settings change must record the previous effective values');
  requireThat(authority.changed.length > 0, 'Settings change records no change');
  time(record.effectiveAt, 'effectiveAt');
  requireThat(present(record.justification), 'Settings change needs a justification');
  const pe = record.decisions?.pe;
  requireThat(isObject(pe) && present(pe.actor) && present(pe.ref) && (pe.roles ?? []).includes('principal-engineer'),
    'An independent Principal Engineer decision must approve every settings change');
  time(pe.decidedAt, 'PE decidedAt');
  if (requester) requireThat(pe.actor !== requester, 'The requester cannot approve its own settings change');
  if (authority.requiresHuman) {
    const owner = record.decisions?.owner;
    requireThat(isObject(owner) && owner.kind === 'human' && present(owner.actor) && present(owner.ref),
      'A human owner decision is required for ' + authority.humanReasons.join(', '));
    time(owner.decidedAt, 'owner decidedAt');
  }
  return authority;
}

/**
 * Expiry is the earliest of the configured deadline, the issuer's expiry and any stricter
 * host limit, measured in UTC from the issue time. Revalidation cannot extend it.
 */
export function expiryOf({ issuedAt, maxAgeDays, maxAgeHours, issuerExpiresAt, hostLimitAt }) {
  const base = time(issuedAt, 'issuedAt');
  const limits = [base + (maxAgeDays ?? 0) * DAY + (maxAgeHours ?? 0) * HOUR];
  if (issuerExpiresAt !== undefined) limits.push(time(issuerExpiresAt, 'issuerExpiresAt'));
  if (hostLimitAt !== undefined) limits.push(time(hostLimitAt, 'hostLimitAt'));
  return iso(Math.min(...limits));
}
export const expired = (expiresAt, now) => time(now, 'now') >= time(expiresAt, 'expiresAt');

export function decisionExpiry(decision, settings) {
  const s = resolveGroomingSettings(settings);
  const maxAgeDays = decision.kind === 'finding' ? s.findingApprovalMaxAgeDays : s.remediationApprovalMaxAgeDays;
  return expiryOf({ issuedAt: decision.issuedAt, maxAgeDays, issuerExpiresAt: decision.issuerExpiresAt, hostLimitAt: decision.hostLimitAt });
}

export function evidenceExpiry(observation, settings) {
  return expiryOf({ issuedAt: observation.observedAt, maxAgeHours: resolveGroomingSettings(settings).externalEvidenceMaxAgeHours });
}

export const riskRank = level => {
  const rank = riskLevels.indexOf(level);
  requireThat(rank >= 0, 'Unknown risk level ' + level);
  return rank;
};
export const highestRisk = (...levels) => riskLevels[Math.max(...levels.filter(Boolean).map(riskRank))];

/**
 * Batch risk at grooming review: the highest of the policy floor, LE and PE ratings and every
 * member and interaction. A repository-wide blocking lint rule stays at least medium.
 */
export function groomingBatchRisk({ policyFloor = 'low', leRating, peRating, memberRisks = [], repositoryWideBlockingRule = false }) {
  if (!leRating || !peRating) return { status: 'hold', reason: 'Missing required LE or PE risk rating', policyFloor, leRating, peRating };
  const floor = repositoryWideBlockingRule ? highestRisk(policyFloor, 'medium') : policyFloor;
  return { status: 'rated', policyFloor: floor, leRating, peRating, memberRisks: [...memberRisks],
    effective: highestRisk(floor, leRating, peRating, ...memberRisks) };
}

/**
 * Verification risk comes from an authenticated assessment bound to the current candidate.
 * currentRisk.riskLevel wins when supplied; a bare riskLevel needs the same binding proof.
 */
export function verificationRisk(assessment, { headSha, now, settings } = {}) {
  if (!isObject(assessment)) return { status: 'hold', reason: 'Missing verification risk assessment' };
  const levels = [];
  if (assessment.currentRisk?.riskLevel) levels.push(assessment.currentRisk.riskLevel);
  if (assessment.riskLevel) {
    const bound = assessment.candidate?.headSha === headSha && assessment.evidenceComplete === true &&
      present(assessment.assessedAt) && !expired(evidenceExpiry({ observedAt: assessment.assessedAt }, settings), now);
    if (!bound && !assessment.currentRisk) return { status: 'hold', reason: 'riskLevel lacks candidate binding, freshness or complete evidence' };
    if (bound) levels.push(assessment.riskLevel);
  }
  if (!levels.length) return { status: 'hold', reason: 'Verification reported no risk level' };
  if (assessment.currentRisk && assessment.currentRisk.headSha !== undefined && assessment.currentRisk.headSha !== headSha)
    return { status: 'hold', reason: 'Verification risk belongs to another head' };
  return { status: 'rated', level: highestRisk(...levels), neverAutoMerge: assessment.neverAutoMerge === true ||
    (Array.isArray(assessment.neverAutoMerge) && assessment.neverAutoMerge.length > 0) };
}

/** Effective risk at verification and merge: the higher of batch risk and current Verification risk. */
export function effectiveMergeRisk({ batchRisk, verification }) {
  if (batchRisk?.status !== 'rated') return { status: 'hold', reason: batchRisk?.reason ?? 'Missing batch risk' };
  if (verification?.status !== 'rated') return { status: 'hold', reason: verification?.reason ?? 'Missing verification risk' };
  const effective = highestRisk(batchRisk.effective, verification.level);
  return { status: 'rated', batch: batchRisk.effective, verification: verification.level, effective,
    increased: riskRank(effective) > riskRank(batchRisk.effective), neverAutoMerge: verification.neverAutoMerge };
}

// Only author errors, omitted fixes and missing required proof consume an attempt.
export const countedReturnReasons = Object.freeze(['author-error', 'omitted-fix', 'missing-proof']);
export const uncountedReturnReasons = Object.freeze([
  'host-hold', 'infrastructure', 'changed-requirements', 'target-drift', 'dependency-change', 'flag-change', 'expiry', 'redesign-other',
]);
export function countedReturns(history = [], itemId) {
  return history.filter(row => row.itemId === itemId && row.type === 'return').filter(row => {
    requireThat([...countedReturnReasons, ...uncountedReturnReasons].includes(row.reason), 'Unknown return reason ' + row.reason);
    return countedReturnReasons.includes(row.reason);
  }).length;
}
/** After two counted rejections of the same item, defer it with an owner and a revisit condition. */
export const mustDefer = (history, itemId) => countedReturns(history, itemId) >= 2;

export function sameExecution(a, b) {
  if (!a || !b) return false;
  return a.id === b.id || (present(a.session ?? a.executionId) && (a.session ?? a.executionId) === (b.session ?? b.executionId));
}
/** A reviewer, owner or grant issuer must differ in identity and execution from every author. */
export function checkIndependent(actor, authors, what) {
  requireThat(actor && present(actor.id), what + ' requires an authenticated actor');
  for (const author of authors.filter(Boolean))
    requireThat(!sameExecution(actor, author), what + ' must be independent of the author ' + author.id);
}

export const delegationPaths = Object.freeze(['README.md', 'CHANGELOG.md']);
/**
 * A repository-relative path in canonical form: forward slashes, no empty, `.` or `..`
 * segments, no leading slash or drive, no control characters. Anything else could name a
 * file outside the documentation it appears to name.
 */
export function canonicalRepoPath(path) {
  if (typeof path !== 'string' || !path || path.length > 4096) return false;
  if (/[\\\0-\x1f\x7f]/.test(path) || /^[A-Za-z]:/.test(path) || path.startsWith('/')) return false;
  return path.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..');
}
export const documentationOnlyPath = path => canonicalRepoPath(path) &&
  (delegationPaths.includes(path) || /^docs\/[^/].*\.md$/.test(path));
/** A recorded time must not lie in the future of the host clock (a small skew is tolerated). */
export const notFuture = (value, now, name, skewMs = 5 * 60_000) =>
  requireThat(time(value, name) <= time(now, 'now') + skewMs, name + ' lies in the future');
