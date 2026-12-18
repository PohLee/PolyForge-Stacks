// Only host mechanics may differ. Both projections use the reviewed workflow definitions.
export const differences = [
  { concern: 'efficiency policy storage', graph: 'Store scoped policy revisions in transactional storage', portable: 'Store scoped policy revisions in local files.' },
  { concern: 'efficiency identity', graph: 'Use host heartbeat receipts', portable: 'Use harness receipts or report unknown identity.' },
  { concern: 'efficiency trigger', graph: 'Use dispatch, reconciliation and report routes', portable: 'Use explicit commands without a daemon.' },
  { concern: 'efficiency facts', graph: 'Read scoped transactional host records', portable: 'Read scoped local scheduler and continuity records.' },
  { concern: 'efficiency export', graph: 'Use scoped versioned attachments', portable: 'Use owner-only local report files.' },
  { concern: 'codebase grooming', graph: 'Declare versioned support and scoped activation separately. Persist the project ledger, offers and due work. Authenticate reviewers and owners, observe external facts and isolate the first PE review. Standalone maintenance stays disabled.', portable: 'Require explicit project activation and keep a local ledger. Strict admission requires signed provider evidence and review isolation. Local task actors remain declared identities. Use fresh signed observations at exact G5 and request-merge. Contracted and standalone maintenance have separate gates. Close only with a verified merge receipt and independent PE evidence. Ordered groups rely on the attestor. Merge delegation stays disabled.' },
  { concern: 'efficiency authority', graph: 'Use authenticated decisions', portable: 'Use explicit local owner confirmation.' },
  { concern: 'scheduling', graph: 'Core schedules using transactional admission', portable: 'Use the local scheduling host and serialize when separate execution is unavailable.' },
  { concern: 'capacity state', graph: 'Persist capacity in transactional storage', portable: 'Persist capacity using a local lock and atomic writes.' },
  { concern: 'quota observation', graph: 'Use available provider quota observations', portable: 'Without quota observations or a local budget, allow one active agent per pool.' },
  { concern: 'execution', graph: 'Core schedules and persists attempts', portable: 'A generic agent follows the pinned workflow. Stop at unsupported steps.' },
  { concern: 'roles', graph: 'Paperclip resolves role bindings', portable: 'Adopt the virtual role for this step only. Never create a bot or infer permission from a prompt.' },
  { concern: 'approval', graph: 'Authenticated Paperclip decision and evidence', portable: 'Record explicit local approval with actor, scope, exact revisions, evidence, time and origin. Never replay it as Paperclip authorization.' },
  { concern: 'review', graph: 'Trusted dispatch and execution receipts', portable: 'Use separate executions on identical frozen inputs. Stop if the reviewer, model or independence cannot be verified.' },
  { concern: 'validation', graph: 'Core contracts and trusted Pack host validators', portable: 'Run the portable validators. Stop before certifying a rule without its validator, evidence or required capability.' },
  { concern: 'state', graph: 'Host run and decision store', portable: 'Use separate local run IDs and receipts. Share versioned project knowledge. Stop on a concurrent write or changed input.' }
];

export const stopRules = {
  'quarantined_unauthorized_execution': 'Quarantine unauthorized execution and reject its verdicts.',
  'scheduling_infeasible': 'Stop scheduling and return the plan for revision.',
  'convergence_paused': 'Pause convergence and escalate for a human decision.',
  'backlog_held': 'G1 held. Record the decision and end automatic progression. Do not write to the backlog, start a successor or resume on a timer. A new explicit decision is required.'
};
