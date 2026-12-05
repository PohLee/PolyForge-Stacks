// Only host mechanics may differ. Both projections use the reviewed workflow definitions.
export const differences = [
  { concern: 'execution', graph: 'Core schedules and persists attempts', portable: 'A generic agent follows the pinned workflow. Stop at unsupported steps.' },
  { concern: 'roles', graph: 'Paperclip resolves role bindings', portable: 'Adopt the virtual role for this step only. Never create a bot or infer permission from a prompt.' },
  { concern: 'approval', graph: 'Authenticated Paperclip decision and evidence', portable: 'Record explicit local approval with actor, scope, exact revisions, evidence, time and origin. Never replay it as Paperclip authorization.' },
  { concern: 'review', graph: 'Trusted dispatch and execution receipts', portable: 'Use separate executions on identical frozen inputs. Stop if the reviewer, model or independence cannot be verified.' },
  { concern: 'validation', graph: 'Core contracts and trusted Pack host validators', portable: 'Run the portable validators. Stop before certifying a rule without its validator, evidence or required capability.' },
  { concern: 'state', graph: 'Host run and decision store', portable: 'Use separate local run IDs and receipts. Share versioned project knowledge. Stop on a concurrent write or changed input.' }
];

export const stopRules = {
  'backlog_held': 'G1 held. Record the decision and end automatic progression. Do not write to the backlog, start a successor or resume on a timer. A new explicit decision is required.'
};
