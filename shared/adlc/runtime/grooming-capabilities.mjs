import { GroomingBlocked, isObject, present, time, expired, requireThat } from './grooming-policy.mjs';

// Release compatibility matrix and the activation policy for codebase grooming.
//
// A capability is active on a host only when ALL of these hold at the moment of use:
//   support     the host declares it implements the capability and states its version;
//   activation  an operator-owned document turns it on, names its level and carries the
//               explicit acknowledgement for that level;
//   policy      the release permits that level (matrix `tested`), the capability, host and pack
//               versions are compatible, the host services exist and every prerequisite
//               capability is itself active at the same or a higher level.
// Nothing here reads NODE_ENV, detects a test runner or defaults to "enabled".

const portableTest = 'test/grooming-portable.test.mjs';
const portableVerificationTest = 'test/grooming-verification.test.mjs';

export const GROOMING_LEVELS = Object.freeze(['experimental', 'validated', 'production']);
const rank = level => GROOMING_LEVELS.indexOf(level);

export const GROOMING_HOSTS = Object.freeze({
  portable: Object.freeze({ id: '@polyforge/stacks' }),
  graph: Object.freeze({ id: 'paperclip-polyforge-graph' }),
});
export const GROOMING_ACTIVATION_ENV = 'POLYFORGE_GROOMING_ACTIVATION';
export const GROOMING_ACTIVATION_KIND = 'grooming-activation';

/** The exact statement an operator acknowledges to run an experimental capability. */
export const EXPERIMENT_STATEMENT = 'I understand codebase grooming is experimental in this release: its activation scenarios have not passed on both hosts, ' +
  'it may change or be withdrawn without notice, and I accept responsibility for enabling it in this project.';

const capabilityVersion = '0.1.0';
const hosts = (portableMin, graphMin = null) => ({ portable: { id: GROOMING_HOSTS.portable.id, min: portableMin }, graph: { id: GROOMING_HOSTS.graph.id, min: graphMin } });
const adlcPack = { id: 'adlc', min: '1.1.0', below: '2.0.0' };

/**
 * Capabilities a host must declare before it may use each grooming path.
 *
 * `tested` stays false until the activation scenarios in docs/codebase-grooming.md have passed on
 * both hosts; an untested capability can only be activated as `experimental`. `releaseLevel` is the
 * highest level the release record permits once `tested` is true. `portableEvidence` names the
 * automated Portable tests that cover the capability so far.
 *
 *   minVersion  lowest capability version a host may declare (a host cannot declare 0.0.0)
 *   dependsOn   prerequisite capability -> lowest version it must have; it must be active at the
 *               same or a higher level
 *   hosts       per host, the lowest released host version tested for the capability; `min: null`
 *               means no release is pinned, which only the experimental level accepts
 *   packRange   the ADLC pack versions the capability was written against: min <= version < below
 *   services    host services a Graph host must provide for the capability
 */
const row = ({ dependsOn, services, ...fields }) => Object.freeze({
  minVersion: capabilityVersion, releaseLevel: 'experimental', dependsOn: Object.freeze({ ...dependsOn }),
  services: Object.freeze({ portable: [], graph: [], ...services }), hosts: hosts('1.2.1'), packRange: adlcPack, ...fields,
});

