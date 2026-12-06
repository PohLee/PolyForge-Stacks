import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, sign } from 'node:crypto';
import {
  pack,
  createCreativeHostApi,
  validateCreativeArtifact,
} from '../shared/adlc-creative-team/index.mjs';
import { start, submit, decide, status, decisionSigningMessage } from '../runtime/engine.mjs';
import { assertAssuranceConsistency } from '../shared/adlc-creative-team/contracts/assurance.mjs';

const graph = pack.graphs.find((g) => g.id === 'design-assurance');
const ref = { id: 'candidate', version: 'v1', digest: 'a'.repeat(64) };
const authors = ['author-session'];
const p1 = { id: 'p1', severity: 'P1', status: 'open', summary: 'Blocked keyboard' };
function records(which) {
  const subject = {
    id: 'subject',
    version: '1',
    subjectRefs: [ref],
    subjectAuthorExecutionIds: authors,
    scope: 'candidate',
  };
  const visual = {
    id: 'visual',
    version: '1',
    subjectRefs: [ref],
    subjectAuthorExecutionIds: authors,
    reviewerExecutionId: 'visual-session',
    findings: which === 'finding' ? [p1] : [],
  };
  const behavior = {
    id: 'behavior',
    version: '1',
    subjectRefs: [ref],
    subjectAuthorExecutionIds: authors,
    reviewerExecutionId: 'behavior-session',
    findings: [],
  };
  const report = {
    id: 'report',
    version: '1',
    subjectRefs: [which === 'version' ? { ...ref, version: 'v0' } : ref],
    subjectAuthorExecutionIds: authors,
    reviewerExecutionId: 'director-session',
    scope: 'candidate',
    disposition: which === 'disposition' ? 'incomplete' : 'verified',
    findings: [],
  };
  if (which === 'good' || which === 'missing-coverage')
    visual.coverage = [
      {
        check: 'keyboard',
        required: true,
        relevant: true,
        status: 'pass',
        evidenceRefs: [{ id: 'capture', version: '1', kind: 'screenshot' }],
      },
    ];
  if (which === 'unverified') visual.unverified = true;
  if (which === 'source-authors') visual.subjectAuthorExecutionIds = ['other-author'];
  if (which === 'source-reviewer') visual.reviewerExecutionId = 'other-reviewer';
  if (which === 'alias') report.subjectRefs = [{ ...ref, artifactId: 'other' }];
  if (which === 'coverage')
    visual.coverage = [
      { check: 'keyboard', required: true, relevant: true, status: 'unverified', reason: 'No browser' },
    ];
  if (which === 'kind') report.subjectRefs = [{ ...ref, kind: 'screenshot' }];
  if (['good', 'coverage'].includes(which)) report.coverage = visual.coverage;
  return { subject, visual, behavior, report };
}
function local(which, outcome = 'verified', startRefs = [ref]) {
  const dir = mkdtempSync(path.join(tmpdir(), 'assurance-'));
  const project = path.join(dir, 'project');
  mkdirSync(path.join(project, '.polyforge'), { recursive: true });
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const previous = process.env.POLYFORGE_AUTHORITY;
  process.env.POLYFORGE_AUTHORITY = path.join(dir, 'trust.json');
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
          publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
        },
      ],
    }),
  );
  const opts = { project, runId: 'test' };
  try {
    start({
      ...opts,
      stack: 'adlc-creative',
      graphId: graph.id,
      mode: 'manual',
      inputs: { reviewSubjectRefs: startRefs },
    });
    const r = records(which);
    for (const [nodeId, kind, value, session] of [
      ['pin-review-subject', 'review_subject', r.subject, 'pin'],
      ['visual-review', 'visual_review_findings', r.visual, 'visual-session'],
      ['behavior-review', 'behavior_review_findings', r.behavior, 'behavior-session'],
      ['disposition', 'design_review', r.report, 'director-session'],
    ])
      submit(opts, {
        nodeId,
        actor: session,
        session,
        isolationEvidence: 'separate',
        artifacts: { [kind]: { version: '1', value } },
      });
    const evidence = [
      'fixed_subject_version',
      'review_scope',
      'independent_design_review',
      'detector_or_browser_evidence',
      'finding_dispositions',
    ];
    const supportingEvidence = Object.fromEntries(
      evidence.map((kind) => [kind, { ref: { id: kind, version: '1' } }]),
    );
    const d = {
      nodeId: 'assurance-disposition',
      actor: 'owner',
      outcome,
      rationale: 'Review evidence',
      evidence,
      supportingEvidence,
    };
    d.authority = {
      keyId: 'owner',
      signature: sign(null, Buffer.from(decisionSigningMessage(opts, d)), privateKey).toString('base64'),
    };
    const before = status(opts);
    try {
      decide(opts, d);
    } catch (error) {
      assert.deepEqual(status(opts), before);
      throw error;
    }
    return status(opts).ends[0]?.output;
  } finally {
    if (previous === undefined) delete process.env.POLYFORGE_AUTHORITY;
    else process.env.POLYFORGE_AUTHORITY = previous;
    rmSync(dir, { recursive: true, force: true });
  }
}
function host(which, outcome = 'verified', recovery = false) {
  const r = records(which);
  const nodeStates = {};
  for (const [nodeId, kind, payload, executionId] of [
    ['pin-review-subject', 'review_subject', r.subject, 'pin'],
    ['visual-review', 'visual_review_findings', r.visual, 'visual-session'],
    ['behavior-review', 'behavior_review_findings', r.behavior, 'behavior-session'],
    ['disposition', 'design_review', r.report, 'director-session'],
  ]) {
    const artifact = { kind, id: payload.id, version: payload.version },
      output = { creativeArtifacts: { [kind]: payload } };
    nodeStates[nodeId] = {
      status: 'completed',
      artifacts: [artifact],
      output,
      attempts: [{ actor: { executionId }, artifacts: [artifact], output }],
    };
  }
  const run = {
    id: 'run',
    packId: 'creative-team',
    graph,
    pack,
    mode: 'manual',
    input: { reviewSubjectRefs: [ref] },
    nodeStates,
  };
  const engine = {
    getRun: async () => run,
    getReadyNodes: async () => [graph.nodes.find((n) => n.id === 'assurance-disposition')],
    listDecisions: async () => [],
    decideNode: async () => ({ accepted: true }),
  };
  const api = createCreativeHostApi({
    engine,
    runValidationDigest: () => 'digest',
    resolveActor: ({ claimedActor }) => claimedActor,
    loadExternalArtifact: async ({ ref, kind }) => {
      const payload = { id: ref.id, version: ref.version };
      const digest = (await import('node:crypto'))
        .createHash('sha256')
        .update(JSON.stringify(payload))
        .digest('hex');
      return { id: ref.id, version: ref.version, kind, payload, digest };
    },
    resolveDecisionEvidence: async ({ requiredKinds }) =>
      requiredKinds.map((kind) => ({
        kind,
        payload: r.report,
        sourceRef: { id: r.report.id, version: '1', kind: 'design_review' },
      })),
  });
  if (recovery) return api.validateRun({ run, decisions: [] });
  return api.decideNode({
    runId: 'run',
    nodeId: 'assurance-disposition',
    actor: { id: 'owner', kind: 'human', roles: ['human-owner'], executionId: 'owner' },
    outcome,
  });
}
const reasons = {
  finding: /preserve every finding/,
  disposition: /matching review disposition/,
  version: /exact pinned subjects/,
  unverified: /unverified evidence/,
  alias: /exact pinned subjects/,
  coverage: /coverage checks to pass/,
  kind: /exact pinned subjects/,
  'missing-coverage': /coverage must preserve source checks/,
  'source-authors': /source review identity/,
  'source-reviewer': /source review identity/,
};
for (const [bad, reason] of Object.entries(reasons))
  test(`both decision paths reject ${bad}`, async () => {
    assert.throws(() => local(bad), reason);
    await assert.rejects(host(bad), reason);
  });
