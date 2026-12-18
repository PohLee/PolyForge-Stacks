import { createHash, createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { projectPath } from './project-path.mjs';
import { GroomingBlocked } from '../shared/adlc/runtime/grooming.mjs';

// Assurance level and trusted identities for Portable codebase grooming.
//
// Two levels exist. `production` is the default and the only level that may rely on external
// evidence: every fact comes from an observation a project evidence attestor signed, and every
// person or agent that matters must be a key in the protected trust file. `experimental` keeps
// the older recorded-evidence flow for tests and local trials. It is chosen only by the host:
// a gate the host installs, or the protected trust file. Run inputs, payloads, requests and
// command arguments never choose it.

export const ASSURANCE = Object.freeze({ production: 'production', experimental: 'experimental' });

const wiring = { resolveMode: undefined, requireCapability: undefined };

/**
 * Host wiring point. The activation gate (requirePortableGroomingCapability) is installed here
 * once the host has it:
 *
 *   installGroomingAssuranceGate({
 *     requireCapability: requirePortableGroomingCapability,   // (project, capability) => void, throws when not active
 *     resolveMode: project => 'production' | 'experimental',   // optional; the host's own mode decision
 *   });
 *
 * Until installed there is no gate and no host mode: the mode is production unless the trust file
 * says otherwise, and every production check in this module still applies. Installing nothing
 * never opens a path.
 */
export function installGroomingAssuranceGate({ resolveMode, requireCapability } = {}) {
  for (const [name, fn] of Object.entries({ resolveMode, requireCapability }))
    if (fn !== undefined && typeof fn !== 'function') throw new TypeError(name + ' must be a function');
  wiring.resolveMode = resolveMode;
  wiring.requireCapability = requireCapability;
}
export function resetGroomingAssuranceGate() { wiring.resolveMode = undefined; wiring.requireCapability = undefined; }

/** The protected trust file for this project, or null. Same rules as the engine's trust file. */
export function readTrust(project) {
  const file = process.env.POLYFORGE_AUTHORITY;
  if (!file || !path.isAbsolute(file)) return null;
  let config;
  try { config = JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
  if (!config?.project || projectPath(config.project) !== projectPath(project) || !Array.isArray(config.keys)) return null;
  return config;
}

const trustFileMode = config => {
  const value = config?.groomingAssurance;
  return value === ASSURANCE.experimental || value?.mode === ASSURANCE.experimental ? ASSURANCE.experimental : undefined;
};

/**
 * The assurance level for a project. Only the literal `experimental` from the host gate or the
 * trust file selects the older flow. A missing, malformed or throwing source is production.
 */
export function resolveGroomingAssurance(project) {
  if (wiring.resolveMode) {
    let mode;
    try { mode = wiring.resolveMode(project); } catch { mode = undefined; }
    if (mode === ASSURANCE.experimental) return { mode, source: 'host-gate' };
    if (mode === ASSURANCE.production) return { mode, source: 'host-gate' };
    return { mode: ASSURANCE.production, source: 'host-gate-unusable' };
  }
  if (trustFileMode(readTrust(project)) === ASSURANCE.experimental) return { mode: ASSURANCE.experimental, source: 'trust-file' };
  return { mode: ASSURANCE.production, source: 'default' };
}

/** The activation gate for one capability. A no-op until the host installs requireCapability. */
export function requireAssuranceCapability(project, capability) {
  if (wiring.requireCapability) wiring.requireCapability(project, capability);
}

// ---- Trusted identities ----------------------------------------------------------------------

const sha256 = value => createHash('sha256').update(value).digest('hex');

/** A stable fingerprint of the key's public material, so two ids sharing one key are detected. */
export function keyFingerprint(key) {
  try {
    return sha256(createPublicKey(key.publicKey).export({ type: 'spki', format: 'der' }));
  } catch { return undefined; }
}

/**
 * Resolve a claimed identity against the trust file. An identity counts only when its id is a
 * trust-file key whose kind and roles cover what the record claims. Declared names do not count.
 */
export function resolveTrustedIdentity(trust, claim) {
  const key = trust?.keys?.find(k => k.id === claim?.id && typeof k.publicKey === 'string');
  if (!key) return { ok: false, code: 'grooming_identity_unverifiable', reason: 'is not a key in the protected trust file' };
  if (claim.kind !== undefined && key.kind !== claim.kind)
    return { ok: false, code: 'grooming_identity_mismatch', reason: 'is a ' + key.kind + ' key, not ' + claim.kind };
  if (claim.roles !== undefined && !(Array.isArray(key.roles) && claim.roles.every(role => key.roles.includes(role))))
    return { ok: false, code: 'grooming_identity_mismatch', reason: 'does not hold the roles ' + claim.roles.join(', ') };
  const fingerprint = keyFingerprint(key);
  if (!fingerprint) return { ok: false, code: 'grooming_identity_unverifiable', reason: 'has no usable public key' };
  return { ok: true, key, fingerprint };
}

const matches = (rule, a, b) => (rule[0] === '*' || rule[0] === a) && (rule[1] === '*' || rule[1] === b);

/**
 * Check the people and agents behind one decision, including the evidence signer.
 *
 *   signer      { id }                the attestor key that signed the observation
 *   principals  [{ party, label, id, kind?, roles?, verify? }]
 *   disjoint    [[partyA, partyB]]    pairs of parties that must not share an id or a key; '*' matches any
 *
 * A principal with `verify` not false must resolve in the trust file. One that cannot be resolved
 * cannot establish independence, so the result holds instead of treating a declared name as proof.
 * Returns { ok, holds, identities }. `holds` lists { code, message } and is empty when ok.
 */
export function assessIndependence(project, { signer, principals = [], disjoint = [] }) {
  const trust = readTrust(project);
  const holds = [];
  const identities = [];
  const hold = (code, message) => holds.push({ code, message });
  if (!trust) return { ok: false, identities, holds: [{ code: 'grooming_identity_unverifiable', message: 'No protected trust file is configured for this project' }] };

  const observer = resolveTrustedIdentity(trust, { id: signer?.id, kind: 'attestor', roles: ['evidence-attestor'] });
  if (!observer.ok) hold('grooming_observer_untrusted', 'The evidence signer ' + (signer?.id ?? '(none)') + ' ' + observer.reason);
  else {
    identities.push({ party: 'observer', label: 'evidence signer', id: signer.id, fingerprint: observer.fingerprint });
    const aliases = trust.keys.filter(k => k.id !== signer.id && keyFingerprint(k) === observer.fingerprint);
    if (aliases.length)
      hold('grooming_independence_unverifiable', 'The evidence signer key is also registered as ' + aliases.map(k => k.id).join(', ') + '; one key under two identities is not independent');
  }

  for (const principal of principals) {
    const resolved = resolveTrustedIdentity(trust, principal);
    if (resolved.ok) identities.push({ party: principal.party, label: principal.label, id: principal.id, fingerprint: resolved.fingerprint });
    else if (principal.verify === false) identities.push({ party: principal.party, label: principal.label, id: principal.id, fingerprint: undefined });
    else hold(resolved.code, principal.label + ' ' + principal.id + ' ' + resolved.reason + '. A declared name cannot establish independence.');
  }

  for (const [i, a] of identities.entries()) for (const b of identities.slice(i + 1)) {
    if (a.party === b.party || !disjoint.some(rule => matches(rule, a.party, b.party) || matches(rule, b.party, a.party))) continue;
    if (a.id === b.id || (a.fingerprint && a.fingerprint === b.fingerprint))
      hold('grooming_independence_failed', a.label + ' ' + a.id + ' and ' + b.label + ' ' + b.id + ' are not independent' + (a.id === b.id ? '' : ' (they share one key)'));
  }
  return { ok: holds.length === 0, holds, identities };
}

// ---- Blind review ------------------------------------------------------------------------------

/**
 * Withholding the LE self-review from the PE is advisory on Portable: the run file is local, so
 * the host cannot prove the reviewer never read it. Only a signed observation that names the
 * first-assessment execution can raise it to guaranteed; see grooming-external-evidence.mjs.
 */
export const portableBlindReview = Object.freeze({ guaranteed: false, level: 'advisory',
  reason: 'The local run file cannot prove the first assessment was written without the LE self-review' });

/**
 * For hosts that need blind review as a hard requirement before an action (for example at the
 * first-assessment decision). Production holds unless a signed observation raised it above
 * advisory; experimental keeps it advisory. Not called by the Portable host itself.
 */
export function requireGuaranteedBlindReview(project, { guaranteed = false } = {}) {
  if (resolveGroomingAssurance(project).mode === ASSURANCE.experimental || guaranteed === true) return { guaranteed };
  throw new GroomingBlocked('grooming_blind_review_unverifiable', portableBlindReview.reason + '. Production holds until an evidence attestor signs the first-assessment execution.');
}
