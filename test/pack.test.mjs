import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const coreArtifact = process.env.PINNED_CORE_ARTIFACT;
const moduleUrl = path => coreArtifact ? pathToFileURL(resolve(coreArtifact,path)).href : new URL(`../../Paperclip-PolyForge-Graph/${path}`,import.meta.url).href;
const { GraphEngine, MemoryStore, CompanyControlPlane, readyWorkTickets } = await import(moduleUrl('src/core/index.mjs'));
const { reviewPacket } = await import(moduleUrl('src/plugin/review-context.mjs'));
import { pack } from '../index.mjs';
import { roleCatalog, roleResponsibilities } from '../shared/adlc/roles/catalog.mjs';

test('published pack registers with the core validator and has the lifecycle inventory', async () => {
  const engine = new GraphEngine();
  await engine.registerPack(pack);
  assert.deepEqual(pack.graphs.map(graph => graph.id), [
    'request-triage', 'request-triage', 'product-discovery', 'product-discovery', 'implementation', 'verification', 'small-change', 'small-change',
    'release-process', 'release-observation', 'production-monitoring', 'requirements-baseline', 'product-experiment', 'competitive-watch', 'incident-intake',
    'system-architecture', 'code-delivery', 'technical-design', 'design-drift',
    'system-architecture-workflow', 'code-delivery-workflow', 'architecture-review-composed', 'architecture-review-composed',
    'external-intel-rerank', 'requirements-baseline', 'requirements-baseline', 'requirements-baseline', 'requirements-baseline',
    'technical-design', 'implementation', 'verification', 'code-delivery', 'bug-fast-lane', 'verification',
    'architecture-improvement', 'technical-design', 'retro-correct', 'retro-correct', 'technical-design', 'technical-design', 'implementation', 'verification', 'bug-fast-lane',
    'technical-design', 'technical-design', 'implementation', 'verification', 'technical-design', 'technical-design', 'implementation', 'implementation', 'technical-design', 'technical-design', 'verification', 'implementation', 'implementation', 'implementation', 'implementation', 'implementation', 'implementation-continue',
    'verification', 'bug-fast-lane', 'implementation',
    'codebase-grooming', 'maintenance-change'
  ]);
  assert.equal(Object.keys(pack.roles).length, 10);
  assert.equal(new Set(pack.graphs.map(graph => `${graph.id}@${graph.version}`)).size, 65);
});