test('both decision paths accept complete matching evidence', async () => {
  assert.equal(local('good'), 'design_verified');
  assert.deepEqual(await host('good'), { accepted: true });
});
test('Core recovery flags changed assurance source authors', async () => {
  const result = await host('source-authors', 'verified', true);
  assert.ok(result.issues.some((issue) => issue.code === 'design-assurance-review-invalid'));
});
test('local start subject cannot be replaced', () =>
  assert.throws(() => local('good', 'verified', [{ ...ref, version: 'v0' }]), /start reviewSubjectRefs/));
test('local route can stop when verification is incomplete', () =>
  assert.equal(local('disposition', 'incomplete'), 'verification_incomplete'));
test('optional structured coverage rejects unsupported passes and contradictions', () => {
  const base = records('good').visual;
  const check = {
    check: 'keyboard',
    required: true,
    relevant: true,
    status: 'pass',
    evidenceRefs: [{ id: 'capture', version: '1', kind: 'screenshot' }],
  };
  assert.equal(
    validateCreativeArtifact('visual_review_findings', { ...base, coverage: [check] }).valid,
    true,
  );
  assert.equal(
    validateCreativeArtifact('visual_review_findings', {
      ...base,
      coverage: [{ ...check, evidenceRefs: [] }],
    }).valid,
    false,
  );
  assert.equal(
    validateCreativeArtifact('visual_review_findings', {
      ...base,
      coverage: [check],
      findings: [{ ...p1, check: 'keyboard' }],
    }).valid,
    false,
  );
});

