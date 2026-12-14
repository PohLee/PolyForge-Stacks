import { createHash, createPublicKey, KeyObject, verify } from 'node:crypto';
import { canonical, normalizeForCompare, sha256 } from '../shared/adlc/scheduling/canonical.mjs';

export const HOST_RECORD_SCHEMA = 'polyforge.host-release-record/1';
export const HOST_TRACE_SCHEMA = 'polyforge.host-trace/1';
const digestPattern = /^sha256:[a-f0-9]{64}$/;
const commitPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const text = value => typeof value === 'string' && !!value.trim();
const bytesDigest = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
export function hostRecordSigningMessage(record) {
  const { signature, ...payload } = record;
  return canonical(payload);
}

// Both services belong to the release authority, not to the submitted JSON.
// The registry must resolve protected native-host trust anchors and pinned builds.
// A signed test fixture proves this protocol only; it is not a live-host trace.
export function verifyHostReleaseRecord(record, { resolveProducer, readEvidence } = {}) {
  const fail = reason => ({ valid: false, reason });
  try {
    if (record?.schema !== HOST_RECORD_SCHEMA || !['portable', 'graph'].includes(record.host) ||
        !text(record.producerId) || !text(record.instanceId) || !text(record.keyId) ||
        !commitPattern.test(record.stacksCommit ?? '') || !digestPattern.test(record.definitionDigest ?? '') ||
        !digestPattern.test(record.normalizedTraceDigest ?? '') || !text(record.hostBuild) ||
        record.observed !== 'pass' || !record.capabilities || typeof record.capabilities !== 'object' || Array.isArray(record.capabilities)) return fail('invalid_host_record');
    if (record.liveHost !== true) return fail('dry_run_record');
    if (typeof resolveProducer !== 'function' || typeof readEvidence !== 'function') return fail('host_authority_required');
    const producer = resolveProducer(record.host, record.producerId);
    if (!producer || producer.revoked === true || producer.kind !== 'live-host' || producer.host !== record.host ||
        producer.id !== record.producerId || producer.instanceId !== record.instanceId || producer.keyId !== record.keyId ||
        producer.stacksCommit !== record.stacksCommit || producer.definitionDigest !== record.definitionDigest ||
        producer.hostBuild !== record.hostBuild || producer.capabilitiesDigest !== sha256(record.capabilities)) return fail('producer_unverified');
    const key = producer.publicKey instanceof KeyObject ? producer.publicKey : createPublicKey(producer.publicKey);
    if (key.type !== 'public' || key.asymmetricKeyType !== 'ed25519' || typeof record.signature !== 'string' ||
        !verify(null, Buffer.from(hostRecordSigningMessage(record)), key, Buffer.from(record.signature, 'base64'))) return fail('host_signature_invalid');
    const evidence = record.rawEvidence;
    if (!evidence || typeof evidence !== 'object' || !text(evidence.ref) ||
        !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,240}$/.test(evidence.ref) || evidence.ref.split('/').some(part => !part || part === '.' || part === '..') ||
        !digestPattern.test(evidence.digest ?? '')) return fail('raw_evidence_invalid');
    const raw = readEvidence({ host: record.host, producerId: record.producerId, scenario: record.scenario, ref: evidence.ref });
    if (typeof raw !== 'string' && !Buffer.isBuffer(raw) && !(raw instanceof Uint8Array)) return fail('raw_evidence_unavailable');
    const bytes = Buffer.from(raw);
    if (!bytes.length || bytes.length > 8 * 1024 * 1024 || bytesDigest(bytes) !== evidence.digest) return fail('raw_evidence_mismatch');
    const trace = JSON.parse(bytes.toString('utf8'));
    if (trace.schema !== HOST_TRACE_SCHEMA || trace.liveHost !== true || !text(trace.nativeContextRef) ||
        ['host','producerId','instanceId','scenario','stacksCommit','definitionDigest','hostBuild','observed'].some(field => trace[field] !== record[field]) ||
        canonical(trace.capabilities) !== canonical(record.capabilities) || !Array.isArray(trace.events) || !trace.events.length) return fail('trace_binding_mismatch');
    if (sha256(normalizeForCompare(trace.events)) !== record.normalizedTraceDigest) return fail('normalized_trace_mismatch');
    return { valid: true, producerId: producer.id, instanceId: producer.instanceId,
      keyFingerprint: bytesDigest(key.export({ type: 'spki', format: 'der' })) };
  } catch { return fail('host_evidence_invalid'); }
}
