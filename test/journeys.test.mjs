import { worktree } from './helpers/worktree.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, unlinkSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import * as engine from '../runtime/engine.mjs';
import { exportTransfer, inspectTransfer } from '../runtime/handoff.mjs';
import { selfReviewRounds, supervisorEvidence } from './review-evidence-fixture.mjs';
import { createSelection } from '../shared/adlc-creative-team/adapters/concept-gallery/index.mjs';
const art = (value) => ({ version: '1', value });
function setup(t, project = realpathSync.native(mkdtempSync(join(tmpdir(), 'pf-real-')))) {
  t.after(() => {
    rmSync(project, { recursive: true, force: true });
    delete process.env.POLYFORGE_AUTHORITY;
  });
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  process.env.POLYFORGE_AUTHORITY = join(project, 'owner.json');
  writeFileSync(
    process.env.POLYFORGE_AUTHORITY,
    JSON.stringify({
      project,
      starter: { id: 'operator', roles: ['human-owner'], modes: ['manual'] },
      keys: [
        {
          id: 'owner',
          kind: 'human',
          roles: ['human-owner'],
          publicKey: publicKey.export({ format: 'pem', type: 'spki' }),
        },
      ],
    }),
  );
  const opts = { project, runId: 'example' };
  const signed = (data) => ({
    ...data,
    authority: {
      keyId: 'owner',
      signature: sign(null, Buffer.from(engine.decisionSigningMessage(opts, data)), privateKey).toString(
        'base64',
      ),
    },
  });
  const submit = (nodeId, artifacts, extra = {}) =>
    engine.submit(opts, {
      nodeId, actor: 'worker-' + nodeId, session: 'work-' + nodeId, artifacts,
      selfReviews: selfReviewRounds(opts, nodeId, artifacts), ...extra,
    });
  const review = (nodeId, extra = {}) =>
    engine.review(
      opts,
      signed({
        nodeId,
        actor: 'owner',
        session: 'review',
        isolationEvidence: 'separate review log',
        outcome: 'approve',
        rationale: 'Reviewed current revision',
        evidence: supervisorEvidence(opts, nodeId),
        ...extra,
      }),
    );
  const decide = (nodeId, outcome, evidence, supportingEvidence) =>
    engine.decide(
      opts,
      signed({
        nodeId,
        actor: 'owner',
        outcome,
        rationale: 'Checked exact inputs',
        evidence,
        supportingEvidence,
      }),
    );
  return { opts, submit, review, decide };
}
const source_request = { id: 'r', version: '1' };
for (const disposition of ['needs-info', 'closed', 'ready'])
  test('real triage to ' + (disposition === 'ready' ? 'G1 hold' : disposition), (t) => {
    const { opts, submit, review, decide } = setup(t);
    engine.start({
      ...opts,
      stack: 'adlc',
      graphId: 'request-triage',
      mode: 'manual',
      inputs: { source_request },
    });
    const lookup = { result: 'none', sourceRef: 'search' };
    submit('assess-request', {
      triage_report: art({
        id: 'report',
        version: '1',
        requestRefs: [source_request],
        category: 'bug',
        surface: 'issue',
        disposition,
        reason: 'Already delivered',
        questions: ['Which screen?'],
        duplicateCheck: lookup,
        priorDecisionCheck: lookup,
        claimCheck: { result: 'confirmed', sourceRef: 'reproduction' },
        brief: {
          problem: 'failure',
          acceptanceBoundary: 'fixed',
          evidenceRef: 'reproduction',
          owner: 'owner',
          nextGraph: 'implementation',
        },
      }),
      request_brief: art({
        id: 'b',
        version: '1',
        sourceRef: 'r',
        literalAsk: 'Fix',
        underlyingProblem: 'failure',
        affectedUser: 'reader',
        desiredOutcome: 'read',
        acceptanceBoundary: 'fixed',
        owner: 'owner',
        mustHaves: [],
        hardConstraints: [],
        exclusions: [],
        unknowns: [],
        problemStatus: 'confirmed',
      }),
      grill_record: art({
        itemId: 'r',
        itemVersion: '1',
        sentAt: '2026-01-01',
        asOf: '2026-01-02',
        humanQuestions: [],
        factualAnswers: [],
        status: 'answered',
      }),
    });
    review('assess-request');
    engine.recover(opts);
    const evidence = ['triage_report', 'source_request'];
    assert.throws(() => decide('triage-disposition', disposition === 'closed' ? 'ready' : 'closed', evidence));
    assert.equal(engine.status(opts).triageSummary, undefined);
    const next = decide('triage-disposition', disposition, evidence);
    assert.deepEqual(engine.status(opts).triageSummary, disposition === 'needs-info'
      ? { disposition, questions: ['Which screen?'] }
      : disposition === 'closed' ? { disposition, reason: 'Already delivered' }
      : { disposition, problem: 'failure', owner: 'owner', nextGraph: 'implementation',
        rationale: 'Checked exact inputs', acceptanceBoundary: 'fixed', evidenceRef: 'reproduction' });
    if (disposition !== 'ready') return assert.equal(next.ends[0].output, disposition === 'closed' ? 'request_closed' : 'request_needs_info');
    submit('prepare-admission', {
      admission_plan: art({
        entry: 'entry-a',
        writesPlanned: true,
        newHighCostEpic: true,
        researchConclusion: false,
      }),
    });
    review('prepare-admission');
    const proof = { routing_evidence: { ref: 'current admission_plan' } };
    assert.throws(() => decide('admission-route', 'write', ['routing_evidence'], proof), /G1/);
    decide('admission-route', 'human-review', ['routing_evidence'], proof);
    const held = decide('g1', 'hold', ['admission_plan']);
    assert.equal(engine.hook(opts).action, 'held');
    assert.equal(engine.status(opts).triageSummary.deliveryStatus, 'held');
    engine.recover(opts);
    assert.deepEqual(held.active, []);
    assert.equal(held.ends[0].output, 'backlog_held');
    assert.throws(() => decide('g1', 'approve', ['admission_plan']));
  });
