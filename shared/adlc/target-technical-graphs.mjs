import { withReviewHandoff } from '../adlc-creative-team/contracts/review-handoff.mjs';
import { engineeringGraphs } from './engineering-graphs.mjs';
import { designAssuranceGraphs } from './design-assurance-graphs.mjs';
import { architectureDeliveryGraphs } from './architecture-delivery-graphs.mjs';
import { validateSeatDeclaration } from './product-method-contracts.mjs';
import { councilSeats, opinionKind, publisher } from './runtime/code-council.mjs';

const [implementation, verification] = engineeringGraphs;
const [design] = designAssuranceGraphs;
const [, delivery] = architectureDeliveryGraphs;
const pick = (graph, id) => graph.nodes.find(node => node.id === id);
const task = (id, role, purpose, produces, requiredInputs = [], extra = {}) => ({
  id, type: 'task', role, purpose, produces, requiredInputs, decisionTraceRequired: true,
  review: { decisionType: 'review-disposition', maxSelfReviews: 5,
    supervisorRole: { 'product-owner': 'cpo', 'lead-engineer': 'principal-engineer', 'cto-caio': 'principal-engineer' }[role] ?? 'cto-caio' },
  ...extra
});
const gate = (id, role, outcomes, source, kind, decisionType = 'technical-routing', extra = {}) => ({
  id, type: 'decision', role, outcomes, decisionType, requiredInputs: [kind],
  candidateNodes: [source], candidateKinds: [kind], ...extra
});
const end = (id, output = id.replaceAll('-', '_')) => ({ id, type: 'end', output });
const graph = (base, version, start, inputs, nodes, links, description) => ({
  id: base.id, version, start, description, requiredRunInputs: ['contract_pins', ...inputs],
  nodes: nodes.map(node => node.type === 'task'
    ? { ...node, requiredInputs: [...new Set(['contract_pins', ...(node.requiredInputs ?? [])])] } : node),
  edges: links.map(([from, to, when]) => ({ from, to, ...(when ? { when } : {}) }))
});

const returnExits = ['accepted', 'rejected', 'timed-out', 'superseded'];
const returnNodes = (id, role) => [
  gate(id, role, returnExits, id + '-request', 'return_request'),
  ...returnExits.map(outcome => end(id + '-' + outcome))
];
const returnEdges = id => [[id + '-request', id], ...returnExits.map(outcome => [id, id + '-' + outcome, outcome])];
const returnInstructions = 'Record question, evidence, options, impact, affected tickets, owner, due date and resume condition. Wait for the recorded response: accepted publishes a new version, rejected resumes original scope or closes, timed-out escalates to the owner, superseded closes for reassessment.';

export const technicalSeats = Object.freeze([
  { name: 'implementation-goldfish', judgeVendorNotIn: ['spec-author'], minSeats: 2, onUnavailable: 'block' },
  ...['council-a', 'council-b', 'council-c'].map(name => ({ name, distinctVendor: true, minSeats: 3, onUnavailable: 'wait', waitDeadlineMs: 900000 }))
].map(seat => Object.freeze(validateSeatDeclaration(seat))));

const technicalDesign = graph(design, '0.1.1', 'review-prd', ['versioned_requirement'], [
  task('review-prd', 'principal-engineer', 'Review merged PRD and BDD for technical constraints or product logic gaps. Record ready or clarify. Keep the PRD read-only.', ['prd_technical_review']),
  gate('prd-route', 'principal-engineer', ['ready', 'clarify'], 'review-prd', 'prd_technical_review'),
  task('clarification-request', 'principal-engineer', 'Return a clarification-request to G-P3. ' + returnInstructions, ['return_request']),
  ...returnNodes('clarification', 'cpo'),
  task('draft-technical-design', 'principal-engineer', 'Publish SPEC-01..N with BDD IDs, interface standards, data model and migration compatibility, architecture invariant IDs, test seams and TDD strategy, blocking pause conditions, rollback and spike need. For a required spike the PE records hypothesis, threshold and time budget.', ['technical_specs'], [], { seat: { name: 'spec-author' } }),
  task('comprehension-review', 'lead-engineer', 'Run implementation-scope EGM in a fresh implementation-goldfish session. Read only the spec and cited sources. Restate implementation and return missing prerequisites for inclusion in the spec. Record scope implementation, passed, specVersion and exact deliverables with key, revisionId and byte digest.', ['implementation_egm'], ['technical_specs'], { independentOf: ['draft-technical-design'], freshContextRequired: true, seat: technicalSeats.find(seat => seat.name === 'implementation-goldfish') }),
  gate('egm-route', 'principal-engineer', ['pass', 'rework', 'escalate'], 'comprehension-review',
    'implementation_egm', 'technical-routing', { reworkTarget: 'draft-technical-design', maxReworks: 2 }),
  end('technical-review-escalation'),
  task('prepare-g4', 'principal-engineer', 'Prepare the exact EGM-reviewed technical approval manifest. Include deliverable keys, revision IDs and byte digests, and dispositions. Block incomplete review.', ['technical_approval_manifest'], ['technical_specs', 'implementation_egm']),
  gate('g4', 'cto-caio', ['accept', 'rework'], 'prepare-g4', 'technical_approval_manifest', 'technical-contract-approval', { reworkTarget: 'draft-technical-design', maxReworks: 3 }),
  task('publish-technical', 'principal-engineer', 'Open a separate technical contract PR citing contract_pins. Emit a mergeContract publication request with section technical, runId, pullNumber, G4 decisionId and approved manifest revision. Core resolves immutable bytes and executes the merge.', ['technical_publication_request'], ['technical_approval_manifest']),
  end('technical-publication-requested')
], [
  ['review-prd', 'prd-route'], ['prd-route', 'clarification-request', 'clarify'], ...returnEdges('clarification'),
  ['prd-route', 'draft-technical-design', 'ready'], ['draft-technical-design', 'comprehension-review'],
  ['comprehension-review', 'egm-route'], ['egm-route', 'prepare-g4', 'pass'],
  ['egm-route', 'technical-review-escalation', 'escalate'], ['prepare-g4', 'g4'], ['g4', 'publish-technical', 'accept'],
  ['publish-technical', 'technical-publication-requested']
], 'G-T1 technical design and technical contract publication.');

