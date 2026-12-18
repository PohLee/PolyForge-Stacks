import {
  fail, requireThat, present, isObject, stableJson, groomingDigest, time, iso,
  resolveGroomingSettings, expired, GroomingBlocked,
} from './grooming-policy.mjs';

// The project grooming ledger outlives a single audit. Every update carries a stable
// event ID and the revision it was based on. Writers reconcile a conflict before retrying.

const DAY = 86_400_000;
export const ledgerEventTypes = Object.freeze([
  'finding-recorded', 'finding-status', 'decision-recorded', 'revalidation', 'observation', 'occurrence',
  'exemption', 'handoff', 'handoff-receipt', 'delivery', 'closure', 'architecture-offer', 'offer-answer',
  'settings-change', 'run-link', 'due-work', 'prevention-status', 'incident-referral', 'return',
  'pr-binding', 'maintenance-admission', 'pe-review-receipt',
]);

// New writes of delivery and closure are limited to this vocabulary. Older ledgers may hold other
// records; they stay readable because folding never applies the write-path rules.
export const deliveryReceiptKinds = Object.freeze(['standalone-maintenance-merge-receipt', 'grooming-delivery-merge-receipt']);
export const closureKinds = Object.freeze(['standalone-maintenance-closure', 'grooming-finding-closure']);
export const recordableFindingStatuses = Object.freeze(['deferred', 'rejected', 'returned', 'unresolved', 'reopened', 'closed']);
const OBJECT_ID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

export function emptyLedger({ projectId, repository }) {
  requireThat(present(projectId) && present(repository), 'A grooming ledger needs projectId and repository');
  return { kind: 'grooming-ledger', version: 1, projectId, repository, revision: 0, events: [] };
}

export function validateLedger(ledger) {
  requireThat(isObject(ledger) && ledger.kind === 'grooming-ledger' && ledger.version === 1, 'Invalid grooming ledger');
  requireThat(Number.isSafeInteger(ledger.revision) && ledger.revision === ledger.events.length, 'Ledger revision does not match its events');
  const ids = new Set();
  for (const event of ledger.events) {
    requireThat(!ids.has(event.eventId), 'Duplicate ledger event ' + event.eventId);
    ids.add(event.eventId);
  }
  return ledger;
}

/**
 * Append one event. A replay of the same event ID with identical content is a no-op.
 * Reusing an event ID for different content, or a stale base revision, is a conflict.
 */
export function appendLedgerEvent(ledger, event, expectedRevision) {
  validateLedger(ledger);
  requireThat(isObject(event) && present(event.eventId) && ledgerEventTypes.includes(event.type), 'Ledger event needs an eventId and known type');
  time(event.at, 'event at');
  const prior = ledger.events.find(row => row.eventId === event.eventId);
  if (prior) {
    if (!sameLedgerEvent(prior, event))
      throw new GroomingBlocked('ledger_event_conflict', 'Event ' + event.eventId + ' already exists with different content. Reconcile against the latest record.');
    return { ledger, appended: false, event: prior };
  }
  if (expectedRevision !== undefined && expectedRevision !== ledger.revision)
    throw new GroomingBlocked('ledger_revision_conflict', 'Ledger moved from revision ' + expectedRevision + ' to ' + ledger.revision + '. Reload and reconcile before retrying.', { revision: ledger.revision });
  checkNewEvent(ledger, event);
  const stored = { ...event, revision: ledger.revision + 1 };
  return { ledger: { ...ledger, revision: stored.revision, events: [...ledger.events, stored] }, appended: true, event: stored };
}

// A replay keeps the original event, including its time. The recorded time and revision are
// not part of the content a retry must reproduce, so a retried append at a later time is a
// no-op instead of a conflict. Any other difference is a conflict.
function eventBody(event) {
  const { revision: _revision, at: _at, ...body } = event;
  return stableJson(body);
}
export const sameLedgerEvent = (stored, event) => eventBody(stored) === eventBody(event);

/**
 * The events still to append, in order. Replays of stored events (same ID and content) are
 * dropped; a stored ID with different content throws ledger_event_conflict. Hosts call this
 * before services.groomingLedger.append so a retried transition never conflicts on its time.
 */
export function unrecordedLedgerEvents(ledger, events) {
  validateLedger(ledger);
  const stored = new Map(ledger.events.map(e => [e.eventId, e]));
  const seen = new Map();
  const pending = [];
  for (const event of events) {
    requireThat(isObject(event) && present(event.eventId) && ledgerEventTypes.includes(event.type), 'Ledger event needs an eventId and known type');
    const prior = stored.get(event.eventId) ?? seen.get(event.eventId);
    if (prior) {
      if (!sameLedgerEvent(prior, event))
        throw new GroomingBlocked('ledger_event_conflict', 'Event ' + event.eventId + ' already exists with different content. Reconcile against the latest record.');
      continue;
    }
    seen.set(event.eventId, event);
    pending.push(event);
  }
  return pending;
}