test('real Creative intake ends without design work', (t) => {
  const { opts, submit, decide } = setup(t);
  engine.start({
    ...opts,
    stack: 'adlc-creative',
    graphId: 'creative-intake',
    mode: 'manual',
    inputs: { scope: 'none', surfaceMode: 'none', explorationMode: 'none' },
  });
  submit('read-context', { context_inventory: art({ summary: 'No surface change', sources: ['brief'] }) });
  submit('clarify-brief', {
    clarification_record: art({ questions: ['Design needed?'], knownAnswers: ['No'] }),
  });
  submit('synthesize-brief', {
    creative_brief: art({ objective: 'No visual changes', audience: 'maintainers' }),
  });
  assert.equal(
    decide('route-work', 'no-design-work', ['creative_brief', 'scope', 'surfaceMode', 'explorationMode'])
      .ends[0].nodeId,
    'no-design-work',
  );
});

for (const disposition of ['incomplete', 'complete']) {
  test(`portable web design enforces ${disposition} fidelity evidence`, (t) => {
    const { opts, submit, decide } = setup(t);
    const conceptRef = { id: 'concept', version: '1' };
    const conceptSet = { id: 'set', version: '1', candidates: [{ ...conceptRef, image: { digest: 'a'.repeat(64) } }] };
    const conceptSelection = createSelection({ set: conceptSet, candidateId: conceptRef.id, selectedBy: 'owner' });
    engine.start({ ...opts, stack: 'adlc-creative', graphId: 'concept-to-web-design', mode: 'manual', inputs: {
      concept_set: conceptSet, concept_selection: conceptSelection, creative_brief: { objective: 'Explain plans' },
    } });
    const pageMapRef = { id: 'page-map', version: '1' };
    const desktopRef = { id: 'desktop', version: '1' };
    const mobileRef = { id: 'mobile', version: '1' };
    const reviewRef = { id: 'fidelity', version: '1' };
    submit('interpret-selection', { direction_contract: art({ id: 'direction', version: '1', conceptRef, invariants: ['Plan layout'] }) });
    submit('map-page', { page_section_map: art({ ...pageMapRef, conceptRef, pages: ['Plans'] }) });
    const design = { conceptRef, pageRef: pageMapRef, sections: ['Pricing'], source: 'design/plans' };
    submit('desktop-design', { desktop_web_design: art({ ...desktopRef, ...design }) });
    submit('mobile-design', { mobile_web_design: art({ ...mobileRef, ...design }) });
    const report = { ...reviewRef, conceptRef, pageMapRef, desktopRef, mobileRef, disposition, findings: [],
      reviewerExecutionId: 'work-fidelity-review', subjectAuthorExecutionIds: ['work-desktop-design', 'work-mobile-design'] };
    const submitReview = (candidate) => submit('fidelity-review', { web_design_review: art(candidate) },
      { isolationEvidence: 'Separate reviewer session' });
    assert.throws(() => submitReview({ ...report, desktopRef: { id: 'previous-desktop', version: '1' } }), /exact desktopRef version/);
    submitReview(report);
    const [{ rules }] = engine.next(opts).instructions;
    const evidence = rules.flatMap((rule) => rule.requiredEvidence);
    const supportingEvidence = Object.fromEntries(evidence.map((kind) => [kind, { ref: 'review-log' }]));
    const gate = (outcome) => decide('web-design-disposition', outcome, evidence, supportingEvidence);
    if (disposition === 'incomplete') {
      assert.throws(() => gate('ready'), /matching review disposition evidence/);
      assert.equal(gate('incomplete').ends[0].output, 'verification_incomplete');
      return;
    }
    assert.deepEqual(gate('ready').active, ['publish-web-package']);
    const webPackage = { id: 'package', version: '1', conceptRef, pageMapRef, desktopRef, mobileRef, reviewRef };
    const publish = (candidate) => submit('publish-web-package', { web_design_package: art(candidate) });
    assert.throws(() => publish({ ...webPackage, mobileRef: { ...mobileRef, version: 'old' } }), /exact mobileRef artifact/);
    assert.equal(publish(webPackage).ends[0].output, 'web_design_package_ready');
  });
}