const implementationReview = (author) => ({
  ...pick(implementation, 'independent-implementation-review'), independentOf: [author, 'integrate-candidate'],
  requiredInputs: ['implementation_candidate', 'integration_test_report']
});
const implementationGate = (start) => ({
  ...pick(implementation, 'implementation-gate'), reworkTarget: start
});
const integration = (defect) => task('integrate-candidate', 'lead-engineer',
  'Run the full TDD plan on the integrated candidate before opening a PR. Cite contract_pins in the PR and record its head. Follow CI and review comments. ' +
  (defect ? 'Reverify the original failure on the fixed candidate and record the fix_reverify receipt.' : ''),
  ['implementation_candidate', 'integration_test_report', 'implementation_pr'],
  ['completion_ledger'], defect ? { deliveryCheck: pick(implementation, 'integrate-candidate').deliveryCheck } : {});
const implementationTail = [
  ['integrate-candidate', 'independent-implementation-review'], ['independent-implementation-review', 'implementation-gate'],
  ['implementation-gate', 'implementation-complete', 'accept']
];

const build = graph(implementation, '0.1.8', 'inspect-spike', ['contract_merge_receipt'], [
  task('inspect-spike', 'principal-engineer', 'Read the merged technical contract. Record whether a spike is needed, with the exact predeclared PE hypothesis, threshold and positive time budget when needed.', ['spike_plan'], ['contract_merge_receipt']),
  gate('spike-route', 'principal-engineer', ['required', 'skip'], 'inspect-spike', 'spike_plan'),
  task('run-spike', 'lead-engineer', 'Use an isolated branch within the PE budget. Report the conclusion and evidence against the threshold and discard prototype code. Record outcome as pass, pe or product. Return to PE on failure or G-P3 when all viable options change commitments.', ['spike_conclusion'], ['spike_plan']),
  gate('spike-result', 'principal-engineer', ['pass', 'pe', 'product'], 'run-spike', 'spike_conclusion'),
  end('return-to-pe'), end('return-to-product'),
  task('plan-tickets', 'principal-engineer', 'Create independently verifiable vertical slices. Cite contract_pins on every ticket and list blocking ticket dependencies and likely touched files.', ['technical_tickets']),
  task('build-tickets', 'lead-engineer', 'Use one worktree per ticket in dependency order. Commit a failing test before changes, implement and self-review. Report done, notDone, skipped, blocked and unverified with ticketId on each entry. For done cite worktree, redCommit, greenCommit and selfReviewRef. Pause affected tickets at spec blockers.', ['completion_ledger'], ['technical_tickets'], { review: { supervisorRole: 'principal-engineer', maxSelfReviews: 5, decisionType: 'review-disposition' } }),
  gate('ticket-route', 'principal-engineer', ['integrate', 'amend'], 'build-tickets', 'completion_ledger'),
  task('amendment-request', 'lead-engineer', 'Return a spec-amendment-request to the PE. ' + returnInstructions + ' Restart affected tickets only from the accepted technical contract merge event.', ['return_request'], ['completion_ledger']),
  ...returnNodes('amendment', 'principal-engineer'),
  integration(false), implementationReview('build-tickets'), implementationGate('inspect-spike'),
  end('implementation-complete', 'implementation_acceptance')
], [
  ['inspect-spike', 'spike-route'], ['spike-route', 'run-spike', 'required'], ['spike-route', 'plan-tickets', 'skip'],
  ['run-spike', 'spike-result'], ['spike-result', 'plan-tickets', 'pass'], ['spike-result', 'return-to-pe', 'pe'],
  ['spike-result', 'return-to-product', 'product'], ['plan-tickets', 'build-tickets'], ['build-tickets', 'ticket-route'],
  ['ticket-route', 'amendment-request', 'amend'], ...returnEdges('amendment'),
  ['ticket-route', 'integrate-candidate', 'integrate'], ...implementationTail
], 'G-T2 implementation started by a technical contract merge.');

