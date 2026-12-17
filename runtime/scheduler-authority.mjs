import { createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { canonical, sha256 } from '../shared/adlc/scheduling/canonical.mjs';
import { projectPath, sameProjectPath } from './project-path.mjs';

const actions = new Set(['enable', 'plan', 'start', 'exit', 'never-started', 'reconcile']);
const ownerActions = new Set(['enable', 'plan']);
const fields = ['action', 'project', 'deliveryKey', 'runId', 'requestId', 'entryId', 'epoch', 'revision',
  'planDigest', 'candidateDigest', 'actor', 'executionId', 'session', 'model', 'vendor', 'nonce', 'issuedAt', 'expiresAt', 'payloadDigest'];
const digest = value => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value);
const nonempty = value => typeof value === 'string' && value.length > 0 && value.length <= 512;
const nullableString = value => value === null || nonempty(value);
export const schedulingPayloadDigest = payload => sha256(canonical(payload));

// `operation` is a complete envelope, not a source of trust. Every field is
// compared with independently constructed host context during verification.
export function schedulingOperationSigningMessage(operation) {
  if (!operation || typeof operation !== 'object' || Array.isArray(operation) ||
      Object.keys(operation).length !== fields.length || fields.some(key => !Object.hasOwn(operation, key)) ||
      Object.keys(operation).some(key => !fields.includes(key)) || !actions.has(operation.action) ||
      !nonempty(operation.project) || !path.isAbsolute(operation.project) || projectPath(operation.project) !== operation.project ||
      !nonempty(operation.deliveryKey) || !nonempty(operation.runId) ||
      !nullableString(operation.requestId) || !nullableString(operation.entryId) ||
      !Number.isSafeInteger(operation.epoch) || operation.epoch < 0 ||
      !Number.isSafeInteger(operation.revision) || operation.revision < 0 ||
      !digest(operation.planDigest) || !(operation.candidateDigest === null || digest(operation.candidateDigest)) ||
      !nonempty(operation.actor) || !nonempty(operation.executionId) || !nonempty(operation.session) ||
      !nullableString(operation.model) || !nullableString(operation.vendor) || !nonempty(operation.nonce) ||
      !nonempty(operation.issuedAt) || !nonempty(operation.expiresAt) || !digest(operation.payloadDigest))
    throw new TypeError('Invalid scheduling operation');
  return canonical({ purpose: 'polyforge-scheduling-operation-v1', ...operation });
}

// The operator supplies this profile out of band. It is a declaration of the
// deployment requirement, not a filesystem protection check or a custody proof.
export function schedulingAuthorityCapability(profile) {
  if (profile?.mode !== 'signed' || profile?.trustFileCustody !== 'operator-protected' ||
      profile?.attestorKeyCustody !== 'operator-protected')
    return { available: false, reason: 'protected_signed_authority_required' };
  return { available: true, requirement: 'operator_protected_trust_and_attestor_keys' };
}

// `context` is built by the host under the same locks as the subsequent
// transaction. In particular, binding, caller identity, entry, and usedNonces
// must never be copied from the receipt. A successful result does not consume a
// nonce: the caller must atomically persist it with the authorized operation.
export function verifySchedulingOperation({ operation, signature, payload, context, profile, authorityFile } = {}) {
  const reject = reason => ({ ok: false, reason });
  const capability = schedulingAuthorityCapability(profile);
  if (!capability.available) return reject(capability.reason);
  let message;
  try { message = schedulingOperationSigningMessage(operation); } catch { return reject('invalid_operation'); }
  if (!context || !context.binding || !Array.isArray(context.usedNonces) || !nonempty(context.now)) return reject('host_context_required');
  const now = Date.parse(context.now), issued = Date.parse(operation.issuedAt), expires = Date.parse(operation.expiresAt);
  if (![now, issued, expires].every(Number.isFinite) || issued > now || expires <= now || expires <= issued) return reject('operation_expired_or_not_yet_valid');
  if (context.usedNonces.includes(operation.nonce)) return reject('nonce_replayed');
  const bound = fields.filter(k => !['issuedAt', 'expiresAt', 'payloadDigest'].includes(k));
  if (bound.some(k => context.binding[k] !== operation[k])) return reject('binding_mismatch');
  try { if (schedulingPayloadDigest(payload) !== operation.payloadDigest) return reject('payload_mismatch'); }
  catch { return reject('payload_mismatch'); }
  if (!ownerActions.has(operation.action)) {
    const entry = context.entry;
    if (!entry || !operation.entryId || !operation.requestId || entry.entryId !== operation.entryId ||
        entry.requestId !== operation.requestId || entry.deliveryKey !== operation.deliveryKey) return reject('entry_mismatch');
    if (!nonempty(entry.role) || ['actor', 'executionId', 'session'].some(field =>
      (['exit', 'reconcile'].includes(operation.action) || entry[field] != null) && entry[field] !== operation[field]))
      return reject('entry_execution_mismatch');
    const allowed = { start: ['reserved', 'sent', 'starting'], exit: ['running', 'cancel-pending', 'unknown'],
      'never-started': ['reserved', 'sent', 'starting', 'unknown'], reconcile: ['released', 'exited', 'never-started-proved', 'settled-abandoned'] };
    if (!allowed[operation.action].includes(entry.state) ||
        operation.action === 'never-started' && entry.everStarted !== false ||
        operation.action === 'reconcile' && entry.state === 'settled-abandoned' && entry.terminationProof !== true)
      return reject('entry_state_mismatch');
    if (operation.action === 'start' && (!nonempty(context.leadExecutionId) || !nonempty(context.leadActorId) || context.leadExecutionId === operation.executionId || context.leadActorId === operation.actor))
      return reject('independent_execution_required');
  }
  const file = authorityFile ?? process.env.POLYFORGE_AUTHORITY;
  if (!file || !path.isAbsolute(file)) return reject('authority_unavailable');
  let config;
  try { config = JSON.parse(readFileSync(file, 'utf8')); }
  catch { return reject('authority_unavailable'); }
  if (!config.project || !sameProjectPath(operation.project, config.project) || !Array.isArray(config.keys)) return reject('authority_project_mismatch');
  if (!signature || !nonempty(signature.keyId) || typeof signature.signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(signature.signature)) return reject('invalid_signature');
  const keys = config.keys.filter(key => key.id === signature.keyId);
  if (keys.length !== 1) return reject('unknown_or_ambiguous_signer');
  const key = keys[0], owner = ownerActions.has(operation.action);
  if (key.kind !== (owner ? 'human' : 'attestor') || !Array.isArray(key.roles) || !key.roles.includes(owner ? 'human-owner' : 'evidence-attestor')) return reject('signer_role_mismatch');
  if (owner && key.id !== operation.actor) return reject('actor_scope_mismatch');
  if (!owner && (!Array.isArray(config.models) || !config.models.some(row => row.agentId === operation.actor && row.model === operation.model && row.vendor === operation.vendor && nonempty(row.model) && nonempty(row.vendor) && Array.isArray(row.seats) && row.seats.includes(context.entry.role)))) return reject('actor_scope_mismatch');
  try {
    const publicKey = createPublicKey(key.publicKey);
    if (publicKey.asymmetricKeyType !== 'ed25519' || !verify(null, Buffer.from(message), publicKey, Buffer.from(signature.signature, 'base64'))) return reject('invalid_signature');
  } catch { return reject('invalid_signature'); }
  return { ok: true, signer: key.id, role: owner ? 'human-owner' : 'evidence-attestor', nonce: operation.nonce,
    operationDigest: sha256(message), requirement: capability.requirement };
}
