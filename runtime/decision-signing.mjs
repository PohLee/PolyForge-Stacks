import { createHash } from 'node:crypto';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function decisionSubjects(state) {
  return Object.fromEntries(Object.entries(state.artifacts).map(([kind, artifact]) => [kind, {
    id: artifact.ref?.id ?? artifact.ref?.artifactId ?? artifact.value?.id,
    version: artifact.version,
    digest: hash(artifact.value),
  }]));
}

export function decisionBytes(state, node, payload, checkpoint) {
  let subjects;
  if (node.type === 'decision') {
    if (checkpoint === undefined) subjects = decisionSubjects(state);
    else if (payload.subjectsSigned === true || ['harness', 'harness-agent'].includes(payload.authority?.method)) subjects = payload.subjects;
  }
  return JSON.stringify({
    purpose: 'polyforge-local-decision-v1',
    checkpoint: checkpoint ?? hash(state),
    nodeId: node.id,
    actor: payload.actor,
    outcome: payload.outcome,
    rationale: payload.rationale,
    evidence: payload.evidence,
    supportingEvidence: payload.supportingEvidence,
    attestation: payload.attestation,
    session: payload.session,
    isolationEvidence: payload.isolationEvidence,
    harnessExecution: payload.authority?.method === 'harness-agent' ? payload.harnessExecution : undefined,
    confirmsClaims: payload.confirmsClaims,
    grooming: payload.grooming,
    subjects,
    scope: subjects ? { project: state.project, runId: state.runId, definitionDigest: state.definitionDigest } : undefined,
  });
}