export const groomingCapabilityMatrix = Object.freeze({
  'grooming-audit': row({ portableEvidence: ['test/grooming-activation.test.mjs', 'test/grooming-automation.test.mjs', portableTest, 'test/grooming-evidence.test.mjs'], pack: 'adlc@1.1.0', graphs: ['codebase-grooming@0.1.0'], portable: '@polyforge/stacks@1.2.1', graph: 'Paperclip-PolyForge-Graph (unreleased)', tested: false,
    requires: ['startRun and node validation through createAdlcHostApi', 'services.groomingLedger', 'services.groomingObservations'],
    services: { graph: ['groomingLedger', 'groomingObservations'] } }),
  'grooming-remediation': row({ portableEvidence: ['test/grooming-prevention.test.mjs', 'test/grooming-delivery-closure.test.mjs', portableTest], pack: 'adlc@1.1.0', graphs: ['codebase-grooming@0.1.0'], portable: '@polyforge/stacks@1.2.1', graph: 'Paperclip-PolyForge-Graph (unreleased)', tested: false,
    requires: ['grooming-audit', 'authenticated human owner decisions', 'services.groomingObservations for revalidation'],
    dependsOn: { 'grooming-audit': capabilityVersion }, services: { graph: ['groomingLedger', 'groomingObservations'] } }),
  'downstream-grooming-enforcement': row({ portableEvidence: ['test/grooming-external-evidence.test.mjs', 'test/grooming-assurance.test.mjs', 'test/grooming-delivery-closure.test.mjs', portableTest, portableVerificationTest], pack: 'adlc@1.1.0', graphs: ['implementation', 'verification', 'request-triage', 'bug-fast-lane', 'architecture-improvement', 'technical-design'],
    portable: '@polyforge/stacks@1.2.1 (start, resume and exact G5 and request-merge with signed PE receipts and separately attested observations; ordered groups only on a signed group observation)', graph: 'Paperclip-PolyForge-Graph (unreleased)', tested: false,
    requires: ['grooming-remediation', 'source grooming run and services.groomingLedger to verify the handoff', 'services.groomingPrBindings', 'services.resolveGroomingPeReviewReceipt at G5', 'services.groomingObservations at G5 and before the merge write'],
    dependsOn: { 'grooming-remediation': capabilityVersion },
    services: { graph: ['groomingLedger', 'groomingObservations', 'groomingPrBindings', 'resolveGroomingPeReviewReceipt'] } }),
  'maintenance-admission': row({ portableEvidence: ['test/grooming-delivery-closure.test.mjs', 'test/grooming-external-evidence.test.mjs', portableVerificationTest], pack: 'adlc@1.1.0', graphs: ['maintenance-change@0.1.0', 'verification'],
    portable: '@polyforge/stacks@1.2.1 (verification@0.1.12 or 0.1.13 with its ordinary contract pins; implementation does not accept the receipt)', graph: 'Paperclip-PolyForge-Graph (unreleased)', tested: false,
    requires: ['downstream-grooming-enforcement', 'verification start that accepts a host-verified maintenance_admission_receipt', 'verify-maintenance cites that verification run'],
    dependsOn: { 'downstream-grooming-enforcement': capabilityVersion } }),
  // Separate from maintenance-admission so a host that supports the contracted path does not
  // silently gain the standalone one. createAdlcHostApi implements it only for a Graph host that
  // supplies services.groomingStandalone (trusted, live observations); without it the capability stays disabled.
  'standalone-maintenance-admission': row({ portableEvidence: [portableVerificationTest, 'test/grooming-closure.test.mjs'], pack: 'adlc@1.1.0', graphs: ['maintenance-change@0.1.0', 'verification@0.1.12', 'verification@0.1.13'],
    portable: '@polyforge/stacks@1.2.1 (attestor-signed contract inventory and change observation; verification@0.1.12 or 0.1.13 without contract pins)',
    graph: 'Paperclip-PolyForge-Graph (unreleased; needs services.groomingStandalone and its own company opt-in)', tested: false,
    requires: ['maintenance-admission', 'a trusted contract-inventory observation of the baseline and the candidate head, refreshed at verification start, G5 and the merge request',
      'a trusted maintenance-change-observation of the actual diff and contract impact', 'verification@0.1.12 or 0.1.13 start that accepts standalone_maintenance_admission with empty contract_pins',
      'services.groomingStandalone on a Graph host'],
    // createAdlcHostApi checks services.groomingStandalone itself, so the matrix keeps one service list for every host.
    dependsOn: { 'maintenance-admission': capabilityVersion } }),
  'grooming-merge-delegation': row({ portableEvidence: [], pack: 'adlc@1.1.0', graphs: ['verification'], portable: 'unsupported', graph: 'requires migration 041, branch sync and delegation opt-in', tested: false,
    requires: ['downstream-grooming-enforcement', 'assessGroomingMerge on the delegated path', 'services.resolveGroomingPeReviewReceipt', 'services.observeProtectedInputs', 'services.groomingObservations'],
    dependsOn: { 'downstream-grooming-enforcement': capabilityVersion },
    services: { graph: ['observeProtectedInputs', 'resolveGroomingPeReviewReceipt', 'groomingObservations'] } }),
  'architecture-grooming-offer': row({ portableEvidence: ['test/grooming-activation.test.mjs', portableTest], pack: 'adlc@1.1.0', graphs: ['architecture-improvement@0.1.0'], portable: '@polyforge/stacks@1.2.1', graph: 'Paperclip-PolyForge-Graph (unreleased)', tested: false,
    requires: ['run completion event', 'services.groomingLedger for idempotent offers', 'operator prompt surface'],
    // An offer starts an audit, so it is only shown where that audit can start.
    dependsOn: { 'grooming-audit': capabilityVersion }, services: { graph: ['groomingLedger', 'activeGroomingReviews'] } }),
});