const verify = graph(verification, '0.1.8', 'modernize', ['pr_head', 'verification_scope'], [
  task('modernize', 'principal-engineer', 'Compare the fixed PR head to current main and record MODERNIZE, REWORK or CLOSE. Record MODERNIZE when the PR is current and eligible for review. Start a new run if updating the PR changes the head.', ['modernize_report'], ['pr_head']),
  gate('modernize-route', 'principal-engineer', ['MODERNIZE', 'REWORK', 'CLOSE'], 'modernize', 'modernize_report'),
  end('pr-rework'), end('pr-closed'),
  task('review-head', 'principal-engineer', 'Independently review the fixed head. Run interrogate, deep-review, edge-cases and security-review as blocking reviews across all six dimensions. Council ratings from three independent seats under the vendor-first policy are advisory. Report coverage, reproduction for P0/P1, and dispositions. Escalate after three rounds.', ['pr_reviews'], ['pr_head']),
  gate('review-route', 'principal-engineer', ['pass', 'rework', 'escalate'], 'review-head', 'pr_reviews', 'technical-routing', { reworkTarget: 'review-head', maxReworks: 2 }),
  end('review-escalation'),
  task('verify-head', 'qa-engineer', 'Execute the project verification entry for the exact head. Cover approved BDD and defect acceptance IDs across configured dimensions. Record actual checkout SHA, environment, result and evidence. Attach before/after evidence for frontend changes. Record not-run when entry is unavailable.', ['verification_manifest'], ['pr_head', 'verification_scope']),
  gate('acceptance-gate', 'cpo', ['accept', 'rework', 'exception'], 'verify-head', 'verification_manifest', 'pr-verification-acceptance'),
  gate('verification-exception', 'cpo', ['accept', 'hold'], 'verify-head', 'verification_manifest', 'pr-verification-exception'),
  end('verification-exception-accepted'), end('verification-held'),
  task('prepare-g5', 'principal-engineer', 'Report caller impact, migration and coexistence, reversibility and blast radius. Record the model risk assessment. Bind the PR head, contract_pins and verification manifest. Submit modelRisk as low, medium or high. Check checks, current main and current contract pins.', ['merge_context', 'merge_pr_head'], ['verification_manifest', 'pr_head']),
  { ...gate('g5', 'cto-caio', ['accept', 'hold'], 'prepare-g5', 'merge_context', 'implementation-merge-approval'),
    candidateNodes: ['prepare-g5', 'verify-head'], candidateKinds: ['merge_pr_head', 'verification_manifest'] },
  task('request-merge', 'principal-engineer', 'Emit the mergeImplementation request for Core using the G5 Decision Record, exact PR head and manifest { id, revisionId }, contract_pins, computed riskLevel and neverAutoMerge hits. Carry the request to code-delivery for observed merge evidence.', ['implementation_merge_request'], ['merge_context', 'verification_manifest']),
  end('implementation-merge-requested')
], [
  ['modernize', 'modernize-route'], ['modernize-route', 'review-head', 'MODERNIZE'],
  ['modernize-route', 'pr-rework', 'REWORK'], ['modernize-route', 'pr-closed', 'CLOSE'],
  ['review-head', 'review-route'], ['review-route', 'verify-head', 'pass'], ['review-route', 'review-escalation', 'escalate'],
  ['verify-head', 'acceptance-gate'], ['acceptance-gate', 'prepare-g5', 'accept'],
  ['acceptance-gate', 'pr-rework', 'rework'], ['acceptance-gate', 'verification-exception', 'exception'],
  ['verification-exception', 'verification-exception-accepted', 'accept'], ['verification-exception', 'verification-held', 'hold'],
  ['prepare-g5', 'g5'], ['g5', 'request-merge', 'accept'], ['g5', 'verification-held', 'hold'],
  ['request-merge', 'implementation-merge-requested']
], 'G-T3 evidence-based PR assurance, QA, and G5 merge authority.');

const observe = graph(delivery, '0.1.1', delivery.start, ['implementation_merge_request'], [
  task(delivery.start, 'principal-engineer', 'Read the Core-observed implementation merge receipt for the G5 request. Verify its exact repository, PR, head, decision and contract pins. Record the merge SHA.', ['implementation_merge_observation'], ['implementation_merge_request']),
  end('delivery-merged', 'code_merge_observed')
], [[delivery.start, 'delivery-merged']], 'G-T3 observes the Core merge authorized by verification.');

const bug = graph({ id: 'bug-fast-lane' }, '0.1.0', 'triage-bug', ['issue'], [
  task('triage-bug', 'product-owner', 'Read the needs-triage issue, approved commitments and duplicate history. Record from needs-triage and outcome needs-info, ready-for-agent or wontfix.', ['bug_triage'], ['issue']),
  gate('bug-triage-route', 'product-owner', ['needs-info', 'ready-for-agent', 'wontfix'], 'triage-bug', 'bug_triage'),
  end('needs-info'), end('wontfix'),
  { ...pick(implementation, 'classify-implementation'), requiredInputs: ['bug_triage'], outcomes: ['feature', 'defect'] },
  pick(implementation, 'defect-diagnosis'),
  gate('defect-route', 'principal-engineer', ['fix', 'working-as-designed', 'commitment-change'], 'defect-diagnosis', 'root_cause_report'),
  task('product-return', 'principal-engineer', 'Return a clarification-request to G-P3 with diagnosis and approved commitment. ' + returnInstructions, ['return_request']),
  end('bug-returned-to-product'),
  { ...pick(implementation, 'defect-red-check'), purpose: 'Reproduce and commit a failing test before fixing. Cite the BDD ID or mint a stable DEFECT acceptance ID with the violated commitment and red test so QA can verify independently.' },
  task('fix-defect', 'lead-engineer', 'Install a worktree hook that rejects test-file changes during the fix. Run the red test to green and self-review. Record red commit, changed paths, frozen test proof and the ticket ledger with contract_pins.', ['completion_ledger', 'defect_fix_proof'], ['failing_regression_check'], { review: { supervisorRole: 'principal-engineer', maxSelfReviews: 5, decisionType: 'review-disposition' } }),
  integration(true), implementationReview('fix-defect'), implementationGate('triage-bug'),
  end('implementation-complete', 'implementation_acceptance')
], [
  ['triage-bug', 'bug-triage-route'], ['bug-triage-route', 'needs-info', 'needs-info'], ['bug-triage-route', 'wontfix', 'wontfix'],
  ['bug-triage-route', 'classify-implementation', 'ready-for-agent'], ['classify-implementation', 'product-return', 'feature'],
  ['classify-implementation', 'defect-diagnosis', 'defect'], ['defect-diagnosis', 'defect-route'],
  ['defect-route', 'product-return', 'working-as-designed'], ['defect-route', 'product-return', 'commitment-change'],
  ['product-return', 'bug-returned-to-product'], ['defect-route', 'defect-red-check', 'fix'],
  ['defect-red-check', 'fix-defect'], ['fix-defect', 'integrate-candidate'], ...implementationTail
], 'G-T4 issue triage, red-first bug fix and PR handoff to G-T3.');

export const automatedVerificationVersion = '0.1.9';
const automatedVerify = {
  ...verify, version: automatedVerificationVersion,
  nodes: verify.nodes.map(node => ({
    ...node,
    ...(node.id === 'prepare-g5' && { purpose: node.purpose +
      ' The trusted host derives the deterministic risk floor, PR author identity and evidence completeness.' }),
    ...(node.id === 'g5' && { purpose: 'Approve only with exact head and manifest evidence. Route to the owner when the run mode, risk, author independence or evidence prevents agent approval.' }),
    ...(node.id === 'request-merge' && { purpose: node.purpose +
      ' Include authorAgentId and evidenceComplete from the prepared merge context.' })
  }))
};