test('legacy verification reaches acceptance with three independently approved reports', (t) => {
  const { opts, submit, review, decide } = setup(t);
  const candidateRefs = [{ artifactId: 'candidate', version: '1' }];
  engine.start({
    ...opts, stack: 'adlc', graphId: 'verification', graphVersion: '0.1.7', mode: 'manual',
    inputs: {
      implementation_candidate: candidateRefs,
      versioned_requirement: { id: 'requirement', version: '1' },
      product_decision_refs: [{ id: 'decision', version: '1' }],
      acceptance_criteria: [{ id: 'AC-1', description: 'Candidate is verified', requirementIds: ['R1'] }],
    },
  });
  const fixed = { fixed_candidate_identity: art({ id: 'fixed', version: '1' }) };
  assert.throws(() => submit('freeze-candidate', fixed, { selfReviews: undefined }), /recorded self-review/);
  submit('freeze-candidate', fixed);
  assert.throws(() => review('freeze-candidate', { evidence: [] }), /evidence item/);
  const evidence = supervisorEvidence(opts, 'freeze-candidate');
  const stale = evidence.map((item) => item.selfReviewRef
    ? { ...item, selfReviewRef: { ...item.selfReviewRef, attempt: 2 } }
    : item);
  assert.throws(() => review('freeze-candidate', { evidence: stale }), /latest recorded self-review/);
  const wrongVersion = evidence.map((item) => ({ ...item, subjectRefs: [{ artifactId: 'fixed', version: '0' }] }));
  assert.throws(() => review('freeze-candidate', { evidence: wrongVersion }), /exact candidate version/);
  review('freeze-candidate');
  const sourceNodes = ['qa', 'security', 'regression'];
  const proof = (nodeId) => ({
    kind: 'report', ref: 'observation:' + nodeId, observed: 'Checked',
    receiptRef: { id: 'receipt:' + nodeId, version: '1' },
  });
  for (const nodeId of sourceNodes) {
    submit(nodeId, { [nodeId + '_report']: art({ id: nodeId, version: '1', candidateRefs, evidence: [proof(nodeId)] }) });
    review(nodeId);
  }
  const reportRefs = sourceNodes.map((artifactId) => ({ artifactId, version: '1' }));
  const matrix = {
    id: 'matrix', version: '1', candidateRefs, reportRefs,
    criteria: [{
      id: 'AC-1', result: 'pass',
      evidence: [{
        ...proof('qa'),
        sourceRef: { ...reportRefs[0], runId: opts.runId, nodeId: 'qa', attemptNumber: 1 },
      }],
    }],
  };
  assert.throws(() => submit('acceptance-matrix', {
    acceptance_matrix: art({ ...matrix, reportRefs: reportRefs.slice(1) }),
  }), /exact current accepted verification reports/);
  submit('acceptance-matrix', { acceptance_matrix: art(matrix) });
  review('acceptance-matrix');
  const result = decide('acceptance-gate', 'accept', [
    'fixed_candidate_identity', 'qa_report', 'security_report', 'regression_report', 'acceptance_matrix',
  ]);
  assert.equal(result.ends[0].output, 'acceptance_decision');
});