// ---- Versions -------------------------------------------------------------------------------

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;

/** Parse a semantic version, or return null. */
export function parseVersion(value) {
  const match = typeof value === 'string' ? SEMVER.exec(value) : null;
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), pre: match[4] ? match[4].split('.') : [] };
}

/** A version that declares nothing. 0.0.0 is never a release of any capability, host or pack. */
export const placeholderVersion = value => {
  const v = parseVersion(value);
  return !v || (v.major === 0 && v.minor === 0 && v.patch === 0);
};

export function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  requireThat(x && y, 'Versions must be semantic versions: ' + a + ', ' + b);
  for (const key of ['major', 'minor', 'patch']) if (x[key] !== y[key]) return x[key] < y[key] ? -1 : 1;
  if (!x.pre.length || !y.pre.length) return x.pre.length === y.pre.length ? 0 : x.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) < Number(q) ? -1 : 1;
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

const atLeast = (value, min) => compareVersions(value, min) >= 0;
const isPrerelease = value => parseVersion(value)?.pre.length > 0;

// ---- Activation document ----------------------------------------------------------------------

/**
 * Build the operator document that explicitly opts into experimental grooming. The host and pack
 * identity pin the build the operator tried; an upgrade needs a fresh, deliberate document.
 *   scope         the activation target the host reports (Portable: the project path)
 *   host, pack    { id, version } of the build being activated
 *   capabilities  { [capability]: capabilityVersion }
 *   acknowledgedBy  who accepts the experiment
 */
export function experimentalGroomingActivation({ scope, host, pack, capabilities, acknowledgedBy, acknowledgedAt = new Date().toISOString(), expiresAt }) {
  requireThat(present(scope) && isObject(host) && isObject(pack) && isObject(capabilities) && present(acknowledgedBy), 'An experimental activation names its scope, host, pack, capabilities and who acknowledges it');
  return { kind: GROOMING_ACTIVATION_KIND, version: 1, scope: { id: scope }, host: { id: host.id, version: host.version }, pack: { id: pack.id, version: pack.version },
    acknowledgement: { statement: EXPERIMENT_STATEMENT, by: acknowledgedBy, at: acknowledgedAt },
    ...(expiresAt && { expiresAt }),
    capabilities: Object.fromEntries(Object.entries(capabilities).map(([name, version]) => [name, { level: 'experimental', version }])) };
}

const refuse = (code, message, details) => new GroomingBlocked(code, message, details);

/**
 * Check the activation document against the build it is evaluated on. Returns the document, or
 * throws a GroomingBlocked that names what the operator must change.
 */
