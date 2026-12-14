// Core owns these named contracts. A portable host must supply an equivalent
// validator before advancing through a dependent step.
export const coreContracts = {
  input: ['source-request','triage-handoff-optional','architecture-context','technical-design-context-optional',
    'acceptance-criteria','project-verification-optional','delivery-target','design-drift-target'],
  output: ['triage-report','work-plan','work-completion','verification-report','acceptance-matrix',
    'architecture-baseline','delivery-report','technical-design','design-comprehension','design-audit','design-drift-report'],
  decision: ['triage-routing','acceptance-proof','architecture-approval','delivery-readiness',
    'technical-design-approval','design-drift-disposition']
};

export const checks = {
  adlc: {
    portable: { admission: 'admission.mjs', diversity: 'review-diversity.mjs' },
    efficiency: { host: ['scope', 'identity', 'policy', 'facts'] },
    host: ['runtime/host-api.mjs','runtime/technical-workflow.mjs','runtime/verification-evidence.mjs'],
    core: coreContracts
  },
  'creative-team': {
    portable: {},
    host: ['runtime/host-api.mjs','runtime/artifact-lineage.mjs','contracts/validate.mjs','contracts/assurance.mjs','contracts/contract-pins.mjs'],
    core: {input:[],output:[],decision:[]}
  }
};