/** Fold the append-only events into current records. Earlier revisions stay in the events. */
export function foldLedger(ledger) {
  validateLedger(ledger);
  const state = { findings: {}, observations: {}, occurrences: {}, exemptions: {}, offers: {}, handoffs: {},
    decisions: {}, revalidations: [], returns: [], settings: [], runs: [], due: {}, prevention: {}, incidents: [], prBindings: {}, admissions: {}, peReceipts: [] };
  for (const e of ledger.events) {
    switch (e.type) {
      case 'finding-recorded': state.findings[e.findingId] = { ...(state.findings[e.findingId] ?? {}), ...e.record, findingId: e.findingId, history: [...(state.findings[e.findingId]?.history ?? []), e.eventId] }; break;
      case 'finding-status': {
        const current = state.findings[e.findingId] ?? { findingId: e.findingId, history: [] };
        if (e.status === 'closed') {
          checkRecordedClosure(e.closure, current);
          if (closureKinds.includes(e.closure.kind)) checkClosureFacts(e.closure, current, {});
        }
        state.findings[e.findingId] = { ...current, status: e.status, statusReason: e.reason, history: [...current.history, e.eventId] };
        break;
      }
      case 'decision-recorded': state.decisions[e.decision.id] = e.decision; break;
      case 'revalidation': state.revalidations.push(e.record); break;
      case 'observation': {
        const prior = state.observations[e.symbolId];
        // Derive clock resets from the event history. A subsequent scan may carry
        // an old observedFrom or omit an earlier migration or experiment.
        const { cancelledAt: _cancelledAt, protectionHistory: _history, ...record } = e.record;
        const row = { ...prior, ...record, symbolId: e.symbolId };
        if (e.record.status === 'cancelled' && (!row.cancelledAt || time(e.at, 'at') > time(row.cancelledAt, 'cancelledAt')))
          row.cancelledAt = e.at;
        if (e.record.status === 'protected') {
          const condition = e.record.releaseCondition;
          const history = row.protectionHistory ?? [];
          const existing = history.find(p => p.condition === condition);
          if (!existing || time(e.at, 'at') > time(existing.at, 'protectedAt'))
            row.protectionHistory = [...history.filter(p => p.condition !== condition), { condition, at: e.at }];
        }
        state.observations[e.symbolId] = row;
        break;
      }
      case 'occurrence': {
        // A later return or unresolved review does not erase a verified PE-confirmed occurrence;
        // only an explicit disposition (false positive, overturn, exclusion) changes it.
        const prior = state.occurrences[e.fingerprint];
        const keeps = prior?.peConfirmed === true && prior.status === 'confirmed' && e.record?.peConfirmed !== true && e.record?.status === 'unresolved';
        state.occurrences[e.fingerprint] = keeps
          ? { ...prior, runs: [...new Set([...(prior.runs ?? [prior.runId]), e.record.runId].filter(Boolean))] }
          : { ...(prior ?? {}), ...e.record, fingerprint: e.fingerprint, runs: [...new Set([...(prior?.runs ?? (prior?.runId ? [prior.runId] : [])), e.record?.runId].filter(Boolean))] };
        break;
      }
      case 'exemption': state.exemptions[e.exemptionId] = { ...(state.exemptions[e.exemptionId] ?? {}), ...e.record, exemptionId: e.exemptionId }; break;
      case 'architecture-offer': state.offers[e.offer.offerId] ??= e.offer; break;
      case 'offer-answer': {
        const offer = state.offers[e.offerId];
        requireThat(offer, 'Unknown offer ' + e.offerId);
        state.offers[e.offerId] = { ...offer, ...e.result };
        break;
      }
      case 'handoff': state.handoffs[e.workRef] ??= { ...e.record, workRef: e.workRef, receipts: [] }; break;
      case 'handoff-receipt': {
        const handoff = state.handoffs[e.workRef];
        requireThat(handoff, 'Receipt for unknown handoff ' + e.workRef);
        handoff.receipts = [...handoff.receipts, e.receipt];
        break;
      }
      case 'delivery': case 'closure': (state.findings[e.findingId] ??= { findingId: e.findingId, history: [] }).history.push(e.eventId); break;
      case 'settings-change': state.settings.push(e.record); break;
      case 'run-link': state.runs.push(e.record); break;
      case 'due-work': state.due[e.dueKey] ??= e.record; break;
      case 'prevention-status': state.prevention[e.ruleId] = foldPreventionStatus(state.prevention[e.ruleId], e); break;
      case 'incident-referral': state.incidents.push(e.record); break;
      case 'return': state.returns.push(e.record); break;
      // A pull request bound to an approved delivery member. Keyed by repository and PR so a
      // later run for the same PR finds the grooming origin even when its input omits it.
      case 'pr-binding': {
        const key = prBindingKey(e.record.repository, e.record.pullNumber);
        const prior = state.prBindings[key];
        requireThat(!prior || prior.workRef === e.record.workRef, 'Pull request ' + key + ' is already bound to another grooming delivery');
        state.prBindings[key] = prior ?? { ...e.record };
        break;
      }
      case 'maintenance-admission': state.admissions[e.record.receiptId] ??= e.record; break;
      // A signed PE review of one exact pull request head. The host verifies the signature
      // before appending and again before relying on it.
      case 'pe-review-receipt': state.peReceipts.push(e.receipt); break;
      default: fail('Unknown ledger event ' + e.type);
    }
  }
  return state;
}

