import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { projectPath } from '../runtime/project-path.mjs';
import { sha256 } from '../shared/adlc/scheduling/canonical.mjs';
import { schedulingAuthorityCapability, schedulingOperationSigningMessage, schedulingPayloadDigest, verifySchedulingOperation } from '../runtime/scheduler-authority.mjs';

test('signed scheduler operations bind authority, host context, inventory and ledger', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'scheduler-authority-'));
  const previous = process.env.POLYFORGE_AUTHORITY;
  try {
    const project = projectPath(dir), owner = generateKeyPairSync('ed25519'), observer = generateKeyPairSync('ed25519'), foreign = generateKeyPairSync('ed25519');
    const pub = key => key.publicKey.export({ type: 'spki', format: 'pem' });
    const config = { project, keys: [
      { id: 'owner', kind: 'human', roles: ['human-owner'], publicKey: pub(owner) },
      { id: 'observer', kind: 'attestor', roles: ['evidence-attestor'], publicKey: pub(observer) },
      { id: 'wrong-role', kind: 'attestor', roles: ['other'], publicKey: pub(foreign) },
    ], models: [{ agentId: 'worker', model: 'model-a', vendor: 'vendor-a', seats: ['development'] }] };
    process.env.POLYFORGE_AUTHORITY = path.join(dir, 'trust.json');
    writeFileSync(process.env.POLYFORGE_AUTHORITY, JSON.stringify(config));
    const profile = { mode: 'signed', trustFileCustody: 'operator-protected', attestorKeyCustody: 'operator-protected' };
    const payload = { result: 'ok' };
    const base = { action: 'start', project, deliveryKey: 'delivery', runId: 'run', requestId: 'request', entryId: 'entry', epoch: 1, revision: 2,
      planDigest: sha256('plan'), candidateDigest: null, actor: 'worker', executionId: 'worker-thread', session: 'session', model: 'model-a', vendor: 'vendor-a', nonce: 'nonce',
      issuedAt: '2026-01-01T00:00:00.000Z', expiresAt: '2026-01-01T01:00:00.000Z', payloadDigest: sha256(payload) };
    const binding = operation => Object.fromEntries(Object.entries(operation).filter(([k]) => !['issuedAt', 'expiresAt', 'payloadDigest'].includes(k)));
    const context = operation => ({ binding: binding(operation), usedNonces: [], now: '2026-01-01T00:30:00.000Z', leadExecutionId: 'lead-thread', leadActorId: 'lead', entry: { entryId: 'entry', requestId: 'request', deliveryKey: 'delivery', role: 'development', actor: 'worker', executionId: 'worker-thread', session: 'session', state: 'sent', everStarted: false } });
    const signed = (operation, key, keyId) => ({ keyId, signature: sign(null, Buffer.from(schedulingOperationSigningMessage(operation)), key.privateKey).toString('base64') });
    const check = (operation = base, options = {}) => verifySchedulingOperation({ operation, payload, profile, context: context(operation), signature: signed(operation, observer, 'observer'), ...options });
    assert.equal(schedulingAuthorityCapability().reason, 'protected_signed_authority_required');
    assert.notEqual(schedulingPayloadDigest(null), schedulingPayloadDigest('null'));
    assert.equal(check(base, { profile: { mode: 'harness' } }).reason, 'protected_signed_authority_required');
    assert.equal(check().ok, true);
    for (const action of ['enable', 'plan']) {
      const op = { ...base, action, actor: 'owner', model: null, vendor: null };
      assert.equal(check(op, { signature: signed(op, owner, 'owner') }).ok, true);
      assert.equal(check(op, { signature: signed(op, observer, 'observer') }).reason, 'signer_role_mismatch');
    }
    for (const [action, state] of [['exit', 'running'], ['never-started', 'unknown'], ['reconcile', 'released']]) {
      const op = { ...base, action };
      const ctx = context(op); ctx.entry.state = state;
      assert.equal(check(op, { context: ctx }).ok, true);
    }
    const original = context(base);
    for (const [field, value] of Object.entries({ project: projectPath(tmpdir()), entryId: 'another', requestId: 'other', action: 'exit', epoch: 2, revision: 3, planDigest: sha256('other'), candidateDigest: sha256('candidate'), actor: 'intruder', executionId: 'other', session: 'other', nonce: 'other' })) {
      const op = { ...base, [field]: value };
      assert.equal(check(op, { context: original }).reason, 'binding_mismatch', field);
    }
    assert.equal(check(base, { context: { ...original, usedNonces: ['nonce'] } }).reason, 'nonce_replayed');
    assert.equal(check(base, { context: { ...original, leadExecutionId: 'worker-thread' } }).reason, 'independent_execution_required');
    assert.equal(check(base, { context: { ...original, leadActorId: 'worker' } }).reason, 'independent_execution_required');
    assert.equal(check(base, { payload: { result: 'forged' } }).reason, 'payload_mismatch');
    assert.equal(check(base, { signature: signed(base, foreign, 'observer') }).reason, 'invalid_signature');
    assert.equal(check(base, { signature: signed(base, foreign, 'missing') }).reason, 'unknown_or_ambiguous_signer');
    assert.equal(check(base, { signature: signed(base, foreign, 'wrong-role') }).reason, 'signer_role_mismatch');
    assert.equal(check(base, { signature: {} }).reason, 'invalid_signature');
    const foreignActor = { ...base, actor: 'intruder' };
    const foreignContext = context(foreignActor); foreignContext.entry.actor = 'intruder';
    assert.equal(check(foreignActor, { context: foreignContext }).reason, 'actor_scope_mismatch');
    const wrongModel = { ...base, model: 'invented' };
    assert.equal(check(wrongModel).reason, 'actor_scope_mismatch');
    assert.equal(check(base, { context: { ...original, entry: { ...original.entry, role: 'review' } } }).reason, 'actor_scope_mismatch');
    assert.equal(check(base, { context: { ...original, entry: { ...original.entry, executionId: 'different' } } }).reason, 'entry_execution_mismatch');
    assert.equal(check(base, { context: { ...original, now: base.expiresAt } }).reason, 'operation_expired_or_not_yet_valid');
    const never = { ...base, action: 'never-started' }, neverCtx = context(never);
    neverCtx.entry.state = 'unknown'; neverCtx.entry.everStarted = true;
    assert.equal(check(never, { context: neverCtx }).reason, 'entry_state_mismatch');
    assert.throws(() => schedulingOperationSigningMessage({ ...base, extra: true }), /Invalid/);
    config.keys.push(config.keys[1]); writeFileSync(process.env.POLYFORGE_AUTHORITY, JSON.stringify(config));
    assert.equal(check().reason, 'unknown_or_ambiguous_signer');
  } finally {
    if (previous === undefined) delete process.env.POLYFORGE_AUTHORITY; else process.env.POLYFORGE_AUTHORITY = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});
