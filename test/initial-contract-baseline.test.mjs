import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { selfReviewRounds, supervisorEvidence } from './review-evidence-fixture.mjs';
import { readPendingConfirmation, recordConfirmation } from '../install/harness-hook.mjs';

const cli = fileURLToPath(new URL('../runtime/cli.mjs', import.meta.url));
const digest = value => createHash('sha256').update(value).digest('hex');
const json = value => JSON.stringify(value) + '\n';

function reviewedBaselineFixture(t) {
  const project = realpathSync.native(mkdtempSync(join(tmpdir(), 'polyforge-baseline-')));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: project, encoding: 'utf8', windowsHide: true }).trim();
  const write = (relative, value) => {
    const path = join(project, relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, value);
  };
  const commit = message => {
    git('add', '.');
    git('-c', 'user.name=Owner', '-c', 'user.email=owner@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '--quiet', '--object-format=sha256');
  git('config', 'core.autocrlf', 'false');
  const root = 'knowledge/contracts';
  const contracts = ['orders', 'billing'].map((slug, i) => {
    const contractId = 'PRC-00000000000' + (i + 1);
    return { contractId, folder: '2026/12/26120811_feat-' + slug + '_' + contractId, status: 'active' };
  });
  const sourcePath = 'knowledge/intents/owner.md';
  const source = 'Owner reviewed both contracts.\n';
  write(sourcePath, source);
  const prd = 'product/service/prd.md';
  const bdd = 'product/service/bdd.md';
  const spec = 'technical/service/spec.md';
  const docs = [[prd, '# Approved PRD\n'], [bdd, 'Localized acceptance example: \u4e2d\u6587\n'], [spec, '# Approved spec\n']];
  const files = contracts.flatMap(({ folder }) => docs.map(([path, bytes]) => {
    const relative = root + '/' + folder + '/' + path;
    write(relative, bytes);
    return { path: relative, sha256: digest(bytes) };
  }));
  const shared = root + '/2026/12/CONVENTIONS.md';
  write(shared, '# Shared contract conventions\n');
  files.push({ path: shared, sha256: digest('# Shared contract conventions\n') });
  const baseline = { kind: 'initial-project-baseline', id: 'owner-baseline', revisionId: '1', review: source.trim(),
    sources: [{ path: sourcePath, sha256: digest(source) }], contracts, files };
  write(root + '/initial-baseline.json', json(baseline));
  write(root + '/INDEX.json', json(contracts));
  for (const { contractId, folder } of contracts) {
    const lock = { contractId, epic: folder.split('_')[1], backlogItemRef: 'owner:' + contractId, supersedes: null,
      approvalManifest: { id: baseline.id, revisionId: baseline.revisionId, digest: digest(json(baseline)) },
      files: docs.map(([path, bytes]) => ({ path, section: path.split('/')[0], digest: digest(bytes) })) };
    write(root + '/' + folder + '/contract.lock.json', json(lock));
  }

  const approved = commit('Record owner-reviewed contracts');
  return { project, git, write, commit, approved, root, contracts, spec, prd, docs, baseline };
}

test('generated locks need a separate approval for the pinned scope before design or implementation', t => {
  const { project, git, write, commit, root, contracts, baseline } = reviewedBaselineFixture(t);
  const env = { ...process.env };
  for (const key of ['POLYFORGE_AUTHORITY', 'PAPERCLIP_RUN_ID', 'PAPERCLIP_TASK_ID']) delete env[key];
  const invoke = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: project, env, encoding: 'utf8', windowsHide: true });
  const run = (...args) => {
    const result = invoke(...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const entries = contracts.map(entry => ({ ...entry, backlogItemRef: 'owner:' + entry.contractId, dependencies: [], shared: [] }));
  entries[0].dependencies.push(entries[1].contractId);
  const { files, ...manifest } = baseline;
  write(root + '/initial-baseline.json', json({ ...manifest, version: 2, contracts: entries, sources: [] }));
  const draft = commit('Declare the selected dependency');
  const lockPaths = entries.map(entry => root + '/' + entry.folder + '/contract.lock.json');
  write(lockPaths[1], 'local edit');
  assert.match(invoke('generate-locks', '--commit', draft).stderr, /pending changes/);
  assert.ok(JSON.parse(readFileSync(join(project, lockPaths[0]))).approvalManifest);
  git('restore', '--', lockPaths[1]);
  assert.deepEqual(run('generate-locks', '--commit', draft).changed, lockPaths);
  assert.deepEqual(run('generate-locks', '--commit', draft).changed, []);
  const head = commit('Commit generated locks');
  assert.deepEqual(run('generate-locks', '--commit', head).changed, []);
  assert.equal(run('import-baseline', '--commit', head).contract_pins.length, 2);
  for (const graph of ['technical-design', 'implementation']) {
    const input = run('import-baseline', '--commit', head, '--contract', entries[0].contractId,
      ...(graph === 'implementation' ? ['--for', graph] : []));
    const file = join(project, '.git', graph + '.json');
    const args = ['--stack', 'adlc', '--graph', graph, '--inputs', file];
    if (graph === 'technical-design') {
      const { initial_contract_baseline, ...pinsOnly } = input;
      writeFileSync(file, json(pinsOnly));
      assert.match(invoke('start', ...args, '--mode', 'manual', '--run', graph).stderr, /requires scoped inputs from import-baseline/);
    }
    writeFileSync(file, json(input));
    for (const mode of ['manual', 'assisted', 'autonomous']) {
      const runId = `${graph}-${mode}`;
      const start = () => run('start', ...args, '--mode', mode, '--run', runId);
      const proposal = start();
      assert.equal(proposal.status, 'awaiting-confirmation');
      assert.deepEqual(proposal.proposal.claims.reviewedScope, input.initial_contract_baseline);
      assert.equal(existsSync(join(project, '.polyforge/local/runs', runId + '.json')), false);
      const pending = readPendingConfirmation(project, proposal.confirm.split(' ').at(-1));
      recordConfirmation(pending, 'confirm');
      const started = start();
      assert.equal(started.mode, mode);
      assert.equal(started.initialContractBaseline.commit, head);
      assert.deepEqual(run('recover', '--run', runId).active, started.active);
      rmSync(join(project, '.polyforge/local/confirmations/receipts', pending.digest));
      assert.match(invoke('next', '--run', runId).stderr, /owner confirmation receipt/);
    }
  }

  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const key = join(project, '.git', 'observer.pem');
  writeFileSync(key, privateKey.export({ format: 'pem', type: 'pkcs8' }));
  env.POLYFORGE_AUTHORITY = join(project, '.git', 'operator.json');
  writeFileSync(env.POLYFORGE_AUTHORITY, json({ project, starter: { id: 'operator', roles: ['human-owner'], modes: ['assisted'] },
    keys: [{ id: 'observer', kind: 'attestor', roles: ['evidence-attestor'], publicKey: publicKey.export({ format: 'pem', type: 'spki' }) }] }));
  const args = ['--stack', 'adlc', '--graph', 'implementation', '--version', '0.1.14', '--inputs',
    join(project, '.git', 'implementation.json'), '--run', 'signed-scope', '--mode', 'assisted'];
  const data = join(project, '.git', 'claims.json');
  const proof = join(project, '.git', 'proof.json');
  for (const headSha of [draft, head]) {
    writeFileSync(data, json({ currentContracts: true, initialBaselineReviewed: true,
      approvedPullRequest: { repository: 'example/project', pullNumber: 4, reviewId: 15, headSha } }));
    writeFileSync(proof, json(run('sign-start', ...args, '--data', data, '--key', key, '--key-id', 'observer')));
    const result = invoke('start', ...args, '--attestation', proof);
    if (headSha === draft) assert.match(result.stderr, /approved PR/);
    else assert.equal(result.status, 0, result.stderr);
  }
  assert.equal(run('recover', '--run', 'signed-scope').initialContractBaseline.commit, head);
  delete env.POLYFORGE_AUTHORITY;
  assert.match(invoke('recover', '--run', 'signed-scope').stderr, /POLYFORGE_AUTHORITY.*original attestor public key/);
});

test('imports every reviewed product contract from the exact committed baseline', t => {
  const { project, git, write, commit, approved, root, contracts, spec, prd, docs, baseline } = reviewedBaselineFixture(t);
  const env = { ...process.env };
  for (const key of ['POLYFORGE_AUTHORITY', 'PAPERCLIP_RUN_ID', 'PAPERCLIP_TASK_ID']) delete env[key];
  const invoke = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: project, env, encoding: 'utf8', windowsHide: true });
  const run = (sha, ...args) => invoke('import-baseline', '--commit', sha, ...args);
  const pins = contracts.map(({ contractId }) => ({ contractId, section: 'product', commit: approved }));
  const first = run(approved);
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual(JSON.parse(first.stdout), { baseline: { id: baseline.id, revisionId: '1', commit: approved }, contract_pins: pins });
  assert.match(run(approved.slice(0, 40)).stderr, /exact commit/);
  assert.match(run(approved, '--contract', 'unknown').stderr, /Unknown baseline contract/);

  const firstFolder = root + '/' + contracts[0].folder;
  const start = (inputs, id, graph = 'implementation', mode = 'manual', version) => {
    const file = join(project, '.git', id + '.json');
    writeFileSync(file, json(inputs));
    return invoke('start', '--stack', 'adlc', '--graph', graph, '--mode', mode, '--inputs', file, '--run', id, ...(version ? ['--version', version] : []));
  };
  const implementation = run(approved, '--contract', pins[0].contractId, '--for', 'implementation');
  assert.equal(implementation.status, 0, implementation.stderr);
  const inputs = JSON.parse(implementation.stdout);
  assert.deepEqual(inputs.contract_pins, [pins[0], { ...pins[0], section: 'technical' }]);
  const { initial_contract_baseline, ...publicationInputs } = inputs;
  const { source: _source, ...formalReceipt } = inputs.contract_merge_receipt;
  assert.match(start({ ...publicationInputs, contract_merge_receipt: formalReceipt }, 'normal-publication').stderr, /locally attested/);
  assert.match(start(publicationInputs, 'stripped-provenance').stderr, /verified local implementation/);
  assert.match(start(inputs, 'wrong-workflow', 'technical-design').stderr, /local implementation/);
  for (const mode of ['assisted', 'autonomous']) {
    const begin = () => start(inputs, mode, 'implementation', mode);
    const requested = begin();
    assert.equal(requested.status, 0, requested.stderr);
    const proposal = JSON.parse(requested.stdout);
    assert.equal(proposal.status, 'awaiting-confirmation');
    assert.deepEqual(proposal.proposal.claims.reviewedScope, initial_contract_baseline);
    recordConfirmation(readPendingConfirmation(project, proposal.confirm.split(' ').at(-1)), 'confirm');
    const started = begin();
    assert.equal(started.status, 0, started.stderr);
    assert.equal(JSON.parse(started.stdout).mode, mode);
    const recovered = invoke('recover', '--run', mode);
    assert.equal(recovered.status, 0, recovered.stderr);
  }
  const forged = { ...inputs, initial_contract_baseline: { ...initial_contract_baseline, digest: '0'.repeat(64) } };
  assert.match(start(forged, 'forged').stderr, /do not match the reviewed baseline/);
  assert(!existsSync(join(project, '.polyforge/local/runs/forged.json')));
  assert.match(start({ ...inputs, feature: 'billing' }, 'wrong-feature').stderr, /do not match the reviewed baseline/);

  // A later, unrelated change must not prevent implementation of this approved contract.
  write('README.md', '# Unrelated project update\n');
  const evidence = { path: 'README.md', sha256: digest('# Unrelated project update\n') };
  const entries = [{ kind: 'ddl', id: 'role.metadata', status: 'deferred', owner: 'platform',
    trackingRef: 'schema/2', evidence: [evidence] }];
  const catalog = 'knowledge/readiness.json';
  write(catalog, json({ entries }));
  const current = commit('Advance the project');
  const admitted = start(inputs, 'implementation');
  assert.equal(admitted.status, 0, admitted.stderr);
  const checkpoint = JSON.parse(admitted.stdout);
  assert.equal(checkpoint.graphVersion, '0.1.16');
  assert.deepEqual(checkpoint.active, ['assess-spike-readiness']);
  assert.equal(checkpoint.initialContractBaseline.digest, initial_contract_baseline.digest);

  const opts = { project, runId: 'implementation' };
  const transition = (command, data, runId = opts.runId) => {
    const file = join(project, '.git', command + '.json');
    writeFileSync(file, json(data));
    const runTransition = () => invoke(command, '--run', runId, '--data', file);
    let result = runTransition();
    assert.equal(result.status, 0, result.stderr);
    const pending = JSON.parse(result.stdout);
    if (pending.status === 'awaiting-confirmation') {
      const [executable, ...confirm] = pending.terminal.confirm;
      const receipt = spawnSync(executable, confirm, { cwd: project, env, encoding: 'utf8', windowsHide: true });
      assert.equal(receipt.status, 0, receipt.stderr);
      result = runTransition();
      assert.equal(result.status, 0, result.stderr);
    }
    return JSON.parse(result.stdout);
  };
  const readiness = (runId, outcome, prerequisites = []) => {
    const nodeId = 'assess-spike-readiness';
    const report = { id: runId + '-readiness', version: '1', outcome, baseCommit: current,
      reason: 'Checked the required service on the pinned base', evidenceRefs: ['service-inventory'], prerequisites };
    if (runId === 'acceptance-pilot') report.measurements = { testsPassed: 3, testsFailed: { selfReview: 'author verdict' },
      preferredOfflineCandidate: 'author choice', rawLog: 'private narrative' };
    const source = { project, runId };
    const artifacts = { spike_readiness: { version: '1', value: report } };
    const threadKeys = ['T3CODE_THREAD_ID', 'CODEX_THREAD_ID'];
    const saved = threadKeys.map(key => env[key]);
    try {
      for (const key of threadKeys) env[key] = 'fixture-readiness-author';
      transition('submit', { nodeId, actor: 'fixture-pe', session: 'readiness', artifacts,
        selfReviews: selfReviewRounds(source, nodeId, artifacts) }, runId);
      if (runId === 'acceptance-pilot') {
        const brief = invoke('review-brief', '--run', runId, '--node', nodeId, '--extract', 'measurements');
        assert.equal(brief.status, 0, brief.stderr);
        assert.deepEqual(JSON.parse(brief.stdout).measurements, [{ kind: 'spike_readiness', version: '1', facts: { testsPassed: 3 } }]);
        assert.doesNotMatch(brief.stdout, /private narrative|author choice|author verdict/);
      }
      for (const key of threadKeys) env[key] = 'fixture-readiness-reviewer';
      transition('review', { nodeId, actor: 'fixture-cto', session: 'readiness-review', isolationEvidence: 'Separate review execution',
        outcome: 'approve', rationale: 'Current readiness is supported by the cited observations.',
        evidence: supervisorEvidence(source, nodeId) }, runId);
    } finally {
      threadKeys.forEach((key, i) => {
        if (saved[i] === undefined) delete env[key];
        else env[key] = saved[i];
      });
    }
    const proposal = { nodeId: 'spike-readiness-route', actor: 'fixture-pe', session: 'readiness-route',
      rationale: 'Matches the recorded observation', evidence: ['routing_evidence'],
      supportingEvidence: { routing_evidence: { ref: runId + '/spike_readiness' } } };
    if (outcome === 'blocked') {
      const file = join(project, '.git', 'bad-route.json');
      writeFileSync(file, json({ ...proposal, outcome: 'ready' }));
      assert.match(invoke('decide', '--run', runId, '--data', file).stderr, /match the recorded spike readiness/);
    }
    return transition('decide', { ...proposal, outcome }, runId);
  };
  const blocker = { capabilityId: 'platform-transaction', owner: 'platform', trackingRef: 'work/platform-transaction',
    acceptance: 'The real transaction service passes the integration check', status: 'missing' };
  const billing = run(approved, '--contract', pins[1].contractId, '--for', 'implementation');
  assert.equal(billing.status, 0, billing.stderr);
  for (const [runId, contractInputs] of [['blocked-orders', inputs], ['blocked-billing', JSON.parse(billing.stdout)]]) {
    assert.equal(start(contractInputs, runId).status, 0);
    const held = readiness(runId, 'blocked', [blocker]);
    assert.deepEqual(held.active, []);
    assert.equal(held.ends[0].output, 'spike_prerequisites_blocked');
    assert.equal(held.artifacts.spike_readiness.value.prerequisites[0].trackingRef, blocker.trackingRef);
    assert.equal(held.artifacts.spike_plan, undefined);
    assert.equal(held.artifacts.spike_conclusion, undefined);
    const hook = invoke('hook', '--run', runId);
    assert.equal(hook.status, 0, hook.stderr);
    assert.deepEqual(JSON.parse(hook.stdout).spikeReadiness, held.artifacts.spike_readiness.value);
  }
  const planned = readiness(opts.runId, 'skip');
  assert.deepEqual(planned.active, ['plan-tickets']);
  const next = invoke('next', '--run', opts.runId);
  assert.equal(next.status, 0, next.stderr);
  assert.match(JSON.parse(next.stdout).instructions[0].purpose, /Assign each ticket to a local developer/);
  assert.doesNotMatch(JSON.parse(next.stdout).instructions[0].purpose, /capacityCriteria/);
  const checkpointPath = join(project, '.polyforge/local/runs/implementation.json');
  const existing = readFileSync(checkpointPath);
  const projectReadiness = { version: 1, baseCommit: current, catalog: { path: catalog, sha256: digest(json({ entries })) }, entries };
  const pilotInputs = { ...inputs, ticketAcceptance: { version: 1 }, projectReadiness, implementationPrerequisites: [], confirmationReplay: true };
  assert.match(start({ ...pilotInputs, projectReadiness: { ...projectReadiness, entries: [] } }, 'wrong-catalog').stderr, /committed catalog/);
  assert.match(start(pilotInputs, 'wrong-pilot-version', 'implementation', 'manual', '0.1.12').stderr, /requires implementation@0.1.13/);
  const pilot = start(pilotInputs, 'acceptance-pilot');
  assert.equal(pilot.status, 0, pilot.stderr);
  readiness('acceptance-pilot', 'skip');
  const pilotNext = invoke('next', '--run', 'acceptance-pilot');
  assert.equal(pilotNext.status, 0, pilotNext.stderr);
  assert.match(JSON.parse(pilotNext.stdout).instructions[0].purpose, /capacityCriteria/);
  assert.doesNotMatch(JSON.parse(pilotNext.stdout).instructions[0].purpose, /focusedCheck/);
  const selfReviewPilot = { ...pilotInputs, ticketAcceptance: { version: 2 } };
  assert.match(start(selfReviewPilot, 'old-self-review', 'implementation', 'manual', '0.1.13').stderr, /pilot requires 0.1.14/);
  const newStart = start(selfReviewPilot, 'self-review-pilot');
  assert.equal(newStart.status, 0, newStart.stderr);
  readiness('self-review-pilot', 'skip');
  const newNext = invoke('next', '--run', 'self-review-pilot');
  assert.equal(newNext.status, 0, newNext.stderr);
  assert.match(JSON.parse(newNext.stdout).instructions[0].purpose, /focusedCheck/);
  const brief = invoke('status-brief', '--run', 'acceptance-pilot', '--target', 'HEAD');
  assert.equal(brief.status, 0, brief.stderr);
  assert.equal(JSON.parse(brief.stdout).drift.behind, 0);
  const pilotRun = 'acceptance-pilot', planNode = 'plan-tickets';
  const ticket = { id: 'T', assignee: 'dev', acceptanceCheck: 'check the offline behavior', contract_pins: inputs.contract_pins,
    requires: [], blockedPrerequisites: [], capacityCriteria: [], blockedBy: [], likelyFiles: [] };
  const artifacts = { technical_tickets: { version: '1', value: { id: 'pilot-plan', version: '1', baseCommit: current,
    catalogPath: catalog, criteria: [], tickets: [ticket] } } };
  const pilotOpts = { project, runId: pilotRun };
  transition('submit', { nodeId: planNode, actor: 'planner', session: 'plan-session', artifacts,
    selfReviews: selfReviewRounds(pilotOpts, planNode, artifacts) }, pilotRun);
  const reviewFile = join(project, '.git', 'owner-review.json');
  writeFileSync(reviewFile, json({ nodeId: planNode, outcome: 'approve', session: 'review-session',
    isolationEvidence: 'Independent execution', rationale: 'Checked dependencies and evidence', evidence: supervisorEvidence(pilotOpts, planNode) }));
  const offer = invoke('review', '--run', pilotRun, '--data', reviewFile);
  assert.equal(offer.status, 0, offer.stderr);
  const code = JSON.parse(offer.stdout).confirm.split(' ').at(-1);
  for (let retry = 0; retry < 2; retry++) {
    const result = invoke('confirm-apply', '--run', pilotRun, '--code', code);
    assert.equal(result.status, 0, result.stderr);
  }
  const reviewState = JSON.parse(invoke('status', '--run', pilotRun).stdout);
  assert.deepEqual(reviewState.active, ['build-tickets']);
  const runsFile = join(project, '.git', 'runs.json');
  writeFileSync(runsFile, json({ runs: [{ runId: pilotRun }, { runId: 'not-started' }] }));
  const preview = invoke('delivery', '--data', runsFile);
  assert.equal(preview.status, 0, preview.stderr);
  const [ready, missing] = JSON.parse(preview.stdout);
  assert.equal(ready.action, 'inspect', JSON.stringify(ready));
  assert.deepEqual(ready.jobs.map(j => [j.phase,j.ticketId,j.status]), [['develop','T','preview']]);
  assert.equal(missing.action, 'error');
  assert.deepEqual(reviewState.reviews.filter(r => r.nodeId === planNode).map(r => r.session), ['review-session']);
  assert.deepEqual(readFileSync(checkpointPath), existing);

  for (const [outcome, role] of [['pe', 'principal-engineer'], ['product', 'product-owner']]) {
    const runId = 'return-' + outcome;
    const source = { project, runId };
    const step = (command, data) => transition(command, data, runId);
    assert.equal(start(inputs, runId).status, 0);
    const ready = readiness(runId, 'ready', [{ ...blocker, status: 'verified', evidenceRefs: ['integration/result'] }]);
    assert.deepEqual(ready.active, ['inspect-spike']);
    let routed;
    for (const [task, kind, value, gate, route] of [
      ['inspect-spike', 'spike_plan', { required: true, hypothesis: 'Can read the base', threshold: 'Read succeeds', budgetMinutes: 15, baseCommit: current, probes: ['Read base'] }, 'spike-route', 'required'],
      ['run-spike', 'spike_conclusion', { outcome, elapsedMinutes: 3, probesRun: 1, observation: 'Read failed', executionRef: 'probe-1' }, 'spike-result', outcome],
    ]) {
      if (task === 'run-spike') {
        const { purpose } = JSON.parse(invoke('next', '--run', runId).stdout).instructions[0];
        assert.match(purpose, /isolated worktree.*execution reference.*elapsedMinutes.*probesRun/);
        assert.doesNotMatch(purpose, /child issue|heartbeat/);
      }
      const artifacts = { [kind]: { version: '1', value } };
      if (task === 'run-spike' && outcome === 'pe') {
        const invalid = join(project,'.git','invalid-spike.json');
        writeFileSync(invalid,json({nodeId:task,actor:'author',session:task,artifacts}));
        assert.match(invoke('submit','--run',runId,'--data',invalid).stderr,/distinct developer/);
      }
      const actor = task === 'run-spike' ? 'developer' : 'author';
      const submitted = step('submit', { nodeId: task, actor, session: task, artifacts });
      assert.deepEqual(submitted.active, [gate]);
      routed = step('decide', { nodeId: gate, actor: 'fixture-pe', session: 'decision', outcome: route,
        rationale: 'Matches the reviewed result', evidence: ['routing_evidence'], supportingEvidence: { routing_evidence: { ref: task + '/' + kind } } });
    }
    const receiver = 'receive-' + outcome + '-return';
    assert.deepEqual(routed.active, [receiver]);
    assert.deepEqual(routed.ends, []);
    const instruction = JSON.parse(invoke('next', '--run', runId).stdout).instructions[0];
    assert.equal(instruction.role, role);
    const receipt = { id: 'receipt-' + runId, version: '1', sourceRunId: runId, sourceDecisionId: routed.decisions.at(-1).id, outcome,
      ownerId: 'receiver', trackingRef: 'work/' + runId, nextAction: 'Obtain the reviewed base', resumeWhen: 'Verified schema is available',
      dependencies: [{ ref: 'work/shared-schema', owner: 'schema-owner', needed: 'Reviewed base DDL' }], evidenceRefs: [runId + '/run-spike/spike_conclusion'] };
    const submit = value => {
      const artifacts = { spike_return_receipt: { version: '1', value } };
      return { nodeId: receiver, actor: 'receiver', session: 'receipt', artifacts, selfReviews: selfReviewRounds(source, receiver, artifacts) };
    };
    for (const replacement of [{ sourceDecisionId: 'stale' }, { ownerId: 'someone-else' }, { dependencies: [] }]) {
      const file = join(project, '.git', 'invalid-receipt.json');
      writeFileSync(file, json(submit({ ...receipt, ...replacement })));
      assert.notEqual(invoke('submit', '--run', runId, '--data', file).status, 0);
    }
    env.T3CODE_THREAD_ID = 'fixture-receiver';
    env.CODEX_THREAD_ID = 'fixture-receiver-execution';
    step('submit', submit(receipt));
    env.T3CODE_THREAD_ID = 'fixture-independent-supervisor';
    env.CODEX_THREAD_ID = 'fixture-independent-supervisor-execution';
    const done = step('review', { nodeId: receiver, actor: 'receipt-supervisor', session: 'receipt-review',
      isolationEvidence: 'Separate reviewer', outcome: 'approve', rationale: 'Owner and follow-up evidence match the decision.',
      evidence: supervisorEvidence(source, receiver) });
    assert.deepEqual(done.ends, [{ nodeId: 'return-to-' + outcome, output: 'return_to_' + outcome }]);
    assert.deepEqual(JSON.parse(invoke('hook', '--run', runId).stdout).spikeReturn, done.spikeReturn);
    assert.equal(done.spikeReturn.trackingRef, receipt.trackingRef);
    assert.deepEqual(JSON.parse(invoke('recover', '--run', runId).stdout).artifacts.spike_return_receipt.value, receipt);
  }

  // Exercise a second, independently authorized run against the same reviewed fixture.
  const operator = mkdtempSync(join(tmpdir(), 'polyforge-test-operator-'));
  t.after(() => rmSync(operator, { recursive: true, force: true }));
  const keys = [['observer', 'attestor', 'evidence-attestor'], ['cto', 'agent', 'cto-caio'],
    ['pe', 'agent', 'principal-engineer']].map(([id, kind, role]) => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    writeFileSync(join(operator, id), privateKey.export({ format: 'pem', type: 'pkcs8' }));
    return { id, kind, roles: [role], publicKey: publicKey.export({ format: 'pem', type: 'spki' }) };
  });
  env.POLYFORGE_AUTHORITY = join(operator, 'authority.json');
  writeFileSync(env.POLYFORGE_AUTHORITY, json({ project, starter: { id: 'operator', roles: ['human-owner'], modes: ['assisted'] }, keys }));
  for (const version of ['0.1.11', '0.1.12', '0.1.15', '0.1.16']) {
    const lean = version === '0.1.16';
    const published = lean || version === '0.1.15';
    if (published) writeFileSync(join(project, '.git', 'published.json'), json({ ...publicationInputs, contract_merge_receipt: formalReceipt }));
    const signedRun = { project, runId: 'assisted-' + version };
    const common = ['--run', signedRun.runId];
    const args = ['--stack', 'adlc', '--graph', 'implementation', '--version', version, '--mode', 'assisted',
      '--inputs', join(project, '.git', published ? 'published.json' : 'assisted.json'), ...common];
    const data = join(operator, 'proposal.json');
    const success = (...command) => {
      const result = invoke(...command);
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout);
    };
    const attest = claims => {
      writeFileSync(data, json(claims));
      const proof = success('sign-start', ...args, '--data', data, '--key', join(operator, 'observer'), '--key-id', 'observer');
      writeFileSync(data, json(proof));
    };
    if (published) {
      attest({ currentContracts: true, publicationVerified: true });
    } else {
      assert.match(invoke('start', ...args).stderr, /attested current contracts and a reviewed initial baseline/);
      attest({ currentContracts: true, publicationVerified: true });
      assert.match(invoke('start', ...args, '--attestation', data).stderr, /reviewed initial baseline/);
      attest({ currentContracts: true, initialBaselineReviewed: true });
    }
    assert.equal(success('start', ...args, '--attestation', data).mode, 'assisted');
    const signed = (command, payload) => {
      writeFileSync(data, json(payload));
      const preview = success('preview-decision', ...common, '--data', data);
      assert.ok(preview.summary && preview.details && preview.brief.choices.length);
      assert.equal(preview.signature, undefined);
      const authority = success('sign-decision', ...common, '--data', data,
        '--key', join(operator, payload.actor), '--key-id', payload.actor);
      writeFileSync(data, json({ ...payload, authority }));
      return success(command, ...common, '--data', data);
    };
    const steps = published ? [
      ['assess-spike-readiness', 'spike_readiness', { id: 'assessment', version: '1', outcome: 'ready', baseCommit: current,
        reason: 'Verify isolated checkout', evidenceRefs: ['service-inventory'], prerequisites: [] },
        'pe', 'cto', 'spike-readiness-route', 'ready'],
      ['inspect-spike', 'spike_plan', { required: true, hypothesis: 'Can read base', threshold: 'Read succeeds',
        budgetMinutes: 15, baseCommit: current,
        ...(!lean && { testGap: 'Needs isolated checkout', decisionImpact: 'Choose fallback', stopWhen: 'First read' }), probes: ['Read base'] }, 'pe', 'cto', 'spike-route', 'required'],
      ['run-spike', 'spike_conclusion', { outcome: 'pass', elapsedMinutes: 3, probesRun: 1, observation: 'Read succeeded', executionRef: 'probe-2' },
        'developer', 'pe', 'spike-result', 'pass'],
      ['plan-tickets', 'technical_tickets', { id: 'published-plan', version: '1', tickets: [ticket] },
        'planner', 'cto', 'build-tickets']
    ] : [
      ['inspect-spike', 'spike_plan', { required: true, hypothesis: 'Stable ordering', threshold: 'All fixtures agree', budgetMinutes: 15 },
        'pe', 'cto', 'spike-route', 'required'],
      ['run-spike', 'spike_conclusion', { outcome: 'pass', evidence: ['fixture comparison'] }, 'developer', 'pe', 'spike-result', 'pass'],
    ];
    const assertLocal = expected => {
      const { id, purpose } = success('next', ...common).instructions[0];
      assert.equal(id, expected);
      assert.doesNotMatch(purpose, /Paperclip|child issue|heartbeat/i);
      assert.match(purpose, {
        'run-spike': /isolated worktree.*execution reference.*elapsedMinutes.*probesRun/,
        'plan-tickets': /local developer.*contract pins.*blocking dependencies/,
        'build-tickets': /isolated worktree.*failing test.*red and green commits.*developer execution reference/
      }[id]);
    };
    for (const [task, kind, value, author, reviewer, gate, outcome] of steps) {
      if (published && ['run-spike', 'plan-tickets'].includes(task)) assertLocal(task);
      const artifacts = { [kind]: { version: '1', value } };
      const direct = lean && ['inspect-spike', 'run-spike'].includes(task);
      writeFileSync(data, json({ nodeId: task, actor: author, session: task, artifacts,
        ...(!direct && { selfReviews: selfReviewRounds(signedRun, task, artifacts) }) }));
      const submitted = success('submit', ...common, '--data', data);
      if (direct) {
        assert.deepEqual(submitted.active, [gate]);
      } else {
        const review = { nodeId: task, actor: reviewer, session: 'review-' + task, isolationEvidence: 'Separate reviewer session',
          outcome: 'approve', rationale: 'Compared the exact artifact with the agreed threshold.', evidence: supervisorEvidence(signedRun, task) };
        writeFileSync(data, json(review));
        assert.match(invoke('review', ...common, '--data', data).stderr, /supervisor signature/);
        assert.deepEqual(signed('review', review).active, [gate]);
      }
      if (task === 'plan-tickets') continue;
      const routed = signed('decide', { nodeId: gate, actor: 'pe', session: 'route-' + task, outcome,
        rationale: 'Matches the reviewed artifact.', evidence: ['routing_evidence'],
        supportingEvidence: { routing_evidence: { ref: task + '/' + kind } } });
      assert.deepEqual(routed.active, [{ 'spike-readiness-route': 'inspect-spike', 'spike-route': 'run-spike', 'spike-result': 'plan-tickets' }[gate]]);
    }
    if (published) assertLocal('build-tickets');
    assert.equal(success('recover', ...common).reviews.length, lean ? 2 : steps.length);
  }
  delete env.POLYFORGE_AUTHORITY;

  write(firstFolder + '/' + spec, '# Uncommitted change\n');
  assert.match(start(inputs, 'dirty').stderr, /baseline drift/);
  assert.match(invoke('next', '--run', 'implementation').stderr, /baseline drift/);
  assert.match(invoke('recover', '--run', 'implementation').stderr, /baseline drift/);
  git('restore', '--', firstFolder + '/' + spec);
  assert.equal(invoke('next', '--run', 'implementation').status, 0);
  git('update-index', '--assume-unchanged', '--', firstFolder + '/' + spec);
  write(firstFolder + '/' + spec, '# Hidden uncommitted change\n');
  assert.match(invoke('hook', '--run', 'implementation').stderr, /baseline drift/);
  git('update-index', '--no-assume-unchanged', '--', firstFolder + '/' + spec);
  git('restore', '--', firstFolder + '/' + spec);

  write(root + '/INDEX.json', json(contracts.map((entry, i) => i ? entry : { ...entry, status: 'withdrawn' })));
  commit('Withdraw the orders contract');
  assert.match(start(inputs, 'withdrawn').stderr, /no longer active/);
  git('checkout', '--quiet', '--detach', current);

  write(firstFolder + '/' + prd, '# Unreviewed change\n');
  const changed = commit('Change a locked file');
  assert.match(run(changed).stderr, /Baseline digest mismatch.*prd\.md/);
  assert.match(start(inputs, 'changed').stderr, /baseline drift/);
  write(firstFolder + '/' + prd, docs[0][1]);
  write(firstFolder + '/product/unlocked.md', '# Extra file\n');
  assert.match(run(commit('Add a file outside the lock')).stderr, /Lock file list differs/);
  const stillApproved = run(approved, '--contract', pins[0].contractId);
  assert.equal(stillApproved.status, 0, stillApproved.stderr);
  assert.deepEqual(JSON.parse(stillApproved.stdout), {
    baseline: { id: baseline.id, revisionId: '1', commit: approved },
    contract_pins: pins.slice(0, 1),
    feature: 'orders',
    versioned_requirement: { id: pins[0].contractId, version: approved },
  });
});