// ---- Prevention lifecycle ---------------------------------------------------
// A rule becomes active only through verified lifecycle evidence written by
// runtime/grooming-prevention.mjs. Older records (a free-form status) stay readable
// but are never active or verified, and cannot change a verified rule.

export const preventionTransitions = Object.freeze({
  approve: { from: [null], to: 'approved' },
  install: { from: ['approved'], to: 'installed' },
  'ci-verify': { from: ['installed'], to: 'ci-verified' },
  validate: { from: ['ci-verified'], to: 'validated' },
  accept: { from: ['validated'], to: 'active' },
  reopen: { from: ['validated', 'active'], to: 'reopened' },
  rollback: { from: ['approved', 'installed', 'ci-verified', 'validated', 'active', 'reopened'], to: 'rolled-back' },
  decline: { from: [null, 'approved', 'installed', 'ci-verified', 'validated', 'reopened', 'deferred'], to: 'declined' },
  defer: { from: [null, 'approved', 'installed', 'ci-verified', 'validated', 'reopened'], to: 'deferred' },
});
export const preventionClosedStatuses = Object.freeze(['rolled-back', 'declined', 'deferred', 'reopened']);

/** Fold one prevention-status event into the rule record. Pure: signatures are verified before append. */
export function foldPreventionStatus(prior, e) {
  const r = e.record;
  if (!(isObject(r) && r.kind === 'prevention-lifecycle')) {
    // Legacy or free-form record: readable, never active, and unable to alter a verified rule.
    if (prior?.verified) return { ...prior, legacyIgnored: (prior.legacyIgnored ?? 0) + 1 };
    return { ...(prior ?? {}), ...r, ruleId: e.ruleId, legacy: true, verified: false, active: false };
  }
  const spec = preventionTransitions[r.transition];
  requireThat(spec && r.ruleId === e.ruleId && r.to === spec.to, 'Unknown prevention transition ' + r.transition);
  const known = prior?.verified === true;
  const continuing = known && spec.from.includes(prior.status);
  if (continuing) {
    requireThat(r.from === prior.status && r.generation === prior.generation && r.sequence === prior.sequence + 1 && r.prev === prior.chainDigest,
      'Prevention transition ' + r.transition + ' does not follow the recorded lifecycle of ' + e.ruleId);
  } else {
    requireThat(spec.from.includes(null) && (!known || preventionClosedStatuses.includes(prior.status)) &&
      r.from === null && r.sequence === 1 && r.generation === (known ? prior.generation + 1 : 1) && r.prev === (known ? prior.chainDigest : null),
    'Prevention transition ' + r.transition + ' cannot start or follow the recorded lifecycle of ' + e.ruleId);
  }
  const chainDigest = groomingDigest(r);
  const base = continuing ? prior : { ruleId: e.ruleId, previousGenerations: known ? [...(prior.previousGenerations ?? []), { generation: prior.generation, status: prior.status, chainDigest: prior.chainDigest }] : [] };
  return { ...base, ...r.summary, ruleId: e.ruleId, status: spec.to, active: spec.to === 'active', verified: true, legacy: false,
    generation: r.generation, sequence: r.sequence, chainDigest, transition: r.transition, updatedAt: e.at,
    history: [...(continuing ? prior.history : []), { transition: r.transition, status: spec.to, eventId: e.eventId, at: e.at, digest: chainDigest }] };
}

/** True only for a rule whose lifecycle evidence reached acceptance. Hosts re-verify signatures before relying on it. */
export const isPreventionActive = record => record?.verified === true && record.active === true && record.status === 'active';

export const prBindingKey = (repository, pullNumber) => repository + '#' + pullNumber;

/** Due work is deduplicated by record and due date. A date alone never closes or removes anything. */
export const dueKey = (recordId, dueAt) => recordId + '@' + iso(time(dueAt, 'dueAt'));