function checkActivationDocument(doc, { host, pack, now }) {
  if (doc === undefined || doc === null)
    throw refuse('grooming_activation_missing', 'Codebase grooming is not activated. It is unvalidated in this release, so an operator must opt in explicitly with an activation document at level "experimental". See docs/grooming-activation.md.');
  if (!isObject(doc) || doc.kind !== GROOMING_ACTIVATION_KIND || doc.version !== 1 || !isObject(doc.capabilities))
    throw refuse('grooming_activation_invalid', 'The activation document must be a version 1 "' + GROOMING_ACTIVATION_KIND + '" with a capabilities map.');
  if (!isObject(doc.scope) || !present(doc.scope.id) || doc.scope.id !== host.scopeId)
    throw refuse('grooming_activation_scope', 'The activation document is for ' + JSON.stringify(doc.scope?.id) + ', not this host target ' + JSON.stringify(host.scopeId) + '.');
  if (!isObject(doc.host) || doc.host.id !== host.id || doc.host.version !== host.version)
    throw refuse('grooming_activation_host', 'The activation document pins host ' + doc.host?.id + '@' + doc.host?.version + ', but this is ' + host.id + '@' + host.version + '. Review the release notes and re-confirm the activation.');
  if (!isObject(doc.pack) || doc.pack.id !== pack.id || doc.pack.version !== pack.version)
    throw refuse('grooming_activation_pack', 'The activation document pins pack ' + doc.pack?.id + '@' + doc.pack?.version + ', but this host runs ' + pack.id + '@' + pack.version + '. Re-confirm the activation.');
  const ack = doc.acknowledgement;
  if (!isObject(ack) || ack.statement !== EXPERIMENT_STATEMENT || !present(ack.by))
    throw refuse('grooming_activation_unacknowledged', 'The activation needs the exact experiment acknowledgement statement and the name of who accepts it.');
  let acknowledgedAt;
  try { acknowledgedAt = time(ack.at, 'acknowledgement.at'); } catch { throw refuse('grooming_activation_unacknowledged', 'acknowledgement.at must be an explicit UTC timestamp.'); }
  if (acknowledgedAt > time(now, 'now') + 5 * 60_000) throw refuse('grooming_activation_unacknowledged', 'The acknowledgement lies in the future.');
  if (doc.expiresAt !== undefined) {
    let expiry;
    try { expiry = time(doc.expiresAt, 'expiresAt'); } catch { throw refuse('grooming_activation_invalid', 'expiresAt must be an explicit UTC timestamp.'); }
    if (expiry <= acknowledgedAt) throw refuse('grooming_activation_invalid', 'expiresAt must be after the acknowledgement.');
    if (expired(doc.expiresAt, now)) throw refuse('grooming_activation_expired', 'The experiment expired at ' + doc.expiresAt + '. Re-confirm it to continue.');
  }
  return doc;
}

// ---- The policy -----------------------------------------------------------------------------

/** Highest level the release record permits. Untested capabilities are experimental only. */
export function releaseCeiling(matrixRow) {
  if (matrixRow.tested !== true) return 'experimental';
  return matrixRow.releaseLevel === 'production' ? 'production' : 'validated';
}

const resolvedMaps = new WeakSet();

/**
 * Create the activation policy for a matrix. The shipped policy below is bound to the shipped
 * matrix. Tests build their own policy from a modified matrix copy to exercise levels the shipped
 * release does not allow yet; no host path accepts a matrix argument.
 */