const improvement = {
  id: 'architecture-improvement', version: '0.1.0', start: 'select-candidates',
  description: 'G-T5a manual architecture improvement and CTO backlog prioritization.',
  requiredRunInputs: ['architecture_context'],
  nodes: [
    task('select-candidates', 'principal-engineer', 'Run improve-codebase-architecture. Select actionable candidates and emit backlog-github-projects Items with type tech-debt and stable sourceEventId values.', ['tech_debt_items'], ['architecture_context']),
    task('prioritize-tech-debt', 'cto-caio', 'Rank the selected Items through the backlog skill. Plan around 20% of delivery capacity. Cite affected invariant IDs and regression standards for the authorized item.', ['architecture_authorization'], ['tech_debt_items']),
    gate('authorize-tech-debt', 'cto-caio', ['accept', 'hold'], 'prioritize-tech-debt', 'architecture_authorization', 'architecture-improvement-authorization'),
    end('architecture-work-authorized', 'architecture_authorization'), end('architecture-work-held')
  ],
  edges: [
    { from: 'select-candidates', to: 'prioritize-tech-debt' },
    { from: 'prioritize-tech-debt', to: 'authorize-tech-debt' },
    { from: 'authorize-tech-debt', to: 'architecture-work-authorized', when: 'accept' },
    { from: 'authorize-tech-debt', to: 'architecture-work-held', when: 'hold' }
  ]
};

export const architectureDesignVersion = '0.1.6';
const architectureDesign = {
  ...technicalDesign, version: '0.1.2', start: 'draft-technical-design',
  description: 'G-T1 technical design entered through CTO architecture improvement authorization.',
  requiredRunInputs: ['contract_pins', 'architecture_authorization'],
  nodes: technicalDesign.nodes.filter(node => !['review-prd', 'prd-route', 'clarification-request'].includes(node.id) &&
    !node.id.startsWith('clarification')).map(node => node.id === 'draft-technical-design'
      ? { ...node, requiredInputs: [...node.requiredInputs, 'architecture_authorization'],
        purpose: 'Draft SPEC-01..N using the CTO-authorized invariant IDs and regression standards as acceptance IDs. Describe interfaces, data compatibility, test seams, TDD, pause conditions, rollback and spike need.' }
      : node),
  edges: technicalDesign.edges.filter(edge => !['review-prd', 'prd-route', 'clarification-request'].includes(edge.from) &&
    !edge.from.startsWith('clarification'))
};

export const architectureDesignVersions = [architectureDesign.version, '0.1.4', architectureDesignVersion, '0.1.8', '0.1.10'];

const updateTechnicalPublication = (base, version) => ({
  ...base,
  version,
  nodes: base.nodes.map(node => node.id === 'publish-technical' ? {
    ...node,
    purpose: 'Open a separate technical contract PR citing contract_pins. Emit a technical_publication_request with section technical, runId, pullNumber, G4 decisionId, approved manifest { id, revisionId } and contract_pins. Core verifies the publication and reports its status. A human or GitHub auto-merge merges the PR.'
  } : node)
});

export const retrospectiveSources = ['run_logs', 'decision_records', 'review_findings', 'reverts', 'bugs', 'human_intervention_ledger'];
const retrospective = {
  id: 'retro-correct', version: '0.1.0', start: 'pin-retro-evidence',
  description: 'G-T5b manual retrospective, independent attribution and correction PR.',
  requiredRunInputs: ['retro_evidence'],
  nodes: [
    task('pin-retro-evidence', 'principal-engineer', 'Freeze the run logs, Decision Records, review findings, reverts, bugs and human-intervention ledger.', ['retro_evidence'], ['retro_evidence']),
    task('attribute-a', 'principal-engineer', 'Independently attribute causes in a fresh model session. Cite frozen historical evidence and copy the authenticated model profile ID.', ['retro_attribution'], ['retro_evidence'], { freshContextRequired: true }),
    task('attribute-b', 'principal-engineer', 'Independently attribute causes in a fresh session with a different configured model. Read only frozen evidence. Cite historical evidence and copy the authenticated model profile ID.', ['retro_attribution'], ['retro_evidence'], { freshContextRequired: true, independentOf: ['attribute-a'] }),
    task('write-retro-report', 'principal-engineer', 'Synthesize both attributions. Classify corrections and include the real historical error each proposed check would catch. Route Graph, role and model routing suggestions to the owner only.', ['retro_report'], ['retro_attribution']),
    gate('retro-route', 'principal-engineer', ['correct', 'owner', 'close'], 'write-retro-report', 'retro_report'),
    gate('retro-governance', 'cto-caio', ['acknowledge', 'acknowledge-and-correct', 'decline'], 'write-retro-report', 'retro_report', 'retro-governance-approval'),
    task('open-correction-pr', 'principal-engineer', 'Apply ordinary fixes at the highest effective step: architecture > types > lint > tests > docs and agent rules. Run a historical error against every new check. Open a normal PR for G-T3. Keep Graph, role and model routing proposals out of the agent change set.', ['correction_pr'], ['retro_report']),
    end('correction-pr-opened', 'correction_pr'), end('retro-closed'), end('governance-referred'), end('governance-declined')
  ],
  edges: [
    ['pin-retro-evidence', 'attribute-a'], ['attribute-a', 'attribute-b'], ['attribute-b', 'write-retro-report'],
    ['write-retro-report', 'retro-route'], ['retro-route', 'open-correction-pr', 'correct'],
    ['retro-route', 'retro-governance', 'owner'], ['retro-route', 'retro-closed', 'close'],
    ['retro-governance', 'governance-referred', 'acknowledge'],
    ['retro-governance', 'open-correction-pr', 'acknowledge-and-correct'], ['retro-governance', 'governance-declined', 'decline'],
    ['open-correction-pr', 'correction-pr-opened']
  ].map(([from, to, when]) => ({ from, to, ...(when && { when }) }))
};