export function dueWork(state, now) {
  const at = time(now, 'now');
  const due = [];
  for (const o of Object.values(state.observations))
    if (o.nextReviewAt && time(o.nextReviewAt, 'nextReviewAt') <= at && !['cancelled', 'removed'].includes(o.status))
      due.push({ dueKey: dueKey(o.symbolId, o.nextReviewAt), kind: 'observation-review', recordId: o.symbolId, dueAt: o.nextReviewAt,
        action: 'Request a scoped review under an authorized identity. LE refreshes integrations, protections and proof.' });
  for (const x of Object.values(state.exemptions)) {
    if (x.status === 'removed') continue;
    if (x.noticeAt && time(x.noticeAt, 'noticeAt') <= at && !x.noticeSent)
      due.push({ dueKey: dueKey(x.exemptionId + ':notice', x.noticeAt), kind: 'exemption-notice', recordId: x.exemptionId, dueAt: x.noticeAt, owner: x.owner });
    if (x.expiresAt && time(x.expiresAt, 'expiresAt') <= at)
      due.push({ dueKey: dueKey(x.exemptionId + ':expired', x.expiresAt), kind: 'exemption-cleanup', recordId: x.exemptionId, dueAt: x.expiresAt, owner: 'lead-engineer' });
  }
  for (const o of Object.values(state.offers))
    if (['pending', 'later'].includes(o.status))
      due.push({ dueKey: 'offer:' + o.offerId, kind: 'architecture-offer', recordId: o.offerId, dueAt: o.createdAt });
  return due.sort((a, b) => a.dueKey.localeCompare(b.dueKey));
}

/**
 * Write-path rules for events that report delivery or closure. A self-reported claim is never a
 * delivery: a delivery event carries a signed merge receipt, and a finding closes only with a
 * signed closure that cites those receipts. Hosts verify the signatures before appending.
 */
function checkNewEvent(ledger, event) {
  requireThat(event.type !== 'closure', 'A closure is recorded only as a finding-status closed event with signed closure evidence');
  if (event.type === 'prevention-status') {
    const r = event.record;
    requireThat(present(event.ruleId) && r?.kind === 'prevention-lifecycle' && r.version === 1 &&
      r.projectId === ledger.projectId && r.repository === ledger.repository && isObject(r.evidence) &&
      r.evidenceDigest === groomingDigest(r.evidence), 'A new prevention status requires verified lifecycle evidence');
    foldPreventionStatus(foldLedger(ledger).prevention[event.ruleId], event);
  }
  if (event.type === 'delivery') {
    requireThat(present(event.findingId), 'A delivery event names its finding');
    requireThat(isObject(event.record) && (deliveryReceiptKinds.includes(event.record.kind) || event.record.kind === 'group-failure'),
      'A delivery event carries a signed delivery merge receipt, not a self-reported claim');
  }
  if (event.type !== 'finding-status') return;
  requireThat(present(event.findingId) && recordableFindingStatuses.includes(event.status),
    'A finding status event names its finding and one of ' + recordableFindingStatuses.join(', '));
  const current = foldLedger(ledger).findings[event.findingId];
  requireThat(isObject(current) && present(current.runId), 'Finding ' + event.findingId + ' has no recorded grooming finding');
  if (event.status === 'closed') checkClosure(event.closure, current, { strict: true, ledger, findingId: event.findingId, now: event.at });
  else if (event.status === 'reopened') requireThat(current.status === 'closed', 'Only a closed finding can be reopened');
  else requireThat(current.status !== 'closed', 'Reopen a closed finding before recording ' + event.status);
}

/**
 * PE closes a finding only when the delivered revision is identified, the original check and
 * affected regressions pass and any agreed observation window has elapsed.
 *
 * Ledgers written before closure evidence was signed hold looser records. Folding them applies the
 * legacy rules above. A closure of a current kind, and every newly written closure, must also
 * carry the verifiable facts below: the delivery receipts it rests on, the merge commit, the
 * independent PE, a distinct recheck for each of the original check, regressions and
 * compatibility, the observation window and, for a workaround, proof that it was removed.
 */
function checkRecordedClosure(closure, finding) {
  requireThat(isObject(closure) && present(closure.deliveredRevision) && present(closure.verificationRef), 'Closing a finding needs the delivered revision and verification results');
  requireThat((closure.verifiedBy?.roles ?? []).includes('principal-engineer') && present(closure.verifiedBy.id), 'Only the PE verifies closure');
  requireThat(closure.originalCheck === 'pass' && closure.regressions === 'pass' && closure.compatibility !== 'fail', 'The original check, regressions and compatibility checks must pass');
  requireThat(closure.observationWindowElapsed !== false, 'Wait for the agreed observation window');
  requireThat(closure.workaroundStillPrimary !== true, 'A workaround still serving as the primary path keeps the item open');
  requireThat(!['deferred', 'rejected', 'returned', 'unresolved'].includes(finding.status), 'A ' + finding.status + ' item cannot be marked fixed');
}

