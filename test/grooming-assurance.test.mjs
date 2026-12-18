// Assurance level and trusted identities for grooming: what counts as a verifiable identity and
// when independence cannot be guaranteed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as f from './helpers/grooming-fixture.mjs';
import {
  ASSURANCE, assessIndependence, installGroomingAssuranceGate, keyFingerprint, requireAssuranceCapability, requireGuaranteedBlindReview,
  resetGroomingAssuranceGate, resolveGroomingAssurance, resolveTrustedIdentity, readTrust, portableBlindReview,
} from '../runtime/grooming-assurance.mjs';

const setup = t => { t.after(resetGroomingAssuranceGate); return f.groomingProject(t, { assurance: 'production' }); };
const edit = (env, change) => {
  const file = join(env.project, 'trust.json');
  const trust = JSON.parse(readFileSync(file, 'utf8'));
  change(trust);
  writeFileSync(file, JSON.stringify(trust));
};
const disjoint = [['observer', '*'], ['reviewer', 'author'], ['owner', 'author']];
const principals = [
  { party: 'author', label: 'author', id: 'le' },
  { party: 'reviewer', label: 'reviewer', id: 'pe', kind: 'agent', roles: ['principal-engineer'] },
  { party: 'owner', label: 'owner', id: 'owner', kind: 'human', roles: ['human-owner'] },
  { party: 'starter', label: 'starter', id: 'operator', verify: false },
];
const assess = (env, overrides = {}) => assessIndependence(env.project, { signer: { id: 'observer' }, principals, disjoint, ...overrides });

test('production is the default and only the host gate or the trust file can choose experimental', t => {
  const env = setup(t);
  assert.deepEqual(resolveGroomingAssurance(env.project), { mode: ASSURANCE.production, source: 'default' });
  // Spellings, truthy values and anything but the literal never select it.
  for (const value of ['Experimental', 'experimental ', true, 1, { mode: 'EXPERIMENTAL' }, null, {}])
    { edit(env, trust => { trust.groomingAssurance = value; }); assert.equal(resolveGroomingAssurance(env.project).mode, 'production', JSON.stringify(value)); }
  edit(env, trust => { trust.groomingAssurance = 'experimental'; });
  assert.deepEqual(resolveGroomingAssurance(env.project), { mode: 'experimental', source: 'trust-file' });
  edit(env, trust => { trust.groomingAssurance = { mode: 'experimental' }; });
  assert.equal(resolveGroomingAssurance(env.project).mode, 'experimental');
  // A trust file for another project, or none, is production.
  edit(env, trust => { trust.project = join(env.project, 'elsewhere'); });
  assert.equal(readTrust(env.project), null);
  assert.equal(resolveGroomingAssurance(env.project).mode, 'production');
  // The host gate outranks the trust file; anything it cannot answer is production.
  edit(env, trust => { trust.project = env.project; trust.groomingAssurance = 'experimental'; });
  installGroomingAssuranceGate({ resolveMode: () => 'production' });
  assert.deepEqual(resolveGroomingAssurance(env.project), { mode: 'production', source: 'host-gate' });
  installGroomingAssuranceGate({ resolveMode: () => { throw new Error('gate down'); } });
  assert.deepEqual(resolveGroomingAssurance(env.project), { mode: 'production', source: 'host-gate-unusable' });
  assert.throws(() => installGroomingAssuranceGate({ resolveMode: 'experimental' }), /must be a function/);
});

test('the capability gate is called with the project and capability, and absent means no extra gate', t => {
  const env = setup(t);
  assert.equal(requireAssuranceCapability(env.project, 'maintenance-admission'), undefined);
  const seen = [];
  installGroomingAssuranceGate({ requireCapability: (...args) => { seen.push(args); throw new Error('not active'); } });
  assert.throws(() => requireAssuranceCapability(env.project, 'maintenance-admission'), /not active/);
  assert.deepEqual(seen, [[env.project, 'maintenance-admission']]);
});