const leadBuild = {
  ...build, version: '0.1.9',
  nodes: build.nodes.map(node => {
    if (node.id === 'run-spike') return { ...node, purpose: node.purpose +
      ' Delegate the prototype to an independent developer via a child issue titled [spikePlanId] followed by the objective. Cite assignee and successful executionId in the conclusion, including negative experiments.' };
    if (node.id === 'plan-tickets') return { ...node, role: 'lead-engineer',
      purpose: node.purpose + ' Set each ticket assignee to a Paperclip developer agent ID and orchestrate work against its dependencies.' };
    if (node.id === 'build-tickets') return { ...node, purpose: node.purpose +
      ' Create a Paperclip child issue under this build task for each assigned developer, with a title starting [ticketId] and an isolated worktree. For every done ticket include the successful child heartbeat executionId in the ledger.' };
    if (node.id === 'integrate-candidate') return { ...node, purpose: node.purpose +
      ' Own babysit-pr through checks and requested changes. Bind subsequent review and QA to the resulting head.' };
    return node;
  })
};

const principleRetro = {
  ...retrospective, version: '0.1.1',
  nodes: retrospective.nodes.map(node => {
    if (node.id === 'write-retro-report') return { ...node, purpose: node.purpose +
      ' Revisit engineering-principles against the frozen evidence. When warranted, propose adding, modifying, narrowing or removing a principle. See engineering-principles for the retro_report correction fields. Keep an empty corrections list when the evidence supports no change.' };
    if (node.id === 'open-correction-pr') return { ...node, purpose: node.purpose +
      ' Changes to shared principles, triggers and required evidence are governance proposals reserved for the human owner.' };
    return node;
  })
};

const independentVerify = {
  ...automatedVerify, version: '0.1.10',
  compatibility: { requiredCapabilities: { 'shadow-review-execution': '>=1.0.0 <2.0.0' } },
  nodes: automatedVerify.nodes.flatMap(node => {
    if (node.id === 'review-head') return [
      task('security-review', 'security-engineer', 'Review the exact PR head independently. Submit headSha and the security-review findings as review, covering the six review dimensions. Attach the artifact digest for QA.', ['head_security_review'], ['contract_pins', 'pr_head']),
      { ...node, independentOf: ['security-review'], requiredInputs: [...node.requiredInputs, 'head_security_review'],
        purpose: node.purpose.replace('and security-review as blocking reviews', 'as blocking reviews and incorporate the independent Security Engineer review')
          .replace('three rounds', 'eight rounds') + ' Include the security findings verbatim and attach the pr_reviews artifact digest for QA.' }
    ];
    if (node.id === 'review-route') return [{ ...node, maxReworks: 7, reworkTarget: 'security-review' }];
    if (node.id === 'verification-exception') return [{ ...node, reworkOutcome: 'accept', reworkTarget: 'verify-head' }];
    if (node.id === 'verification-exception-accepted') return [];
    if (node.id === 'verify-head') return [{ ...node, shadow: pick(verification, 'qa').shadow,
      candidateNodes: ['review-head', 'security-review'], candidateKinds: ['pr_reviews', 'head_security_review'],
      purpose: node.purpose + ' Run the full regression suite and attach the successful check name as regressionCheck.' }];
    return [node];
  }),
  edges: automatedVerify.edges.filter(link => link.to !== 'verification-exception-accepted').map(link => link.to === 'review-head'
    ? { ...link, to: 'security-review' } : link).concat({ from: 'security-review', to: 'review-head' })
};

const provenBug = { ...bug, version: '0.1.1', nodes: bug.nodes.map(node => node.id === 'defect-red-check'
  ? { ...node, produces: [...node.produces, 'red_test_commit'], purpose: node.purpose +
    ' Record redCommit, testPaths and failing CI check name in red_test_commit.' }
  : node.id === 'fix-defect' ? { ...node, requiredInputs: [...node.requiredInputs, 'red_test_commit'] } : node) };

const assurancePurposes = {
  modernize: 'Use engineering-delivery to record original intent, actual target branch, base and merge-base SHAs, evidence and disposition. Include the load-bearing safety assumption and affected caller in riskProbe, or explain why the change needs no compatibility probe.',
  'review-head': 'Record separate standards and spec assessments with evidence. Carry forward finding IDs, changed dispositions and remaining disagreement across rounds.',
  'verify-head': 'Read modernize_report. When riskProbe applies, run the compatibility check against the exact head and record compatibilityProof with the observed outcome and receipt per verification-review.',
  'prepare-g5': 'Bind the QA compatibility proof to the PE assumption and current head. A migration requires a completed compatibility check.'
};
const compatibilityVerify = { ...independentVerify, version: '0.1.11',
  nodes: independentVerify.nodes.map(node => Object.hasOwn(assurancePurposes, node.id)
    ? { ...node, purpose: node.purpose + ' ' + assurancePurposes[node.id],
      ...(node.id === 'verify-head' && { requiredInputs: [...node.requiredInputs, 'modernize_report'],
        candidateNodes: [...node.candidateNodes, 'modernize'], candidateKinds: [...node.candidateKinds, 'modernize_report'] }) } : node) };

const productPublication = updateTechnicalPublication(technicalDesign, '0.1.3');
const architecturePublication = updateTechnicalPublication(architectureDesign, '0.1.4');
function withDeliveryMilestone(graph, version, nodeId) {
  return { ...graph, version, nodes: graph.nodes.map(node =>
    node.id === nodeId ? { ...node, deliveryMilestone: true } : node) };
}