test('imports owner-signed local revisions and preserves a neighboring initial-baseline run', t => {
  const { project, git, write, approved, root, contracts, spec } = reviewedBaselineFixture(t);
  const [orders, billing] = contracts;
  const owner = mkdtempSync(join(tmpdir(), 'polyforge-contract-owner-'));
  t.after(() => rmSync(owner, { recursive: true, force: true }));
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const key = join(owner, 'owner.pem');
  writeFileSync(key, privateKey.export({ format: 'pem', type: 'pkcs8' }));
  const authority = join(owner, 'authority.json');
  const trustedKey = { id: 'owner', kind: 'human', roles: ['human-owner'], publicKey: publicKey.export({ format: 'pem', type: 'spki' }) };
  const configure = value => writeFileSync(authority, json({ project, keys: [value] }));
  configure(trustedKey);
  const env = { ...process.env, POLYFORGE_CONTRACT_AUTHORITY: authority };
  for (const name of ['POLYFORGE_AUTHORITY', 'POLYFORGE_RUN_ID', 'PAPERCLIP_RUN_ID', 'PAPERCLIP_TASK_ID']) delete env[name];
  const bin = fileURLToPath(new URL('../bin/polyforge.mjs', import.meta.url));
  const invoke = (...args) => spawnSync(process.execPath, [bin, ...args, '--project', project],
    { cwd: project, env, encoding: 'utf8', windowsHide: true });
  const success = (...args) => {
    const result = invoke(...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  success('init', '--scope', 'project', '--stacks', 'adlc', '--default-mode', 'manual', '--no-hooks');
  const commitContracts = message => {
    git('add', '--', root);
    git('-c', 'user.name=Owner', '-c', 'user.email=owner@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  const start = (runId, inputs, mode = 'manual') => {
    const file = join(project, '.git', runId + '.json');
    writeFileSync(file, json(inputs));
    return invoke('start', '--stack', 'adlc', '--graph', 'implementation', '--mode', mode, '--inputs', file, '--run', runId);
  };
  for (const entry of contracts) {
    const inputs = success('import-baseline', '--commit', approved, '--contract', entry.contractId, '--for', 'implementation');
    const run = start(entry.contractId, inputs);
    assert.equal(run.status, 0, run.stderr);
  }
  const baselineFile = join(project, root, 'initial-baseline.json');
  const baselineBytes = readFileSync(baselineFile);
  const unaffectedRunFile = join(project, '.polyforge/local/runs', billing.contractId + '.json');
  const unaffectedBytes = readFileSync(unaffectedRunFile);

  const directory = root + '/local-revisions/' + orders.contractId;
  const source = directory + '/independent-review.md';
  const file = root + '/' + orders.folder + '/' + spec;
  const lockPath = root + '/' + orders.folder + '/contract.lock.json';
  const makeDraft = (revisionId, predecessor, contents) => {
    const review = 'Independent reviewer checked the exact technical change for ' + revisionId + '.\n';
    write(source, review);
    write(file, contents);
    const record = { kind: 'local-contract-revision', id: 'orders-revision', revisionId, contractId: orders.contractId,
      baselineCommit: approved, supersedes: predecessor, summary: 'Clarify the exact response rule', sources: [{ path: source, sha256: digest(review) }] };
    write(directory + '/revision.json', json(record));
    const lock = JSON.parse(readFileSync(join(project, lockPath)));
    lock.supersedes = predecessor;
    lock.files.find(row => row.path === spec).digest = digest(contents);
    lock.approvalManifest = { id: record.id, revisionId, digest: digest(json(record)) };
    write(lockPath, json(lock));
    return commitContracts('Draft ' + revisionId);
  };
  const selection = sha => ['--commit', sha, '--contract', orders.contractId];
  const signArgs = sha => ['sign-contract-revision', ...selection(sha), '--key', key, '--key-id', 'owner'];
  const approve = draft => {
    write(directory + '/approval.json', json(success(...signArgs(draft))));
    return commitContracts('Record owner approval');
  };
  const draft = makeDraft('r2', approved, '# Reviewed S07 revision\n');
  assert.match(invoke('import-baseline', ...selection(draft), '--for', 'implementation').stderr, /Baseline digest mismatch/);
  assert.match(invoke('import-contract-revision', ...selection(draft)).stderr, /approval\.json/);
  configure({ ...trustedKey, kind: 'agent' });
  assert.match(invoke(...signArgs(draft)).stderr, /authorized human-owner/);
  configure(trustedKey);
  const second = approve(draft);
  const inputs = success('import-contract-revision', ...selection(second));
  assert.equal(inputs.local_contract_revision.supersedes, approved);
  assert.equal(inputs.contract_merge_receipt.source, 'local-contract-revision');
  assert.deepEqual(inputs.contract_pins.map(pin => pin.commit), [second, second]);
  const denied = start('forged', { ...inputs, local_contract_revision: { ...inputs.local_contract_revision, supersedes: second } });
  assert.match(denied.stderr, /inputs do not match the approved local contract revision/);
  assert.equal(existsSync(join(project, '.polyforge/local/runs/forged.json')), false);

  const run = start('orders-r2', inputs);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout).localContractRevision.revisionId, 'r2');
  const beginAssisted = () => {
    const result = start('assisted-r2', inputs, 'assisted');
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const proposal = beginAssisted();
  assert.equal(proposal.status, 'awaiting-confirmation');
  assert.deepEqual(proposal.proposal.claims.reviewedRevision, inputs.local_contract_revision);
  recordConfirmation(readPendingConfirmation(project, proposal.confirm.split(' ').at(-1)), 'confirm');
  assert.equal(beginAssisted().approvalMode, 'harness');
  assert.equal(success('recover', '--run', 'assisted-r2').localContractRevision.commit, second);
  const brief = success('status-brief', '--run', 'orders-r2', '--target', 'HEAD');
  assert.equal(brief.action, 'inspect');
  assert.equal(brief.drift.base, second);
  assert.deepEqual(success('hook', '--run', 'orders-r2').active, ['assess-spike-readiness']);
  assert.equal(success('recover', '--run', 'orders-r2').localContractRevision.commit, second);
  assert.equal(success('hook', '--run', billing.contractId).action, 'inspect');
  assert.deepEqual(readFileSync(unaffectedRunFile), unaffectedBytes);
  assert.deepEqual(readFileSync(baselineFile), baselineBytes);
  assert.match(invoke('next', '--run', orders.contractId).stderr, /baseline drift/);

  write(file, '# Unapproved working-tree edit\n');
  const held = success('status-brief', '--run', 'orders-r2');
  assert.equal(held.action, 'wait-baseline');
  assert.deepEqual(held.routes, []);
  assert.match(held.reason, /revision drift/);
  assert.match(invoke('next', '--run', 'orders-r2').stderr, /revision drift/);
  git('restore', '--', file);
  const wrongParent = makeDraft('r3', approved, '# Unapproved replacement chain\n');
  assert.match(invoke(...signArgs(wrongParent)).stderr, /supersede the current approved revision/);
  git('checkout', '--quiet', '--detach', second);
  const thirdDraft = makeDraft('r3', second, '# Reviewed follow-up\n');
  assert.match(invoke('import-contract-revision', ...selection(thirdDraft)).stderr, /Invalid owner signature/);
  const third = approve(thirdDraft);
  const thirdInputs = success('import-contract-revision', ...selection(third));
  assert.equal(thirdInputs.local_contract_revision.supersedes, second);
  assert.match(invoke('import-contract-revision', ...selection(second)).stderr, /revision drift/);
  assert.match(invoke('next', '--run', 'orders-r2').stderr, /revision drift/);
  const fresh = start('orders-r3', thirdInputs);
  assert.equal(fresh.status, 0, fresh.stderr);
  assert.equal(success('hook', '--run', billing.contractId).action, 'inspect');
  assert.deepEqual(readFileSync(unaffectedRunFile), unaffectedBytes);
  assert.deepEqual(readFileSync(baselineFile), baselineBytes);
});
