// Production admission of grooming work on the real Portable engine, with a simulated evidence
// provider. Nothing here reaches a real flag service, repository host or deployment system.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as f from './helpers/grooming-fixture.mjs';
import { deliver as prepareDelivery } from './helpers/grooming-delivery-fixture.mjs';
const deliver = (t, options) => prepareDelivery(t, { ...options, env: f.groomingProject(t, { assurance: 'production' }) });
import { foldLedger } from '../shared/adlc/runtime/grooming.mjs';
import { createExternalEvidenceAdapter, createKeySigner, enforceTrustedAdmission, ADMISSION_WINDOW_MINUTES } from '../runtime/grooming-external-evidence.mjs';
import { installGroomingAssuranceGate, resetGroomingAssuranceGate, resolveGroomingAssurance } from '../runtime/grooming-assurance.mjs';

// The version the engine starts when none is named: the first matching graph of the packed definition.
const packed = JSON.parse(readFileSync(new URL('../dist/portable/adlc/definition.json', import.meta.url), 'utf8'));
const versionOf = id => packed.graphs.find(g => g.id === id).version;
const TRIAGE = { graphId: 'request-triage', graphVersion: versionOf('request-triage'), mode: 'manual' };
const MAINTENANCE = { graphId: 'maintenance-change', graphVersion: versionOf('maintenance-change'), mode: 'assisted' };

/** A provider that answers from a script instead of reading a flag service or repository host. */
function simulatedProvider(env, tweak = () => undefined) {
  const calls = [];
  return { id: 'simulated-evidence', calls, async observe(request) {
    calls.push(request);
    const at = new Date().toISOString();
    const first = f.readLocalRun(env.project, 'source').assignments['first-assessment'];
    const reply = {
      observedAt: at, protectedInputDigest: env.handoff.risk.protectedInputDigest, recoveryEvidence: env.handoff.delivery.recoveryEvidence,
      facts: { currentSha: f.BASE, currentShaObserved: true, externalEvidence: { observedAt: at, complete: true, flagChanged: false, newCallers: [], protectionRestored: false,
        sources: Object.fromEntries(['callers', 'flags', 'recovery'].map(name => [name, { ref: 'simulated:' + name, observedAt: at, complete: true }])) } },
      blindReview: { actor: first.actor, executionId: first.session, selfReviewAccessed: false, evidenceRef: 'simulated:isolation' },
    };
    return tweak(reply, request) ?? reply;
  } };
}

const adapterFor = (env, provider, overrides = {}) => createExternalEvidenceAdapter({ provider, signer: createKeySigner('observer', env.keys.observer),
  signingMessage: f.engine.startSigningMessage, ...overrides });

const triageInputs = (env, id) => ({ source_request: { id, version: '1' }, grooming_handoff: env.handoff });
const startOptions = (env, runId, target, inputs) => ({ project: env.project, mode: target.mode, stack: 'adlc', runId, graphId: target.graphId,
  graphVersion: target.graphVersion, inputs, baselineSha: f.BASE });

async function admit(env, runId, { target = TRIAGE, provider = simulatedProvider(env), inputs = triageInputs(env, runId) } = {}) {
  const attestation = await adapterFor(env, provider).attestStart(startOptions(env, runId, target, inputs));
  return () => env.runner(runId).start(target.graphId, inputs, target.mode, { attestation, graphVersion: target.graphVersion });
}

/** An attestation the evidence attestor signed over hand-built claims, for tests that tamper with them. */
function signedClaims(env, runId, claims, { target = TRIAGE, inputs = triageInputs(env, runId) } = {}) {
  const attestation = { keyId: 'observer', claims };
  const message = f.engine.startSigningMessage({ project: env.project, mode: target.mode, stack: 'adlc', runId, graphId: target.graphId, graphVersion: target.graphVersion, inputs, attestation });
  return { attestation: { ...attestation, signature: sign(null, Buffer.from(message), env.keys.observer).toString('base64') }, inputs };
}
const startWith = (env, runId, { attestation, inputs }, target = TRIAGE) =>
  env.runner(runId).start(target.graphId, inputs, target.mode, { attestation, graphVersion: target.graphVersion });

