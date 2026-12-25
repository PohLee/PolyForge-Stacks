import { projectPath } from './project-path.mjs';
import { isGitObjectId } from '../shared/adlc-creative-team/contracts/git-object-id.mjs';
import {
  GroomingBlocked, requireThat, present, isObject, stableJson, groomingDigest, time,
  closureKinds, deliveryReceiptKinds, recordableFindingStatuses,
} from '../shared/adlc/runtime/grooming.mjs';

// Delivery receipts and closure for every grooming repair path on Portable. A finding is fixed
// only when (1) the delivery run carrying its accepted handoff reached its merge request, (2) the
// project evidence attestor signed the actual merge of that exact PR, head and merge commit, and
// (3) an independent PE signed the closure of that receipt. Self-reported status never closes a
// finding. This module holds the pure rules; runtime/grooming-host.mjs gathers the local facts.

export const MERGE_RECEIPT_KIND = 'grooming-delivery-merge-receipt';
export const CLOSURE_KIND = 'grooming-finding-closure';
// Receipts and closures recorded for standalone maintenance before the routes were unified.
// Their subject and signed bytes are unchanged so existing ledgers keep verifying.
export const LEGACY_MERGE_KIND = 'standalone-maintenance-merge-receipt';
export const LEGACY_CLOSURE_KIND = 'standalone-maintenance-closure';

/** Delivery routes Portable can prove end to end, keyed by how the delivery run is admitted. */
export const DELIVERY_ROUTES = Object.freeze(['maintenance-contracted', 'maintenance-standalone', 'verification']);

/** Verification versions whose request-merge node produces the merge request this module relies on. */
export const DELIVERY_VERIFICATION_VERSIONS = Object.freeze(['0.1.9', '0.1.10', '0.1.11', '0.1.12', '0.1.13']);

const receiptBody = receipt => { const { signature: _signature, ...body } = receipt ?? {}; return JSON.parse(stableJson(body)); };
/** The bytes a trust-file key signs. The purpose separates every kind of signed record. */
export const signedMessage = (purpose, project, body) => JSON.stringify({ purpose, project: projectPath(project), receipt: receiptBody(body) });

const purposes = Object.freeze({
  [LEGACY_MERGE_KIND]: 'polyforge-' + LEGACY_MERGE_KIND + '-v1',
  [MERGE_RECEIPT_KIND]: 'polyforge-' + MERGE_RECEIPT_KIND + '-v1',
  [LEGACY_CLOSURE_KIND]: 'polyforge-' + LEGACY_CLOSURE_KIND + '-v1',
  [CLOSURE_KIND]: 'polyforge-' + CLOSURE_KIND + '-v1',
});

/** Bytes the evidence attestor signs for one merge receipt of either kind. */
export function mergeReceiptSigningMessage(project, receipt) {
  requireThat(deliveryReceiptKinds.includes(receipt?.kind), 'Unknown delivery receipt kind');
  return signedMessage(purposes[receipt.kind], project, receipt);
}

/** Bytes the independent PE signs for one closure of either kind. */
export function closureSigningMessage(project, closure) {
  requireThat(closureKinds.includes(closure?.kind), 'Unknown closure kind');
  return signedMessage(purposes[closure.kind], project, closure);
}

export const isLegacyReceipt = record => record?.kind === LEGACY_MERGE_KIND;

/**
 * Which proven route delivers a handoff. Anything else is a hold: Portable has no record of the
 * downstream run reaching a merge, so closing from a report that it did would be self-reporting.
 */
export function deliveryRoute({ destination, hasMaintenanceReceipt, standalone }) {
  if (hasMaintenanceReceipt) return standalone ? 'maintenance-standalone' : 'maintenance-contracted';
  if (destination === 'verification') return 'verification';
  throw unprovenRoute(destination);
}

/** The explicit hold for work whose delivery chain cannot be proven locally. */
export function unprovenRoute(destination) {
  return new GroomingBlocked('grooming_delivery_route_unproven', 'Work handed to ' + destination + ' has no provable delivery chain on Portable. ' +
    'Only a verification@0.1.9+ run carrying the verification handoff, or a maintenance-change run admitted into one, reaches a merge request that the host can check. ' +
    'Hand the batch off to verification or maintenance-change, or hold the finding open.', { destination, remedy: 'hold' });
}

/** Handoff destinations whose delivery Portable can prove. */
export const provableDestinations = Object.freeze(['verification', 'maintenance-change']);

/** The attestor's dated observation of the actual merge, before any local fact is consulted. */
export function checkMergeObservation(record, { now }) {
  requireThat(isObject(record) && deliveryReceiptKinds.includes(record.kind), 'Delivery needs the signed merge receipt of the actual merge');
  const mergedAt = time(record.mergedAt, 'mergedAt');
  const observedAt = time(record.observedAt, 'observedAt');
  requireThat(record.merged === true && isGitObjectId(record.mergeCommitSha) && present(record.evidenceRef) &&
    mergedAt <= observedAt && observedAt <= time(now, 'now'), 'Delivery needs a dated observation of the actual merged PR and merge commit');
}

/**
 * The head the provider merged must be the head that was reviewed and verified, so a later push
 * cannot ride on an earlier approval. Receipts of the current kind must state it.
 */
export function checkMergedHead(record, headSha) {
  if (record.kind === MERGE_RECEIPT_KIND)
    requireThat(record.mergedHeadSha === headSha, 'The attestor must observe that the provider merged the exact verified head ' + headSha);
  else if (record.mergedHeadSha !== undefined)
    requireThat(record.mergedHeadSha === headSha, 'The provider merged ' + record.mergedHeadSha + ', not the verified head');
}