export function checkClosure(closure, finding = {}, options = {}) {
  checkRecordedClosure(closure, finding);
  checkClosureFacts(closure, finding, { ...options, strict: true });
  return closure;
}

function checkClosureFacts(closure, finding, { strict = false, ledger, findingId, now } = {}) {
  const need = (ok, message) => requireThat(ok, 'Closure evidence: ' + message);
  need(closureKinds.includes(closure.kind) && closure.version === 1, 'use a versioned ' + closureKinds.join(' or '));
  need(OBJECT_ID.test(closure.deliveredRevision), 'deliveredRevision must be the merge commit SHA');
  need(['human', 'agent'].includes(closure.verifiedBy.kind) && closure.verifiedBy.roles.length === 1, 'the verifier is a single-role principal-engineer identity');
  need(present(closure.executionId), 'the PE review has its own execution ID');
  const reviewedAt = time(closure.reviewedAt, 'reviewedAt');
  if (now !== undefined) need(reviewedAt <= time(now, 'now'), 'reviewedAt lies in the future');
  const refs = ['originalCheckRef', 'regressionsRef', 'compatibilityRef'].map(key => closure[key]);
  need(closure.compatibility === 'pass' && refs.every(present), 'the original check, regressions and compatibility each pass with their own evidence reference');
  need(new Set([...refs, closure.verificationRef]).size === refs.length + 1, 'each recheck cites distinct evidence, not the verification run or another check');
  need(closure.workaroundStillPrimary === false && closure.observationWindowElapsed === true, 'record that no workaround is still primary and that the observation window elapsed');
  const window = closure.observationWindow;
  need(isObject(window) && present(window.evidenceRef) && ['elapsed', 'not-required'].includes(window.status), 'the observation window records its status and evidence');
  if (window.status === 'elapsed') {
    need(time(window.endedAt, 'observation window endedAt') <= reviewedAt, 'the observation window ended after the PE review');
    if (window.startedAt !== undefined) need(time(window.startedAt, 'observation window startedAt') <= time(window.endedAt, 'observation window endedAt'), 'the observation window ends before it starts');
  }
  if (finding.category === 'workaround' || closure.workaround !== undefined)
    need(isObject(closure.workaround) && closure.workaround.removed === true && closure.workaround.replacementVerified === true && present(closure.workaround.evidenceRef),
      'a workaround closes only with proof that the cause is fixed at its owner and the bypass was removed');
  if (!ledger) {
    need(!strict, 'closure needs the ledger and finding it closes');
    return;
  }
  // Bind the closure to the delivery receipts recorded for this finding, after any reopening.
  need(closure.findingId === findingId, 'the closure names a different finding');
  need(['confirmed', 'reopened'].includes(finding.status) && present(finding.decision?.by), 'only a PE-confirmed finding recorded by its grooming run can close');
  const digests = closure.mergeReceiptDigests ?? [closure.mergeReceiptDigest];
  need(Array.isArray(digests) && digests.length > 0 && digests.every(d => typeof d === 'string' && /^sha256:[0-9a-f]{64}$/.test(d)) && new Set(digests).size === digests.length,
    'cite the digest of each delivery receipt');
  const receipts = digests.map(digest => ledger.events.find(e => e.type === 'delivery' && e.findingId === findingId && deliveryReceiptKinds.includes(e.record?.kind) &&
    groomingDigest(e.record) === digest)?.record);
  need(receipts.every(Boolean), 'every cited delivery receipt must be recorded for this finding');
  const reopened = ledger.events.findLast(e => e.type === 'finding-status' && e.findingId === findingId && e.status === 'reopened');
  const last = receipts.reduce((a, b) => time(b.mergedAt, 'mergedAt') >= time(a.mergedAt, 'mergedAt') ? b : a);
  need(closure.deliveredRevision === last.mergeCommitSha, 'deliveredRevision must be the last merged receipt\'s merge commit');
  for (const receipt of receipts) {
    need(time(receipt.observedAt, 'observedAt') <= reviewedAt, 'the PE review predates the merge observation');
    need(!reopened || time(receipt.mergedAt, 'mergedAt') > time(reopened.at, 'reopened at'), 'a reopened finding needs a new verified delivery');
    if (window.status === 'elapsed') need(time(receipt.mergedAt, 'mergedAt') <= time(window.endedAt, 'observation window endedAt'), 'the observation window ended before the merge');
  }
}