function editTrust(env, edit) {
  const file = join(env.project, 'trust.json');
  const trust = JSON.parse(readFileSync(file, 'utf8'));
  edit(trust);
  writeFileSync(file, JSON.stringify(trust));
}
const receipts = (env, env2 = env) => Object.values(foldLedger(f.ledgerOf(env2.project)).handoffs).flatMap(h => h.receipts);
const cleanGate = t => t.after(resetGroomingAssuranceGate);
// The fixture opts into the experimental assurance level by default; admission tests run production.
const deliverProduction = (t, options = {}) => deliver(t, { env: f.groomingProject(t, { assurance: 'production' }), ...options });

test('production admits a handoff only on a fresh attested observation bound to this handoff, run and purpose', async t => {
  cleanGate(t);
  const env = deliverProduction(t, { destination: 'request-triage' });
  const provider = simulatedProvider(env);
  const start = await admit(env, 'triage-ok', { provider });
  // The provider saw the exact handoff, the receiving run and its purpose, and nothing else.
  assert.equal(provider.calls.length, 1);
  assert.equal(provider.calls[0].purpose, 'downstream-admission');
  assert.equal(provider.calls[0].targetRunId, 'triage-ok');
  assert.equal(provider.calls[0].handoffId, env.handoff.id);
  assert.equal(start().runId, 'triage-ok');
  assert.equal(receipts(env).length, 1);
  assert.equal(resolveGroomingAssurance(env.project).mode, 'production');
});

test('production holds when the start has no attestation even though the recorded revalidation is fresh', t => {
  cleanGate(t);
  const env = deliverProduction(t, { destination: 'request-triage' });
  // The legacy flow: nothing but the past. A fresh recorded revalidation is not admission evidence.
  assert.throws(() => env.runner('legacy').start('request-triage', triageInputs(env, 'legacy'), 'manual'), /grooming_admission_observation_missing/);
  // An attestation that signs other claims is not an observation either.
  assert.throws(() => startWith(env, 'other-claims', signedClaims(env, 'other-claims', { currentContracts: true })), /grooming_admission_observation_missing/);
  assert.equal(receipts(env).length, 0);
});

test('experimental mode is chosen only by the host or the protected trust file, never by input', async t => {
  cleanGate(t);
  const env = deliverProduction(t, { destination: 'request-triage' });
  // Input, claims and attestation fields cannot select the older flow.
  const inputs = { ...triageInputs(env, 'sneaky'), groomingAssurance: 'experimental', assurance: 'experimental' };
  assert.throws(() => env.runner('sneaky').start('request-triage', inputs, 'manual'), /./);
  assert.throws(() => startWith(env, 'sneaky-claims', signedClaims(env, 'sneaky-claims', { groomingAssurance: 'experimental', mode: 'experimental' })), /grooming_admission_observation_missing/);
  // A host gate that fails or answers anything but the literal keeps production.
  for (const resolveMode of [() => { throw new Error('boom'); }, () => 'Experimental', () => undefined, () => true])
    { installGroomingAssuranceGate({ resolveMode }); assert.equal(resolveGroomingAssurance(env.project).mode, 'production'); }
  // The explicit host choice and the explicit trust-file choice keep the older flow.
  installGroomingAssuranceGate({ resolveMode: () => 'experimental' });
  assert.equal(env.runner('by-gate').start('request-triage', triageInputs(env, 'by-gate'), 'manual').runId, 'by-gate');
  resetGroomingAssuranceGate();
  editTrust(env, trust => { trust.groomingAssurance = { mode: 'experimental' }; });
  assert.equal(resolveGroomingAssurance(env.project).source, 'trust-file');
  assert.equal(env.runner('by-trust').start('request-triage', triageInputs(env, 'by-trust'), 'manual').runId, 'by-trust');
  // The host gate outranks the trust file, so the host can force production back.
  installGroomingAssuranceGate({ resolveMode: () => 'production' });
  assert.throws(() => env.runner('forced').start('request-triage', triageInputs(env, 'forced'), 'manual'), /grooming_admission_observation_missing/);
  assert.equal(receipts(env).length, 2);
});

