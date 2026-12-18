import { randomUUID, sign as signBytes } from 'node:crypto';
import {
  GroomingBlocked, MAINTENANCE_WORKFLOW, assessRevalidation, groomingDigest, resolveGroomingSettings, validateGroomingRequest, time,
} from '../shared/adlc/runtime/grooming.mjs';
import { assessIndependence, portableBlindReview, requireAssuranceCapability } from './grooming-assurance.mjs';

// Production admission of grooming work. A downstream or maintenance run that carries a
// grooming_handoff may start only on a fresh observation of the outside world that a project
// evidence attestor signed for this exact handoff, this exact receiving run and this purpose.
// The revalidation the grooming run recorded earlier is history, not admission evidence.
//
// The observation travels as the claim `groomingAdmission` of the receiving run's signed start
// attestation. The engine verifies that signature against the protected trust file and binds
// the run ID, graph, inputs (so the handoff) and claims, so none of them can be moved to
// another run. This module then checks everything the signature cannot: that the claims name
// this handoff and purpose, are newer than the recorded evidence, are inside a short window,
// describe unchanged facts, and come from identities that are independent of the work.

export const ADMISSION_OBSERVATION = Object.freeze({ kind: 'grooming-admission-observation', version: 1 });
export const ADMISSION_PURPOSES = Object.freeze(['downstream-admission', 'maintenance-admission']);
/** Outside sources every admission observation must cover: new users, flags and recovery. */
export const REQUIRED_SOURCES = Object.freeze(['callers', 'flags', 'recovery']);
/** An admission observation lives at most this long, even when the evidence limit is longer. */
export const ADMISSION_WINDOW_MINUTES = 15;

const FACT_KEYS = Object.freeze(['currentSha', 'currentShaObserved', 'comparisons', 'equivalenceProven', 'externalEvidence', 'claimFactsChanged',
  'scopeChanged', 'recoveryPlanChanged', 'dependencyAssumptionChanged', 'riskIncreased']);
const OBSERVATION_KEYS = Object.freeze(['kind', 'version', 'purpose', 'projectId', 'repository', 'sourceRunId', 'batchId', 'destination',
  'handoffId', 'handoffRevision', 'handoffDigest', 'targetRunId', 'targetGraphId', 'protectedInputDigest', 'recoveryEvidence',
  'observedAt', 'expiresAt', 'nonce', 'provider', 'facts', 'blindReview']);
const PE_NODES = new Set(['first-assessment', 'review-report', 'review-prevention']);
const REVIEW_DECISIONS = new Set(['report-disposition', 'approve-remedy']);

export const admissionPurposeFor = graphId => graphId === MAINTENANCE_WORKFLOW ? 'maintenance-admission' : 'downstream-admission';
export const admissionCapabilityFor = purpose => purpose === 'maintenance-admission' ? 'maintenance-admission' : 'downstream-grooming-enforcement';

const hold = (code, message, details) => { throw new GroomingBlocked(code, message, details); };
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.trim().length > 0;
const windowMs = settings => Math.min(ADMISSION_WINDOW_MINUTES * 60_000, resolveGroomingSettings(settings).externalEvidenceMaxAgeHours * 3_600_000);

// ---- The observation -------------------------------------------------------------------------

/**
 * Check the shape and bindings of an admission observation. Pure: no files, no trust, no clock
 * but `now`. Returns the parsed observation or throws GroomingBlocked.
 *
 * expected: { purpose, projectId, repository, sourceRunId, handoff, targetRunId, targetGraphId,
 *             now, settings, retainedObservedAt }
 */