export function createGroomingPolicy(matrix) {
  /**
   * Resolve every capability against support, activation and release facts.
   *   declared    { [capability]: { enabled, version, ... } } what the host implements
   *   activation  the operator document, or undefined when none is configured
   *   activationProblem  { code, message } when a configured document could not be read; blocks everything
   *   host        { id, version, scopeId } the trusted identity of this build and its target
   *   pack        { id, version } the pack this host actually runs
   *   services    names of the host services that exist (Graph hosts)
   * Returns a frozen map whose entries are `{ enabled: true, level, version, ... }` or
   * `{ enabled: false, code, reason }`.
   */
  function resolve({ declared = {}, activation, activationProblem, host, pack, services = [], now = new Date().toISOString() } = {}) {
    const hostKind = Object.entries(GROOMING_HOSTS).find(([, h]) => h.id === host?.id)?.[0];
    let document, documentProblem;
    try {
      if (activationProblem) throw refuse(activationProblem.code, activationProblem.message);
      requireThat(isObject(host) && present(host.id) && present(host.scopeId) && isObject(pack) && present(pack.id), 'The host must report its identity, target and pack');
      document = checkActivationDocument(activation, { host, pack, now });
    } catch (error) { documentProblem = error instanceof GroomingBlocked ? error : refuse('grooming_activation_invalid', error.message); }
    const out = {}, active = new Set();
    const block = (name, error) => ({ enabled: false, code: error.code, reason: error.blocker?.message ?? error.message, requires: matrix[name].requires });
    const evaluate = name => {
      const m = matrix[name];
      if (documentProblem) throw documentProblem;
      const support = declared[name];
      if (!isObject(support) || support.enabled !== true)
        throw refuse('grooming_capability_unsupported', name + ' is not implemented on this host' + (support?.reason ? ': ' + support.reason : '') + '. Required: ' + m.requires.join('; '));
      const entry = document.capabilities[name];
      if (!isObject(entry) || entry.enabled === false)
        throw refuse('grooming_capability_not_activated', name + ' is not turned on in the activation document. Add it with an explicit level.');
      const level = entry.level ?? 'production';
      if (!GROOMING_LEVELS.includes(level)) throw refuse('grooming_activation_invalid', name + ' level must be one of ' + GROOMING_LEVELS.join(', ') + '.');
      if (entry.level === undefined) throw refuse('grooming_activation_level_required', name + ' needs an explicit level. A capability without one is treated as a production request, which this release does not permit while it is unvalidated. Use "experimental" to opt into the experiment.');
      const ceiling = releaseCeiling(m);
      if (rank(level) > rank(ceiling))
        throw refuse('grooming_capability_unvalidated', name + ' cannot be activated at level ' + level + ': the release matrix marks it tested: ' + (m.tested === true) +
          ' (highest permitted level: ' + ceiling + '). Activate it as "experimental" or wait for a validated release.', { requested: level, ceiling });
      if (placeholderVersion(support.version) || compareVersions(support.version, m.minVersion) < 0)
        throw refuse('grooming_capability_version', name + ' declares version ' + JSON.stringify(support.version) + '; this release needs ' + m.minVersion + ' or newer (0.0.0 is not a version).');
      if (entry.version !== support.version)
        throw refuse('grooming_activation_version', 'The activation pins ' + name + '@' + entry.version + ' but the host declares ' + support.version + '. Re-confirm the activation for this version.');
      const hostRow = hostKind && m.hosts[hostKind];
      if (!hostRow) throw refuse('grooming_host_unsupported', 'Host ' + host.id + ' is not a supported host for ' + name + '.');
      if (placeholderVersion(host.version)) throw refuse('grooming_host_version', host.id + ' reports version ' + JSON.stringify(host.version) + ', which is not a release (0.0.0 is not a version).');
      if (hostRow.min === null) {
        if (level !== 'experimental') throw refuse('grooming_host_unpinned', 'No release of ' + host.id + ' is pinned for ' + name + ', so only the experimental level is possible.');
      } else {
        if (!atLeast(host.version, hostRow.min)) throw refuse('grooming_host_version', name + ' needs ' + host.id + ' ' + hostRow.min + ' or newer; this is ' + host.version + '.');
        if (level === 'production' && isPrerelease(host.version)) throw refuse('grooming_host_version', 'A production activation cannot run on the prerelease ' + host.version + '.');
      }
      if (m.packRange.id !== pack.id || placeholderVersion(pack.version) || !atLeast(pack.version, m.packRange.min) || atLeast(pack.version, m.packRange.below))
        throw refuse('grooming_pack_incompatible', name + ' was written for ' + m.packRange.id + ' >= ' + m.packRange.min + ' < ' + m.packRange.below + '; this host runs ' + pack.id + '@' + pack.version + '.');
      if (level === 'production' && isPrerelease(pack.version)) throw refuse('grooming_pack_incompatible', 'A production activation cannot run on the prerelease pack ' + pack.version + '.');
      const missing = m.services[hostKind] ?.filter(service => !services.includes(service)) ?? [];
      if (missing.length) throw refuse('grooming_host_service_missing', name + ' needs host services: ' + missing.map(s => 'services.' + s).join(', ') + '. See docs/codebase-grooming.md#graph-host-interface.');
      for (const [dependency, minimum] of Object.entries(m.dependsOn)) {
        const needed = out[dependency];
        if (!needed?.enabled) throw refuse('grooming_capability_dependency', name + ' needs ' + dependency + ', which is not active: ' + (needed?.reason ?? 'unknown') + '.', { dependency });
        if (compareVersions(needed.version, minimum) < 0) throw refuse('grooming_capability_dependency', name + ' needs ' + dependency + ' ' + minimum + ' or newer; the host has ' + needed.version + '.', { dependency });
        if (rank(needed.level) < rank(level)) throw refuse('grooming_capability_dependency', name + ' at level ' + level + ' needs ' + dependency + ' at the same or a higher level, not ' + needed.level + '.', { dependency });
      }
      const { enabled: _enabled, level: _level, version: _version, reason: _reason, ...extras } = support;
      return { ...extras, enabled: true, level, version: support.version, experimental: level === 'experimental' };
    };
    for (const name of Object.keys(matrix)) {
      try { out[name] = evaluate(name); active.add(name); }
      catch (error) {
        if (!(error instanceof GroomingBlocked)) throw error;
        out[name] = block(name, error);
      }
    }
    const frozen = Object.freeze(Object.fromEntries(Object.entries(out).map(([name, value]) => [name, Object.freeze(value)])));
    resolvedMaps.add(frozen);
    return frozen;
  }

  const isResolved = map => resolvedMaps.has(map);

  /** Whether a capability of a resolved map is active. An unresolved map never is. */
  function active(map, capability) {
    return isResolved(map) && matrix[capability] !== undefined && map[capability]?.enabled === true;
  }

  /** Check a resolved capability map at admission, resume and every later transition. */
  function require(map, capability) {
    const matrixRow = matrix[capability];
    requireThat(matrixRow, 'Unknown grooming capability ' + capability);
    if (!isResolved(map))
      throw new GroomingBlocked('grooming_activation_unresolved', 'Capability maps must come from the grooming activation policy; a hand-written map of enabled flags is not accepted. Required: ' + matrixRow.requires.join('; '), { capability, requires: matrixRow.requires });
    const entry = map[capability];
    if (!entry?.enabled)
      throw new GroomingBlocked(entry?.code ?? 'grooming_capability_missing', capability + ' is not active on this host. ' + (entry?.reason ?? '') + ' Required: ' + matrixRow.requires.join('; '), { capability, requires: matrixRow.requires });
    return entry;
  }

  /** A summary for operators: each capability's state and, for the blocked ones, what to change. */
  function describe(map) {
    return Object.fromEntries(Object.keys(matrix).map(name => {
      const entry = map?.[name];
      return [name, entry?.enabled ? { active: true, level: entry.level, version: entry.version, ...(entry.experimental && { experimental: true }) }
        : { active: false, code: entry?.code ?? 'grooming_activation_unresolved', reason: entry?.reason ?? 'not resolved', ceiling: releaseCeiling(matrix[name]) }];
    }));
  }

  return Object.freeze({ resolve, require, active, isResolved, describe, matrix });
}

const policy = createGroomingPolicy(groomingCapabilityMatrix);

/** Resolve a host's capability map. Only the maps this returns are accepted by the gates. */
export const resolveGroomingCapabilities = policy.resolve;
/** Check a resolved capability map. A map that is not resolved, or an inactive entry, blocks. */
export const requireGroomingCapability = policy.require;
/** Whether a resolved map has the capability active. Never true for an unresolved map. */
export const groomingCapabilityActive = policy.active;
export const isResolvedGroomingCapabilities = policy.isResolved;
export const describeGroomingCapabilities = policy.describe;