test('experimental keeps its past-only freshness check, including the stale evidence hold', t => {
  cleanGate(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-18T09:00:00Z') });
  const env = deliverProduction(t, { destination: 'request-triage' });
  editTrust(env, trust => { trust.groomingAssurance = 'experimental'; });
  t.mock.timers.tick(25 * 3_600_000);
  assert.throws(() => env.runner('late').start('request-triage', triageInputs(env, 'late'), 'manual'), /grooming_evidence_stale/);
});

test('a missing, mismatched or foreign observation never admits', async t => {
  cleanGate(t);
  const env = deliverProduction(t, { destination: 'request-triage' });
  const observe = async (overrides = {}) => (await adapterFor(env, simulatedProvider(env)).observeAdmission({ handoff: env.handoff, purpose: 'downstream-admission',
    targetRunId: 'run-x', targetGraphId: 'request-triage', baselineSha: f.BASE, ...overrides })).observation;
  const cases = [
    ['another run', await observe({ targetRunId: 'someone-else' }), /grooming_admission_binding_mismatch.*targetRunId/],
    ['another graph', await observe({ targetGraphId: 'implementation' }), /grooming_admission_binding_mismatch.*targetGraphId/],
    ['another purpose', await observe({ purpose: 'maintenance-admission' }), /grooming_admission_purpose_mismatch/],
    ['another handoff revision', await observe({ handoff: { ...env.handoff, revision: '2' } }), /grooming_admission_binding_mismatch.*handoff/],
    ['another handoff body', await observe({ handoff: { ...env.handoff, delivery: { ...env.handoff.delivery, scope: 'wider' } } }), /grooming_admission_binding_mismatch.*handoffDigest/],
  ];
  for (const [label, observation, pattern] of cases)
    assert.throws(() => startWith(env, 'run-x', signedClaims(env, 'run-x', { groomingAdmission: observation })), pattern, label);
  // An observation with extra fields or a wrong version is malformed, not tolerated.
  const good = await observe();
  assert.throws(() => startWith(env, 'run-x', signedClaims(env, 'run-x', { groomingAdmission: { ...good, extra: true } })), /grooming_admission_observation_malformed/);
  assert.throws(() => startWith(env, 'run-x', signedClaims(env, 'run-x', { groomingAdmission: { ...good, version: 2 } })), /grooming_admission_observation_malformed/);
  assert.equal(receipts(env).length, 0);
  // The honest observation for this run admits.
  assert.equal(startWith(env, 'run-x', signedClaims(env, 'run-x', { groomingAdmission: good })).runId, 'run-x');
});

test('an observation outlives neither its window nor the evidence the run already recorded', async t => {
  cleanGate(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-18T09:00:00Z') });
  const env = deliverProduction(t, { destination: 'request-triage' });
  // Observed, then the clock moves past the admission window.
  const late = await admit(env, 'too-late');
  // Observed before the grooming run recorded its own evidence: an old observation replayed.
  const base = (await adapterFor(env, simulatedProvider(env)).observeAdmission({ handoff: env.handoff, purpose: 'downstream-admission', targetRunId: 'replayed',
    targetGraphId: 'request-triage', baselineSha: f.BASE })).observation;
  const at = new Date(Date.now() - 120_000).toISOString();
  const old = { ...base, observedAt: at, expiresAt: new Date(Date.now() - 120_000 + ADMISSION_WINDOW_MINUTES * 60_000).toISOString(),
    facts: { ...base.facts, externalEvidence: { ...base.facts.externalEvidence, observedAt: at, sources: Object.fromEntries(Object.entries(base.facts.externalEvidence.sources).map(([k, v]) => [k, { ...v, observedAt: at }])) } } };
  assert.throws(() => startWith(env, 'replayed', signedClaims(env, 'replayed', { groomingAdmission: old })), /grooming_admission_observation_old/);
  // A long-lived self-issued observation is refused outright.
  const long = { ...base, expiresAt: new Date(Date.now() + 24 * 3_600_000).toISOString() };
  assert.throws(() => startWith(env, 'replayed', signedClaims(env, 'replayed', { groomingAdmission: long })), /grooming_admission_observation_window/);
  // An observation dated in the future is refused.
  const future = { ...base, observedAt: new Date(Date.now() + 60_000).toISOString(), expiresAt: new Date(Date.now() + 120_000).toISOString() };
  assert.throws(() => startWith(env, 'replayed', signedClaims(env, 'replayed', { groomingAdmission: future })), /grooming_admission_observation_future/);
  t.mock.timers.tick((ADMISSION_WINDOW_MINUTES + 1) * 60_000);
  assert.throws(late, /grooming_admission_observation_stale/);
  assert.equal(receipts(env).length, 0);
});

test('a new caller, a flag change, a restored protection or a changed recovery plan stops admission', async t => {
  cleanGate(t);
  const env = deliverProduction(t, { destination: 'request-triage' });
  const withEvidence = patch => reply => ({ ...reply, facts: { ...reply.facts, externalEvidence: { ...reply.facts.externalEvidence, ...patch } } });
  const withFacts = patch => reply => ({ ...reply, facts: { ...reply.facts, ...patch } });
  const cases = [
    ['a new caller', withEvidence({ newCallers: ['src/billing/new-user.mjs'] }), /grooming_admission_revalidation_reopen_finding.*New caller/],
    ['a flag change on an unchanged SHA', withEvidence({ flagChanged: true }), /grooming_admission_revalidation_reopen_finding.*flag changed/i],
    ['a restored protection', withEvidence({ protectionRestored: true }), /grooming_admission_revalidation_reopen_finding.*Protection restored/],
    ['incomplete external evidence', withEvidence({ complete: false }), /grooming_admission_revalidation_hold/],
    ['a changed recovery plan', withFacts({ recoveryPlanChanged: true }), /grooming_admission_revalidation_reopen_remedy/],
    ['changed scope', withFacts({ scopeChanged: true }), /grooming_admission_revalidation_reopen_remedy/],
    ['changed claim facts', withFacts({ claimFactsChanged: true }), /grooming_admission_revalidation_reopen_finding/],
    ['a target that was not observed', withFacts({ currentShaObserved: false }), /grooming_admission_target_unobserved/],
    ['a moved target without comparisons', withFacts({ currentSha: 'c'.repeat(40) }), /grooming_admission_observation_malformed.*comparisons/],
    ['a moved target with failed comparisons', withFacts({ currentSha: 'c'.repeat(40), comparisons: [{ name: 'callers', result: 'changed' }], equivalenceProven: false }), /grooming_admission_revalidation_hold/],
    ['a changed recovery rehearsal', reply => ({ ...reply, recoveryEvidence: 'rehearsal:other' }), /grooming_admission_facts_changed.*recovery/],
    ['a changed protected input inventory', reply => ({ ...reply, protectedInputDigest: f.groomingDigest('changed') }), /grooming_admission_facts_changed.*protected input/],
    ['no coverage of recovery', reply => ({ ...reply, facts: { ...reply.facts, externalEvidence: { ...reply.facts.externalEvidence,
      sources: { callers: reply.facts.externalEvidence.sources.callers, flags: reply.facts.externalEvidence.sources.flags } } } }), /grooming_admission_observation_missing.*recovery/],
    ['incomplete flag coverage', reply => ({ ...reply, facts: { ...reply.facts, externalEvidence: { ...reply.facts.externalEvidence,
      sources: { ...reply.facts.externalEvidence.sources, flags: { ...reply.facts.externalEvidence.sources.flags, complete: false } } } } }), /grooming_admission_observation_missing.*flags/],
    ['an unknown fact', withFacts({ somethingNew: true }), /grooming_admission_observation_malformed.*Unknown fact/],
  ];
  for (const [label, tweak, pattern] of cases) {
    const runId = 'case-' + cases.findIndex(c => c[0] === label);
    const start = await admit(env, runId, { provider: simulatedProvider(env, tweak) });
    assert.throws(start, pattern, label);
  }
  assert.equal(receipts(env).length, 0);
  // None of those left a run behind; the clean observation still admits.
  assert.equal((await admit(env, 'clean'))().runId, 'clean');
});

test('maintenance admission is its own purpose and cannot borrow a downstream observation', async t => {
  cleanGate(t);
  const env = deliverProduction(t, { destination: 'maintenance-change' });
  const inputs = { grooming_handoff: env.handoff };
  const provider = simulatedProvider(env);
  const borrowed = await adapterFor(env, provider).observeAdmission({ handoff: env.handoff, purpose: 'downstream-admission', targetRunId: 'maint', targetGraphId: 'maintenance-change', baselineSha: f.BASE });
  assert.throws(() => startWith(env, 'maint', signedClaims(env, 'maint', borrowed.claims, { target: MAINTENANCE, inputs }), MAINTENANCE), /grooming_admission_purpose_mismatch/);
  assert.throws(() => env.runner('maint').start('maintenance-change', inputs, 'assisted'), /grooming_admission_observation_missing/);
  const start = await admit(env, 'maint', { target: MAINTENANCE, provider, inputs });
  assert.equal(provider.calls.at(-1).purpose, 'maintenance-admission');
  assert.equal(start().runId, 'maint');
  assert.equal(receipts(env).length, 1);
});

test('blind review counts only when the attestor signs the recorded first-assessment execution', async t => {
  cleanGate(t);
  const env = deliverProduction(t, { destination: 'request-triage' });
  const blind = patch => reply => ({ ...reply, blindReview: { ...reply.blindReview, ...patch } });
  const cases = [
    ['no statement', reply => { const { blindReview: _drop, ...rest } = reply; return rest; }],
    ['another execution', blind({ executionId: 'session-pe-elsewhere' })],
    ['another reviewer', blind({ actor: 'pe2' })],
    ['a reviewer that read the self-review', blind({ selfReviewAccessed: true })],
    ['no evidence reference', blind({ evidenceRef: '' })],
  ];
  for (const [label, tweak] of cases)
    assert.throws(await admit(env, 'blind-' + cases.findIndex(c => c[0] === label), { provider: simulatedProvider(env, tweak) }), /grooming_blind_review_unverified/, label);
  assert.equal(receipts(env).length, 0);
});

test('an evidence signer that is not independent of the work, or not verifiable, holds production', async t => {
  cleanGate(t);
  // The signer key also registered under a second identity is one party, not two.
  const alias = deliverProduction(t, { destination: 'request-triage' });
  editTrust(alias, trust => { const observer = trust.keys.find(k => k.id === 'observer'); trust.keys.push({ ...observer, id: 'observer-copy' }); });
  assert.throws(await admit(alias, 'aliased'), /grooming_independence_unverifiable.*observer-copy/);

  // The PE reviewer holding the signer's key could approve and observe at once.
  const shared = deliverProduction(t, { destination: 'request-triage' });
  editTrust(shared, trust => { trust.keys.find(k => k.id === 'pe').publicKey = trust.keys.find(k => k.id === 'observer').publicKey; });
  assert.throws(await admit(shared, 'shared-key'), /grooming_independence_(failed|unverifiable)/);

  // A declared author with no key in the trust file cannot establish independence.
  const declared = deliverProduction(t, { destination: 'request-triage' });
  editTrust(declared, trust => { trust.keys = trust.keys.filter(k => k.id !== 'le'); });
  assert.throws(await admit(declared, 'declared-author'), /grooming_identity_unverifiable.*le/);

  // A reviewer key whose recorded kind or roles no longer match is not that reviewer.
  const demoted = deliverProduction(t, { destination: 'request-triage' });
  editTrust(demoted, trust => { trust.keys.find(k => k.id === 'pe').kind = 'human'; });
  assert.throws(await admit(demoted, 'demoted-reviewer'), /grooming_identity_mismatch.*pe/);

  // A signer that is no longer an evidence attestor in the trust file.
  const revoked = deliverProduction(t, { destination: 'request-triage' });
  const start = await admit(revoked, 'revoked-signer');
  editTrust(revoked, trust => { trust.keys.find(k => k.id === 'observer').roles = ['observer']; });
  assert.throws(start, /Invalid start attestation|grooming_observer_untrusted|grooming_admission_observation_missing/);
});

test('a manual grooming origin needs human reviewer keys behind its approvals', async t => {
  cleanGate(t);
  const env = deliverProduction(t, { mode: 'manual', destination: 'request-triage' });
  assert.equal((await admit(env, 'manual-ok'))().runId, 'manual-ok');
});

test('the activation gate is asked for the admission capability before the observation is read', t => {
  cleanGate(t);
  const asked = [];
  const call = (purpose, extra) => enforceTrustedAdmission({ project: 'p', receiving: {}, payload: {}, verified: {}, purpose, ...extra });
  // The host's own gate takes precedence over an installed one; neither lets the call proceed on its own.
  installGroomingAssuranceGate({ requireCapability: (_project, capability) => { asked.push('installed:' + capability); } });
  assert.throws(() => call('maintenance-admission', { requireCapability: (_project, capability) => { asked.push('host:' + capability); throw new Error('not active'); } }), /not active/);
  assert.deepEqual(asked, ['host:maintenance-admission']);
  // With only the installed gate, it is asked for the capability that matches the purpose, then production continues to its own checks.
  assert.throws(() => call('downstream-admission'), TypeError);
  assert.deepEqual(asked.slice(1), ['installed:downstream-grooming-enforcement']);
  installGroomingAssuranceGate({ requireCapability: (_project, capability) => { throw new Error('installed gate: ' + capability); } });
  assert.throws(() => call('maintenance-admission'), /installed gate: maintenance-admission/);
});

test('the adapter fails closed: stale, missing or failing providers and signers produce no attestation', async t => {
  cleanGate(t);
  const env = deliverProduction(t, { destination: 'request-triage' });
  const attest = (provider, overrides) => adapterFor(env, provider, overrides).attestStart(startOptions(env, 'adapter', TRIAGE, triageInputs(env, 'adapter')));
  // A cached reply from before the request is not an observation.
  await assert.rejects(attest(simulatedProvider(env, reply => ({ ...reply, observedAt: new Date(Date.now() - 3_600_000).toISOString() }))), /grooming_provider_stale/);
  await assert.rejects(attest(simulatedProvider(env, reply => ({ ...reply, observedAt: new Date(Date.now() + 3_600_000).toISOString() }))), /grooming_provider_stale/);
  await assert.rejects(attest({ id: 'empty', observe: async () => undefined }), /grooming_provider_failed/);
  await assert.rejects(attest({ id: 'down', observe: async () => { throw new Error('flag service unreachable'); } }), /flag service unreachable/);
  await assert.rejects(attest(simulatedProvider(env), { signer: { keyId: 'observer', sign: async () => { throw new Error('signing service down'); } } }), /signing service down/);
  // A signer without the right key produces a signature the engine refuses.
  const wrong = await attest(simulatedProvider(env), { signer: createKeySigner('observer', env.keys.le) });
  assert.throws(() => startWith(env, 'adapter', { attestation: wrong, inputs: triageInputs(env, 'adapter') }), /Invalid start attestation/);
  // The interface itself is checked up front.
  assert.throws(() => createExternalEvidenceAdapter({ provider: { id: 'x' }, signer: createKeySigner('observer', env.keys.observer) }), /observe/);
  assert.throws(() => createExternalEvidenceAdapter({ provider: simulatedProvider(env), signer: { keyId: 'observer' } }), /sign/);
  await assert.rejects(adapterFor(env, simulatedProvider(env), { signingMessage: undefined }).attestStart(startOptions(env, 'adapter', TRIAGE, triageInputs(env, 'adapter'))), /signingMessage/);
});