export function checkAdmissionObservation(observation, expected) {
  const malformed = message => hold('grooming_admission_observation_malformed', message);
  if (!isObject(observation)) return hold('grooming_admission_observation_missing', 'Admission needs a fresh signed observation of the outside world for this handoff and run.');
  const extra = Object.keys(observation).filter(key => !OBSERVATION_KEYS.includes(key));
  if (extra.length) malformed('Unknown observation fields: ' + extra.join(', '));
  if (observation.kind !== ADMISSION_OBSERVATION.kind || observation.version !== ADMISSION_OBSERVATION.version) malformed('Expected a ' + ADMISSION_OBSERVATION.kind + ' version ' + ADMISSION_OBSERVATION.version);
  if (!ADMISSION_PURPOSES.includes(expected.purpose) || observation.purpose !== expected.purpose)
    hold('grooming_admission_purpose_mismatch', 'The observation is for ' + observation.purpose + ', not ' + expected.purpose + '. Observe again for this admission.');

  const { handoff } = expected;
  const bound = {
    projectId: expected.projectId, repository: expected.repository, sourceRunId: expected.sourceRunId, batchId: handoff.delivery.batchId,
    destination: handoff.delivery.destination, handoffId: handoff.id, handoffRevision: handoff.revision, handoffDigest: groomingDigest(handoff),
    targetRunId: expected.targetRunId, targetGraphId: expected.targetGraphId,
  };
  for (const [field, value] of Object.entries(bound))
    if (observation[field] !== value)
      hold('grooming_admission_binding_mismatch', 'The observation does not bind ' + field + ' ' + value + ' (it names ' + observation[field] + '). Observe again for this handoff and run.');
  if (!text(observation.nonce) || !text(observation.provider?.id)) malformed('The observation needs a nonce and its evidence provider');

  const now = time(expected.now, 'now');
  const limit = windowMs(expected.settings);
  const observedAt = time(observation.observedAt, 'observedAt');
  const expiresAt = time(observation.expiresAt, 'expiresAt');
  if (observedAt > now) hold('grooming_admission_observation_future', 'The observation is dated after this admission');
  if (expiresAt - observedAt > limit)
    hold('grooming_admission_observation_window', 'An admission observation may stay valid for at most ' + Math.round(limit / 60_000) + ' minutes');
  if (expiresAt <= now || now - observedAt > limit)
    hold('grooming_admission_observation_stale', 'The observation expired at ' + observation.expiresAt + '. Observe again immediately before admission.');
  if (expected.retainedObservedAt !== undefined && observedAt <= time(expected.retainedObservedAt, 'retained observedAt'))
    hold('grooming_admission_observation_old', 'The observation is not newer than the evidence the grooming run recorded. Admission needs a new look at callers, flags and recovery.');

  // Facts the host recomputes from its own records, not from the observer.
  if (observation.protectedInputDigest !== handoff.risk.protectedInputDigest)
    hold('grooming_admission_facts_changed', 'The protected input inventory changed since the audit. Return the batch to grooming review.');
  if (observation.recoveryEvidence !== handoff.delivery.recoveryEvidence)
    hold('grooming_admission_facts_changed', 'The recovery evidence changed since approval. Reopen remedy approval.');

  const facts = observation.facts;
  if (!isObject(facts)) return malformed('The observation needs its facts');
  const unknown = Object.keys(facts).filter(key => !FACT_KEYS.includes(key));
  if (unknown.length) malformed('Unknown fact fields: ' + unknown.join(', '));
  if (facts.currentShaObserved !== true) hold('grooming_admission_target_unobserved', 'The current target revision was not observed');
  const e = facts.externalEvidence;
  if (!isObject(e) || !isObject(e.sources)) return hold('grooming_admission_observation_missing', 'The observation needs external evidence with named sources');
  const fresh = (value, label) => {
    const at = time(value, label);
    if (at > observedAt) hold('grooming_admission_observation_future', label + ' is dated after the observation');
    if (observedAt - at > limit) hold('grooming_admission_observation_stale', label + ' is older than the admission window');
    if (expected.retainedObservedAt !== undefined && at <= time(expected.retainedObservedAt, 'retained observedAt'))
      hold('grooming_admission_observation_old', label + ' is not newer than the recorded evidence');
  };
  fresh(e.observedAt, 'externalEvidence.observedAt');
  for (const source of REQUIRED_SOURCES) {
    const row = e.sources[source];
    if (!isObject(row) || !text(row.ref) || row.complete !== true)
      hold('grooming_admission_observation_missing', 'The observation must cover ' + source + ' completely, with a reference to the evidence');
    fresh(row.observedAt, 'sources.' + source + '.observedAt');
  }
  return observation;
}