/** A receipt must match the subject the host derives from its own records, field for field. */
export function sameSubject(record, subject) {
  return stableJson(Object.fromEntries(Object.keys(subject).map(key => [key, record[key]]))) === stableJson(subject);
}

/** Receipt event IDs are stable per delivery run and finding, so a retried write is a no-op. */
export const deliveryEventId = (record, findingId) => (isLegacyReceipt(record) ? 'standalone-delivery:' + record.verificationRunId
  : 'grooming-delivery:' + record.verificationRunId + ':' + findingId);

export const closureEventId = closure => (closure.kind === LEGACY_CLOSURE_KIND ? 'standalone-closure:' : 'grooming-closure:') + groomingDigest(closure);

/**
 * The receipts a closure cites, in the order it cites them. A group closes only when every
 * approved member merged, in stage order, in one group revision, and a PE verified the end state.
 */
export function receiptsOfClosure(ledger, closure, findingId) {
  const legacy = closure.kind === LEGACY_CLOSURE_KIND;
  const digests = legacy ? [closure.mergeReceiptDigest] : closure.mergeReceiptDigests;
  requireThat(Array.isArray(digests) && digests.length > 0 && digests.every(d => typeof d === 'string') && new Set(digests).size === digests.length,
    'Closure must cite the digest of each recorded delivery receipt');
  const receipts = digests.map(digest => ledger.events.find(e => e.type === 'delivery' && e.findingId === findingId && deliveryReceiptKinds.includes(e.record?.kind) &&
    (e.record.kind === LEGACY_MERGE_KIND) === legacy && groomingDigest(e.record) === digest)?.record);
  requireThat(receipts.every(Boolean), 'Closure needs the recorded merge receipt for this finding');
  return receipts;
}

/** Group coverage: every approved member, once, in approved order, in the approved revision. */
export function checkGroupReceipts(receipts, handoff, closure) {
  const members = [...handoff.delivery.deliveryGroupMembers].sort((a, b) => a.stage - b.stage);
  requireThat(receipts.length === members.length && members.every((m, i) => receipts[i].memberId === m.memberId && receipts[i].repository === m.repository),
    'A delivery group closes only when every approved member merged, in stage order');
  const revision = handoff.delivery.groupRevision ?? handoff.revision;
  requireThat(receipts.every(r => r.groupRevision === revision), 'Every receipt must belong to the approved group revision');
  for (let i = 1; i < receipts.length; i++)
    requireThat(time(receipts[i].mergedAt, 'mergedAt') >= time(receipts[i - 1].mergedAt, 'mergedAt'), 'Group members merged out of stage order');
  if (members.length === 1) return;
  const end = closure.groupEndToEnd;
  requireThat(isObject(end) && end.verified === true && present(end.evidenceRef) &&
    time(end.verifiedAt, 'groupEndToEnd.verifiedAt') >= time(receipts.at(-1).mergedAt, 'mergedAt') && time(end.verifiedAt, 'groupEndToEnd.verifiedAt') <= time(closure.reviewedAt, 'reviewedAt'),
  'A delivery group closes only with end-to-end verification after the last merge: groupEndToEnd { verified, evidenceRef, verifiedAt }');
}

/** Closure facts that depend on the signed receipts rather than on the closure alone. */
export function checkClosureAgainstReceipts(closure, receipts, { finding, now }) {
  const last = receipts.reduce((a, b) => (time(b.mergedAt, 'mergedAt') >= time(a.mergedAt, 'mergedAt') ? b : a));
  const legacy = closure.kind === LEGACY_CLOSURE_KIND;
  const reviewedAt = time(closure.reviewedAt, 'reviewedAt');
  const window = closure.observationWindow;
  requireThat(closure.deliveredRevision === last.mergeCommitSha && closure.verificationRef === last.verificationRunId &&
    receipts.every(r => time(r.observedAt, 'observedAt') <= reviewedAt) && reviewedAt <= time(now, 'now') &&
    ['originalCheckRef', 'regressionsRef', 'compatibilityRef'].every(field => present(closure[field])) &&
    closure.originalCheck === 'pass' && closure.regressions === 'pass' && closure.compatibility === 'pass' &&
    closure.workaroundStillPrimary === false && closure.observationWindowElapsed === true &&
    present(window?.evidenceRef) && (window.status === 'not-required' || (window.status === 'elapsed' &&
      time(last.mergedAt, 'mergedAt') <= time(window.endedAt, 'observation window endedAt') && time(window.endedAt, 'observation window endedAt') <= reviewedAt)),
  'Closure must identify the delivered revision and include passing recheck, regression, compatibility and observation evidence');
  if (!legacy && window.status === 'elapsed')
    requireThat(window.startedAt !== undefined && time(window.startedAt, 'observation window startedAt') >= time(last.mergedAt, 'mergedAt') &&
      time(window.startedAt, 'observation window startedAt') <= time(window.endedAt, 'observation window endedAt'),
    'The observation window starts at or after the last merge');
  if (finding?.category === 'workaround')
    requireThat(isObject(closure.workaround) && closure.workaround.removed === true && closure.workaround.replacementVerified === true && present(closure.workaround.evidenceRef),
      'A workaround closes only with proof that the cause is fixed at its owner and the bypass was removed');
}

export { closureKinds, deliveryReceiptKinds, recordableFindingStatuses };