test('technical design acceptance authorizes same-project drift by exact signed decision', (t) => {
  const { project, shared } = worktree(t);
  const { opts, submit, review, decide } = setup(t, project);
  const requirement = { id: 'REQ-1', version: '1' };
  const feature = 'orders';
  const input = { versioned_requirement: requirement, feature, product_decision_refs: [{ id: 'product', version: '1' }] };
  engine.start({ ...opts, stack: 'adlc', graphId: 'technical-design', graphVersion: '0.1.0', mode: 'manual', inputs: input });
  const designRef = { id: 'design', version: '1' };
  submit('draft-technical-design', { technical_design: art({
    ...designRef, requirementRefs: [requirement], problem: 'Avoid inconsistent writes', scope: 'Orders',
    approach: 'Single writer', rollback: 'Restore prior route', alternatives: [{ name: 'Dual writer', reason: 'Races' }],
    boundaries: [{ path: 'src/order.mjs', responsibility: 'Own writes' }],
    failureModes: [{ scenario: 'Store unavailable', handling: 'Retry' }],
    verification: [{ claim: 'Single writer', check: 'Required checks' }],
    contextIndex: [{ path: 'src/order.mjs', purpose: 'Inspect write boundary' }],
  }) });
  review('draft-technical-design');
  submit('comprehension-review', { design_comprehension: art({
    id: 'comprehension', version: '1', designRefs: [designRef], paraphrase: 'Orders own writes',
    sessionRef: 'fresh-context', readPaths: ['src/order.mjs'], gaps: [],
  }) }, { isolationEvidence: 'Separate reviewer context' });
  review('comprehension-review');
  submit('design-audit', { design_audit: art({
    id: 'audit', version: '1', designRefs: [designRef],
    axes: ['zoom-out-reuse', 'comprehension', 'failure-modes', 'implementation-feasibility'].map((axis) => ({
      axis, verdict: 'pass', evidenceRef: 'audit/' + axis,
    })), findings: [],
  }) }, { isolationEvidence: 'Separate reviewer context' });
  review('design-audit');
  const accepted = decide('technical-design-gate', 'accept', ['technical_design', 'design_comprehension', 'design_audit']);
  assert.equal(accepted.ends[0].output, 'accepted_technical_design');
  const context = { decisionId: accepted.decisions.at(-1).id, design: designRef };
  const driftInput = { ...input, technical_design_context: context, code_sha: 'c'.repeat(40) };
  const startDrift = (runId, inputs = driftInput) => engine.start({
    project: opts.project, runId, stack: 'adlc', graphId: 'design-drift', mode: 'manual', inputs,
  });
  const sourcePath = join(project, '.polyforge/local/runs', opts.runId + '.json');
  const sharedPath = join(shared(project), 'runs', opts.runId + '.json');
  mkdirSync(join(project, '.polyforge/local/runs'), { recursive: true });
  writeFileSync(sourcePath, readFileSync(sharedPath));
  startDrift('drift'); // Duplicate names must count as one approval.
  unlinkSync(sharedPath); // Subsequent lookups have only the legacy approval.
  const implementation = engine.start({
    ...opts, runId: 'implementation', stack: 'adlc', graphId: 'implementation', graphVersion: '0.1.7', mode: 'manual',
    inputs: { ...input, technical_design_context: context,
      architecture_context: { disposition: 'not-applicable', rationale: 'The existing architecture is sufficient' },
      final_design_identity: designRef,
    },
  });
  assert.deepEqual(implementation.active, ['classify-implementation']);
  assert.throws(() => startDrift('other-feature', { ...driftInput, feature: 'other' }), /another feature/);
  assert.throws(() => startDrift('stale-design', { ...driftInput,
    technical_design_context: { ...context, design: { ...designRef, version: '0' } },
  }), /exact current candidate/);
  const sourceBytes = readFileSync(sourcePath, 'utf8');
  const { checksum, ...changed } = JSON.parse(sourceBytes);
  changed.decisions.at(-1).subjects.technical_design.digest = '0'.repeat(64);
  writeFileSync(sourcePath, JSON.stringify({
    ...changed, checksum: createHash('sha256').update(JSON.stringify(changed)).digest('hex'),
  }));
  assert.throws(() => startDrift('altered-approval'), /Recorded approval no longer verifies/);
  writeFileSync(sourcePath, sourceBytes);
  const trustPath = process.env.POLYFORGE_AUTHORITY;
  const trust = JSON.parse(readFileSync(trustPath, 'utf8'));
  writeFileSync(trustPath, JSON.stringify({ ...trust, keys: [] }));
  assert.throws(() => engine.recover({ project: opts.project, runId: 'drift' }), /Recorded approval no longer verifies/);
  writeFileSync(trustPath, JSON.stringify(trust));
  opts.runId = 'drift';
  submit('compare-design-code', { design_drift_report: art({
    id: 'drift-report', version: '1', designRefs: [designRef], codeSha: driftInput.code_sha,
    rows: [{ id: 'writer', designClaim: 'Single writer', codeRef: 'src/order.mjs:1',
      observed: 'Orders own writes', evidenceRef: 'inspection', status: 'matched' }],
  }) });
  review('compare-design-code');
  const reconciled = decide('drift-gate', 'ready',
    ['design_drift_report', 'accepted_technical_design', 'code_sha'],
    { accepted_technical_design: { ref: designRef } },
  );
  assert.equal(reconciled.ends[0].output, 'design_code_reconciled');
});