/**
 * The same facts the merge path assesses, run through the shared revalidation. The decisions
 * come from the project ledger; nothing in the observation can supply them.
 */
function assessObservation(observation, { handoff, ledger, baselineSha, settings, now }) {
  const decisions = handoff.authority.decisions.map(d => {
    const stored = Object.values(ledger.decisions ?? {}).find(x => x.id === d.id);
    return { id: d.id, kind: stored?.kind === 'owner' ? 'owner' : 'remedy', issuedAt: stored?.issuedAt };
  });
  if (decisions.some(d => !text(d.issuedAt))) hold('grooming_admission_decisions_unrecorded', 'The project ledger has no issue time for an approval in this handoff');
  let assessment;
  try { assessment = assessRevalidation({ ...observation.facts, baselineSha, decisions }, { settings, now }); }
  catch (error) { hold('grooming_admission_observation_malformed', error.message); }
  if (assessment.outcome !== 'retain')
    hold('grooming_admission_revalidation_' + assessment.outcome.replace(/[^a-z]+/g, '_'), 'Admission recorded ' + assessment.outcome + ': ' + assessment.reasons.join('; '),
      { outcome: assessment.outcome, reasons: assessment.reasons });
  return assessment;
}

// ---- Who must be independent -------------------------------------------------------------------

/** The identities behind the handoff and the receiver, from the run records. */
export function admissionPrincipals({ source, handoff, receiving, readRun }) {
  const principals = [];
  const runs = [source];
  const linked = source.inputs?.grooming_request?.linkedReport?.runId;
  if (linked && typeof readRun === 'function') {
    try { runs.push(readRun(linked)); } catch { /* an unreadable source run leaves its identities unverified below */ }
  }
  for (const run of runs) for (const [nodeId, row] of Object.entries(run.assignments ?? {})) {
    if (!row?.actor) continue;
    principals.push({ party: PE_NODES.has(nodeId) ? 'reviewer' : 'author', label: nodeId + ' submitter', id: row.actor });
  }
  const manual = handoff.origin.humanPeReviewRequired === true;
  for (const run of runs) for (const decision of run.decisions ?? []) {
    const id = decision.authority?.keyId ?? decision.actor;
    // The key must still be what the signed record says it was: same kind, covering the recorded roles.
    const recorded = { id, ...(decision.kind && { kind: decision.kind }), ...(Array.isArray(decision.roles) && { roles: decision.roles }) };
    if (REVIEW_DECISIONS.has(decision.nodeId)) principals.push({ party: 'reviewer', label: decision.nodeId + ' decision', ...recorded, ...(manual && { kind: 'human' }) });
    if (decision.nodeId === 'owner-approval') principals.push({ party: 'owner', label: 'owner-approval decision', ...recorded, kind: 'human' });
  }
  if (receiving?.startedBy?.id) principals.push({ party: 'starter', label: 'run starter', id: receiving.startedBy.id, verify: false });
  return principals;
}
export const ADMISSION_DISJOINT = Object.freeze([['observer', '*'], ['reviewer', 'author'], ['owner', 'author']]);

/**
 * A signed statement that the PE's first assessment ran in the execution the run recorded and
 * never read the LE self-review. Without it, blind review is advisory and production holds.
 */
function checkBlindReview(observation, { source, readRun }) {
  const claim = observation.blindReview;
  let origin = source;
  const linked = source.inputs?.grooming_request?.linkedReport?.runId;
  if (!origin.assignments?.['first-assessment'] && linked && typeof readRun === 'function') {
    try { origin = readRun(linked); } catch { origin = undefined; }
  }
  const recorded = origin?.assignments?.['first-assessment'];
  if (!isObject(claim) || claim.selfReviewAccessed !== false || !text(claim.evidenceRef) || !recorded ||
      claim.actor !== recorded.actor || claim.executionId !== recorded.session)
    hold('grooming_blind_review_unverified', portableBlindReview.reason + '. Production admission needs the evidence attestor to sign the recorded first-assessment execution as isolated from the self-review.');
  return { guaranteed: true, level: 'attested', executionId: claim.executionId, evidenceRef: claim.evidenceRef };
}

