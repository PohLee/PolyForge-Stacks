import { bindingDigest, projectForReviewer } from '../shared/adlc/scheduling/index.mjs';

const text = (value) => typeof value === 'string' && value.trim().length > 0;
const refKey = ({ artifactId, version }) => JSON.stringify([artifactId, version]);

export function candidateRefs(state, nodeId, attempt) {
  return state.artifactHistory
    .filter((record) => record.nodeId === nodeId && record.attempt === attempt)
    .map((record) => ({
      artifactId: record.ref?.id ?? record.ref?.artifactId ?? record.value?.id ??
        `${state.runId}/${nodeId}/${record.name}`,
      version: record.version,
    }));
}

function covers(subjectRefs, candidates) {
  if (!Array.isArray(subjectRefs) || subjectRefs.length !== candidates.length ||
      subjectRefs.some((ref) => !text(ref?.artifactId) || !text(ref.version))) return false;
  const subjects = new Set(subjectRefs.map(refKey));
  return subjects.size === candidates.length && candidates.every((ref) => subjects.has(refKey(ref)));
}

export function validateSelfReviews(rounds, candidates, limit) {
  if (!candidates.length || candidates.some((ref) => !text(ref.artifactId) || !text(ref.version)) ||
      new Set(candidates.map(refKey)).size !== candidates.length) {
    throw new Error('Self-review needs distinct versioned candidate references');
  }
  if (!Array.isArray(rounds) || !rounds.length || rounds.length > limit)
    throw new Error(`Submit between 1 and ${limit} recorded self-review rounds`);
  for (const round of rounds) {
    if (!covers(round?.subjectRefs, candidates))
      throw new Error('Self-review must reference every exact candidate version');
    if (!Array.isArray(round.findings) || round.findings.some((finding) =>
      !['P0', 'P1', 'P2', 'P3'].includes(finding?.severity) ||
      !['open', 'resolved'].includes(finding.status) || !text(finding.summary) || !text(finding.evidenceRef)
    ) || !Array.isArray(round.evidence) || !round.evidence.length || !round.evidence.every(text)) {
      throw new Error('Self-review needs findings with severity and supporting evidence, or an empty findings list');
    }
  }
}

export function reviewPacket(state, nodeId, attempt, internal) {
  if (internal !== undefined) {
    const { binding, findings = {} } = internal;
    if (binding?.kind !== 'internal' || !text(binding.deliveryKey) || !text(binding.candidateId) ||
        !text(binding.base) || !text(binding.sha) || !text(binding.seat) ||
        !Number.isSafeInteger(binding.round) || binding.round < 1)
      throw new Error('A complete internal review binding is required');
    return { binding: structuredClone(binding), bindingDigest: bindingDigest(binding),
      ...projectForReviewer(binding.seat, findings) };
  }
  const record = state.selfReviews?.find((review) => review.nodeId === nodeId && review.attempt === attempt);
  const round = record?.rounds.length;
  return {
    candidateRefs: candidateRefs(state, nodeId, attempt),
    selfReviewRef: round ? { runId: state.runId, nodeId, attempt, round } : undefined,
  };
}

export function validateSupervisorEvidence(evidence, requiredKinds, packet) {
  if (!Array.isArray(evidence)) throw new Error('Supervisor review needs structured evidence');
  for (const kind of new Set(requiredKinds)) {
    const items = evidence.filter((item) => item?.kind === kind);
    if (items.length !== 1 || !text(items[0].summary))
      throw new Error(`Supervisor review needs one evidence item with a summary for ${kind}`);
    if (!packet.candidateRefs.length || !covers(items[0].subjectRefs, packet.candidateRefs))
      throw new Error(`Evidence ${kind} must reference every exact candidate version`);
  }
  for (const item of evidence) {
    const ref = item?.selfReviewRef;
    if (item?.kind !== 'self_review_history' && ref === undefined) continue;
    if (!packet.selfReviewRef || !ref ||
        !Object.entries(packet.selfReviewRef).every(([key, value]) => ref[key] === value))
      throw new Error('Supervisor evidence must reference the latest recorded self-review occurrence');
  }
}
