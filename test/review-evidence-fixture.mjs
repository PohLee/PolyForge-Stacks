import { status } from '../runtime/engine.mjs';

export function selfReviewRounds(opts, nodeId, artifacts) {
  const subjectRefs = Object.entries(artifacts).map(([name, { ref, value, version }]) => ({
    artifactId: ref?.id ?? ref?.artifactId ?? value?.id ?? `${opts.runId}/${nodeId}/${name}`,
    version,
  }));
  return [{ subjectRefs, findings: [], evidence: ['test:producer-inspection'] }];
}

export function supervisorEvidence(opts, nodeId) {
  const { reviewPacket, rules } = status(opts).instructions.find((node) => node.id === nodeId);
  const kinds = new Set(rules.flatMap((rule) => rule.requiredEvidence));
  return [...kinds].map((kind) => ({
    kind,
    summary: 'Independently inspected the fixture for ' + kind,
    subjectRefs: reviewPacket.candidateRefs,
    ...(kind === 'self_review_history' && { selfReviewRef: reviewPacket.selfReviewRef }),
  }));
}