test('local can choose incomplete against a verified report', () =>
  assert.equal(local('good', 'incomplete'), 'verification_incomplete'));
test('host can choose incomplete against a verified report', async () =>
  assert.deepEqual(await host('good', 'incomplete'), { accepted: true }));

test('host route can stop when verification is incomplete', async () =>
  assert.deepEqual(await host('disposition', 'incomplete'), { accepted: true }));

test('portable start rejects absent or malformed subject refs', () => {
  for (const refs of [
    null,
    [],
    [{}],
    [{ id: 'x', version: '1', artifactId: 'y' }],
    [{ id: 'x', version: '1', digest: 'bad' }],
  ])
    assert.throws(() => local('good', 'verified', refs), /exact reviewSubjectRefs/);
});
test('verified recovery requires start refs and non-success does not require matching disposition', () => {
  const r = records('good');
  const args = { ...r, reviewerId: 'director-session' };
  assert.throws(
    () => assertAssuranceConsistency({ ...args, outcome: 'verified' }),
    /exact reviewSubjectRefs/,
  );
  assert.doesNotThrow(() => assertAssuranceConsistency({ ...args, outcome: 'incomplete', startRefs: [ref] }));
});
test('malformed findings and invented or expanded report coverage fail closed', () => {
  const r = records('good');
  const args = { ...r, outcome: 'verified', startRefs: [ref], reviewerId: 'director-session' };
  assert.throws(
    () => assertAssuranceConsistency({ ...args, visual: { ...r.visual, findings: {} } }),
    /findings must be arrays/,
  );
  assert.throws(
    () =>
      assertAssuranceConsistency({
        ...args,
        report: { ...r.report, coverage: [{ ...r.visual.coverage[0], check: 'invented' }] },
      }),
    /coverage must preserve source checks/,
  );
  const { coverage: _removed, ...omitted } = r.report;
  assert.throws(() => assertAssuranceConsistency({ ...args, report: omitted }), /coverage must preserve source checks/);
  const legacy = records('legacy');
  assert.doesNotThrow(() => assertAssuranceConsistency({ ...legacy, outcome: 'verified', startRefs: [ref], reviewerId: 'director-session' }));
  const bad = { ...r.visual, findings: {} };
  assert.equal(validateCreativeArtifact('visual_review_findings', bad).valid, false);
  for (const evidence of [
    [{ id: 'x', version: '1' }],
    [{ id: 'x', artifactId: 'y', version: '1', kind: 'screenshot' }],
  ])
    assert.equal(
      validateCreativeArtifact('visual_review_findings', {
        ...r.visual,
        coverage: [{ ...r.visual.coverage[0], evidenceRefs: evidence }],
      }).valid,
      false,
    );
});

test('typed subject kinds must remain exact throughout reviews and report', () => {
  const typed = { ...ref, kind: 'creative_brief' };
  const r = records('legacy');
  for (const record of Object.values(r)) record.subjectRefs = [typed];
  const args = { ...r, outcome: 'verified', startRefs: [typed], reviewerId: 'director-session' };
  assert.doesNotThrow(() => assertAssuranceConsistency(args));
  for (const key of ['visual', 'behavior', 'report']) for (const kind of ['screenshot', undefined]) {
    assert.throws(() => assertAssuranceConsistency({ ...args, [key]: { ...r[key], subjectRefs: [{ ...typed, kind }] } }), /exact pinned subjects/);
  }
});
