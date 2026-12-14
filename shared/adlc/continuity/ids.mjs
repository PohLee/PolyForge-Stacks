import { sha256 } from '../scheduling/index.mjs';

export function operationId({ projectId, runId, nodeId, ticketOrBatchId, attempt, action, candidateId }) {
  return `op_${sha256([projectId, runId, nodeId, ticketOrBatchId, attempt, action, candidateId]).slice(7, 39)}`;
}
export const costKey = (attemptId, usageEventId) => sha256([attemptId, usageEventId]);