function withDesignHandoff(graph, version) {
  return { ...graph, version, nodes: graph.nodes.map(node => {
    if (node.id === 'draft-technical-design') return { ...node, purpose: node.purpose +
      ' Use technical-design-review and technical-writing. Declare designBasis for each SPEC, covering current boundaries and alternative interfaces when ownership changes.' };
    if (node.id === 'comprehension-review') return { ...node,
      seat: validateSeatDeclaration({ name: 'implementation-goldfish', distinctVendor: true,
        preferVendorOutside: ['spec-author'], minSeats: 2, onUnavailable: 'block' }),
      purpose: node.purpose +
      ' For every cross-boundary SPEC record an independent readback of the calling path, state owner and invariant check. Use technical-design-review.' };
    return node;
  }) };
}
const productMilestone = withDeliveryMilestone(productPublication, '0.1.5', 'publish-technical');
const architectureMilestone = withDeliveryMilestone(architecturePublication, architectureDesignVersion, 'publish-technical');
const buildMilestone = withDeliveryMilestone(leadBuild, '0.1.10', 'integrate-candidate');
const handoffBuild = { ...buildMilestone, version: '0.1.11', nodes: buildMilestone.nodes.map(node =>
  node.id === 'integrate-candidate' ? { ...node, purpose: node.purpose +
    ' Include LE watcher ownership, CI status, deduplicated event dispositions and outstanding work in implementation_pr.handoff per engineering-delivery.' } : node) };

// The receiver owns an active task until it acknowledges the exact spike decision.
const spikeReturns = [
  { outcome: 'pe', role: 'principal-engineer' },
  { outcome: 'product', role: 'product-owner' }
];
const receivedBuild = {
  ...handoffBuild, version: '0.1.12',
  nodes: [...handoffBuild.nodes, ...spikeReturns.map(({ outcome, role }) => task('receive-' + outcome + '-return', role,
    'Accept ownership of the spike return. Read the current spike-result decision and its reviewed plan and conclusion. Record the source run and decision IDs, your actor ID, the outstanding dependencies with their owners and tracking references, the next action, evidence and the condition for a separately authorized retry. Reuse tracking references for shared prerequisites. See engineering-delivery.',
    ['spike_return_receipt'], ['contract_pins', 'spike_plan', 'spike_conclusion'], {
      review: { decisionType: 'spike-return-receipt-review', maxSelfReviews: 5, supervisorRole: outcome === 'pe' ? 'cto-caio' : 'cpo' }
    }))],
  edges: [...handoffBuild.edges.map(edge => edge.from === 'spike-result' && spikeReturns.some(r => r.outcome === edge.when)
    ? { ...edge, to: 'receive-' + edge.when + '-return' } : edge),
    ...spikeReturns.map(({ outcome }) => ({ from: 'receive-' + outcome + '-return', to: 'return-to-' + outcome }))]
};

const readinessBuild = {
  ...receivedBuild, version: '0.1.13', start: 'assess-spike-readiness',
  nodes: [
    task('assess-spike-readiness', 'principal-engineer',
      'Before writing a spike plan, read the pinned contract and inspect the base revision. Identify the material technical uncertainty and what the result would change. Use spike_readiness with outcome ready, skip or blocked, a concrete reason, baseCommit and evidenceRefs. Record required capabilities, who owns each, its shared trackingRef, required acceptance evidence and whether that evidence is present. Claim or link the existing work item per capability. Choose blocked when required evidence or a real prerequisite is missing. Honor a contract-required spike. Choose skip only when existing evidence or ordinary task tests resolve the risk.',
      ['spike_readiness'], ['contract_pins', 'contract_merge_receipt'], {
        review: { decisionType: 'spike-readiness-review', maxSelfReviews: 5, supervisorRole: 'cto-caio' }
      }),
    gate('spike-readiness-route', 'principal-engineer', ['ready', 'skip', 'blocked'], 'assess-spike-readiness', 'spike_readiness'),
    end('spike-prerequisites-blocked'),
    ...receivedBuild.nodes.map(node => {
      if (node.id === 'inspect-spike') return { ...node, requiredInputs: [...node.requiredInputs, 'spike_readiness'],
        purpose: 'Prepare the bounded experiment for the reviewed uncertainty. Set required to true and state a falsifiable hypothesis, threshold and budget. Set baseCommit to the assessed commit and recheck readiness if it changes.' };
      if (node.id === 'spike-route') return { ...node, outcomes: ['required'] };
      return node;
    })
  ],
  edges: [
    { from: 'assess-spike-readiness', to: 'spike-readiness-route' },
    { from: 'spike-readiness-route', when: 'ready', to: 'inspect-spike' },
    { from: 'spike-readiness-route', when: 'skip', to: 'plan-tickets' },
    { from: 'spike-readiness-route', when: 'blocked', to: 'spike-prerequisites-blocked' },
    ...receivedBuild.edges.filter(edge => !(edge.from === 'spike-route' && edge.when === 'skip'))
  ]
};

const productDesignHandoff = withDesignHandoff(productMilestone, '0.1.7');
const councilBuild = { ...readinessBuild, version: '0.1.14',
  compatibility: { ...readinessBuild.compatibility, coreRange: '>=0.8.13 <0.9.0' },
  nodes: [...readinessBuild.nodes.map(node => node.id === 'implementation-gate'
    ? { ...node, requiredInputs: [...node.requiredInputs, 'code_council_publication'],
      candidateNodes: [...node.candidateNodes, publisher], candidateKinds: [...node.candidateKinds, 'code_council_publication'] } : node),
    ...councilSeats.map((id, i) => ({ id, type: 'task', decisionTraceRequired: true, role: ['cto-caio','qa-engineer','security-engineer'][i],
      seat: technicalSeats.find(s => s.name === id), freshContextRequired: true, independentOf: ['build-tickets','integrate-candidate','independent-implementation-review'],
      requiredInputs: ['implementation_pr','contract_pins'], produces: [opinionKind(id)],
      purpose: 'Review the complete integrated PR diff in a fresh read-only child execution. Check the exact repository, pullNumber and headSha. Submit your own opinion with seat, repository, pullNumber, headSha, score (0-10), summary and findings (strings with locations). Record an empty array for no findings.' })),
    { id: 'code-council-join', type: 'join', mode: 'all' },
    { id: publisher, type: 'task', decisionTraceRequired: true, role: 'lead-engineer', requiredInputs: ['implementation_pr', 'contract_pins', ...councilSeats.map(opinionKind)],
      produces: ['code_council_publication'], purpose: 'Publish all three authenticated opinions as one comment review on the exact project PR. Hosted: submit the code_council_publication envelope with id and version; the host writes the review and attaches its receipt. Portable: run polyforge juries-publish --run ID and submit the returned receipt.' }],
  edges: [...readinessBuild.edges.filter(edge => edge.from !== 'independent-implementation-review'),
    ...councilSeats.flatMap(id => [{ from: 'independent-implementation-review', to: id }, { from: id, to: 'code-council-join' }]),
    { from: 'code-council-join', to: publisher }, { from: publisher, to: 'implementation-gate' }]
};
const architectureDesignHandoff = withDesignHandoff(architectureMilestone, '0.1.8');
function receiveEscalation(base, version, inputs, subject) {
  return withReviewHandoff(base, version, { requiredInputs: inputs, decisionTraceRequired: true,
    review: { decisionType: 'escalation-receipt-review', maxSelfReviews: 5, supervisorRole: 'principal-engineer' },
    purpose: 'Claim the escalation for ' + subject + '. Record the outstanding findings, a durable work item, next action and the evidence required for a new review in review_handoff_receipt. Bind sourceRunId, sourceDecisionId and sourceRevision to the routed review and ownerId to your actor. See docs/workflow-handoffs.md.' });
}

