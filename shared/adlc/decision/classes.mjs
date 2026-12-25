// Decision-type registry for the lifecycle decision contract (P0-2).
// Every decision type that a graph or rule can name is assigned one authority class.
// The assignment is a proposal until product and QA ratify it. Unlisted types are
// reported as "unclassified" and never receive automatic authority.

export const decisionClasses = Object.freeze({
  'internal-process': { stage: null, label: 'Team-internal routing, review disposition, scheduling and evidence handling' },
  'routine-engineering': { stage: null, label: 'Verification, defect repair and implementation that follows an approved design' },
  'g1-commitment': { stage: 'G1', label: 'New investment or product direction' },
  'g2-behavior': { stage: 'G2', label: 'User-observable behavior and product scope' },
  'g3-visual': { stage: 'G3', label: 'Visual or brand direction' },
  'g4-architecture': { stage: 'G4', label: 'Major architecture or technical trade-off' },
  'g5-delivery': { stage: 'G5', label: 'Merge, release, external launch or production recovery' },
  governance: { stage: null, label: 'Changes to governance rules or approval of control exceptions' }
});

const assign = (cls, types) => Object.fromEntries(types.map(type => [type, cls]));

export const decisionTypeClasses = Object.freeze({
  ...assign('internal-process', [
    'backlog-routing', 'requirements-egm-routing', 'product-council-disposition', 'competitive-watch-routing', 'graph-routing', 'request-triage',
    'review-disposition', 'small-change-independent-review', 'small-change-admitted-review', 'scheduling-plan-approval', 'scheduling-amendment',
    'finding-disposition', 'technical-routing', 'escalation-receipt-review', 'spike-readiness-review',
    'spike-return-receipt-review', 'grooming-host-route', 'maintenance-host-route', 'creative-routing',
    'ui-prototype-route', 'brand-evidence-disposition', 'concept-count', 'concept-set-status'
  ]),
  ...assign('routine-engineering', [
    'implementation-readiness', 'implementation-routing', 'implementation-shape', 'monitoring-triage',
    'pr-verification-acceptance', 'grooming-report-disposition', 'grooming-remedy-approval', 'maintenance-admission',
    // Agent-decided in every mode today (CTO acts inside an already accepted design), so they stay team decisions.
    'technical-contract-approval', 'architecture-improvement-authorization'
  ]),
  ...assign('g1-commitment', [
    'discovery-disposition', 'experiment-disposition', 'backlog-human-approval', 'priority-adjustment'
  ]),
  ...assign('g2-behavior', ['requirements-acceptance', 'product-scope-change', 'product-decision-replacement']),
  ...assign('g3-visual', [
    'brand-asset-adoption', 'cross-domain-design-disposition', 'concept-selection', 'product-design-acceptance',
    'compatible-design-change', 'design-assurance-disposition', 'web-design-disposition', 'saas-design-disposition',
    'design-system-disposition', 'minor-ui-design-disposition', 'product-design-direction-disposition',
    'ui-candidate-direction-selection', 'ui-candidate-set-disposition', 'ui-design-selection-disposition',
    'brand-direction-acceptance', 'brand-baseline-change', 'brand-foundation-disposition', 'campaign-disposition',
    'brand-stage-disposition', 'design-system-baseline-acceptance', 'g3-visual-approval', 'g3-visual-auto-approval'
  ]),
  ...assign('g4-architecture', [
    'architecture-acceptance', 'technical-design-acceptance', 'design-drift-disposition', 'technical-approach',
    'grooming-remedy-selection', 'grooming-owner-approval'
  ]),
  ...assign('g5-delivery', [
    'verification-acceptance', 'code-delivery-disposition', 'implementation-acceptance', 'release-process-start',
    'release-process-outcome', 'implementation-merge-approval'
  ]),
  ...assign('governance', ['retro-governance-approval', 'pr-verification-exception'])
});

export function classifyDecisionType(type) {
  const decisionClass = Object.hasOwn(decisionTypeClasses, type) ? decisionTypeClasses[type] : undefined;
  return decisionClass
    ? { decisionClass, stage: decisionClasses[decisionClass].stage }
    : { decisionClass: 'unclassified', stage: null };
}

export const commitmentClasses = Object.freeze(['g1-commitment', 'g2-behavior', 'g3-visual', 'g4-architecture']);
export const teamClasses = Object.freeze(['internal-process', 'routine-engineering']);