// ---- Production admission --------------------------------------------------------------------

/**
 * The observation claims and signer of a receiving run's start. Anything that is not a verified
 * attestation by an evidence attestor yields nothing. A personal harness attestation is the
 * operator confirming their own claim, so it is never an observation.
 */
export function admissionCarrier(receiving, payload) {
  if (receiving?.approvalMode === 'harness' || !payload?.attestation?.keyId || payload.attestationVerified !== true ||
      !(payload.attestorRoles ?? []).includes('evidence-attestor')) return undefined;
  return { signerId: payload.attestation.keyId, observation: payload.verifiedClaims?.groomingAdmission };
}

/**
 * Production admission for a handoff-carrying run. Throws GroomingBlocked unless the receiving
 * run's start carries a fresh attested observation that retains the batch and whose signer and
 * approvers are independent, verifiable identities.
 *
 *   project    the project directory
 *   receiving  the receiving run's state ({ runId, graphId, approvalMode, startedBy })
 *   payload    the engine's start payload (attestation fields)
 *   verified   the verified handoff ({ handoff, source, state: folded ledger })
 *   purpose    'downstream-admission' or 'maintenance-admission'
 *   readRun    (runId) => run state, for linked source runs
 *   requireCapability  (project, capability) => void, the host's activation gate; falls back to the
 *              gate installed with installGroomingAssuranceGate, and to none when neither exists
 */
export function enforceTrustedAdmission({ project, receiving, payload, verified, purpose, readRun, requireCapability, now = new Date().toISOString() }) {
  if (typeof requireCapability === 'function') requireCapability(project, admissionCapabilityFor(purpose));
  else requireAssuranceCapability(project, admissionCapabilityFor(purpose));
  const { handoff, source, state: ledger } = verified;
  const request = validateGroomingRequest(source.inputs.grooming_request);
  const retained = (ledger.revalidations ?? []).find(r => r.batchId === handoff.delivery.batchId && r.decisionId === handoff.authority.latestRevalidation);
  const carrier = admissionCarrier(receiving, payload);
  if (!carrier) hold('grooming_admission_observation_missing',
    'Production admission needs the start of ' + receiving?.runId + ' attested by a project evidence attestor over a fresh observation of callers, flags and recovery for ' +
    handoff.delivery.batchId + '. The grooming run\'s earlier revalidation is not admission evidence.');
  const observation = checkAdmissionObservation(carrier.observation, { purpose, projectId: handoff.origin.projectId, repository: handoff.origin.repository,
    sourceRunId: handoff.origin.sourceRunId, handoff, targetRunId: receiving.runId, targetGraphId: receiving.graphId, now, settings: request.settings,
    retainedObservedAt: retained?.facts?.externalEvidence?.observedAt });
  const assessment = assessObservation(observation, { handoff, ledger, baselineSha: request.baselineSha, settings: request.settings, now });
  const identity = assessIndependence(project, { signer: { id: carrier.signerId }, principals: admissionPrincipals({ source, handoff, receiving, readRun }),
    disjoint: ADMISSION_DISJOINT });
  if (!identity.ok) hold(identity.holds[0].code, identity.holds.map(h => h.message).join('; '), { holds: identity.holds });
  const blindReview = checkBlindReview(observation, { source, readRun });
  return { mode: 'production', purpose, observation, assessment, identity: identity.identities, blindReview };
}

// ---- The adapter ---------------------------------------------------------------------------------

/**
 * A signer holds the evidence attestor key outside the operator's reach: a service, an HSM or a
 * CI identity. `sign(bytes)` returns a base64 Ed25519 signature, or a promise of one.
 */
export function createKeySigner(keyId, privateKey) {
  return Object.freeze({ keyId, sign: bytes => signBytes(null, bytes, privateKey).toString('base64') });
}