// ---- Dead code observation -------------------------------------------------

function mergeIntervals(intervals) {
  const sorted = intervals.map(i => ({ from: time(i.from, 'interval from'), to: time(i.to, 'interval to') }))
    .sort((a, b) => a.from - b.from);
  const merged = [];
  for (const i of sorted) {
    requireThat(i.to >= i.from, 'Continuity interval ends before it starts');
    const last = merged.at(-1);
    if (last && i.from <= last.to) last.to = Math.max(last.to, i.to);
    else merged.push({ ...i });
  }
  return merged;
}

/** Find the first reliable instant after which coverage is uninterrupted up to `now`. */
export function continuityGap(intervals, from, now) {
  const merged = mergeIntervals(intervals);
  const covering = merged.find(i => i.from <= from && i.to >= now);
  if (covering) return null;
  const tail = merged.findLast(i => i.to >= now);
  return { restartFrom: tail ? iso(tail.from) : null };
}

/**
 * Decide the removal status of one candidate. Protection and unknown integration come first,
 * the clock starts from evidence, and eligibility needs continuous coverage of every
 * applicable environment and consumer. Shortening grace never accelerates an existing clock.
 */
export function assessRemovalCandidate(candidate, { settings, now, previous } = {}) {
  const s = resolveGroomingSettings(settings);
  const at = time(now, 'now');
  requireThat(isObject(candidate) && present(candidate.symbolId), 'Removal candidate needs a stable symbolId');
  const reasons = [];
  const activeProtection = (candidate.protections ?? []).find(p => !p.releasedAt);
  if (candidate.newUseAt && (!previous?.observedFrom || time(candidate.newUseAt, 'newUseAt') >= time(previous.observedFrom, 'observedFrom')))
    return { symbolId: candidate.symbolId, status: 'cancelled', cancelledAt: candidate.newUseAt, reasons: ['New use cancels the candidate'] };
  if (previous?.cancelledAt && time(previous.cancelledAt, 'cancelledAt') >= at)
    return { symbolId: candidate.symbolId, status: 'cancelled', cancelledAt: previous.cancelledAt, reasons: ['A fresh observation after the last use is required'] };
  if (activeProtection) {
    requireThat(present(activeProtection.owner) && present(activeProtection.purposeRef) && present(activeProtection.reviewAt) && present(activeProtection.releaseCondition),
      'Protection needs owner, proof of purpose, review date and release condition');
    return { symbolId: candidate.symbolId, status: 'protected', nextReviewAt: activeProtection.reviewAt, reasons: ['Protected: ' + activeProtection.kind] };
  }
  if (!present(candidate.introducedAt)) return { symbolId: candidate.symbolId, status: 'unresolved', reasons: ['Unknown introduction date'] };
  if ((candidate.protections ?? []).some(p => !present(p.releaseEvidenceRef) || time(p.releasedAt, 'releasedAt') > at))
    return { symbolId: candidate.symbolId, status: 'hold', reasons: ['Protection release needs dated evidence of completion'] };
  for (const protection of previous?.protectionHistory ?? []) {
    if (!present(protection.condition) || !candidate.protections?.some(p => p.releaseCondition === protection.condition &&
        time(p.releasedAt, 'releasedAt') >= time(protection.at, 'protectedAt')))
      return { symbolId: candidate.symbolId, status: 'hold', reasons: ['Recorded protection requires evidence of a subsequent release'] };
  }
  if ((candidate.possibleConsumers ?? []).some(c => c?.status !== 'excluded' || !present(c.id) || !present(c.evidenceRef)))
    return { symbolId: candidate.symbolId, status: 'unresolved', reasons: ['Possible consumers need a named exclusion and supporting evidence'] };
  if (at - time(candidate.introducedAt, 'introducedAt') < s.newSymbolReviewDays * DAY && candidate.integrationStatus !== 'documented')
    return { symbolId: candidate.symbolId, status: 'unresolved', reasons: ['Recently introduced without documented integration status'] };
  if (candidate.materialChangeAt && previous?.observedFrom && time(candidate.materialChangeAt, 'materialChangeAt') > time(previous.observedFrom, 'observedFrom'))
    reasons.push('Material change restarts observation');
  // Rescanning an unchanged candidate preserves its start. Otherwise accept a historical
  // observation only with a dated, verifiable record, or start at the current scan.
  const historical = candidate.firstNonUseObservedAt && present(candidate.historicalRecordRef) ? candidate.firstNonUseObservedAt : undefined;
  const afterUse = value => value && (!previous?.cancelledAt || time(value, 'observation') > time(previous.cancelledAt, 'cancelledAt'));
  const initial = afterUse(previous?.observedFrom) && !reasons.length ? previous.observedFrom :
    afterUse(historical) ? historical : iso(at);
  const observedFrom = Math.max(...[initial, candidate.introducedAt, candidate.materialChangeAt, candidate.lastKnownUseAt,
    ...(candidate.protections ?? []).map(p => p.releasedAt)].filter(Boolean).map(v => time(v, 'observation start')));
  let eligibleAt = observedFrom + s.deadCodeGraceDays * DAY;
  // A shorter grace period applies prospectively only.
  if (previous?.eligibleAt && time(previous.eligibleAt, 'eligibleAt') > eligibleAt && !reasons.length) eligibleAt = time(previous.eligibleAt, 'eligibleAt');
  const base = { symbolId: candidate.symbolId, observedFrom: iso(observedFrom), eligibleAt: iso(eligibleAt), graceDays: s.deadCodeGraceDays, reasons };
  if (at < eligibleAt) return { ...base, status: 'observing', nextReviewAt: iso(eligibleAt) };
  const required = candidate.requiredCoverage ?? [];
  if (!required.length) return { ...base, status: 'hold', reasons: [...reasons, 'No applicable environments or consumers declared for continuity'] };
  for (const need of required) {
    if (!present(need?.environment) || !present(need?.consumer))
      return { ...base, status: 'hold', reasons: [...reasons, 'Continuity requires a named environment and consumer'] };
    const intervals = (candidate.continuity ?? []).filter(i => i.environment === need.environment && i.consumer === need.consumer &&
      (present(i.sourceRef) || present(i.source)));
    const gap = continuityGap(intervals, observedFrom, at);
    if (gap) return { ...base, status: 'hold', restartFrom: gap.restartFrom,
      reasons: [...reasons, 'Coverage gap for ' + need.environment + '/' + need.consumer + '. Backfill or start a new uninterrupted window.'] };
  }
  const missing = ['reachabilityReviewRef', 'isolatedRemovalRef', 'recoveryRehearsalRef'].filter(key => !present(candidate[key]));
  if (missing.length) return { ...base, status: 'hold', reasons: [...reasons, 'Missing ' + missing.join(', ')] };
  return { ...base, status: 'eligible' };
}