export const spikeExecutionGuidance = 'Use one independent execution. Reserve time within the budget for cleanup and reporting. Stop probes at the first decisive result or before that reserve begins. Record elapsedMinutes, probesRun and observation. Return pe on timeout or inconclusive evidence. Do not repeat the full suite.';

// Keep the original council graph available for pinned runs.
const boundedBuild = {
  ...councilBuild, version: '0.1.15',
  nodes: councilBuild.nodes.map(node => {
    switch (node.id) {
      case 'implementation-gate': return { ...node, reworkTarget: 'assess-spike-readiness' };
      case 'assess-spike-readiness': return { ...node, purpose: node.purpose +
        ' On rework reassess the findings. Skip for ordinary defect tests unless the contract requires a spike. Identify any new feasibility question before choosing ready.' };
      case 'inspect-spike': return { ...node, purpose: node.purpose +
        ' Use one hypothesis. State why ordinary tests cannot decide it (testGap), the decision it changes (decisionImpact), and stopWhen. List 1-3 minimal checks as strings in probes. Default budgetMinutes to 30, maximum 60. Reviewer: reject redundant probes, acceptance matrices and full regression. Defer these to tickets.' };
      case 'run-spike': return { ...node, purpose: node.purpose + ' ' + spikeExecutionGuidance +
        ' On timeout the developer must report the timeout, mark the child issue done and exit successfully before host cancellation. A cancelled heartbeat is not execution evidence.' };
      default: return node;
    }
  })
};
export const feasibilityGuidance = 'Run one minimal probe and stop once the threshold decides the question. Record elapsedMinutes, probesRun and observation. Reserve time for cleanup and reporting. Return pe for inconclusive or over-budget results. Leave regression suites, fault matrices and acceptance coverage to tickets. Never add file or line counts as pass criteria.';

// Readiness retains independent review. The PE already decides both the plan and the result.
const feasibilityBuild = {
  ...boundedBuild, version: '0.1.16',
  nodes: boundedBuild.nodes.map(node => {
    if (!['inspect-spike', 'run-spike'].includes(node.id)) return node;
    const { review, ...task } = node;
    if (node.id === 'inspect-spike') return { ...task, purpose:
      'Use the reviewed readiness baseCommit and required=true. State one falsifiable hypothesis, one observable threshold, one minimal experiment in probes and budgetMinutes (normally 15, maximum 60). Reuse the readiness rationale. Do not add acceptance matrices, regression suites, file or line limits.' };
    return { ...task, purpose: node.purpose.replace(spikeExecutionGuidance, feasibilityGuidance) };
  })
};
const schedulingCapability = { requiredCapabilities: { 'delivery-scheduling': '^1.0.0' } };
const scheduledBuild = {
  ...councilBuild, version: '0.2.0', compatibility: { ...councilBuild.compatibility, ...schedulingCapability },
  requiredRunInputs: [...councilBuild.requiredRunInputs, 'delivery_scheduling'],
  nodes: [...councilBuild.nodes.map(node => {
    if (node.id === 'plan-tickets') return { ...node, produces: [...node.produces, 'scheduling_plan'], purpose: node.purpose + ' Declare Waves of at most maxTicketsPerWave; keep inseparable groups together; list dependency edges with reasons and constraint type (implementation, integration, write conflict, resource).' };
    if (node.id === 'build-tickets') return { ...node, purpose: 'Request development, evidence, rework and integration work through the scheduler. Never create child issues or start agents. Checkpoint and end your execution when the scheduler asks you to wait. Submit completion_ledger only when every planned ticket appears exactly once with a promotion receipt.' };
    if (node.id === 'ticket-route') return { ...node, outcomes: [...node.outcomes, 'segment'] };
    return node;
  }), gate('schedule-gate', 'principal-engineer', ['approve', 'rework', 'infeasible'], 'plan-tickets', 'scheduling_plan', 'scheduling-plan-approval', { requiredInputs: ['technical_tickets', 'scheduling_plan'], reworkTarget: 'plan-tickets', maxReworks: 2 }), end('schedule-infeasible', 'scheduling_replan_required'), end('segment-complete', 'segment_checkpoint')],
  edges: [...councilBuild.edges.filter(edge => !(edge.from === 'plan-tickets' && edge.to === 'build-tickets')),
    { from: 'plan-tickets', to: 'schedule-gate' }, { from: 'schedule-gate', to: 'build-tickets', when: 'approve' },
    { from: 'schedule-gate', to: 'schedule-infeasible', when: 'infeasible' }, { from: 'ticket-route', to: 'segment-complete', when: 'segment' }]
};
const continuationIds = new Set(['build-tickets', 'ticket-route', 'amendment-request', 'amendment', ...returnExits.map(x => 'amendment-' + x), 'integrate-candidate', 'independent-implementation-review', 'implementation-gate', 'implementation-complete', 'segment-complete', ...councilSeats, 'code-council-join', publisher]);
const scheduledContinue = {
  ...scheduledBuild, id: 'implementation-continue', version: '0.1.0', start: 'resume-checkpoint',
  requiredRunInputs: ['contract_pins', 'delivery_scheduling', 'segment_resume'],
  nodes: [task('resume-checkpoint', 'lead-engineer', 'Verify the segment resume checkpoint and pinned delivery before requesting work.', ['segment_resume_verified'], ['segment_resume']), ...scheduledBuild.nodes.filter(node => continuationIds.has(node.id)).map(node => node.id === 'implementation-gate' ? { ...node, reworkTarget: 'build-tickets' } : node)],
  edges: [{ from: 'resume-checkpoint', to: 'build-tickets' }, ...scheduledBuild.edges.filter(edge => continuationIds.has(edge.from) && continuationIds.has(edge.to))]
};

