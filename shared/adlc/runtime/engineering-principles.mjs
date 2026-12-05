const text = value => typeof value === 'string' && value.trim().length > 0;
const documented = item => ['met', 'unaffected', 'violation'].includes(item?.status) && text(item.finding) && text(item.evidenceRef);
const sameSubject = (ref, artifact) => ref?.artifactId === artifact.id && ref.version === artifact.version;
const evidenceKind = 'engineering-guardrails';
export const cloudflareAuditRevision = 'c1c8a8c1471069fb0e188eeaff69b8e8db6564a8';
const hasViolation = record => record.cleanArchitecture.status === 'violation' || record.ddd.status === 'violation';

export function principleIdsFrom(skill) {
  return new Set(Array.from(skill.content.matchAll(/^\| `(principle-[a-z-]+)` \|/gm), match => match[1]));
}

export function requiresGuardrails(node) {
  return node?.type === 'task' && ['principal-engineer', 'security-engineer'].includes(node.role);
}

export function checkGuardrails(evidence, artifacts, role, ids) {
  const records = evidence?.filter(row => row?.kind === evidenceKind) ?? [];
  if (records.length !== 1) throw new Error('Provide one engineering-guardrails evidence entry for this technical task.');
  const [record] = records;
  if (!Array.isArray(record.subjectRefs) || !artifacts.length || record.subjectRefs.length !== artifacts.length ||
      new Set(artifacts.map(artifact => artifact.id)).size !== artifacts.length ||
      !artifacts.every(artifact => record.subjectRefs.some(ref => sameSubject(ref, artifact)))) {
    throw new Error('Guardrails must cite the exact submitted artifact IDs and versions.');
  }
  const applied = record.principles;
  if (!Array.isArray(applied) || !applied.every(p => ids.has(p?.id) && text(p.decision) && text(p.evidenceRef)) ||
      new Set(applied.map(p => p.id)).size !== applied.length ||
      (applied.length ? record.noneReason !== undefined : !text(record.noneReason))) {
    throw new Error('List distinct applicable principle IDs with decisions and evidence, or give a scoped noneReason.');
  }
  if (!documented(record.cleanArchitecture) || !documented(record.ddd)) {
    throw new Error('Clean Architecture and DDD each require a status, a finding and an evidenceRef.');
  }
  if (hasViolation(record) && artifacts.some(a => ['technical_specs', 'architecture_baseline', 'technical_design', 'implementation_plan'].includes(a.kind))) {
    throw new Error('Rework the proposed design or plan before submitting a known architecture or domain violation.');
  }
  const audit = record.securityAudit;
  if (role === 'security-engineer' || audit !== undefined) {
    if (!['reference', 'host-assisted'].includes(audit?.mode) || audit.referenceRevision !== cloudflareAuditRevision || !text(audit.evidenceRef) ||
        (audit.mode === 'host-assisted' && !text(audit.executionRef))) {
      throw new Error('Document the pinned Cloudflare security audit referenceRevision, mode, evidence and any host execution reference.');
    }
  }
}

export function blocksAcceptance(state) {
  const attempt = state?.attempts?.at(-1);
  if (!attempt) return false;
  const records = [...(attempt.evidence ?? []), ...(attempt.selfReviews ?? []).flatMap(r => r.evidence ?? [])]
    .filter(record => record?.kind === evidenceKind);
  return (state.artifacts ?? []).some(artifact => {
    const current = records.findLast(record => record.subjectRefs?.some(ref => sameSubject(ref, artifact)));
    return current && hasViolation(current);
  });
}

// Core keeps the original submission and appends revised artifacts and self-review evidence to the attempt.
export function checkAttemptGuardrails(state, role, ids) {
  const attempt = state.attempts?.at(-1);
  if (!attempt?.artifacts?.length) throw new Error('Missing guarded task attempt and artifacts.');
  const initial = [];
  for (const artifact of attempt.artifacts) {
    if (initial.some(item => item.id === artifact.id)) break;
    initial.push(artifact);
  }
  checkGuardrails(attempt.evidence, initial, role, ids);
  const revisions = attempt.artifacts.slice(initial.length);
  const reviews = (attempt.selfReviews ?? []).filter(review => review.evidence?.some(row => row?.kind === evidenceKind));
  if (reviews.length !== revisions.length) throw new Error('Every artifact revision needs fresh guardrail evidence.');
  revisions.forEach((artifact, i) => {
    if (reviews[i].artifactVersion !== artifact.version) throw new Error('Guardrail review version mismatch.');
    checkGuardrails(reviews[i].evidence, [artifact], role, ids);
  });
}

export function checkPrincipleProposal(item, ids) {
  if (!/^principle-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.principleId) ||
      !['add', 'modify', 'narrow', 'remove'].includes(item.action) ||
      (item.action === 'add') === ids.has(item.principleId) ||
      !text(item.trigger) || !text(item.expectedEffect) || !Array.isArray(item.evidenceRefs) || !item.evidenceRefs.length ||
      !item.evidenceRefs.every(ref => text(ref?.source) && Number.isSafeInteger(ref.index) && ref.index >= 0)) {
    throw new Error('A principle proposal needs a valid action and ID, trigger, expected effect and frozen evidence references.');
  }
}
