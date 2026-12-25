import { artifactRefs } from './evidence-contracts.mjs';
import { isGitObjectId } from '../adlc-creative-team/contracts/git-object-id.mjs';

const text = (value, name) => {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} must be nonempty text`);
};
const object = (value, name) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name} must be an object`);
};
const list = (value, name, nonempty = true) => {
  if (!Array.isArray(value) || (nonempty && !value.length)) throw new Error(`${name} must be an array${nonempty ? ' with entries' : ''}`);
};

export function validateVerificationDecision(payload) {
  object(payload, 'verification_decision');
  text(payload.id, 'verification_decision.id');
  text(payload.version, 'verification_decision.version');
  text(payload.decisionId, 'verification_decision.decisionId');
  artifactRefs(payload.candidateRefs);
  if (!['accept', 'hold', 'rework'].includes(payload.outcome)) {
    throw new Error('verification_decision.outcome must be accept, hold, or rework');
  }
  text(payload.decidedAt, 'verification_decision.decidedAt');
  text(payload.decidedBy, 'verification_decision.decidedBy');
  if (payload.manifestRef !== undefined) {
    artifactRefs([payload.manifestRef]);
  }
  if (payload.prHead !== undefined) {
    object(payload.prHead, 'verification_decision.prHead');
    text(payload.prHead.repository, 'verification_decision.prHead.repository');
    if (!Number.isSafeInteger(payload.prHead.pullNumber) || payload.prHead.pullNumber < 1) {
      throw new Error('verification_decision.prHead.pullNumber must be a positive integer');
    }
    if (!isGitObjectId(payload.prHead.headSha)) {
      throw new Error('verification_decision.prHead.headSha must be a full commit SHA');
    }
  }
  if (payload.riskLevel !== undefined && !['low', 'medium', 'high'].includes(payload.riskLevel)) {
    throw new Error('verification_decision.riskLevel must be low, medium, or high');
  }
  if (payload.neverAutoMerge !== undefined) {
    list(payload.neverAutoMerge, 'verification_decision.neverAutoMerge', false);
    payload.neverAutoMerge.forEach(item => text(item, 'verification_decision.neverAutoMerge entry'));
  }
  return payload;
}

export function validateIncidentBrief(payload) {
  object(payload, 'incident_brief');
  text(payload.id, 'incident_brief.id');
  text(payload.version, 'incident_brief.version');
  if (!['release-observation', 'production-monitoring'].includes(payload.sourceGraph)) {
    throw new Error('incident_brief.sourceGraph must be release-observation or production-monitoring');
  }
  text(payload.sourceRunId, 'incident_brief.sourceRunId');
  text(payload.symptom, 'incident_brief.symptom');
  text(payload.affectedUsers, 'incident_brief.affectedUsers');
  object(payload.timeWindow, 'incident_brief.timeWindow');
  text(payload.timeWindow.start, 'incident_brief.timeWindow.start');
  text(payload.timeWindow.end, 'incident_brief.timeWindow.end');
  if (payload.candidateRefs !== undefined) {
    artifactRefs(payload.candidateRefs);
  }
  list(payload.evidenceRefs, 'incident_brief.evidenceRefs');
  payload.evidenceRefs.forEach(ref => text(ref, 'incident_brief.evidenceRefs entry'));
  text(payload.owner, 'incident_brief.owner');
  if (payload.severity !== undefined && !['P0', 'P1', 'P2', 'P3'].includes(payload.severity)) {
    throw new Error('incident_brief.severity must be P0, P1, P2, or P3');
  }
  if (payload.firstFailingSignal !== undefined) {
    text(payload.firstFailingSignal, 'incident_brief.firstFailingSignal');
  }
  return payload;
}

export function checkVerificationDecision(payload, { decisionId, manifest, prHead }) {
  const ref = payload?.manifestRef;
  const subject = payload?.prHead;
  if (!manifest || !decisionId || !prHead?.headSha || payload?.outcome !== 'accept' ||
      payload.decisionId !== decisionId || ref?.artifactId !== manifest.id || ref?.version !== manifest.version ||
      subject?.repository !== prHead.repository || subject?.pullNumber !== prHead.pullNumber ||
      subject?.headSha !== prHead.headSha ||
      !payload.candidateRefs?.some(ref => (ref.artifactId ?? ref.id) === 'pr:' + prHead.repository + '#' + prHead.pullNumber &&
        ref.version === prHead.headSha)) {
    throw new Error('Verification decision must bind current G5 approval, manifest and PR head');
  }
}