test('all ADLC roles reference the same bundled sandboxed execution skill', () => {
  const skill = pack.skills['sandboxed-execution'];
  assert.equal(skill.source, 'skills/sandboxed-execution.md');
  for (const rule of [/Docker-compatible container/, /host container socket/, /evidence outside the container/,
    /delete only the containers, volumes, networks and images/, /iOS Simulator or Android Emulator/, /unsandboxed/]) {
    assert.match(skill.content, rule);
  }
  for (const role of Object.values(pack.roles)) {
    assert.ok(role.skills.includes(skill.id), role.id);
    assert.ok(role.documents.instruction.includes('(../../' + skill.source + ')'), role.id);
    assert.doesNotMatch(role.documents.instruction, /## Sandboxed execution|Docker-compatible container/, role.id);
  }
  assert.ok(pack.policyDocuments.operatingPolicies.includes('(' + skill.source + ')'));
});

test('every Graph appears in a company dashboard run view', () => {
  const listed = new Set(pack.dashboard.views.flatMap(view => view.graphIds ?? []));
  assert.deepEqual([...listed].sort(), [...new Set(pack.graphs.map(graph => graph.id))].sort());
});

test('every task role and supervisor maps to a documented blueprint', () => {
  const ids = new Set(roleCatalog.map(role => role.id));
  for (const graph of pack.graphs) for (const node of graph.nodes) {
    if (node.role) assert.ok(ids.has(node.role), `${graph.id}/${node.id} uses unknown role ${node.role}`);
    if (node.review) {
      assert.ok(ids.has(node.review.supervisorRole), `${graph.id}/${node.id} has unknown supervisor`);
      const expectedMax = graph.id === 'small-change' ? 1
        : (graph.id === 'request-triage' && graph.version === '0.2.3') ? 1
        : (graph.id === 'product-discovery' && graph.version === '0.2.4' && node.id !== 'synthesize-discovery') ? 1
        : 5;
      assert.equal(node.review.maxSelfReviews, expectedMax, `${graph.id}@${graph.version}/${node.id}`);
    }
    if (node.type === 'task' && node.produces?.length) assert.equal(node.decisionTraceRequired, true, `${graph.id}/${node.id} needs a decision trace`);
    for (const author of node.independentOf ?? []) {
      assert.ok(graph.nodes.some(candidate => candidate.id === author), `unknown author ${author}`);
    }
  }
  for (const role of Object.values(pack.roles)) {
    assert.ok(role.supervisorRole === 'human-owner' || ids.has(role.supervisorRole));
    for (const name of ['soul', 'role', 'goal', 'instruction', 'decision_model']) {
      assert.ok(role.documents[name].length > 30, `${role.id}/${name} is missing content`);
      assert.match(role.documentDigests[name], /^[a-f0-9]{64}$/);
    }
    assert.ok(role.skills.length > 0);
    const duties = roleResponsibilities[role.id];
    assert.ok(duties?.length >= 2);
    for (const duty of duties) assert.ok(role.documents.instruction.includes(duty));
    for (const skillId of role.skills) assert.ok(pack.skills[skillId]?.content.length > 100);
  }
});

test('ADLC department heads report to the company CEO without changing review escalation', () => {
  const reportsTo = {
    cpo: 'ceo', 'cto-caio': 'ceo',
    'internal-product-analyst': 'cpo', 'external-product-analyst': 'cpo',
    'product-manager': 'cpo', 'product-owner': 'cpo',
    'principal-engineer': 'cto-caio', 'lead-engineer': 'cto-caio',
    'qa-engineer': 'cto-caio', 'security-engineer': 'cto-caio'
  };
  const reviewEscalation = {
    cpo: 'human-owner', 'cto-caio': 'human-owner',
    'internal-product-analyst': 'product-manager', 'external-product-analyst': 'product-manager',
    'product-manager': 'cpo', 'product-owner': 'cpo',
    'principal-engineer': 'cto-caio', 'lead-engineer': 'principal-engineer',
    'qa-engineer': 'cto-caio', 'security-engineer': 'cto-caio'
  };
  assert.equal(pack.version, '1.1.0');
  assert.deepEqual(Object.fromEntries(Object.values(pack.roles).map(role => [role.id, role.reportsToRole])), reportsTo);
  assert.deepEqual(Object.fromEntries(Object.values(pack.roles).map(role => [role.id, role.supervisorRole])), reviewEscalation);
  assert.deepEqual(Object.values(pack.roles).filter(role => role.reportsToRole === 'ceo').map(role => role.id).sort(), ['cpo', 'cto-caio']);
  for (const role of Object.values(pack.roles)) {
    assert.match(role.documents.role, /## Organization\n\nReports to /);
    assert.match(role.documents.role, /## Artifact review\n\nDefault review escalation role:/);
    assert.match(role.documents.instruction, /organizational reporting line.*Graph node/s);
  }
  assert.deepEqual(pack.graphs.filter(graph => graph.id !== 'small-change').map(graph => graph.version), ['0.2.2', '0.2.3', '0.2.3', '0.2.4', '0.1.7', '0.1.7', '0.1.0', '0.1.0', '0.1.0', '0.1.1', '0.1.0', '0.1.0', '0.1.0', '0.1.1', '0.1.0', '0.1.0', '0.1.0', '1.0.1', '1.0.0', '1.0.13', '1.0.14', '0.1.0', '0.1.2', '0.1.3', '0.1.4', '0.1.5', '0.1.1', '0.1.8', '0.1.8', '0.1.1', '0.1.0', '0.1.9', '0.1.0', '0.1.2', '0.1.1', '0.1.0', '0.1.3', '0.1.4', '0.1.9', '0.1.10', '0.1.1', '0.1.5', '0.1.6', '0.1.10', '0.1.11', '0.1.7', '0.1.8', '0.1.11', '0.1.12', '0.1.9', '0.1.10', '0.1.12', '0.1.13', '0.1.14', '0.1.15', '0.1.16', '0.2.0', '0.1.0', '0.1.13', '0.1.2', '0.1.17', '0.1.0', '0.1.0']);
  assert.equal(pack.policies.cpoCtoConflict.protocolVersion, 2);
});

test('Markdown decision models expose the standard modes and the isolated pilot review rule', () => {
  const modes = ['manual', 'assisted', 'autonomous'];
  const pilotType = 'small-change-independent-review';
  const standardRules = pack.decisionRules.filter(rule => rule.type !== pilotType && rule.source);
  const types = new Set(standardRules.map(rule => rule.type));
  for (const type of types) for (const mode of modes) {
    const matches = pack.decisionRules.filter(rule => rule.type === type && rule.mode === mode);
    assert.equal(matches.length, 1, `${type}/${mode}`);
    assert.ok(matches[0].source.endsWith('/decision_model.md'));
    assert.ok(matches[0].requiredEvidence.length > 0);
  }
  assert.deepEqual(standardRules.filter(rule => rule.mode === 'manual' && !rule.requiresHuman).map(rule => rule.type),
    ['requirements-egm-routing', 'product-council-disposition', 'small-change-admitted-review']);
  const [pilot, extra] = pack.decisionRules.filter(rule => rule.type === pilotType);
  assert.equal(extra, undefined);
  assert.deepEqual([pilot.mode, pilot.allowedKinds, pilot.allowedRoles, pilot.requiresHuman],
    ['manual', ['agent'], ['principal-engineer'], false]);
  const graph = pack.graphs.find(item => item.id === 'small-change');
  assert.equal(graph.nodes.find(item => item.id === 'change-and-check').review.decisionType, pilotType);
  const acceptance = graph.nodes.find(item => item.id === 'pilot-acceptance').decisionType;
  assert.equal(standardRules.find(rule => rule.type === acceptance && rule.mode === 'manual').requiresHuman, true);
  assert.ok(pack.decisionRules.filter(rule => rule.type === 'product-decision-replacement').every(rule => rule.requiresHuman));
});

test('each supervisor for review-disposition receives the exact evidence guide and bundled skill', () => {
  const supervisors = [...new Set(pack.graphs.flatMap(graph => graph.nodes
    .filter(node => node.review?.decisionType === 'review-disposition')
    .map(node => node.review.supervisorRole)))].sort();
  assert.deepEqual(supervisors, ['cpo', 'cto-caio', 'principal-engineer', 'product-manager']);
  const rule = pack.decisionRules.find(item => item.type === 'review-disposition' && item.mode === 'assisted');
  assert.deepEqual([...rule.allowedRoles].sort(), supervisors);
  assert.deepEqual(rule.requiredEvidence, ['artifact_version', 'review_findings', 'self_review_history']);
  for (const id of supervisors) {
    const role = pack.roles[id];
    assert.ok(role.skills.includes('review-handoff'), id);
    const guide = role.documents.decision_model.split('## Supervisor review\n')[1];
    assert.ok(guide, id);
    for (const kind of rule.requiredEvidence) assert.ok(guide.includes('`' + kind + '`'), id);
    assert.ok(guide.includes('subjectRefs: [{ artifactId, version }]'), id);
    assert.ok(guide.includes('review-handoff.md#supervisor-decision'), id);
  }
  const example = JSON.parse(pack.skills['review-handoff'].content.match(/```json\s*([\s\S]*?)\s*```/)[1]);
  assert.deepEqual(example.evidence.map(item => item.kind), rule.requiredEvidence);
  const subjectRefs = [
    { artifactId: 'triage-report-42', version: 'v2' },
    { artifactId: 'request-brief-42', version: 'v1' }
  ];
  for (const item of example.evidence) assert.deepEqual(item.subjectRefs, subjectRefs);
  assert.deepEqual(example.evidence.find(item => item.kind === 'self_review_history').selfReviewRef,
    { runId: 'run-42', nodeId: 'assess-request', attempt: 1, round: 1 });
});

test('implementation rejection restarts the plan with a bounded audit-preserving rework policy', () => {
  const graph = pack.graphs.find(item => item.id === 'implementation');
  const gate = graph.nodes.find(node => node.id === 'implementation-gate');
  assert.equal(gate.reworkTarget, 'classify-implementation');
  assert.equal(gate.maxReworks, 3);
  assert.ok(gate.outcomes.includes('rework'));
  assert.ok(!graph.edges.some(edge => edge.from === gate.id && edge.when === 'rework'));
  assert.equal(pack.policies.selfReview.limitIsApproval, false);
});

test('important artifact tasks self review and hand off to an independent reviewer', () => {
  for (const graph of pack.graphs) for (const node of graph.nodes.filter(item => item.type === 'task' && item.produces?.length)) {
    if (graph.id === 'implementation' && ['0.1.16', '0.1.17'].includes(graph.version) && ['inspect-spike', 'run-spike'].includes(node.id)) {
      assert.equal(node.review, undefined);
      continue;
    }
    if (graph.id === 'small-change' && node.id === 'verify-scope') {
      assert.equal(node.review, undefined);
      continue;
    }
    if (['implementation', 'implementation-continue'].includes(graph.id) && ['0.1.14', '0.1.15', '0.1.16', '0.1.17', '0.2.0', '0.1.0'].includes(graph.version) &&
        ['council-a', 'council-b', 'council-c', 'publish-code-council'].includes(node.id)) {
      assert.equal(node.review, undefined, 'Council positions and their publication receipt go directly to implementation acceptance');
      continue;
    }
    // Grooming artifacts are reviewed by their own independent gates instead of a per-node
    // supervisor: the PE first assessment, report review and prevention review, the maintenance
    // admission and the downstream verification route.
    if (['codebase-grooming', 'maintenance-change'].includes(graph.id)) {
      assert.equal(node.review, undefined, `${graph.id}/${node.id} is reviewed by an independent grooming gate`);
      continue;
    }
    if (node.produces.includes('product_council_opinion') || ['cpo-alignment', 'cto-alignment', 'candidate-a', 'candidate-b', 'judge', 'judge-peer', 'prepare-g2'].includes(node.id)) {
      assert.equal(node.review, undefined, `${node.id} is a signed position rather than an artifact approval`);
      continue;
    }
    const expectedMax = graph.id === 'small-change' ? 1
      : (graph.id === 'request-triage' && graph.version === '0.2.3') ? 1
      : (graph.id === 'product-discovery' && graph.version === '0.2.4' && node.id !== 'synthesize-discovery') ? 1
      : 5;
    assert.equal(node.review?.maxSelfReviews, expectedMax, `${graph.id}/${node.id} has the wrong self-review limit`);
    assert.ok(node.review.supervisorRole !== node.role, `${graph.id}/${node.id} lacks independent reviewer role`);
  }
  const grooming = pack.graphs.find(item => item.id === 'codebase-grooming');
  for (const id of ['first-assessment', 'review-report', 'review-prevention'])
    assert.ok(grooming.nodes.find(item => item.id === id).independentOf?.includes('publish-report'), id + ' reviews the LE report independently');
  for (const id of ['report-disposition', 'approve-remedy'])
    assert.equal(grooming.nodes.find(item => item.id === id).role, 'principal-engineer');
  const maintenance = pack.graphs.find(item => item.id === 'maintenance-change');
  assert.equal(maintenance.nodes.find(item => item.id === 'admit-maintenance').role, 'principal-engineer');
  for (const id of ['freeze-candidate', 'qa', 'security', 'regression']) {
    assert.ok(pack.graphs.find(item => item.id === 'verification').nodes.find(item => item.id === id).review);
  }
});

async function playGraph(graphId, routes, expectedStatus, options = {}) {
  // Pure Core graph exercise: the host Sub-Agent review lifecycle is tested by the host.
  const engine = options.engine ?? new GraphEngine({ availableCapabilities: graphId === 'verification'
    ? { 'shadow-review-execution':'1.0.0' } : {} });
  if (!options.engine) await engine.registerPack(pack);
  const starter = { kind: 'human', id: 'owner', roles: ['human-owner'] };
  const feature = `scenario-${graphId}`;
  const baseline = await engine.recordProductDecision({ feature, actor: starter, status: 'approved', outcome: 'Use scenario baseline', reason: 'Scenario has an approved starting product decision', evidence: [{ kind: 'requirement', id: 'REQ-1' }] });
  const input = { feature, versioned_requirement: { id: 'REQ-1', version: 'v1' }, product_decision_refs: [baseline.id],
    ...(graphId === 'implementation' ? { final_design_identity: { id: 'DESIGN-1', version: 'v1' }, acceptance_criteria: [{ id: 'AC-1', description: 'Expected behavior works', requirementIds: ['REQ-1'] }], architecture_context: { disposition: 'not-applicable', rationale: 'Scenario uses existing architecture without interface changes' } } : {}),
    ...(graphId === 'verification' ? { implementation_candidate: { id: 'CODE-1', version: 'v1' }, verification_plan: { id: 'VERIFY-1', version: 'v1' }, acceptance_criteria: [{ id: 'AC-1', description: 'Expected behavior works', requirementIds: ['REQ-1'] }] } : {}),
    ...(graphId === 'system-architecture' ? { system_id: 'orders', architecture_brief: 'Pin the order API boundaries' } : {}),
    ...(graphId === 'code-delivery' ? { implementation_candidate: { id: 'CODE-1', version: 'v1' }, delivery_target: { repository: 'owner/repo', prUrl: 'https://github.com/owner/repo/pull/1', headSha: 'a'.repeat(40) }, required_checks: ['test'], required_approvals: 1 } : {}),
    ...(graphId === 'design-drift' ? options.input : {}),
    ...(['product-discovery', 'request-triage'].includes(graphId) ? { source_request: { id: 'IDEA-1', version: 'v1' } } : {}),
    ...(graphId === 'product-experiment' ? { accepted_intent: { id: 'INTENT-1', version: 'v1' } } : {}),
    ...(graphId === 'requirements-baseline' ? { accepted_intent: { id: 'INTENT-1', version: 'v1' } } : {}),
    ...(graphId === 'competitive-watch' ? { previous_snapshot: { id: 'COMP-1', version: 'v1' }, watch_question: 'What changed?' } : {}),
    ...(graphId === 'release-process' ? { implementation_candidate: { id: 'CODE-1', version: 'v1' }, verification_decision: { id: 'ACCEPT-1', version: 'v1' } } : {}),
    ...(graphId === 'release-observation' ? { implementation_candidate: { id: 'CODE-1', version: 'v1' }, release_execution_event: { id: 'EXEC-1', version: 'v1' }, release_plan_identity: { id: 'PLAN-1', version: 'v1' }, release_authorization_decision: { id: 'START-1', version: 'v1' } } : {}),
    ...(graphId === 'production-monitoring' ? { service_identity: { id: 'SERVICE-1', version: 'v1' }, monitoring_plan_identity: { id: 'MON-PLAN-1', version: 'v1' }, observation_window: { start: '2026-10-28T00:00:00Z', end: '2026-10-28T01:00:00Z' }, signal_snapshot: { id: 'SIGNAL-1', version: 'v1' } } : {}), ...options.input };
  const run = await engine.startRun({ packId: pack.id, packVersion: pack.version, graphId, graphVersion: options.graphVersion, mode: 'autonomous', actor: starter, input });
  const next = Object.fromEntries(Object.entries(routes).map(([key, value]) => [key, Array.isArray(value) ? [...value] : [value]]));
  let count = 0;
  while (count++ < 160) {
    const current = await engine.getRun(run.id);
    if (current.status !== 'running') {
      assert.equal(current.status, expectedStatus);
      current._engine = engine;
      return current;
    }
    const ready = await engine.getReadyNodes(run.id);
    assert.ok(ready.length, `${graphId} stalled at ${count}`);
    const node = ready[0];
    const rule = node.type === 'decision' ? pack.decisionRules.find(item => item.type === node.decisionType && item.mode === 'autonomous') : null;
    const actor = !node.role ? { kind: 'system', id: 'runner', roles: [] }
      : rule?.requiresHuman ? { kind: 'human', id: `owner-${node.role}`, roles: ['human-owner', node.role] }
      : { kind: 'agent', id: node.role, roles: [node.role], executionId: `${node.role}-${node.id}-${count}` };
    if (node.type === 'decision') {
      const outcome = next[node.id]?.shift() ?? (node.id === 'admission-route' ? 'skip' : undefined) ?? (node.id === 'implementation-shape' ? 'parallel' : undefined);
      assert.ok(outcome, `missing route for ${node.id}`);
      const currentRefs = (node.candidateNodes ?? []).flatMap(id => current.nodeStates[id].artifacts.map(artifact => ({ artifactId: artifact.id, version: artifact.version })));
      const evidence = rule.requiredEvidence.map(kind => ({ kind, subjectRefs: currentRefs }));
      const selected = node.selection && outcome === 'accept'
        ? current.nodeStates[node.selection.sourceNodeId].output[node.selection.outputKey][0] : null;
      const artifacts = selected ? [{ kind: 'final_design_identity', id: selected.artifactId, version: selected.version }] : [];
      await engine.decideNode({ runId: run.id, nodeId: node.id, actor, outcome, reason: `Scenario route ${outcome}`, evidence, artifacts });
    } else {
      const artifacts = node.type === 'task' ? (node.produces ?? []).map(kind => {
        const discoveryArtifact = graphId === 'product-discovery' &&
          ['internal-research', 'external-research', 'synthesize-discovery'].includes(node.id);
        const base = discoveryArtifact
          ? { kind, id: `${node.id}-${kind}-artifact`, version: `v${current.nodeStates[node.id].attempts.length + 1}` }
          : { kind, id: `${node.id}-${kind}-artifact-${count}`, version: 'v1' };
        if (kind !== 'release_execution_record') return base;
        const sourceRefs = ['release_execution_event','implementation_candidate','release_authorization_decision'].map(key =>
          ({ kind:'run_input', key, id:input[key].id, version:input[key].version }));
        const record = { releaseEvent:input.release_execution_event, candidate:input.implementation_candidate,
          authorization:input.release_authorization_decision, target:'production', observedResult:'release execution recorded by host' };
        return { ...base, sourceRefs, record, digest:`sha256:${createHash('sha256').update(JSON.stringify(record)).digest('hex')}` };
      }) : [];
      const workDecision = node.decisionTraceRequired ? await engine.recordWorkDecision({
        runId: run.id, nodeId: node.id, actor, category: 'process',
        question: `Which pinned procedure applies to ${node.id}?`,
        options: [{ id: 'pinned-node', label: 'Follow the pinned Graph node' }], outcome: 'pinned-node',
        reason: `Node ${node.id} defines the required artifact and review route.`, ruleRef: `node:${node.id}`,
        behaviorImpact: 'none',
        evidence: [{ kind: 'requirement', summary: 'Versioned requirement for this run', sourceRef: { kind: 'run_input', key: 'versioned_requirement' } }]
      }) : null;
      const selectedFinalists = node.id === 'filter-finalists'
        ? ['freeze-a1', 'freeze-b1'].filter(id => current.nodeStates[id].status === 'completed')
          .map(id => ({ artifactId: current.nodeStates[id].artifacts[0].id,
          version: current.nodeStates[id].artifacts[0].version })) : null;
      const reportOccurrences = node.verificationReportSources?.map(nodeId => {
        const state = current.nodeStates[nodeId];
        const { id, version } = state.artifacts[0];
        return { artifactId: id, version, runId: run.id, nodeId, attemptNumber: state.attempts.length };
      });
      const verificationCandidate = { artifactId: input.implementation_candidate?.id, version: input.implementation_candidate?.version };
      const contractOutput = node.outputContract === 'verification-report'
        ? { candidateRefs: [verificationCandidate], evidence: [{ kind: 'report', ref: 'artifact://' + node.id, observed: 'Scenario passed', receiptRef: { id: run.id + '/' + node.id, version: 'v1' } }] }
        : node.outputContract === 'acceptance-matrix'
        ? { candidateRefs: [verificationCandidate], reportRefs: reportOccurrences.map(({ artifactId, version }) => ({ artifactId, version })),
          criteria: [{ id: 'AC-1', result: 'pass', evidence: [{ kind: 'report', ref: 'artifact://qa', observed: 'Scenario passed', receiptRef: { id: run.id + '/qa', version: 'v1' }, sourceRef: reportOccurrences.find(item => item.nodeId === 'qa') }] }] }
        : node.outputContract === 'triage-report'
        ? { requestRefs: [{ artifactId: 'IDEA-1', version: 'v1' }], category: 'enhancement', surface: 'issue',
          disposition: routes['triage-disposition'], duplicateCheck: { result: 'none', sourceRef: 'artifact://search/duplicates' },
          priorDecisionCheck: { result: 'none', sourceRef: 'artifact://product/decisions' },
          claimCheck: { result: 'not-applicable', sourceRef: 'artifact://request/idea-1' },
          ...(routes['triage-disposition'] === 'ready' ? { brief: { problem: 'User need', acceptanceBoundary: 'Observable result', evidenceRef: 'artifact://brief/1', owner: 'product-owner', nextGraph: 'product-discovery' } } : {}),
          ...(routes['triage-disposition'] === 'needs-info' ? { questions: ['Which user is affected?'] } : {}),
          ...(routes['triage-disposition'] === 'closed' ? { reason: 'Already addressed' } : {}) }
        : node.outputContract === 'work-plan'
        ? { tickets: [{ id: 'T-1', deliverable: 'Scenario outcome', owner: 'lead-engineer', verification: 'Run scenario check', blockers: [] }] }
        : node.outputContract === 'work-completion'
        ? { candidateRefs: [{ artifactId: artifacts.find(item => item.kind === 'implementation_candidate').id, version: 'v1' }],
          tickets: [{ id: 'T-1', result: 'complete', evidenceRef: 'artifact://checks/scenario', observed: 'Scenario passed' }] }
        : node.outputContract === 'architecture-baseline'
        ? { systemId: 'orders', summary: 'Order API boundary', diagram: 'API -> database', implementationStatus: 'proposed', invariants: [{ id: 'INV-001', rule: 'Only API writes', enforcement: 'Credentials', proof: 'ACL test', status: 'active' }] }
        : node.outputContract === 'delivery-report'
        ? { candidateRefs: [{ artifactId: 'CODE-1', version: 'v1' }], ...input.delivery_target, state: routes['delivery-gate'] === 'merged' ? 'merged' : 'open',
          checks: [{ name: 'test', headSha: input.delivery_target.headSha, sourceRef: 'https://ci/check/1', result: 'pass' }],
          approvals: [{ actorId: 'reviewer', headSha: input.delivery_target.headSha, sourceRef: 'https://pr/review/1' }],
          review: { headSha: input.delivery_target.headSha, sourceRef: 'artifact://review/1', verdict: 'approve' }, unresolvedFindings: 0, mergeable: true,
          ...(routes['delivery-gate'] === 'merged' ? { mergeEvent: { headSha: input.delivery_target.headSha, mergeSha: 'b'.repeat(40), sourceRef: 'https://pr/merge/1' } } : {}) }
        : node.outputContract === 'technical-design'
        ? { requirementRefs: [{ artifactId: 'REQ-1', version: 'v1' }], problem: 'Avoid inconsistent writes', scope: 'Order API',
          approach: 'Single writer', rollback: 'Restore old route', alternatives: [{ name: 'Dual writer', reason: 'Races' }],
          boundaries: [{ path: 'src/order.mjs', responsibility: 'Own writes' }],
          failureModes: [{ scenario: 'Store unavailable', handling: 'Retry safely' }],
          verification: [{ claim: 'Single writer', check: 'ACL test' }],
          contextIndex: [{ path: 'src/order.mjs', purpose: 'Inspect write boundary' }] }
        : node.outputContract === 'design-comprehension'
        ? { designRefs: [{ artifactId: current.nodeStates['draft-technical-design'].artifacts[0].id, version: 'v1' }],
          paraphrase: 'Order API owns all writes', sessionRef: 'host-session://fresh-1', readPaths: ['src/order.mjs'], gaps: [] }
        : node.outputContract === 'design-audit'
        ? { designRefs: [{ artifactId: current.nodeStates['draft-technical-design'].artifacts[0].id, version: 'v1' }],
          axes: ['zoom-out-reuse', 'comprehension', 'failure-modes', 'implementation-feasibility'].map(axis =>
            ({ axis, verdict: 'pass', evidenceRef: `artifact://review/${axis}` })), findings: [] }
        : node.outputContract === 'design-drift-report'
        ? { designRefs: [{ artifactId: input.technical_design_context.design.artifactId, version: 'v1' }],
          codeSha: input.code_sha, rows: [{ id: 'DRIFT-1', designClaim: 'Single writer', codeRef: 'src/order.mjs:1',
            observed: 'Order API writes', evidenceRef: 'artifact://inspection/1', status: 'matched' }] }
        : {};
      const acceptedResearch = node.review?.requiredSourceRefs?.sources.map(({ nodeId, kind }) => {
        const { id, version } = current.nodeStates[nodeId].artifacts.find(artifact => artifact.kind === kind);
        return { kind, id, version };
      });
      const synthesis = acceptedResearch && (options.synthesis?.(acceptedResearch, current) ?? {
        report: { researchRefs: acceptedResearch }
      });
      await engine.submitNode({ runId: run.id, nodeId: node.id, actor,
        output: { result: node.id, ...(selectedFinalists ? { selectedFinalists } : {}), ...contractOutput,
          ...(synthesis && { discovery_brief: synthesis.report }) }, artifacts,
        decisionIds: workDecision ? [workDecision.id] : [] });
      if (node.review) {
        await engine.recordSelfReview({ runId: run.id, nodeId: node.id, actor, artifactVersion: artifacts.at(-1).version, findings: [] });
        if (node.deliveryMilestone) {
          const waiting = await engine.getRun(run.id);
          assert.deepEqual(waiting.deliveryClock.progress, current.deliveryClock.progress,
            `${node.id} must wait for supervisor acceptance before recording progress`);
        }
        const supervisor = { kind: 'agent', id: node.review.supervisorRole, roles: [node.review.supervisorRole], executionId: `supervisor-${node.id}-${count}` };
        const rule = pack.decisionRules.find(item => item.type === node.review.decisionType && item.mode === 'autonomous');
        const review = { runId: run.id, nodeId: node.id, actor: supervisor,
          evidence: rule.requiredEvidence.map(kind => ({ kind,
            subjectRefs: artifacts.map(artifact => ({ artifactId: artifact.id, version: artifact.version })) })) };
        if (synthesis) {
          const packet = reviewPacket(await engine.getRun(run.id), node.id, 'supervisor');
          assert.deepEqual(packet.acceptedSourceRefs.map(item => item.ref), acceptedResearch);
        }
        if (synthesis?.rework) {
          await assert.rejects(engine.reviewWork({ ...review, outcome: 'accept', reason: 'Attempted acceptance' }),
            /discovery_brief\.researchRefs.*request rework/);
          assert.equal((await engine.getRun(run.id)).nodeStates[node.id].status, 'awaiting_supervisor_review');
          const { decision } = await engine.reviewWork({ ...review, outcome: 'rework', reason: synthesis.rework });
          assert.equal(decision.outcome, 'rework');
          assert.deepEqual((await engine.getRun(run.id)).deliveryClock.progress, current.deliveryClock.progress);
        } else {
          await engine.reviewWork({ ...review, outcome: 'accept', reason: 'Independent check passed' });
        }
      }
    }
  }
  assert.fail(`${graphId} exceeded scenario step bound`);
}

test('verification rejection retains a distinct terminal state', async () => {
  const verification = await playGraph('verification', { 'acceptance-gate': 'rework' }, 'rework_required');
  assert.equal(verification.nodeStates['acceptance-gate'].outcome, 'rework');
});

test('implementation rejection restarts classification and planning before successful acceptance', async () => {
  const run = await playGraph('implementation', {
    'classify-implementation': ['feature', 'feature'], 'readiness-gate': ['proceed', 'proceed'],
    'implementation-gate': ['rework', 'accept']
  }, 'completed');
  assert.equal(run.nodeStates['classify-implementation'].attempts.length, 2);
  assert.equal(run.nodeStates['implementation-plan'].attempts.length, 2);
  assert.equal(run.nodeStates['implementation-gate'].attempts.length, 2);
});

test('technical design review and pinned code drift complete through recorded CTO gates', async () => {
  const design = await playGraph('technical-design', { 'technical-design-gate': 'accept' }, 'completed');
  assert.equal(design.nodeStates['comprehension-review'].status, 'completed');
  assert.equal(design.nodeStates['design-audit'].status, 'completed');
  const packet = reviewPacket(design, 'comprehension-review');
  assert.equal(packet.freshContextRequired, true);
  assert.deepEqual(packet.candidates.map(item => item.nodeId), ['draft-technical-design']);
  assert.equal(packet.candidates[0].output.contextIndex[0].path, 'src/order.mjs');
  const decisionId = design.nodeStates['technical-design-gate'].attempts.at(-1).decisionId;
  const artifact = design.nodeStates['draft-technical-design'].artifacts[0];
  const drift = await playGraph('design-drift', { 'drift-gate': 'ready' }, 'completed', {
    engine: design._engine,
    input: { feature: design.input.feature, product_decision_refs: design.input.product_decision_refs,
      technical_design_context: { design: { artifactId: artifact.id, version: artifact.version }, decisionId },
      code_sha: 'c'.repeat(40) }
  });
  assert.equal(drift.nodeStates['compare-design-code'].output.rows[0].status, 'matched');
});

test('readiness rework reruns classification before any implementation plan is accepted', async () => {
  const run = await playGraph('implementation', {
    'classify-implementation': ['feature', 'feature'], 'readiness-gate': ['rework', 'proceed'],
    'implementation-gate': 'accept'
  }, 'completed');
  assert.equal(run.nodeStates['implementation-readiness'].attempts.length, 2);
  for (const nodeId of ['implementation-plan', 'backend']) {
    const attempts = run.nodeStates[nodeId].attempts;
    assert.equal(attempts.length, 2, nodeId);
    const [abandoned, submitted] = attempts;
    assert.equal(abandoned.status, 'abandoned_before_submission', nodeId);
    assert.equal(abandoned.actor, null, nodeId);
    assert.equal(abandoned.output, undefined, nodeId);
    assert.equal(submitted.actor.kind, 'agent', nodeId);
    assert.ok(submitted.output, nodeId);
  }
});

test('method skills and provenance are included in the runtime pack', () => {
  for (const id of ['requirements-discovery', 'systematic-debugging', 'development-loop', 'lifecycle-orchestration', 'product-discovery', 'release-process', 'production-monitoring', 'incoming-request-advisor', 'autonomous-investigation', 'epic-hypothesis-probe', 'requirements-handoff', 'competitive-intel-watch', 'feature-investment-advisor']) {
    assert.match(pack.skills[id].digest, /^[a-f0-9]{64}$/);
  }
  assert.ok(pack.roles['product-manager'].skills.includes('requirements-discovery'));
  assert.ok(pack.roles['lead-engineer'].skills.includes('systematic-debugging'));
  assert.ok(pack.roles['lead-engineer'].skills.includes('development-loop'));
  assert.ok(pack.roles['product-owner'].skills.includes('lifecycle-orchestration'));
  assert.deepEqual(Object.keys(pack.methodReferences).sort(), ['adaptivePlanning', 'blueprint', 'debugging', 'designAssurance', 'development', 'discovery', 'factory', 'lifecycle', 'monitoring', 'productManagerSkills', 'release', 'requirements']);
  assert.equal(pack.policies.lifecycle.readiness, 'pass-concerns-fail-with-explicit-gaps');
});

test('every discoverable skill has a bounded task description and input/output contract', () => {
  for (const skill of Object.values(pack.skills)) {
    assert.ok(skill.description.length > 25 && skill.description.length < 180, skill.id);
    for (const field of ['triggers', 'nonTriggers', 'inputs', 'outputs']) {
      assert.ok(Array.isArray(skill[field]) && skill[field].length, `${skill.id}.${field}`);
    }
  }
  assert.match(pack.skills['release-process'].nonTriggers.join(' '), /certification/);
});

test('defect route requires root-cause report and red check before readiness and planning', async () => {
  const run = await playGraph('implementation', {
    'classify-implementation': 'defect', 'readiness-gate': 'proceed', 'implementation-gate': 'accept'
  }, 'completed');
  for (const id of ['defect-diagnosis', 'defect-red-check', 'implementation-readiness', 'implementation-plan']) {
    assert.equal(run.nodeStates[id].status, 'completed');
  }
  assert.ok(run.nodeStates['defect-diagnosis'].attempts[0].at <= run.nodeStates['defect-red-check'].attempts[0].at);
  assert.ok(run.nodeStates['defect-red-check'].attempts[0].at <= run.nodeStates['implementation-plan'].attempts[0].at);
  const delivery = await run._engine.getDeliveryStatus(run.id);
  assert.equal(delivery.fixRoundsRemaining, 2);
  assert.deepEqual(delivery.acceptedMilestones.map(item => item.nodeId), ['implementation-plan', 'integrate-candidate']);
});

test('verification acceptance preserves its distinct outcome', async () => {
  const accepted = await playGraph('verification', { 'acceptance-gate': 'accept' }, 'completed');
  assert.equal(accepted.nodeStates['verification-complete'].status, 'completed');
  const delivery = await accepted._engine.getDeliveryStatus(accepted.id);
  assert.equal(delivery.fullRegressions, 1);
  assert.deepEqual(delivery.acceptedMilestones.map(item => item.nodeId), ['acceptance-matrix']);
  assert.equal(delivery.acceptanceCriteria.length, 1);
  assert.equal(delivery.verificationPlan.id, 'VERIFY-1');
});

test('discovery can advance, stop, or request more evidence before any build path', async () => {
  const engine = new GraphEngine();
  await engine.registerPack(pack);
  const opened = await engine.startRun({ packId: pack.id, packVersion: pack.version, graphId: 'product-discovery', mode: 'assisted',
    actor: { kind: 'human', id: 'research-owner', roles: ['human-owner', 'product-owner'] },
    input: { source_request: { id: 'IDEA-RAW', version: 'v1' } } });
  assert.deepEqual((await engine.getReadyNodes(opened.id)).map(node => node.id), ['frame-discovery']);
  const advanced = await playGraph('product-discovery', { 'discovery-gate': 'advance' }, 'completed');
  assert.equal(advanced.nodeStates['discovery-advance'].status, 'completed');
  assert.deepEqual(advanced.nodeStates['synthesize-discovery'].output.discovery_brief.researchRefs, [
    { kind: 'internal_evidence', id: 'internal-research-internal_evidence-artifact', version: 'v1' },
    { kind: 'external_evidence', id: 'external-research-external_evidence-artifact', version: 'v1' }
  ]);
  const discoveryMilestones = [
    ['internal-research', 'product-manager', ['internal_evidence']],
    ['external-research', 'product-manager', ['user_research_record', 'external_evidence']],
    ['synthesize-discovery', 'cpo', ['evidence_ledger', 'discovery_options', 'discovery_brief', 'versioned_intent']]
  ];
  const delivery = await advanced._engine.getDeliveryStatus(advanced.id);
  assert.deepEqual(delivery.acceptedMilestones.map(({ nodeId }) => nodeId), discoveryMilestones.map(([nodeId]) => nodeId));
  for (const [index, [nodeId, supervisor, kinds]] of discoveryMilestones.entries()) {
    const state = advanced.nodeStates[nodeId];
    assert.equal(state.attempts.at(-1).supervisorReview.actor.id, supervisor);
    assert.deepEqual(state.artifacts.map(({ kind }) => kind), kinds);
    assert.deepEqual(delivery.acceptedMilestones[index].artifacts, state.artifacts);
  }
  const stopped = await playGraph('product-discovery', { 'discovery-gate': 'stop' }, 'completed');
  assert.equal(stopped.nodeStates['discovery-stop'].status, 'completed');
  const repeated = await playGraph('product-discovery', { 'discovery-gate': ['more-research', 'advance'] }, 'completed');
  assert.equal(repeated.nodeStates['frame-discovery'].attempts.length, 2);
  assert.equal(repeated.nodeStates['discovery-gate'].attempts.length, 2);
  assert.equal(pack.decisionRules.find(rule => rule.type === 'discovery-disposition' && rule.mode === 'autonomous').requiresHuman, true);
});

test('the CPO reworks missing, wrong, and superseded research citations before accepting synthesis', async () => {
  let originalResearch;
  const run = await playGraph('product-discovery', { 'discovery-gate': ['more-research', 'advance'] }, 'completed', {
    synthesis(researchRefs, current) {
      switch (current.nodeStates['synthesize-discovery'].attempts.length) {
        case 0:
          originalResearch = researchRefs;
          return { report: { researchRefs } };
        case 1:
          return { report: {}, rework: 'Add both direct research citations' };
        case 2:
          return { report: { researchRefs: [{ ...researchRefs[0], id: 'different-artifact' }, researchRefs[1]] },
            rework: 'Use the internal artifact ID accepted by the Product Manager' };
        case 3:
          assert.equal(originalResearch[0].id, researchRefs[0].id);
          assert.notEqual(originalResearch[0].version, researchRefs[0].version);
          return { report: { researchRefs: originalResearch }, rework: 'Cite the current research versions' };
        default:
          return { report: { researchRefs } };
      }
    }
  });
  const synthesis = run.nodeStates['synthesize-discovery'];
  assert.deepEqual(synthesis.attempts.map(attempt => attempt.supervisorReview.outcome),
    ['accept', 'rework', 'rework', 'rework', 'accept']);
  assert.deepEqual(synthesis.output.discovery_brief.researchRefs.map(ref => ref.version), ['v2', 'v2']);
  const { acceptedMilestones } = await run._engine.getDeliveryStatus(run.id);
  assert.equal(acceptedMilestones.filter(item => item.nodeId === 'synthesize-discovery').length, 2);
});

test('product experiment records a human disposition after planned and observed steps', async () => {
  for (const [outcome, end] of [['build', 'experiment-build'], ['continue-validate', 'experiment-validate'], ['pivot', 'experiment-pivot'], ['stop', 'experiment-stop']]) {
    const run = await playGraph('product-experiment', { 'experiment-gate': outcome }, 'completed');
    assert.equal(run.nodeStates[end].status, 'completed');
    assert.ok(run.nodeStates['plan-probe'].attempts[0].at <= run.nodeStates['execute-probe'].attempts[0].at);
  }
  assert.equal(pack.decisionRules.find(rule => rule.type === 'experiment-disposition' && rule.mode === 'autonomous').requiresHuman, true);
});

test('requirements baseline needs an authorized acceptance before publication', async () => {
  const accepted = await playGraph('requirements-baseline', { 'requirements-gate': 'accept' }, 'completed');
  const held = await playGraph('requirements-baseline', { 'requirements-gate': 'hold' }, 'completed');
  assert.equal(accepted.nodeStates['publish-baseline'].status, 'completed');
  assert.equal(held.nodeStates['publish-baseline'].status, 'pending');
  const acceptedDelivery = await accepted._engine.getDeliveryStatus(accepted.id);
  assert.deepEqual(acceptedDelivery.acceptedMilestones.map(({ nodeId, artifacts }) => ({ nodeId, artifacts })), [
    { nodeId: 'publish-baseline', artifacts: accepted.nodeStates['publish-baseline'].artifacts }
  ]);
  assert.deepEqual((await held._engine.getDeliveryStatus(held.id)).acceptedMilestones, []);
  assert.equal(pack.decisionRules.find(rule => rule.type === 'requirements-acceptance' && rule.mode === 'autonomous').requiresHuman, true);
});

test('competitive watch routes a sourced no-change result or decision review', async () => {
  const unchanged = await playGraph('competitive-watch', { 'watch-route': 'no-material-change' }, 'completed');
  const material = await playGraph('competitive-watch', { 'watch-route': 'review-required' }, 'completed');
  assert.equal(unchanged.nodeStates['watch-unchanged'].status, 'completed');
  assert.equal(material.nodeStates['watch-review'].status, 'completed');
  assert.ok(!pack.roles['external-product-analyst'].decisionModel.rules.some(rule => rule.type === 'product-scope-change'));
});

test('request triage preserves ready, needs-info and closed outcomes', async () => {
  for (const [outcome, end] of [['ready', 'triage-ready'], ['needs-info', 'triage-needs-info'], ['closed', 'triage-closed']]) {
    const run = await playGraph('request-triage', { 'triage-disposition': outcome }, 'completed');
    assert.equal(run.nodeStates[end].status, 'completed');
    assert.equal(run.nodeStates['assess-request'].output.disposition, outcome);
    const delivery = await run._engine.getDeliveryStatus(run.id);
    assert.deepEqual(delivery.acceptedMilestones.map(({ nodeId, artifacts }) => ({ nodeId, artifacts })), [
      { nodeId: 'assess-request', artifacts: run.nodeStates['assess-request'].artifacts }
    ]);
  }
});

test('a real G1 hold ends intake without a write or successful handoff', async () => {
  const run = await playGraph('request-triage', { 'triage-disposition': 'ready', 'admission-route': 'human-review', g1: 'hold' }, 'completed');
  assert.equal(run.nodeStates['admission-held'].status, 'completed');
  assert.notEqual(run.nodeStates['apply-backlog'].status, 'completed');
  assert.notEqual(run.nodeStates['triage-ready'].status, 'completed');
});

test('ticket frontier follows declared blockers', () => {
  const plan = { tickets: [
    { id: 'T-1', deliverable: 'First behavior', owner: 'lead-engineer', verification: 'Run first journey', blockers: [] },
    { id: 'T-2', deliverable: 'Second behavior', owner: 'lead-engineer', verification: 'Run second journey', blockers: ['T-1'] }
  ] };
  assert.deepEqual(readyWorkTickets(plan), ['T-1']);
  assert.deepEqual(readyWorkTickets(plan, ['T-1']), ['T-2']);
  assert.deepEqual(readyWorkTickets(plan, ['T-1', 'T-2']), []);
  assert.throws(() => readyWorkTickets({ tickets: [{ ...plan.tickets[0], blockers: ['T-2'] }, plan.tickets[1]] }), /cycle/);
});

test('release preparation stops at host execution and cannot assume a pipeline', async () => {
  const held = await playGraph('release-process', { 'release-start': 'hold' }, 'completed');
  assert.equal(held.nodeStates['release-held'].status, 'completed');
  const ready = await playGraph('release-process', { 'release-start': 'start' }, 'completed');
  assert.equal(ready.nodeStates['release-await-execution'].status, 'completed');
  assert.equal(ready.nodeStates['release-start'].attempts.at(-1).actor.kind, 'human');
  assert.ok(!ready.graph.nodes.some(node => node.id === 'record-release-execution'));
  assert.equal(pack.policies.releaseProcess.pipeline, 'unselected');
  assert.equal(pack.policies.releaseProcess.certification, false);
  for (const type of ['release-process-start', 'release-process-outcome']) {
    assert.equal(pack.decisionRules.find(rule => rule.type === type && rule.mode === 'autonomous').requiresHuman, true);
  }
});

test('release observation requires a host execution event and records all three dispositions', async () => {
  const engine = new GraphEngine();
  await engine.registerPack(pack);
  const actor = { kind: 'human', id: 'owner', roles: ['human-owner'] };
  await assert.rejects(engine.startRun({ packId: pack.id, packVersion: pack.version, graphId: 'release-observation', mode: 'autonomous', actor,
    input: { implementation_candidate: { id: 'CODE-1', version: 'v1' }, release_plan_identity: { id: 'PLAN-1', version: 'v1' }, release_authorization_decision: { id: 'START-1', version: 'v1' } } }), /release_execution_event/);
  await assert.rejects(engine.startRun({ packId: pack.id, packVersion: pack.version, graphId: 'release-observation', mode: 'autonomous', actor,
    input: { implementation_candidate: { id: 'CODE-1', version: 'v1' }, release_plan_identity: { id: 'PLAN-1', version: 'v1' }, release_execution_event: { id: 'EXEC-1', version: 'v1' } } }), /release_authorization_decision/);
  for (const [outcome, endNode] of [['complete', 'release-complete'], ['recover', 'release-recovery'], ['investigate', 'release-investigation']]) {
    const run = await playGraph('release-observation', { 'release-outcome': outcome }, 'completed');
    assert.equal(run.nodeStates[endNode].status, 'completed');
  }
});

test('verification cannot start without its legacy fresh Sub-Agent review capability', async () => {
  const engine = new GraphEngine();
  await engine.registerPack(pack);
  await assert.rejects(engine.startRun({ packId:pack.id, packVersion:pack.version, graphId:'verification', mode:'manual',
    actor:{kind:'human',id:'owner',roles:['human-owner','product-owner']},
    input:{projectId:'project-1',implementation_candidate:{id:'CODE-1',version:'v1'},
      versioned_requirement:{id:'REQ-1',version:'v1'},product_decision_refs:['PD-1'],
      acceptance_criteria:[{id:'AC-1',description:'Behavior works',requirementIds:['REQ-1']}]} }),
  /shadow-review-execution/);
});

test('monitoring evaluates one sourced window and routes health, watch, incident, and data gaps', async () => {
  const engine = new GraphEngine();
  await engine.registerPack(pack);
  await assert.rejects(engine.startRun({ packId: pack.id, packVersion: pack.version, graphId: 'production-monitoring', mode: 'autonomous',
    actor: { kind: 'human', id: 'owner', roles: ['human-owner'] },
    input: { service_identity: { id: 'SVC-1', version: 'v1' }, observation_window: { start: '2026-10-28T00:00:00Z' }, signal_snapshot: { id: 'SIGNAL-1', version: 'v1' } } }), /monitoring_plan_identity/);
  for (const [outcome, endNode] of [['healthy', 'monitoring-healthy'], ['watch', 'monitoring-watch'], ['investigate', 'monitoring-investigation'], ['insufficient-data', 'monitoring-unknown']]) {
    const run = await playGraph('production-monitoring', { 'monitoring-disposition': outcome }, 'completed');
    assert.equal(run.nodeStates[endNode].status, 'completed');
  }
  assert.equal(pack.policies.productionMonitoring.ingestionAndScheduling, 'host-responsibility');
});

test('all four implementation shapes join only their active branches and review an integrated candidate', async () => {
  for (const shape of ['backend', 'frontend', 'fullstack', 'parallel']) {
    const run = await playGraph('implementation', { 'classify-implementation': 'feature', 'readiness-gate': 'proceed',
      'implementation-shape': shape, 'implementation-gate': 'accept' }, 'completed');
    for (const branch of ['backend', 'frontend', 'fullstack']) {
      assert.equal(run.nodeStates[branch].status, branch === shape || shape === 'parallel' && branch !== 'fullstack' ? 'completed' : 'pending');
    }
    assert.equal(run.nodeStates['integrate-candidate'].status, 'completed');
    assert.equal(run.nodeStates['independent-implementation-review'].status, 'completed');
    assert.equal(run.nodeStates['integrate-candidate'].artifacts[0].kind, 'implementation_candidate');
  }
});

test('optional architecture and code-delivery graphs execute their documented outcomes', async () => {
  const architecture = await playGraph('system-architecture', { 'architecture-gate': ['rework', 'accept'] }, 'completed');
  assert.equal(architecture.nodeStates['architecture-baseline'].attempts.length, 2);
  assert.equal(architecture.nodeStates['architecture-baseline'].output.implementationStatus, 'proposed');
  const delivery = await architecture._engine.getDeliveryStatus(architecture.id);
  assert.deepEqual(delivery.acceptedMilestones.map(({ nodeId, artifacts }) => ({ nodeId, artifacts })),
    architecture.nodeStates['architecture-baseline'].attempts.map(({ artifacts }) => ({ nodeId: 'architecture-baseline', artifacts })));
  for (const outcome of ['ready', 'merged', 'hold']) {
    const run = await playGraph('code-delivery', { 'delivery-gate': outcome }, 'completed');
    assert.equal(run.nodeStates['delivery-gate'].outcome, outcome);
  }
});

test('G2 completes the new baseline through one Core human requirements-acceptance decision', async () => {
  const run = await playGraph('requirements-baseline', { 'scope-route': 'small', 'requirements-gate': 'accept' },
    'completed', { graphVersion: '0.1.2' });
  const decisions = await run._engine.listDecisions({ runId: run.id });
  const g2 = decisions.filter(record => record.nodeId === 'requirements-gate');
  assert.equal(g2.length, 1);
  assert.equal(g2[0].outcome, 'accept');
  assert.equal(g2[0].actor.kind, 'human');
  assert.equal(run.nodeStates['requirements-accepted'].status, 'completed');
});

test('CTO prioritization receives a distinct Principal Engineer review in Core', async () => {
  const engine = new GraphEngine(); await engine.registerPack(pack);
  const owner = {id:'owner',kind:'human',roles:['human-owner']};
  const run = await engine.startRun({packId:'adlc',packVersion:pack.version,graphId:'architecture-improvement',graphVersion:'0.1.0',mode:'autonomous',actor:owner,input:{architecture_context:{id:'architecture',version:'1'}}});
  const pe={id:'pe',kind:'agent',roles:['principal-engineer'],executionId:'pe-select'};
  const chief={id:'chief',kind:'agent',roles:['cto-caio'],executionId:'chief-review'};
  const evidence=artifact=>['artifact_version','review_findings','self_review_history'].map(kind=>({kind,subjectRefs:[{artifactId:artifact.id,version:artifact.version}]}));
  const workDecision=async(nodeId,actor)=>engine.recordWorkDecision({runId:run.id,nodeId,actor,category:'process',question:'Which procedure applies?',options:[{id:'pinned',label:'Follow pinned node'}],outcome:'pinned',reason:'Follow the pinned task',ruleRef:`node:${nodeId}`,behaviorImpact:'none',evidence:[{kind:'requirement',summary:'Pinned context',sourceRef:{kind:'run_input',key:'architecture_context'}}]});
  const selected={id:'selected',kind:'tech_debt_items',version:'1'};
  const selectDecision=await workDecision('select-candidates',pe);
  await engine.submitNode({runId:run.id,nodeId:'select-candidates',actor:pe,output:{},artifacts:[selected],decisionIds:[selectDecision.id]});
  await engine.recordSelfReview({runId:run.id,nodeId:'select-candidates',actor:pe,artifactVersion:'1',findings:[]});
  await engine.reviewWork({runId:run.id,nodeId:'select-candidates',actor:chief,outcome:'accept',reason:'Independent review',evidence:evidence(selected)});
  const author={...chief,executionId:'chief-prioritize'}; const artifact={id:'prioritized',kind:'architecture_authorization',version:'1'};
  const prioritizeDecision=await workDecision('prioritize-tech-debt',author);
  await engine.submitNode({runId:run.id,nodeId:'prioritize-tech-debt',actor:author,output:{},artifacts:[artifact],decisionIds:[prioritizeDecision.id]});
  await engine.recordSelfReview({runId:run.id,nodeId:'prioritize-tech-debt',actor:author,artifactVersion:'1',findings:[]});
  const review={runId:run.id,nodeId:'prioritize-tech-debt',outcome:'accept',reason:'Independent review',evidence:evidence(artifact)};
  await assert.rejects(engine.reviewWork({...review,actor:author}),/independent|supervisor|reviewer|author|required role/i);
  await assert.rejects(engine.reviewWork({...review,actor:{...pe,executionId:'chief-prioritize'}}),/independent|supervisor|reviewer|author|required role/i);
  await engine.reviewWork({...review,actor:{...pe,executionId:'pe-review'}});
  assert.equal((await engine.getRun(run.id)).nodeStates['prioritize-tech-debt'].status,'completed');
});


test('manual CTO prioritization accepts only an independent owner with Principal Engineer authority', async () => {
  const engine = new GraphEngine(); await engine.registerPack(pack);
  const owner = {id:'owner',kind:'human',roles:['human-owner']};
  const run = await engine.startRun({packId:'adlc',packVersion:pack.version,graphId:'architecture-improvement',graphVersion:'0.1.0',mode:'manual',actor:owner,input:{architecture_context:{id:'architecture',version:'1'}}});
  const pe={id:'pe',kind:'agent',roles:['principal-engineer'],executionId:'pe-select'};
  const chief={id:'chief',kind:'agent',roles:['cto-caio'],executionId:'chief-prioritize'};
  const evidence=artifact=>['artifact_version','review_findings','self_review_history'].map(kind=>({kind,subjectRefs:[{artifactId:artifact.id,version:artifact.version}]}));
  const workDecision=async(nodeId,actor)=>engine.recordWorkDecision({runId:run.id,nodeId,actor,category:'process',question:'Which procedure applies?',options:[{id:'pinned',label:'Follow pinned node'}],outcome:'pinned',reason:'Follow the pinned task',ruleRef:`node:${nodeId}`,behaviorImpact:'none',evidence:[{kind:'requirement',summary:'Pinned context',sourceRef:{kind:'run_input',key:'architecture_context'}}]});
  const selected={id:'selected',kind:'tech_debt_items',version:'1'};
  const selectDecision=await workDecision('select-candidates',pe);
  await engine.submitNode({runId:run.id,nodeId:'select-candidates',actor:pe,output:{},artifacts:[selected],decisionIds:[selectDecision.id]});
  await engine.recordSelfReview({runId:run.id,nodeId:'select-candidates',actor:pe,artifactVersion:'1',findings:[]});
  await engine.reviewWork({runId:run.id,nodeId:'select-candidates',actor:{...owner,roles:['human-owner','cto-caio']},outcome:'accept',reason:'Independent review',evidence:evidence(selected)});
  const artifact={id:'prioritized',kind:'architecture_authorization',version:'1'};
  const prioritizeDecision=await workDecision('prioritize-tech-debt',chief);
  await engine.submitNode({runId:run.id,nodeId:'prioritize-tech-debt',actor:chief,output:{},artifacts:[artifact],decisionIds:[prioritizeDecision.id]});
  await engine.recordSelfReview({runId:run.id,nodeId:'prioritize-tech-debt',actor:chief,artifactVersion:'1',findings:[]});
  const submission={runId:run.id,nodeId:'prioritize-tech-debt',outcome:'accept',reason:'Independent review',evidence:evidence(artifact)};
  await assert.rejects(engine.reviewWork({...submission,actor:owner}),/principal-engineer/i);
  await assert.rejects(engine.reviewWork({...submission,actor:{...owner,roles:['principal-engineer']}}),/authoriz|human|decision role/i);
  await assert.rejects(engine.reviewWork({...submission,actor:{id:'chief',kind:'human',roles:['human-owner','principal-engineer']}}),/independent/i);
  await engine.reviewWork({...submission,actor:{...owner,roles:['human-owner','principal-engineer']}});
  assert.equal((await engine.getRun(run.id)).nodeStates['prioritize-tech-debt'].status,'completed');
});

for (const graphVersion of ['0.1.15', '0.1.16']) test('implementation rework after skip reassesses and can skip again before rebuilding on ' + graphVersion, async () => {
  const store = new MemoryStore();
  const engine = new GraphEngine({ store });
  const projectId = 'project';
  const pin = { contractId: 'C1', section: 'technical', commit: 'a'.repeat(40) };
  await store.write({ revision: 1, packs: {}, audit: [], idempotency: {}, decisions: [], runs: {
    publication: { id: 'publication', status: 'completed', input: { projectId } }
  } }, 0);
  await engine.registerPack(pack);
  await engine.recordContractMerge('publication', { repository: 'org/repo', section: pin.section,
    contractId: pin.contractId, pullNumber: 1, mergeCommitSha: pin.commit, supersedes: null });
  const run = await playGraph('implementation', {
    'spike-readiness-route': ['skip', 'skip'], 'ticket-route': ['integrate', 'integrate'],
    'implementation-gate': ['rework', 'accept']
  }, 'completed', { engine, graphVersion, input: {
    projectId, contract_pins: [pin],
    contract_merge_receipt: { id: 'receipt', version: '1' }
  } });
  for (const id of ['assess-spike-readiness', 'spike-readiness-route', 'plan-tickets', 'build-tickets', 'implementation-gate'])
    assert.equal(run.nodeStates[id].attempts.length, 2, id);
  for (const id of ['inspect-spike', 'run-spike'])
    assert.ok(run.nodeStates[id].attempts.every(a => a.status === 'abandoned_before_submission'), id);
});