const escalatedVerify = receiveEscalation(compatibilityVerify, '0.1.12', ['pr_head'], 'the pinned PR head');
const directReworkVerify = {
  ...escalatedVerify,
  version: '0.1.13',
  maxRunResets: 12,
  description: 'G-T3 evidence-based PR assurance with direct code-rework exit, early escalation, and verification_decision producer for release-process.',
  nodes: escalatedVerify.nodes.map(node => {
    if (node.id === 'review-head') {
      return {
        ...node,
        purpose: node.purpose + ' Escalate early at any round when findings require CTO/human arbitration, or route unfixed P0/P1/P2 defects directly to rework-code.'
      };
    }
    if (node.id === 'review-route') {
      return { ...node, outcomes: ['pass', 'rework', 'rework-code', 'escalate'] };
    }
    if (node.id === 'request-merge') {
      return {
        ...node,
        produces: [...node.produces, 'verification_decision'],
        purpose: node.purpose + ' Also emit the validated verification_decision artifact binding decisionId, candidateRefs, outcome, decidedAt, decidedBy, prHead, manifestRef, riskLevel and neverAutoMerge for release-process.'
      };
    }
    return node;
  }),
  edges: [...escalatedVerify.edges, { from: 'review-route', to: 'pr-rework', when: 'rework-code' }]
};
const directFixBug = {
  ...provenBug,
  version: '0.1.2',
  description: 'G-T4 issue triage, red-first bug fix with direct fix-defect rework target, and PR handoff to G-T3.',
  nodes: provenBug.nodes.map(node =>
    node.id === 'implementation-gate' ? { ...node, reworkTarget: 'fix-defect' } : node)
};
const directTicketBuild = {
  ...feasibilityBuild,
  version: '0.1.17',
  description: 'G-T2 implementation with direct build-tickets rework target on implementation-gate.',
  nodes: feasibilityBuild.nodes.map(node =>
    node.id === 'implementation-gate' ? { ...node, reworkTarget: 'build-tickets' } : node)
};

export const targetTechnicalGraphs = [technicalDesign, build, verify, observe, bug, automatedVerify,
  improvement, architectureDesign, principleRetro, retrospective,
  productPublication, architecturePublication, leadBuild, independentVerify, provenBug,
  productMilestone, architectureMilestone, buildMilestone, compatibilityVerify,
  productDesignHandoff, architectureDesignHandoff, handoffBuild, receivedBuild,
  receiveEscalation(productDesignHandoff, '0.1.9', ['technical_specs'], 'the unreadable or incomplete specification'),
  receiveEscalation(architectureDesignHandoff, '0.1.10', ['technical_specs'], 'the authorized architecture specification'),
  escalatedVerify, readinessBuild, councilBuild, boundedBuild, feasibilityBuild, scheduledBuild, scheduledContinue,
  directReworkVerify, directFixBug, directTicketBuild];
export const technicalDecisionRules = Object.entries({
  'scheduling-plan-approval': [['principal-engineer', 'product-owner', 'cpo'], 'scheduling_plan'],
  'scheduling-amendment': [['principal-engineer', 'product-owner', 'cpo'], 'scheduling_amendment'],
  'finding-disposition': [['principal-engineer', 'cto-caio', 'product-owner', 'cpo'], 'finding_disposition'],
  'technical-routing': [['principal-engineer', 'product-owner', 'cpo'], 'routing_evidence'],
  'architecture-improvement-authorization': [['cto-caio'], 'architecture_authorization'],
  'retro-governance-approval': [['human-owner'], 'retro_report'],
  'technical-contract-approval': [['cto-caio'], 'technical_approval_manifest'],
  'pr-verification-acceptance': [['cpo'], 'verification_manifest'],
  'pr-verification-exception': [['human-owner'], 'acceptance_exception'],
  'implementation-merge-approval': [['human-owner'], 'merge_evidence']
}).flatMap(([type, [allowedRoles, evidence]]) => ['manual', 'assisted', 'autonomous'].map(mode => {
  const agentMerge = type === 'implementation-merge-approval' && mode !== 'manual';
  const human = allowedRoles.includes('human-owner');
  return { type, mode, allowedRoles: agentMerge ? [...allowedRoles, 'cto-caio'] : allowedRoles,
    allowedKinds: agentMerge ? ['human', 'agent'] : [human ? 'human' : 'agent'],
    requiredEvidence: [evidence], requiresHuman: human && !agentMerge };
})).concat(Object.entries({
  'spike-readiness-review': ['cto-caio'],
  'spike-return-receipt-review': ['cto-caio', 'cpo'],
  'escalation-receipt-review': ['principal-engineer']
}).flatMap(([type, allowedRoles]) => ['manual', 'assisted', 'autonomous'].map(mode => ({
  type, mode, allowedRoles, allowedKinds: ['agent'],
  requiredEvidence: ['artifact_version', 'review_findings', 'self_review_history'], requiresHuman: false
}))));