test('manual handoff freezes once, checks project, digest and head, never authorizes dispatch', async (t) => {
  const { opts } = setup(t),
    { project } = opts;
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-C',
        project,
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { windowsHide: true, stdio: 'pipe' },
    );
  git('init');
  git('config', 'core.autocrlf', 'false');
  writeFileSync(join(project, 'brief.md'), 'Request\n');
  git('add', 'brief.md');
  git('commit', '-m', 'Material');
  engine.start({
    ...opts,
    stack: 'adlc',
    graphId: 'request-triage',
    mode: 'manual',
    inputs: { source_request },
  });
  const request = {
    ...opts,
    projectId: 'project',
    delivery: 'delivery',
    target: 'paperclip',
    files: ['brief.md'],
  };
  const outgoing = join(project, '.polyforge/local/handoffs/outgoing');
  mkdirSync(join(outgoing, '..'), { recursive: true });
  writeFileSync(outgoing, 'Occupied by a file');
  await assert.rejects(exportTransfer(request));
  assert.equal(engine.status(opts).handoff, undefined);
  unlinkSync(outgoing);
  await assert.rejects(engine.freezeForHandoff({ ...opts, transferId: 'failed-publication' }, () => ({
    packet: {}, publish() { throw new Error('Publication failed'); }, discard() {},
  })), /Publication failed/);
  assert.equal(engine.status(opts).handoff, undefined);
  const packet = await exportTransfer(request);
  assert.deepEqual(await exportTransfer(request), packet);
  assert.throws(() => engine.recover(opts), /frozen/);
  const receive = { ...request, file: packet.path, digest: packet.digest };
  const original = JSON.parse(readFileSync(packet.path, 'utf8'));
  const legacy = {
    ...original, format: 1,
    materials: [{ path: 'brief.md', sha256: createHash('sha256').update('Request\n').digest('hex') }],
  };
  const legacyPath = join(project, 'legacy-packet.json');
  const legacyBytes = JSON.stringify(legacy);
  writeFileSync(legacyPath, legacyBytes);
  assert.equal(inspectTransfer({
    ...receive, file: legacyPath, digest: createHash('sha256').update(legacyBytes).digest('hex'),
  }).untrustedMaterial.format, 1);
  git('config', 'core.autocrlf', 'true');
  writeFileSync(join(project, 'brief.md'), 'Request\r\n');
  assert.equal(inspectTransfer(receive).untrustedMaterial.format, 2);
  writeFileSync(join(project, 'brief.md'), 'Changed\r\n');
  assert.throws(() => inspectTransfer(receive), /differs from the committed Git blob/);
  writeFileSync(join(project, 'brief.md'), 'Request\r\n');
  assert.throws(() => inspectTransfer({ ...receive, projectId: 'other' }), /Wrong/);
  assert.throws(() => inspectTransfer({ ...receive, digest: 'forged' }), /SHA/);
  const receipt = inspectTransfer(receive, true);
  assert.equal(receipt.authorization, 'none');
  assert.equal(receipt.dispatched, false);
  assert.deepEqual(inspectTransfer(receive, true), receipt);
  git('commit', '--allow-empty', '-m', 'Changed head');
  assert.throws(() => inspectTransfer(receive, true), /Stale/);
  unlinkSync(packet.path);
  assert.deepEqual(await exportTransfer(request), packet);
});
