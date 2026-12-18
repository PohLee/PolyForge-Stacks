// Activation policy for codebase grooming. The release matrix marks every capability untested, so
// nothing may run unless an operator opts in explicitly at the experimental level. These tests prove
// the gate with real negative cases (nothing enabled by default, by an environment name, by a
// hand-written flag map, by a wrong version, by a missing prerequisite) and real positive cases,
// on the shared policy, the Portable engine and the shared Graph host API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sign } from 'node:crypto';
import * as f from './helpers/grooming-fixture.mjs';
import {
  GROOMING_ACTIVATION_ENV, EXPERIMENT_STATEMENT, groomingCapabilityMatrix, createGroomingPolicy, requireGroomingCapability,
  groomingCapabilityActive, resolveGroomingCapabilities, experimentalGroomingActivation, releaseCeiling, compareVersions, placeholderVersion,
  checkGroomingTransition, GroomingBlocked,
} from '../shared/adlc/runtime/grooming.mjs';
import {
  capabilities, listOffers, answerOffer, recordPeReviewReceipt, portableExperimentalActivation, portableGroomingSupport,
  requirePortableGroomingCapability, resolvePortableGroomingCapabilities, validatePortableDownstream, validatePortableGrooming,
} from '../runtime/grooming-host.mjs';
import { supervisorEvidence } from './review-evidence-fixture.mjs';
import { deliver } from './helpers/grooming-delivery-fixture.mjs';

const { art } = f;
const names = Object.keys(groomingCapabilityMatrix);
const portableHost = { id: '@polyforge/stacks', version: '1.2.1', scopeId: '/work/project' };
const graphHost = { id: 'paperclip-polyforge-graph', version: '0.4.0', scopeId: 'company-1' };
const pack = { id: 'adlc', version: '1.1.0' };
const now = '2026-12-18T10:00:00Z';
const support = (over = {}) => Object.fromEntries(names.map(name => [name, { enabled: true, version: '0.1.0', ...over[name] }]));
// A document written by hand, as an operator would, with a level per capability.
const document = (host = portableHost, { levels = {}, only = names, pack: pinned = pack, ...over } = {}) => ({
  ...experimentalGroomingActivation({ scope: host.scopeId, host, pack: pinned, capabilities: Object.fromEntries(only.map(name => [name, '0.1.0'])), acknowledgedBy: 'operator', acknowledgedAt: '2026-12-01T00:00:00Z' }),
  ...over,
  capabilities: Object.fromEntries(only.map(name => [name, { level: 'experimental', version: '0.1.0', ...levels[name] }])),
});
const resolve = (over = {}) => resolveGroomingCapabilities({ declared: support(), activation: document(), host: portableHost, pack, now, ...over });
const blockedCode = (map, name) => map[name].code;

test('nothing is active by default: an unvalidated release needs an explicit operator document', () => {
  const map = resolve({ activation: undefined });
  for (const name of names) {
    assert.equal(map[name].enabled, false);
    assert.equal(map[name].code, 'grooming_activation_missing');
    assert.throws(() => requireGroomingCapability(map, name), /grooming_activation_missing/);
  }
  // The shipped matrix has validated nothing, so no level above experimental exists.
  assert.ok(Object.values(groomingCapabilityMatrix).every(row => row.tested === false));
  assert.ok(Object.values(groomingCapabilityMatrix).every(row => releaseCeiling(row) === 'experimental'));
});

