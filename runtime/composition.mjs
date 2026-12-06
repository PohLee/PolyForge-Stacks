import {
  validateWorkflowInput as validateInputValue,
  projectWorkflowOutput,
  resolveWorkflowMapping,
} from '../shared/workflow-contracts.mjs';
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// Portable checkpoints retain the same contract but place business fields in
// the workflowInput envelope, as Core does.
export function validateWorkflowInput(graph, inputs) {
  if (!graph?.workflowContract) return;
  if (!object(inputs)) throw new Error('Workflow input envelope must be an object');
  validateInputValue(graph, inputs.workflowInput);
}

export function childInputs(graph, inputs) {
  if (!graph?.workflowContract) throw new Error('Child workflow contract is required');
  const envelope = { workflowInput: structuredClone(inputs) };
  validateWorkflowInput(graph, envelope);
  return envelope;
}

function workflowSnapshot(graph, state) {
  const nodeStates = {};
  for (const [id, completion] of Object.entries(state.completed || {})) {
    const node = graph.nodes.find((item) => item.id === id);
    if (!node) throw new Error('Checkpoint contains unknown completed node');
    let output = completion.output;
    if (output === undefined && node.type === 'task') {
      const records = Object.entries(state.artifacts || {}).filter(
        ([name, record]) => record.nodeId === id && node.produces?.includes(name),
      );
      if (graph.workflowContract && state.packId === 'creative-team' && records.length)
        output = { creativeArtifacts: Object.fromEntries(records.map(([name, record]) => [name, record.value])) };
      else if (records.length === 1) output = records[0][1].value;
    }
    nodeStates[id] = {
      status: 'completed',
      outcome: completion.outcome,
      ...(output === undefined ? {} : { output }),
    };
  }
  return { graph, input: state.inputs, nodeStates };
}

export function mappedChildInputs(graph, state, mapping) {
  const snapshot = workflowSnapshot(graph, state);
  if (!graph.workflowContract) snapshot.input = { workflowInput: state.inputs };
  return resolveWorkflowMapping(mapping, snapshot);
}

export function mappedOutputs(graph, state) {
  if (!graph?.workflowContract) return null;
  return projectWorkflowOutput(workflowSnapshot(graph, state));
}
