import { canonical, sha256 } from '../scheduling/canonical.mjs';
const same = (a, b) => a !== undefined && b !== undefined && canonical(a) === canonical(b);
const subjectValid = s => s && ['sha', 'artifact'].includes(s.type) && ['ref', 'version', 'digest'].every(k => typeof s[k] === 'string' && s[k].length);
export function verifyArchive(manifest, observations) {
  const bad = (manifest.files ?? []).filter(f => !observations[f.path] || observations[f.path].readable !== true || observations[f.path].size !== f.size || observations[f.path].sha256 !== f.sha256).map(f => f.path);
  if (!manifest.runRef || !manifest.sha || !same(manifest.runRef, observations.runRef) || manifest.sha !== observations.sha || !Array.isArray(manifest.files) || !manifest.files.length) bad.push('manifest');
  return bad.length ? { ok: false, event: { type: 'archive.mismatch', body: { archiveId: manifest.archiveId, files: bad } } } : { ok: true, event: { type: 'archive.verified', body: { archiveId: manifest.archiveId, manifestDigest: sha256(manifest) } } };
}
export function archiveReceipt(manifest, verification) {
  if (!verification?.ok || verification.event?.body?.archiveId !== manifest.archiveId || verification.event?.body?.manifestDigest !== sha256(manifest)) throw new Error('archive_mismatch');
  return { type: 'archive.receipt', body: { archiveId: manifest.archiveId, manifestDigest: sha256(manifest), runRef: manifest.runRef, sha: manifest.sha, files: structuredClone(manifest.files) } };
}
export function mayCleanup(path, digest, receipt, worktree) {
  return !!(receipt?.archiveId && receipt.manifestDigest && receipt.runRef && receipt.sha && receipt.files?.some(f => f.path === path && f.sha256 === digest) && worktree?.clean === true && worktree?.untracked === false);
}
// Leaf schemas deliberately never copy arbitrary nested values.
export const VIEW_SCHEMAS = Object.freeze({
  candidate_output: { blind: { subject: { type: 1, ref: 1, version: 1, digest: 1 }, criteria: [{ id: 1, summary: 1 }], artifacts: [{ ref: 1, digest: 1 }] } },
  evidence: { blind: { kind: 1, subject: { type: 1, ref: 1, version: 1, digest: 1 }, ref: 1, digest: 1 } },
  finding: { differential: { id: 1, seat: 1, criteria: 1, description: 1, status: 1 } },
  status: { public: { state: 1, reasonCode: 1, log: { ref: 1, digest: 1 } } },
  export: { restricted: { ref: 1, digest: 1 } }
});
export function projectAllowlisted(kind, record, audience, seat) {
  const schema = VIEW_SCHEMAS[kind]?.[audience];
  const withheld = [];
  function visit(value, spec, path) {
    if (spec === 1) {
      if (typeof value === 'string' && value.length <= 4096 || typeof value === 'number' && Number.isFinite(value) || typeof value === 'boolean' || value === null) return value;
      withheld.push(path); return undefined;
    }
    if (Array.isArray(spec)) {
      if (!Array.isArray(value)) { withheld.push(path); return undefined; }
      return value.map((v, i) => visit(v, spec[0], `${path}/${i}`)).filter(v => v !== undefined);
    }
    if (!value || typeof value !== 'object' || Array.isArray(value) || !spec) { withheld.push(path || '/'); return undefined; }
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      const p = `${path}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`;
      if (!Object.hasOwn(spec, key)) { withheld.push(p); continue; }
      const v = visit(val, spec[key], p); if (v !== undefined) out[key] = v;
    }
    return out;
  }
  if (kind === 'finding' && audience === 'differential' && (!seat || record?.seat !== seat)) return { view: null, withheld: ['/'] };
  return { view: visit(record, schema, '') ?? null, withheld };
}
export function isolateOpinion(opinion, reason, packetDigest, repeat) {
  if (!opinion?.opinionId || !reason || !packetDigest || !repeat?.sessionId || repeat.sessionId === opinion.sessionId || !repeat.executionIdentity || repeat.executionIdentity === opinion.executionIdentity || !repeat.packetDigest) throw new Error('invalid_review_repeat');
  return [{ type: 'review.opinion_isolated', body: { opinionId: opinion.opinionId, reason, packetDigest } }, { type: 'review.repeated', body: { of: opinion.opinionId, sessionId: repeat.sessionId, packetDigest: repeat.packetDigest } }];
}
export function requireExact(requirement, evidenceSet) {
  const missing = [], stale = [], reasons = [];
  const candidates = evidenceSet.filter(e => e.kind === requirement.kind);
  const valid = candidates.filter(e => {
    const reasonsFor = [];
    if (!subjectValid(requirement.subject) || !subjectValid(e.subject) || !same(requirement.subject, e.subject)) reasonsFor.push('subject_mismatch');
    if (e.validity !== 'valid') reasonsFor.push('evidence_invalid');
    if (requirement.exactOnly && e.reusedFromSha) reasonsFor.push('reused_evidence_rejected');
    if (requirement.mode && (e.mode !== requirement.mode || !requirement.bindingDigest || e.bindingDigest !== requirement.bindingDigest)) reasonsFor.push('mode_mismatch');
    if (e.isolated || e.verdict && e.verdict !== 'pass') reasonsFor.push('evidence_invalid');
    if ((requirement.criteria ?? []).some(c => !e.criteria?.includes(c)) || requirement.scopeDigest && requirement.scopeDigest !== e.scopeDigest || requirement.issuerRef && requirement.issuerRef !== e.issuer?.ref) reasonsFor.push('evidence_invalid');
    if (reasonsFor.length) { stale.push(e.evidenceId); reasons.push(...reasonsFor); return false; }
    return true;
  });
  if (!valid.length) missing.push(requirement.kind);
  return { ok: valid.length > 0, missing, stale, reasons: [...new Set(reasons)] };
}
export function reuseAcrossSha(candidate, prior, policy, now) {
  const lifetime = policy?.crossVersionReuse?.lifetimeMs;
  if (!Number.isFinite(lifetime) || lifetime <= 0) return { ok: false, reasonCode: 'reuse_disabled' };
  if (!['internal_preflight', 'unaffected_local_unit'].includes(candidate.kind) || candidate.kind !== prior.kind || !candidate.wave || candidate.wave !== prior.wave || !prior.subject?.ref || prior.validity !== 'valid') return { ok: false, reasonCode: 'reused_evidence_rejected' };
  const fields = ['inputFingerprint', 'dependencyFingerprint', 'envDigest', 'toolVersions', 'base', 'lockfileBlob', 'configBlobs', 'migrationBlobs', 'seedBlobs'];
  if (fields.some(k => candidate[k] == null || prior[k] == null)) return { ok: false, reasonCode: 'fingerprint_missing' };
  if (fields.some(k => !same(candidate[k], prior[k]))) return { ok: false, reasonCode: 'reused_evidence_rejected' };
  const created = Date.parse(prior.createdAt), expiry = Date.parse(prior.expiresAt), time = typeof now === 'number' ? now : Date.parse(now);
  if (![created, expiry, time].every(Number.isFinite) || expiry > created + lifetime || time < created || time >= expiry) return { ok: false, reasonCode: 'reuse_expired' };
  return { ok: true, evidence: { ...structuredClone(prior), subject: structuredClone(candidate.subject), reusedFromSha: prior.subject.ref } };
}
export const fingerprint = input => sha256(input);
export function invalidate(state, change) {
  const affected = new Set(change.scope ?? []), events = [];
  let changed = true;
  while (changed) { changed = false; for (const e of Object.values(state.evidence ?? {})) if (!affected.has(e.evidenceId) && (e.dependsOn ?? []).some(id => affected.has(id))) { affected.add(e.evidenceId); changed = true; } }
  for (const e of Object.values(state.evidence ?? {})) if (affected.has(e.evidenceId)) events.push({ type: 'evidence.invalidated', body: { evidenceId: e.evidenceId, reasonCode: change.reasonCode, byEventId: change.byEventId, scope: [...affected] } });
  return events;
}
const ranks = { reuse: 0, rerun: 1, 're-review-differential': 2, 're-review-full-blind': 3, reassess: 4 };
export function analyzeImpact({ change, map, evidence }) {
  return evidence.map(e => {
    const review = e.kind?.includes('review');
    let decision = 'reuse', why = 'unaffected';
    if (!change || !map || !Array.isArray(change.files) || change.complete !== true) { decision = review ? 're-review-full-blind' : 'rerun'; why = 'impact_unknown'; }
    else for (const file of change.files) {
      const rule = map[file.path];
      let next = !rule || !file.blob ? (review ? 're-review-full-blind' : 'rerun') : rule === 'policy' ? 'reassess' : rule === 'public' ? (review ? 're-review-full-blind' : 'rerun') : rule === 'local' || rule === 'test' ? (review ? 're-review-differential' : 'rerun') : rule === 'unaffected' ? 'reuse' : (review ? 're-review-full-blind' : 'rerun');
      if (ranks[next] > ranks[decision]) { decision = next; why = rule ?? 'impact_unknown'; }
    }
    return { item: e.evidenceId, consumer: e.consumer, decision, why, requires: decision === 'reuse' ? [] : [e.kind] };
  });
}
export function selectReviewMode({ change, history, impact, replaced = false }) {
  if (replaced) return { mode: 'replacement', reasons: ['seat_replaced'] };
  if (change?.localOnly === true && change.complete === true && change.waveUnchanged === true && change.membersUnchanged === true && change.baseUnchanged === true && history?.allArchived === true && Array.isArray(impact) && impact.length > 0 && impact.every(i => ['reuse', 'rerun', 're-review-differential'].includes(i.decision))) return { mode: 'differential', reasons: ['local_repair'] };
  return { mode: 'blind-full', reasons: ['full_review_required'] };
}
export function canPromoteReview({ seats, verdicts, subject, findings, leadId, developers = [], integrators = [] }) {
  if (!leadId || developers.includes(leadId) || integrators.includes(leadId)) return false;
  return seats.length === 3 && new Set(seats.map(s => s.id)).size === 3 && seats.every(s => verdicts.some(v => v.seat === s.id && !v.isolated && v.verdict === 'pass' && v.mode === s.mode && v.bindingDigest === s.bindingDigest && s.bindingDigest && same(v.subject, subject))) && findings.every(f => ['closed', 'resolved'].includes(f.status) && f.closureCheckedBy === leadId);
}
export function classifyAmendment(before, after) {
  const semantic = ['acceptance', 'scope', 'semantics', 'contractPins', 'identity', 'policy', 'tools', 'base'];
  return semantic.every(k => same(before[k] ?? null, after[k] ?? null)) ? 'scheduling' : 'formal';
}
export function verifyGenerated(state, observations) {
  for (const entry of state.entries ?? []) {
    const base = { source: entry.source, owner: entry.owner };
    if (!entry.consumers?.length) return { status: 'missing_consumer', reasonCode: 'generated_output_missing', ...base };
    for (const output of entry.consumers) {
      const o = observations[output];
      if (!o || !o.digest) return { status: 'missing_consumer', reasonCode: 'generated_output_missing', output, ...base };
      if (o.conflict || o.handMerged) return { status: 'conflict', reasonCode: o.handMerged ? 'hand_merge_rejected' : 'generated_conflict_routed', output, ...base };
      if (!o.secondDigest || o.digest !== o.secondDigest) return { status: 'nondeterministic', reasonCode: 'generated_nondeterministic', output, ...base };
      if (o.expectedDigest !== o.digest || o.unaffected && o.baseDigest !== o.digest) return { status: 'drift', reasonCode: 'generated_drift', output, ...base };
    }
  }
  return { status: 'ok' };
}
