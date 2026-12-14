import { createHash, createPublicKey, sign, verify } from 'node:crypto';
import { canonical, sha256 } from '../scheduling/canonical.mjs';
export { projectSchedulingForTransfer, schedulingStateDigest } from '../scheduling/transfer.mjs';

const fail = code => { const error = new Error(code); error.code = code; throw error; };
export const DELEGABLE = Object.freeze(['order_within_dependencies', 'tighten_limits', 'lookup', 'archive', 'rerun_same_version_within_budget']);
export const NEVER_DELEGABLE = Object.freeze(['remove_dependency', 'change_signoff_scope', 'raise_limit', 'settle_unknown', 'takeover', 'thaw', 'grant_exception', 'sign_for_others', 'personal_confirmation', 'product_commitment', 'risk_exception', 'mandatory_human_decision']);
export function validateDelegation(grant, verifyGrant) {
  if (!grant?.delegationId || !grant.grantor || !Array.isArray(grant.actions) || !grant.actions.length || grant.actions.some(a => !DELEGABLE.includes(a)) || !Array.isArray(grant.projects) || !Number.isFinite(grant.riskCeiling) || !Number.isFinite(Date.parse(grant.notBefore)) || !Number.isFinite(Date.parse(grant.expiresAt)) || Date.parse(grant.notBefore) >= Date.parse(grant.expiresAt) || typeof verifyGrant !== 'function' || !verifyGrant(grant)) fail('invalid_delegation');
  return grant;
}
export function authorize(action, ctx, state, now) {
  if (!DELEGABLE.includes(action) || NEVER_DELEGABLE.includes(action)) return { allowed: false, reasonCode: 'not_delegable' };
  const time = Date.parse(now);
  const grant = (state.delegations ?? []).find(g => g.delegationId === ctx.delegationId);
  if (!grant || (state.revoked ?? []).includes(grant.delegationId) || !Number.isFinite(time) || time < Date.parse(grant.notBefore) || time >= Date.parse(grant.expiresAt)) return { allowed: false, reasonCode: 'delegation_inactive' };
  if (!grant.actions.includes(action) || !grant.projects.includes(ctx.projectId) || !Number.isFinite(ctx.risk) || ctx.risk > Math.min(grant.riskCeiling, ctx.riskCeiling ?? Infinity)) return { allowed: false, reasonCode: 'delegation_scope' };
  return { allowed: true, reasonCode: 'delegated', delegationId: grant.delegationId };
}
export function pendingGroups(state) { return (state.pending ?? []).map(({ decisionId, recommendation, impact, proposalId, actions }) => ({ decisionId, recommendation, impact, proposalId, actions: [...actions] })); }
const bytes = (domain, value) => Buffer.from(`${domain}\n${canonical(value)}`);
const signObject = (domain, value, key) => sign(null, bytes(domain, value), key).toString('base64');
const verifyObject = (domain, value, sig, key) => { try { return verify(null, bytes(domain, value), key, Buffer.from(sig, 'base64')); } catch { return false; } };
const spkiDigest = spki => `sha256:${createHash('sha256').update((spki?.type === 'public' ? spki : createPublicKey(spki)).export({ type: 'spki', format: 'der' })).digest('hex')}`;
export function instanceId(spki) { return `inst_${spkiDigest(spki).slice(7, 39)}`; }
export function ledgerEntry(entries, kind, body, at, privateKey) {
  const row = { seq: entries.length + 1, kind, body, at, prev: entries.at(-1)?.digest ?? null };
  const digest = sha256(row); return { ...row, digest, sig: signObject('polyforge.instance-ledger/1', { ...row, digest }, privateKey) };
}
export function verifyLedger(entries, publicKey, previous = { seq: 0, digest: null }) {
  let head = previous;
  for (const entry of entries) {
    const { sig, digest, ...row } = entry;
    if (row.seq !== head.seq + 1 || row.prev !== head.digest || digest !== sha256(row) || !verifyObject('polyforge.instance-ledger/1', { ...row, digest }, sig, publicKey)) return false;
    head = { seq: row.seq, digest };
  }
  return true;
}
function peer(trust, id) {
  const p = trust?.[id];
  if (!p || !p.publicKey || instanceId(p.publicKey) !== id || p.spkiDigest !== spkiDigest(p.publicKey)) fail('unknown_instance');
  return p;
}
export function handoffId(key) { return `ho_${sha256(['handoff/3', key.projectId, key.deliveryId, key.sourceInstanceId, key.writeEpoch, key.writeRevision]).slice(7, 39)}`; }
export function freezeHandoff(owner, expected, receivingInstanceId, frozenAuditReceiptDigest, materialsDigest) {
  if (!owner || owner.state !== 'active' || owner.epoch !== expected.epoch || owner.revision !== expected.revision || owner.writerInstanceId !== expected.instanceId) fail('stale_writer');
  if (!receivingInstanceId || receivingInstanceId === owner.writerInstanceId) fail('receiver_mismatch');
  const freezeKey = { projectId: expected.projectId, deliveryId: expected.deliveryId, sourceInstanceId: owner.writerInstanceId, writeEpoch: owner.epoch, writeRevision: owner.revision };
  const body = { handoffId: handoffId(freezeKey), freezeKey, receivingInstanceId, frozenAuditReceiptDigest };
  return { ...body, freezeDigest: sha256(body), materialsDigest };
}
const packetFields = ['schema','handoffId','freezeKey','sourceInstanceId','receivingInstanceId','sourceLedgerHead','frozenAuditReceiptDigest','materialsDigest','projectId','deliveryId','runIds','definitionDigest','contractPins','head','materials','eventChain','schedulingStateDigest','remaining','pendingDecisions','completeness','authorization','issuedAt'];
const forbidden = /(?:credential|password|secret|token|private.?key|confirmation.?code|delegation|authority)/i;
export function credentialScan(value) {
  if (Array.isArray(value)) return value.every(credentialScan);
  if (value && typeof value === 'object') return Object.entries(value).every(([k,v]) => (!forbidden.test(k) || /^(?:tokenBudget|token_budget|tokenLimit|token_limit|tokensUsed|tokens_used)$/i.test(k)) && credentialScan(v));
  return typeof value !== 'string' || !/(?:-----BEGIN (?:.* )?PRIVATE KEY-----|\b(?:sk|ghp|github_pat)_[A-Za-z0-9_-]{12,})/.test(value);
}
export function createPacket(fields, privateKey) {
  if (Object.keys(fields).some(k => !packetFields.includes(k)) || packetFields.some(k => !(k in fields)) || fields.schema !== 'polyforge.handoff-packet/3' || fields.authorization !== 'none' || !credentialScan(fields) || !Array.isArray(fields.materials) || fields.materials.some(m => Object.keys(m).sort().join(',') !== 'blob,path') || fields.materialsDigest !== sha256([...fields.materials].sort((a,b) => a.path.localeCompare(b.path))) || fields.handoffId !== handoffId(fields.freezeKey) || fields.sourceInstanceId !== fields.freezeKey.sourceInstanceId || fields.projectId !== fields.freezeKey.projectId || fields.deliveryId !== fields.freezeKey.deliveryId || fields.pendingDecisions.some(d => d.status !== 'pending')) fail('invalid_packet');
  return { ...fields, sig: signObject('polyforge.handoff-packet/3', fields, privateKey) };
}
export function verifyHandoff(packet, local) {
  const checks = [];
  const check = (name, ok) => checks.push({ name, result: ok ? 'pass' : 'fail' });
  try {
    const { sig, ...body } = packet; const p = peer(local.trust, packet.sourceInstanceId);
    check('signature', verifyObject('polyforge.handoff-packet/3', body, sig, p.publicKey));
    check('schema', Object.keys(body).every(k => packetFields.includes(k)) && packetFields.every(k => k in body) && body.schema === 'polyforge.handoff-packet/3' && body.authorization === 'none' && credentialScan(body));
    check('identity', packet.handoffId === handoffId(packet.freezeKey) && packet.sourceInstanceId === packet.freezeKey.sourceInstanceId && packet.receivingInstanceId === local.instanceId);
    check('scope', packet.projectId === packet.freezeKey.projectId && packet.deliveryId === packet.freezeKey.deliveryId && packet.projectId === local.projectId && packet.deliveryId === local.deliveryId);
    check('materials', Array.isArray(packet.materials) && packet.materials.every(m => Object.keys(m).sort().join(',') === 'blob,path') && packet.materialsDigest === sha256([...packet.materials].sort((a,b) => a.path.localeCompare(b.path))) && local.verifyMaterials?.(packet.materials, packet.head) === true);
    check('definition', local.definitionDigest === packet.definitionDigest);
    check('scheduling', local.schedulingStateDigest === packet.schedulingStateDigest);
    check('event_chain', local.verifyEventChain?.(packet.eventChain) === true);
    check('completeness', packet.completeness?.materialsPresent === true && packet.completeness?.ledgerSettled === true && Array.isArray(packet.completeness.unsettled) && packet.completeness.unsettled.length === 0 && Array.isArray(packet.pendingDecisions) && packet.pendingDecisions.every(d => d.status === 'pending') && local.verifyRemaining?.(packet.remaining) === true);
    const entries = local.sourceLedgerExtension ?? []; const seen = p.ledgerHeadSeen;
    check('ledger_head', !!seen && verifyLedger(entries, p.publicKey, seen) && canonical(entries.length ? { seq: entries.at(-1).seq, digest: entries.at(-1).digest } : seen) === canonical(packet.sourceLedgerHead));
    check('epoch', packet.freezeKey.writeEpoch >= local.currentEpoch);
  } catch { check('invalid_packet', false); }
  return checks;
}
export function decideHandoff(existing, decision, packet, checks, localAuthority) {
  if (existing) return { decision: existing, reason: 'decision_exists' };
  if (!['accepted','refused'].includes(decision)) fail('invalid_decision');
  if (decision === 'accepted' && (!localAuthority || !checks?.length || checks.some(c => c.result !== 'pass') || !packet)) fail('accept_forbidden');
  return { decision: { handoffId: packet.handoffId, decision, packetDigest: sha256(packet) }, reason: 'created' };
}
export function signReceipt(receipt, privateKey) { return { ...receipt, sig: signObject('polyforge.handoff-decision/1', receipt, privateKey) }; }
export function verifyReceipt(receipt, publicKey) { if (!receipt || typeof receipt !== 'object') return false; const { sig, ...body } = receipt; return verifyObject('polyforge.handoff-decision/1', body, sig, publicKey); }
export function signRefusalProof(proof, privateKey) { return { ...proof, sig: signObject('polyforge.refusal-proof/1', proof, privateKey) }; }
export function verifyRefusalProof(proof, freeze, trust) {
  try {
    const p = peer(trust, freeze.receivingInstanceId); const { sig, ...body } = proof;
    if (!verifyObject('polyforge.refusal-proof/1', body, sig, p.publicKey)) fail('invalid_signature');
    if (proof.schema !== 'polyforge.refusal-proof/1' || proof.receivingInstanceId !== freeze.receivingInstanceId || proof.sourceInstanceId !== freeze.freezeKey.sourceInstanceId || proof.handoffId !== freeze.handoffId || proof.freezeDigest !== freeze.freezeDigest || proof.materialsDigest !== freeze.materialsDigest || canonical(proof.freezeKey) !== canonical(freeze.freezeKey) || proof.decision !== 'refused' || proof.takeoverCount !== 0) fail('proof_mismatch');
    const { sig: rs, ...receipt } = proof.decisionReceipt;
    if (receipt.schema !== 'polyforge.handoff-decision/1' || receipt.decision !== 'refused' || receipt.handoffId !== freeze.handoffId || receipt.receivingInstanceId !== freeze.receivingInstanceId || !verifyObject('polyforge.handoff-decision/1', receipt, rs, p.publicKey)) fail('invalid_receipt');
    const entries = proof.ledgerExcerpt; const seen = p.ledgerHeadSeen;
    if (!seen || !Array.isArray(entries) || !verifyLedger(entries, p.publicKey, seen) || !entries.some(e => e.kind === 'handoff.refused' && e.body.handoffId === freeze.handoffId && e.seq === receipt.ledgerSeq && e.digest === receipt.ledgerHead) || entries.some(e => (e.kind === 'handoff.accepted' && e.body.handoffId === freeze.handoffId) || (e.kind === 'delivery.takeover' && e.body.projectId === freeze.freezeKey.projectId && e.body.deliveryId === freeze.freezeKey.deliveryId)) || canonical(entries.length ? {seq: entries.at(-1).seq,digest: entries.at(-1).digest} : seen) !== canonical(proof.receiverLedgerHead)) fail('ledger_fork');
    return { valid: true, reason: 'ok' };
  } catch (error) { return { valid: false, reason: error.code ?? 'invalid_proof' }; }
}
export function thawHandoff(owner, freeze, proof, trust, localAuthority) {
  if (!proof) fail('refusal_proof_missing');
  if (localAuthority?.kind !== 'human' || !localAuthority.id || !localAuthority.roles?.includes('human-owner')) fail('local_authority_required');
  if (owner.state !== 'frozen' || canonical(owner.freeze) !== canonical(freeze) || owner.epoch !== freeze.freezeKey.writeEpoch || owner.revision !== freeze.freezeKey.writeRevision + 1) fail('stale_writer');
  const result = verifyRefusalProof(proof, freeze, trust); if (!result.valid) fail(result.reason);
  return { ...owner, state: 'active', freeze: null, epoch: owner.epoch + 1, revision: owner.revision + 1 };
}
export function reverseHandoff(owner, expected, receivingInstanceId, auditDigest, materialsDigest) { return freezeHandoff(owner, expected, receivingInstanceId, auditDigest, materialsDigest); }
