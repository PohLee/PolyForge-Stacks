import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, realpathSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import * as engine from '../runtime/engine.mjs';
import { exportTransfer, inspectTransfer } from '../runtime/handoff.mjs';
const art = (value) => ({ version: '1', value });
function setup(t) {
  const project = realpathSync.native(mkdtempSync(join(tmpdir(), 'pf-real-')));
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
  const submit = (nodeId, artifacts) =>
    engine.submit(opts, { nodeId, actor: 'worker', session: 'work', artifacts });
  const review = (nodeId) =>
    engine.review(
      opts,
      signed({
        nodeId,
        actor: 'owner',
        session: 'review',
        isolationEvidence: 'separate review log',
        outcome: 'approve',
        rationale: 'Reviewed current revision',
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
for (const disposition of ['needs-info', 'ready'])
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
    assert.throws(() => decide('triage-disposition', 'closed', evidence));
    const next = decide('triage-disposition', disposition, evidence);
    if (disposition === 'needs-info') return assert.equal(next.ends[0].output, 'request_needs_info');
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
  writeFileSync(join(project, 'brief.md'), 'Request');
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
  const packet = await exportTransfer(request);
  assert.deepEqual(await exportTransfer(request), packet);
  assert.throws(() => engine.recover(opts), /frozen/);
  const receive = { ...request, file: packet.path, digest: packet.digest };
  assert.throws(() => inspectTransfer({ ...receive, projectId: 'other' }), /Wrong/);
  assert.throws(() => inspectTransfer({ ...receive, digest: 'forged' }), /SHA/);
  const receipt = inspectTransfer(receive, true);
  assert.equal(receipt.authorization, 'none');
  assert.equal(receipt.dispatched, false);
  assert.deepEqual(inspectTransfer(receive, true), receipt);
  git('commit', '--allow-empty', '-m', 'Changed head');
  assert.throws(() => inspectTransfer(receive, true), /Stale/);
});