test('a hand-written flag map or a map copied from a resolved one never passes a gate', () => {
  const handWritten = { 'grooming-audit': { enabled: true, version: '0.1.0' } };
  assert.throws(() => requireGroomingCapability(handWritten, 'grooming-audit'), /grooming_activation_unresolved/);
  assert.equal(groomingCapabilityActive(handWritten, 'grooming-audit'), false);
  const copy = { ...resolve() };
  assert.throws(() => requireGroomingCapability(copy, 'grooming-audit'), /grooming_activation_unresolved/);
  assert.equal(requireGroomingCapability(resolve(), 'grooming-audit').level, 'experimental');
  // The transition checks read the same gate: a hand-written flag cannot stand in for an activation.
  const decide = capabilities => () => checkGroomingTransition({ graphId: 'codebase-grooming', now }, { action: 'decide', nodeId: 'select-remedies', outcome: 'selected', capabilities });
  assert.throws(decide({ 'grooming-remediation': { enabled: true } }), /grooming_capability_missing/);
  assert.throws(decide(resolve({ activation: document(portableHost, { only: ['grooming-audit'] }) })), /grooming_capability_missing/);
  assert.throws(decide(resolve()), error => !/grooming_capability_missing/.test(error.message));
});

test('an environment name or a test runner never enables grooming', t => {
  const env = f.groomingProject(t, { activation: false });
  for (const NODE_ENV of ['test', 'development', 'production', undefined]) {
    const previous = process.env.NODE_ENV;
    if (NODE_ENV === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = NODE_ENV;
    t.after(() => { if (previous === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previous; });
    const map = resolvePortableGroomingCapabilities(env.project);
    assert.ok(names.every(name => map[name].enabled === false && map[name].code === 'grooming_activation_missing'), String(NODE_ENV));
  }
  assert.throws(() => requirePortableGroomingCapability(env.project, 'grooming-audit'), /grooming_activation_missing/);
});

test('only the experimental level is possible while a capability is untested; a missing level is a production request', () => {
  const experimental = resolve();
  assert.ok(names.every(name => experimental[name].enabled && experimental[name].level === 'experimental' && experimental[name].experimental === true));
  for (const level of ['validated', 'production']) {
    const map = resolve({ activation: document(portableHost, { only: ['grooming-audit'], levels: { 'grooming-audit': { level } } }) });
    assert.equal(map['grooming-audit'].enabled, false);
    assert.equal(blockedCode(map, 'grooming-audit'), 'grooming_capability_unvalidated');
    assert.match(map['grooming-audit'].reason, /experimental/);
  }
  const unspecified = resolve({ activation: { ...document(portableHost, { only: ['grooming-audit'] }), capabilities: { 'grooming-audit': { version: '0.1.0' } } } });
  assert.equal(blockedCode(unspecified, 'grooming-audit'), 'grooming_activation_level_required');
  const invalid = resolve({ activation: document(portableHost, { only: ['grooming-audit'], levels: { 'grooming-audit': { level: 'beta' } } }) });
  assert.equal(blockedCode(invalid, 'grooming-audit'), 'grooming_activation_invalid');
  assert.equal(blockedCode(resolve({ activation: document(portableHost, { only: ['grooming-audit'], levels: { 'grooming-audit': { enabled: false } } }) }), 'grooming-audit'), 'grooming_capability_not_activated');
});

test('versions are checked for every capability: placeholder, too old, unpinned and host or pack mismatches block', () => {
  assert.ok(placeholderVersion('0.0.0') && placeholderVersion('0.0.0-rc.1') && placeholderVersion('nonsense') && !placeholderVersion('0.1.0'));
  assert.equal(compareVersions('1.2.1', '1.2.1-rc.1'), 1);
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1);
  const zero = resolve({ declared: support({ 'grooming-audit': { version: '0.0.0' } }) });
  assert.equal(blockedCode(zero, 'grooming-audit'), 'grooming_capability_version');
  assert.match(zero['grooming-audit'].reason, /0\.0\.0 is not a version/);
  assert.equal(blockedCode(resolve({ declared: support({ 'grooming-audit': { version: undefined } }) }), 'grooming-audit'), 'grooming_capability_version');
  assert.equal(blockedCode(resolve({ declared: support({ 'grooming-audit': { version: '0.0.9' } }) }), 'grooming-audit'), 'grooming_capability_version');
  // The operator pinned another version than the host declares.
  const bumped = resolve({ declared: support({ 'grooming-audit': { version: '0.2.0' } }) });
  assert.equal(blockedCode(bumped, 'grooming-audit'), 'grooming_activation_version');
  // The host reports an unreleased or too old build.
  const placeholderHost = { ...portableHost, version: '0.0.0' };
  assert.equal(blockedCode(resolve({ host: placeholderHost, activation: document(placeholderHost) }), 'grooming-audit'), 'grooming_host_version');
  const oldHost = { ...portableHost, version: '1.2.0' };
  assert.equal(blockedCode(resolve({ host: oldHost, activation: document(oldHost) }), 'grooming-audit'), 'grooming_host_version');
  assert.equal(blockedCode(resolve({ host: { ...portableHost, id: 'someone-else' }, activation: document({ ...portableHost, id: 'someone-else' }) }), 'grooming-audit'), 'grooming_host_unsupported');
  // The pack must be the ADLC pack this capability was written for, even when the operator pinned it.
  const onPack = (id, version) => resolve({ pack: { id, version }, activation: document(portableHost, { pack: { id, version } }) });
  for (const version of ['1.0.9', '2.0.0', '0.0.0']) assert.equal(blockedCode(onPack('adlc', version), 'grooming-audit'), 'grooming_pack_incompatible', version);
  assert.equal(blockedCode(onPack('creative', '1.1.0'), 'grooming-audit'), 'grooming_pack_incompatible');
  assert.equal(blockedCode(onPack('adlc', '1.1.0'), 'grooming-audit'), undefined);
  assert.equal(blockedCode(onPack('adlc', '1.9.3'), 'grooming-audit'), undefined);
  // A document pinned to another pack than the host runs is refused before any capability is considered.
  assert.equal(blockedCode(resolve({ pack: { id: 'adlc', version: '1.9.3' } }), 'grooming-audit'), 'grooming_activation_pack');
});

test('the activation document must name this host, this pack and an explicit acknowledgement', () => {
  const code = over => blockedCode(resolve({ activation: { ...document(), ...over } }), 'grooming-audit');
  assert.equal(code({}), undefined);
  assert.equal(code({ scope: { id: '/work/other' } }), 'grooming_activation_scope');
  assert.equal(code({ host: { id: portableHost.id, version: '1.2.0' } }), 'grooming_activation_host');
  assert.equal(code({ pack: { id: 'adlc', version: '1.1.1' } }), 'grooming_activation_pack');
  assert.equal(code({ acknowledgement: { statement: 'ok', by: 'operator', at: '2026-12-01T00:00:00Z' } }), 'grooming_activation_unacknowledged');
  assert.equal(code({ acknowledgement: { statement: EXPERIMENT_STATEMENT, by: ' ', at: '2026-12-01T00:00:00Z' } }), 'grooming_activation_unacknowledged');
  assert.equal(code({ acknowledgement: { statement: EXPERIMENT_STATEMENT, by: 'operator', at: '2027-01-01T00:00:00Z' } }), 'grooming_activation_unacknowledged');
  assert.equal(code({ expiresAt: '2026-12-10T00:00:00Z' }), 'grooming_activation_expired');
  assert.equal(code({ expiresAt: '2026-11-30T00:00:00Z' }), 'grooming_activation_invalid');
  assert.equal(code({ expiresAt: '2026-12-31T00:00:00Z' }), undefined);
  assert.equal(code({ kind: 'something' }), 'grooming_activation_invalid');
  assert.equal(code({ version: 2 }), 'grooming_activation_invalid');
});

test('every prerequisite must be active, supported and at the same or a higher level', () => {
  // Remediation without its audit prerequisite.
  const noAudit = resolve({ activation: document(portableHost, { only: names.filter(n => n !== 'grooming-audit') }) });
  assert.equal(blockedCode(noAudit, 'grooming-audit'), 'grooming_capability_not_activated');
  for (const name of names.filter(n => n !== 'grooming-audit')) assert.equal(blockedCode(noAudit, name), 'grooming_capability_dependency', name);
  // The chain below downstream enforcement blocks maintenance, standalone maintenance and delegation.
  const noDownstream = resolve({ declared: support({ 'downstream-grooming-enforcement': { enabled: false } }) });
  assert.equal(blockedCode(noDownstream, 'downstream-grooming-enforcement'), 'grooming_capability_unsupported');
  for (const name of ['maintenance-admission', 'standalone-maintenance-admission', 'grooming-merge-delegation']) assert.equal(blockedCode(noDownstream, name), 'grooming_capability_dependency', name);
  assert.ok(noDownstream['grooming-audit'].enabled && noDownstream['grooming-remediation'].enabled && noDownstream['architecture-grooming-offer'].enabled);
  // A prerequisite may not be below the level of the capability that needs it.
  const policy = createGroomingPolicy(tested({ 'grooming-audit': { releaseLevel: 'validated', tested: true }, 'grooming-remediation': { releaseLevel: 'validated', tested: true } }));
  const mixed = policy.resolve({ declared: support(), host: portableHost, pack, now, activation: document(portableHost, { only: ['grooming-audit', 'grooming-remediation'],
    levels: { 'grooming-remediation': { level: 'validated' } } }) });
  assert.equal(mixed['grooming-audit'].level, 'experimental');
  assert.equal(blockedCode(mixed, 'grooming-remediation'), 'grooming_capability_dependency');
  assert.match(mixed['grooming-remediation'].reason, /same or a higher level/);
  // A prerequisite below the version a dependent needs.
  const old = createGroomingPolicy({ ...groomingCapabilityMatrix, 'grooming-remediation': { ...groomingCapabilityMatrix['grooming-remediation'], dependsOn: { 'grooming-audit': '0.2.0' } } });
  assert.equal(blockedCode(old.resolve({ declared: support(), activation: document(), host: portableHost, pack, now }), 'grooming-remediation'), 'grooming_capability_dependency');
});

// A matrix as a future release record would carry it: the capability is tested and its release level set.
function tested(overrides = {}, all = {}) {
  return Object.fromEntries(Object.entries(groomingCapabilityMatrix).map(([name, row]) => [name, { ...row, ...all, ...overrides[name] }]));
}

test('validated and production levels open only for a capability a release record has tested, on a pinned release', () => {
  const production = createGroomingPolicy(tested({}, { tested: true, releaseLevel: 'production' }));
  const asLevel = level => document(portableHost, { levels: Object.fromEntries(names.map(name => [name, { level }])) });
  assert.ok(names.every(name => production.resolve({ declared: support(), activation: asLevel('production'), host: portableHost, pack, now })[name].level === 'production'));
  // A tested capability whose release level is validated cannot be activated as production.
  const validated = createGroomingPolicy(tested({}, { tested: true, releaseLevel: 'validated' }));
  assert.equal(validated.resolve({ declared: support(), activation: asLevel('validated'), host: portableHost, pack, now })['grooming-audit'].level, 'validated');
  assert.equal(blockedCode(validated.resolve({ declared: support(), activation: asLevel('production'), host: portableHost, pack, now }), 'grooming-audit'), 'grooming_capability_unvalidated');
  // A release level that claims more than the test evidence is ignored.
  const overclaimed = createGroomingPolicy(tested({}, { tested: false, releaseLevel: 'production' }));
  assert.equal(blockedCode(overclaimed.resolve({ declared: support(), activation: asLevel('production'), host: portableHost, pack, now }), 'grooming-audit'), 'grooming_capability_unvalidated');
  // Production cannot run on a prerelease host or pack; the Graph host has no pinned release yet.
  const beta = { ...portableHost, version: '1.3.0-rc.1' };
  assert.equal(blockedCode(production.resolve({ declared: support(), activation: { ...asLevel('production'), host: { id: beta.id, version: beta.version } }, host: beta, pack, now }), 'grooming-audit'), 'grooming_host_version');
  const pre = { id: 'adlc', version: '1.2.0-rc.1' };
  assert.equal(blockedCode(production.resolve({ declared: support(), activation: { ...asLevel('production'), pack: pre }, host: portableHost, pack: pre, now }), 'grooming-audit'), 'grooming_pack_incompatible');
  const services = ['groomingLedger', 'groomingObservations', 'groomingPrBindings', 'resolveGroomingPeReviewReceipt', 'observeProtectedInputs', 'activeGroomingReviews'];
  const graph = production.resolve({ declared: support(), activation: document(graphHost, { levels: Object.fromEntries(names.map(name => [name, { level: 'production' }])) }), host: graphHost, pack, services, now });
  assert.equal(blockedCode(graph, 'grooming-audit'), 'grooming_host_unpinned');
  // Experimental on the unreleased Graph host works once its services exist.
  const experimental = resolveGroomingCapabilities({ declared: support(), activation: document(graphHost), host: graphHost, pack, services, now });
  assert.ok(names.every(name => experimental[name].enabled), JSON.stringify(experimental));
});

test('a Graph host needs the services each capability uses and a real build version', () => {
  const services = ['groomingLedger', 'groomingObservations', 'groomingPrBindings', 'resolveGroomingPeReviewReceipt', 'observeProtectedInputs', 'activeGroomingReviews'];
  const run = (host, list) => resolveGroomingCapabilities({ declared: support(), activation: document(host), host, pack, services: list, now });
  assert.ok(names.every(name => run(graphHost, services)[name].enabled));
  const noReceipts = run(graphHost, services.filter(s => s !== 'resolveGroomingPeReviewReceipt'));
  assert.equal(blockedCode(noReceipts, 'downstream-grooming-enforcement'), 'grooming_host_service_missing');
  assert.match(noReceipts['downstream-grooming-enforcement'].reason, /services\.resolveGroomingPeReviewReceipt/);
  assert.ok(noReceipts['grooming-audit'].enabled && noReceipts['grooming-remediation'].enabled);
  assert.equal(blockedCode(run(graphHost, []), 'grooming-audit'), 'grooming_host_service_missing');
  const zero = { ...graphHost, version: '0.0.0' };
  assert.equal(blockedCode(run(zero, services), 'grooming-audit'), 'grooming_host_version');
});

// ---- Portable host -------------------------------------------------------------------------------

test('Portable: the operator document is read from an absolute path, pinned to this build and project', t => {
  const env = f.groomingProject(t, { activation: false });
  const file = join(env.project, 'activation.json');
  const write = doc => { writeFileSync(file, JSON.stringify(doc)); process.env[GROOMING_ACTIVATION_ENV] = file; };
  const states = () => resolvePortableGroomingCapabilities(env.project);
  assert.equal(states()['grooming-audit'].code, 'grooming_activation_missing');
  process.env[GROOMING_ACTIVATION_ENV] = 'relative/activation.json';
  assert.equal(states()['grooming-audit'].code, 'grooming_activation_invalid');
  process.env[GROOMING_ACTIVATION_ENV] = join(env.project, 'missing.json');
  assert.equal(states()['grooming-audit'].code, 'grooming_activation_invalid');
  writeFileSync(file, '{ not json'); process.env[GROOMING_ACTIVATION_ENV] = file;
  assert.equal(states()['grooming-audit'].code, 'grooming_activation_invalid');
  const document = portableExperimentalActivation(env.project, { acknowledgedBy: 'operator' });
  write(document);
  const map = states();
  assert.ok(Object.keys(portableGroomingSupport).filter(n => portableGroomingSupport[n].enabled).every(n => map[n].enabled && map[n].experimental));
  // Merge delegation is not implemented on Portable and no document can switch it on.
  assert.equal(map['grooming-merge-delegation'].code, 'grooming_capability_unsupported');
  write({ ...document, scope: { id: join(env.project, 'elsewhere') } });
  assert.equal(states()['grooming-audit'].code, 'grooming_activation_scope');
  write({ ...document, host: { ...document.host, version: '9.9.9' } });
  assert.equal(states()['grooming-audit'].code, 'grooming_activation_host');
  write({ ...document, capabilities: { 'grooming-audit': { level: 'production', version: '0.1.0' } } });
  assert.equal(states()['grooming-audit'].code, 'grooming_capability_unvalidated');
  // Only the listed capabilities are on; the rest tell the operator what to add.
  write(portableExperimentalActivation(env.project, { acknowledgedBy: 'operator', capabilities: ['grooming-audit'] }));
  assert.ok(states()['grooming-audit'].enabled);
  assert.equal(states()['grooming-remediation'].code, 'grooming_capability_not_activated');
  assert.throws(() => portableExperimentalActivation(env.project, { acknowledgedBy: 'operator', capabilities: ['grooming-merge-delegation'] }), /cannot activate/);
  assert.throws(() => portableExperimentalActivation(env.project, {}), /who acknowledges/);
});

test('Portable: `capabilities` reports what is active, what is blocked and how to opt in', t => {
  const off = capabilities(f.groomingProject(t, { activation: false }).project);
  assert.equal(off.summary['grooming-audit'].active, false);
  assert.equal(off.summary['grooming-audit'].ceiling, 'experimental');
  assert.equal(off.activation.configured, false);
  assert.match(off.activation.experiment, new RegExp(GROOMING_ACTIVATION_ENV));
  const on = capabilities(f.groomingProject(t).project);
  assert.deepEqual(on.summary['grooming-audit'], { active: true, level: 'experimental', version: '0.1.0', experimental: true });
  assert.equal(on.summary['grooming-merge-delegation'].active, false);
});

const auditRequest = f.groomingRequest({ auditIntent: 'audit-only' });

test('Portable: without activation a grooming run does not start and nothing is written', t => {
  const env = f.groomingProject(t, { activation: false });
  assert.throws(() => env.runner('g1').start('codebase-grooming', { grooming_request: auditRequest }, 'assisted'), /grooming_activation_missing/);
  assert.equal(existsSync(join(env.project, '.polyforge', 'local', 'runs', 'g1.json')), false);
  assert.equal(f.ledgerOf(env.project).revision, 0);
  // A plain downstream start that carries grooming work stops on the same gate before its handoff is read.
  assert.throws(() => env.runner('triage-g').start('request-triage', { grooming_handoff: { kind: 'grooming-handoff' } }, 'assisted'), /grooming_activation_missing/);
  assert.equal(existsSync(join(env.project, '.polyforge', 'local', 'runs', 'triage-g.json')), false);
});

test('Portable: audit-only starts with an experimental audit; remediation needs its own opt-in', t => {
  const audit = f.groomingProject(t, { activation: ['grooming-audit'] });
  const run = audit.runner('g-audit');
  assert.ok(run.start('codebase-grooming', { grooming_request: auditRequest }, 'assisted'));
  assert.throws(() => audit.runner('g-remediate').start('codebase-grooming', { grooming_request: f.groomingRequest() }, 'assisted'), /grooming_capability_not_activated/);
  // Audit-and-remediate can start, but remediation decisions cannot be recorded without the capability.
  const full = f.groomingProject(t);
  assert.ok(full.runner('g-full').start('codebase-grooming', { grooming_request: f.groomingRequest() }, 'assisted'));
});

test('Portable: revoking, expiring or changing the activation stops an admitted run at its next transition and recovery', t => {
  const env = f.groomingProject(t);
  const r = env.runner('g-revoke');
  r.start('codebase-grooming', { grooming_request: auditRequest }, 'assisted');
  r.decide('entry-route', 'le', 'audit', ['grooming_request']);
  const keep = process.env[GROOMING_ACTIVATION_ENV];
  const document = JSON.parse(JSON.stringify(portableExperimentalActivation(env.project, { acknowledgedBy: 'operator' })));
  const file = env.activationFile;
  const use = doc => writeFileSync(file, JSON.stringify(doc));
  // Expiry
  use({ ...document, acknowledgement: { ...document.acknowledgement, at: '2026-01-01T00:00:00Z' }, expiresAt: '2026-02-01T00:00:00Z' });
  assert.throws(() => r.submit('inventory', 'le', { audit_scope: art(f.auditScope(auditRequest)) }), /grooming_activation_expired/);
  assert.throws(() => f.engine.recover(r.opts), /grooming_activation_expired/);
  // Revocation
  delete process.env[GROOMING_ACTIVATION_ENV];
  assert.throws(() => r.submit('inventory', 'le', { audit_scope: art(f.auditScope(auditRequest)) }), /grooming_activation_missing/);
  assert.throws(() => f.engine.recover(r.opts), /grooming_activation_missing/);
  // A level the release does not permit
  process.env[GROOMING_ACTIVATION_ENV] = file;
  use({ ...document, capabilities: Object.fromEntries(Object.entries(document.capabilities).map(([name, row]) => [name, { ...row, level: 'validated' }])) });
  assert.throws(() => r.submit('inventory', 'le', { audit_scope: art(f.auditScope(auditRequest)) }), /grooming_capability_unvalidated/);
  // Restored: the run continues where it stopped, and the failed attempts left nothing behind.
  use(document);
  assert.ok(f.engine.recover(r.opts));
  assert.ok(r.submit('inventory', 'le', { audit_scope: art(f.auditScope(auditRequest)) }));
  assert.equal(process.env[GROOMING_ACTIVATION_ENV], keep);
});

function architectureRun(env, runId, outcome) {
  const a = env.runner(runId);
  const review = (nodeId, who) => {
    const data = { nodeId, actor: who, session: 'review-' + who, isolationEvidence: 'separate context', outcome: 'approve', rationale: 'Checked', evidence: supervisorEvidence(a.opts, nodeId) };
    return f.engine.review(a.opts, { ...data, authority: { keyId: who, signature: sign(null, Buffer.from(f.engine.decisionSigningMessage(a.opts, data)), env.keys[who]).toString('base64') } });
  };
  a.start('architecture-improvement', { architecture_context: { id: 'ctx', version: '1' }, projectId: 'shop', repository: 'org/shop' }, 'assisted');
  a.submit('select-candidates', 'pe', { tech_debt_items: art({ items: [{ type: 'tech-debt', id: 'TD-1', title: 'Split upload', sourceEventId: 'ev-' + runId }] }) });
  review('select-candidates', 'cto');
  a.submit('prioritize-tech-debt', 'cto', { architecture_authorization: art({ itemId: 'TD-1', invariantIds: ['INV-1'], regressionStandards: ['replay'], priority: 1, capacityShare: 0.2 }) });
  review('prioritize-tech-debt', 'pe');
  return a.decide('authorize-tech-debt', 'cto', outcome, ['architecture_authorization']);
}

test('Portable: ordinary architecture work completes unchanged and offers nothing while the offer is inactive', t => {
  const env = f.groomingProject(t, { activation: false });
  const done = architectureRun(env, 'arch-quiet', 'accept');
  assert.equal(done.groomingOffer, undefined);
  assert.equal(done.groomingLedgerError, undefined);
  assert.deepEqual(listOffers(env.project), []);
  assert.throws(() => answerOffer({ project: env.project, offerId: 'offer-1', answer: { answerId: 'a', choice: 'skip' } }), /grooming_activation_missing/);
  // Nothing was recorded, so turning grooming on later does not replay history the operator never opted into.
  const store = join(env.project, '.agents');
  assert.equal(existsSync(store) && readdirSync(store, { recursive: true }).some(name => String(name).includes('ledger-')), false);
  assert.equal(f.ledgerOf(env.project).revision, 0);
});

test('Portable: with only the audit activated the offer stays off; with the offer activated it appears once', t => {
  const env = f.groomingProject(t, { activation: ['grooming-audit'] });
  architectureRun(env, 'arch-one', 'accept');
  assert.deepEqual(listOffers(env.project), []);
  assert.equal(f.ledgerOf(env.project).revision, 0);
  writeFileSync(env.activationFile, JSON.stringify(portableExperimentalActivation(env.project, { acknowledgedBy: 'operator', capabilities: ['grooming-audit', 'architecture-grooming-offer'] })));
  assert.equal(listOffers(env.project).length, 1);
  // The offer needs its audit: without the prerequisite it is off even though it is listed.
  writeFileSync(env.activationFile, JSON.stringify(portableExperimentalActivation(env.project, { acknowledgedBy: 'operator', capabilities: ['architecture-grooming-offer'] })));
  assert.deepEqual(listOffers(env.project), []);
  assert.equal(resolvePortableGroomingCapabilities(env.project)['architecture-grooming-offer'].code, 'grooming_capability_dependency');
});

test('Portable: enabling downstream enforcement alone cannot start or resume maintenance', t => {
  const capabilities = ['grooming-audit', 'grooming-remediation', 'downstream-grooming-enforcement'];
  const env = f.groomingProject(t, { activation: capabilities });
  const { handoff } = deliver(t, { env, destination: 'maintenance-change' });
  const start = () => env.runner('maintenance').start('maintenance-change', { grooming_handoff: handoff });
  assert.throws(start, /maintenance-admission/);
  const activate = names => writeFileSync(env.activationFile, JSON.stringify(portableExperimentalActivation(env.project,
    { acknowledgedBy: 'operator', capabilities: names })));
  activate([...capabilities, 'maintenance-admission']);
  start();
  const state = f.readLocalRun(env.project, 'maintenance');
  activate(capabilities);
  for (const action of ['submit', 'review', 'decide', 'recover'])
    assert.throws(() => validatePortableGrooming({ state, graph: { id: state.graphId }, action, payload: {} }), /maintenance-admission/);
});

test('Portable: grooming work cannot reach a downstream run or a receipt while enforcement is inactive', t => {
  const env = f.groomingProject(t, { activation: ['grooming-audit', 'grooming-remediation'] });
  const state = { project: env.project, runId: 'triage-x', graphId: 'request-triage', packId: 'adlc', packVersion: '1.1.0', inputs: { grooming_handoff: { kind: 'grooming-handoff' } } };
  const hook = action => validatePortableDownstream({ state, graph: { id: 'request-triage' }, node: undefined, action, payload: {} });
  for (const action of ['start', 'submit', 'decide', 'recover']) assert.throws(() => hook(action), /downstream-grooming-enforcement/, action);
  assert.throws(() => recordPeReviewReceipt(env.project, { kind: 'grooming_pe_review_receipt' }), /downstream-grooming-enforcement/);
  // Dropping the handoff is no way around the binding of a pull request that grooming work owns.
  const bare = { ...state, inputs: {} };
  assert.equal(validatePortableDownstream({ state: bare, graph: { id: 'request-triage' }, node: undefined, action: 'start', payload: {} }), undefined);
  // With enforcement active the gate passes and the handoff itself is then verified (and refused here).
  const on = f.groomingProject(t);
  assert.throws(() => validatePortableDownstream({ state: { ...state, project: on.project }, graph: { id: 'request-triage' }, node: undefined, action: 'start', payload: {} }), /grooming_handoff must be a versioned/);
});

test('Portable: grooming graphs refuse every action while their audit is inactive, including recovery', t => {
  const env = f.groomingProject(t, { activation: false });
  const state = { project: env.project, runId: 'g-x', graphId: 'codebase-grooming', packId: 'adlc', packVersion: '1.1.0', inputs: { grooming_request: auditRequest } };
  for (const action of ['start', 'submit', 'decide', 'recover'])
    assert.throws(() => validatePortableGrooming({ state, graph: { id: 'codebase-grooming' }, node: { id: 'inventory' }, action, payload: { artifacts: {} } }), error => error instanceof Error && /grooming_activation_missing/.test(error.message), action);
  // Ordinary graphs are not grooming graphs and are never gated.
  assert.equal(validatePortableGrooming({ state: { ...state, graphId: 'request-triage' }, graph: { id: 'request-triage' }, action: 'start', payload: {} }), undefined);
  assert.ok(GroomingBlocked);
});