test('only a trust-file key whose kind and roles match counts as a verifiable identity', t => {
  const env = setup(t);
  const trust = readTrust(env.project);
  assert.equal(resolveTrustedIdentity(trust, { id: 'pe', kind: 'agent', roles: ['principal-engineer'] }).ok, true);
  assert.equal(resolveTrustedIdentity(trust, { id: 'ghost' }).code, 'grooming_identity_unverifiable');
  assert.equal(resolveTrustedIdentity(trust, { id: 'pe', kind: 'human' }).code, 'grooming_identity_mismatch');
  assert.equal(resolveTrustedIdentity(trust, { id: 'pe', roles: ['human-owner'] }).code, 'grooming_identity_mismatch');
  assert.equal(resolveTrustedIdentity(trust, { id: 'pe', roles: ['principal-engineer', 'human-owner'] }).code, 'grooming_identity_mismatch');
  assert.equal(resolveTrustedIdentity(null, { id: 'pe' }).code, 'grooming_identity_unverifiable');
  assert.notEqual(keyFingerprint(trust.keys[0]), keyFingerprint(trust.keys[1]));
  assert.equal(keyFingerprint({ publicKey: 'not a key' }), undefined);
});

test('independent, verifiable identities pass; a declared name or a missing trust file holds', t => {
  const env = setup(t);
  const ok = assess(env);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.identities.map(i => i.party).sort(), ['author', 'observer', 'owner', 'reviewer', 'starter']);
  // A declared actor with no key in the trust file establishes nothing.
  const declared = assess(env, { principals: [...principals, { party: 'author', label: 'confirm submitter', id: 'freelancer' }] });
  assert.equal(declared.ok, false);
  assert.equal(declared.holds[0].code, 'grooming_identity_unverifiable');
  assert.match(declared.holds[0].message, /declared name cannot establish independence/);
  // The signer must itself be a trust-file evidence attestor.
  assert.equal(assess(env, { signer: { id: 'pe' } }).holds[0].code, 'grooming_observer_untrusted');
  assert.equal(assess(env, { signer: { id: 'nobody' } }).holds[0].code, 'grooming_observer_untrusted');
  delete process.env.POLYFORGE_AUTHORITY;
  assert.equal(assess(env).holds[0].code, 'grooming_identity_unverifiable');
});

test('one id, or one key under two ids, is one party and cannot review its own work', t => {
  const env = setup(t);
  // Reviewer and author are the same id.
  assert.equal(assess(env, { principals: [{ party: 'author', label: 'author', id: 'pe' }, principals[1]] }).holds[0].code, 'grooming_independence_failed');
  // The reviewer's key is registered a second time as the author's identity.
  edit(env, trust => { trust.keys.find(k => k.id === 'le').publicKey = trust.keys.find(k => k.id === 'pe').publicKey; });
  const shared = assess(env);
  assert.equal(shared.ok, false);
  assert.match(shared.holds.map(h => h.message).join(), /share one key/);
  // The evidence signer cannot also be any other party.
  edit(env, trust => { trust.keys.find(k => k.id === 'owner').publicKey = trust.keys.find(k => k.id === 'observer').publicKey; });
  assert.match(assess(env).holds.map(h => h.code).join(), /grooming_independence_unverifiable/);
  // A reviewer and an owner may be the same person; only authors are excluded.
  const env2 = f.groomingProject(t, { assurance: 'production' });
  const both = assess(env2, { principals: [{ party: 'reviewer', label: 'reviewer', id: 'hpe' }, { party: 'owner', label: 'owner', id: 'hpe' }, principals[0]] });
  assert.equal(both.ok, true);
  // The starter is compared by id even though it is not a key.
  assert.equal(assess(env2, { principals: [{ party: 'starter', label: 'starter', id: 'observer', verify: false }] }).holds[0].code, 'grooming_independence_failed');
});

test('blind review stays advisory on Portable; production holds until a signed statement raises it', t => {
  const env = setup(t);
  assert.equal(portableBlindReview.guaranteed, false);
  assert.equal(portableBlindReview.level, 'advisory');
  assert.throws(() => requireGuaranteedBlindReview(env.project), /grooming_blind_review_unverifiable/);
  assert.deepEqual(requireGuaranteedBlindReview(env.project, { guaranteed: true }), { guaranteed: true });
  edit(env, trust => { trust.groomingAssurance = 'experimental'; });
  assert.deepEqual(requireGuaranteedBlindReview(env.project), { guaranteed: false });
});