/**
 * The provider reads the outside world: open pull requests and callers, feature flags,
 * experiments, migrations and recovery plans. It never signs and never sees a signing key.
 *
 *   provider.id: string
 *   provider.observe(request) -> Promise<{
 *     observedAt, facts, protectedInputDigest, recoveryEvidence, blindReview? }>
 *
 * request carries the handoff's identity and digest, batch, destination, purpose, the target run
 * and graph, `baselineSha`, and `requestedAt`. The reply must be observed at or after
 * `requestedAt`; a cached reply from before the request is refused.
 */
export function createExternalEvidenceAdapter({ provider, signer, signingMessage, clock = () => new Date(), nonce = randomUUID } = {}) {
  if (!text(provider?.id) || typeof provider.observe !== 'function') throw new TypeError('provider needs an id and observe(request)');
  if (!text(signer?.keyId) || typeof signer.sign !== 'function') throw new TypeError('signer needs keyId and sign(bytes)');
  return Object.freeze({
    providerId: provider.id,
    signerId: signer.keyId,

    /** One fresh observation for the handoff, run and purpose. Returns { observation, claims }. */
    async observeAdmission({ handoff, purpose, targetRunId, targetGraphId, baselineSha, settings }) {
      if (!ADMISSION_PURPOSES.includes(purpose)) throw new TypeError('purpose must be one of ' + ADMISSION_PURPOSES.join(', '));
      const requestedAt = clock();
      const reply = await provider.observe({ purpose, projectId: handoff.origin.projectId, repository: handoff.origin.repository, handoffId: handoff.id,
        handoffRevision: handoff.revision, handoffDigest: groomingDigest(handoff), batchId: handoff.delivery.batchId, subjectIds: handoff.origin.subjectIds,
        destination: handoff.delivery.destination, targetRunId, targetGraphId, baselineSha, requestedAt: requestedAt.toISOString() });
      if (!isObject(reply)) throw new GroomingBlocked('grooming_provider_failed', 'The evidence provider returned nothing');
      const observedAt = time(reply.observedAt, 'observedAt');
      if (observedAt < requestedAt.getTime() || observedAt > clock().getTime())
        throw new GroomingBlocked('grooming_provider_stale', 'The provider must observe after the request and not in the future; a cached reply is not an observation');
      const observation = { ...ADMISSION_OBSERVATION, purpose, projectId: handoff.origin.projectId, repository: handoff.origin.repository,
        sourceRunId: handoff.origin.sourceRunId, batchId: handoff.delivery.batchId, destination: handoff.delivery.destination, handoffId: handoff.id,
        handoffRevision: handoff.revision, handoffDigest: groomingDigest(handoff), targetRunId, targetGraphId,
        protectedInputDigest: reply.protectedInputDigest, recoveryEvidence: reply.recoveryEvidence,
        observedAt: new Date(observedAt).toISOString(), expiresAt: new Date(observedAt + windowMs(settings ?? {})).toISOString(),
        nonce: nonce(), provider: { id: provider.id }, facts: reply.facts, ...(reply.blindReview && { blindReview: reply.blindReview }) };
      return { observation, claims: { groomingAdmission: observation } };
    },

    /**
     * The signed start attestation for a receiving run: observe, then sign the engine's start
     * message (pass engine.startSigningMessage as `signingMessage`). Fails closed: any provider
     * or signer error produces no attestation, so admission holds.
     */
    async attestStart({ project, mode, stack, runId, graphId, graphVersion, inputs, baselineSha, settings, extraClaims = {} }) {
      if (typeof signingMessage !== 'function') throw new TypeError('createExternalEvidenceAdapter needs signingMessage (engine.startSigningMessage)');
      const handoff = inputs?.grooming_handoff;
      if (!isObject(handoff)) throw new TypeError('inputs.grooming_handoff is required');
      const { claims } = await this.observeAdmission({ handoff, purpose: admissionPurposeFor(graphId), targetRunId: runId, targetGraphId: graphId, baselineSha, settings });
      const attestation = { keyId: signer.keyId, claims: { ...extraClaims, ...claims } };
      const message = signingMessage({ project, mode, stack, runId, graphId, graphVersion, inputs, attestation });
      return { ...attestation, signature: await signer.sign(Buffer.from(message)) };
    },
  });
}