// ---- Recurring patterns ----------------------------------------------------

export const occurrenceFingerprint = ({ repository, patternId, enclosingSymbol, construct }) => {
  requireThat([repository, patternId, enclosingSymbol, construct].every(present), 'Occurrence fingerprint needs repository, pattern, enclosing symbol and construct');
  return groomingDigest({ repository, patternId, enclosingSymbol, construct });
};

const countable = o => o.peConfirmed === true && !['protected', 'unresolved', 'approved-exception', 'false-positive', 'disputed', 'overturned', 'excluded'].includes(o.status);

/**
 * Count distinct PE-confirmed occurrences of one pattern across full and scoped audits,
 * including verified historical cases since fixed. Generated copies collapse to their source.
 */
export function countPatternOccurrences(occurrences, patternId) {
  const seen = new Set();
  for (const o of Object.values(occurrences)) {
    if (o.patternId !== patternId || !countable(o)) continue;
    seen.add(o.sourceFingerprint ?? o.fingerprint);
  }
  return seen.size;
}

export function preventionCandidates(occurrences, settings) {
  const threshold = resolveGroomingSettings(settings).lintOccurrenceThreshold;
  const patterns = [...new Set(Object.values(occurrences).map(o => o.patternId))].sort();
  return patterns.map(patternId => ({ patternId, count: countPatternOccurrences(occurrences, patternId), threshold }))
    .map(row => ({ ...row, qualifies: row.count >= row.threshold }));
}

// ---- Lint exemptions -------------------------------------------------------

export function exemptionNoticeAt(exemption, settings) {
  const s = resolveGroomingSettings(settings);
  const expires = time(exemption.expiresAt, 'expiresAt'), granted = time(exemption.grantedAt, 'grantedAt');
  return iso(Math.max(granted, expires - s.lintExemptionNoticeDays * DAY));
}

/** CI and follow-up for one observed occurrence. Identity is rule, symbol and source construct. */
export function classifyLintObservation({ violation, exemption, touched, scan = 'pr', removedFromSource = false, now, renameDisputed = false }) {
  const at = time(now, 'now');
  const expiredExemption = exemption && time(exemption.expiresAt, 'expiresAt') <= at;
  if (renameDisputed && violation) return { action: 'block', reason: 'Disputed rename suspends the exemption until PE verifies a one-to-one move' };
  if (removedFromSource && exemption) {
    if (scan === 'partial') return { action: 'pending-coverage', reason: 'A partial scan cannot prove the exemption unused' };
    return { action: 'require-exemption-removal', reason: 'Remove the exemption in the same PR' };
  }
  if (!violation) return { action: 'pass' };
  if (!exemption) return { action: 'block', reason: 'New or reintroduced violation' };
  if (expiredExemption && touched) return { action: 'block', reason: 'Changed occurrence with an expired exemption still violates the rule' };
  if (expiredExemption && ['full', 'scheduled'].includes(scan)) return { action: 'cleanup-item', reason: 'Create or update one cleanup item per rule and fingerprint' };
  if (expiredExemption) return { action: 'warn', reason: 'Expired exemption on unrelated work; link the cleanup item' };
  return { action: 'pass', reason: 'Exempt occurrence' };
}

