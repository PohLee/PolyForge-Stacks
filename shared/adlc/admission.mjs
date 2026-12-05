// This determines the permitted route. Only the host may authenticate a G1 decision.
export function validateAdmissionPlan(plan) {
  if (!['entry-a','entry-b','entry-c','entry-d','entry-e','schedule','okr-change','signal-threshold'].includes(plan?.entry) || typeof plan.writesPlanned !== 'boolean' || typeof plan.newHighCostEpic !== 'boolean' ||
      typeof plan.researchConclusion !== 'boolean') {
    throw new Error('Admission plan must declare entry, mutation, high cost and research conclusion');
  }
  if (plan.newHighCostEpic && !plan.writesPlanned) throw new Error('New epic requires a planned write');
  return plan;
}

export function admissionRoute(plan, mode) {
  validateAdmissionPlan(plan);
  if (!['manual','assisted','autonomous'].includes(mode)) throw new Error('Unknown admission mode');
  if (!plan.writesPlanned) return 'skip';
  return plan.newHighCostEpic || (mode === 'manual' && ['entry-a','entry-c'].includes(plan.entry) && plan.researchConclusion)
    ? 'human-review' : 'write';
}

export function checkAdmissionRoute(plan, mode, outcome) {
  const route = admissionRoute(plan, mode);
  if (route === 'human-review' && outcome !== route) throw new Error('G1 human approval is required');
  if (outcome !== route && !(route === 'write' && outcome === 'human-review'))
    throw new Error('Backlog route must match the planned writes');
}