// ---- Architecture follow-up offer -------------------------------------------

export const architectureOfferOutcomes = Object.freeze({
  'architecture-work-authorized': 'architecture-work-authorized',
  'architecture-work-held': 'architecture-work-held',
});
export const offerChoices = Object.freeze(['start-full', 'start-affected', 'continue', 'later', 'skip']);
export const architectureOfferId = (projectId, runId) => 'arch-offer-' + groomingDigest({ projectId, runId }).slice(7, 31);

/** One offer per project and completed architecture run. Interrupted, failed or cancelled runs get none. */
export function planArchitectureOffer({ projectId, repository, run, existing, now }) {
  if (!run || run.graphId !== 'architecture-improvement') return null;
  const end = (run.ends ?? []).find(e => Object.hasOwn(architectureOfferOutcomes, e.nodeId));
  if (!end || run.status === 'cancelled' || run.status === 'failed') return null;
  const offerId = architectureOfferId(projectId, run.id);
  if (existing?.offerId === offerId) return existing;
  return {
    offerId, projectId, repository, architectureRunId: run.id, outcome: end.nodeId, decisionId: run.decisionId ?? null,
    decisionLink: run.decisionLink ?? null, status: 'pending', createdAt: iso(time(now, 'now')), answers: [],
    prompt: 'Architecture review finished for ' + projectId + ' (' + end.nodeId + '). Start a codebase grooming review now?',
    choices: ['Start full review', 'Review affected areas', 'Later', 'Skip this time'],
    holdBinding: end.nodeId === 'architecture-work-held' ? 'The architecture hold remains binding.' : undefined,
  };
}

/**
 * Apply an operator answer. Retried answers with the same answerId return the same result.
 * Starting requires a human operator. Matching active reviews must be resolved explicitly.
 */
export function answerArchitectureOffer(offer, answer, { activeReviews = [], derivedScope } = {}) {
  requireThat(isObject(offer) && isObject(answer) && present(answer.answerId) && offerChoices.includes(answer.choice), 'Offer answer needs answerId and a known choice');
  const replay = offer.answers.find(a => a.answerId === answer.answerId);
  if (replay) return { offer, result: replay.result, replay: true };
  if (['started', 'continued', 'skipped'].includes(offer.status)) return { offer, result: { status: offer.status, runId: offer.runId }, replay: true };
  requireThat(answer.operator?.kind === 'human', 'Only the human operator can answer a grooming offer');
  const matching = activeReviews.filter(r => r.projectId === offer.projectId);
  let result;
  if (answer.choice === 'later') result = { status: 'later' };
  else if (answer.choice === 'skip') result = { status: 'skipped' };
  else if (answer.choice === 'continue') {
    requireThat(matching.length > 0, 'No matching grooming review is in progress');
    const pick = matching.length === 1 && !answer.runId ? matching[0] : matching.find(r => r.runId === answer.runId);
    requireThat(pick, 'Several grooming reviews match. Choose one runId explicitly.');
    result = { status: 'continued', runId: pick.runId, nextAction: pick.nextAction ?? null };
  } else {
    if (matching.length && !answer.startNew)
      return { offer, result: { status: 'active-review-exists', matching: matching.map(r => ({ runId: r.runId, scope: r.scope, nextAction: r.nextAction })) }, replay: false, unchanged: true };
    const scope = answer.choice === 'start-full' ? { kind: 'full', paths: [], exclusions: [] }
      : answer.scope ?? derivedScope;
    if (!scope || (scope.kind === 'scoped' && !scope.paths?.length))
      return { offer, result: { status: 'scope-required', reason: 'The architecture evidence does not identify affected paths. Ask the operator for scope.' }, replay: false, unchanged: true };
    requireThat(present(answer.runId), 'Starting from an offer needs the stable runId that will be created');
    result = { status: 'started', runId: answer.runId, scope, auditIntent: 'audit-only' };
  }
  const next = { ...offer, status: result.status, ...(result.runId && { runId: result.runId }),
    answers: [...offer.answers, { answerId: answer.answerId, choice: answer.choice, at: answer.at, result }] };
  return { offer: next, result, replay: false };
}
