import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { pack } from '../shared/adlc/index.mjs';
import { targetEntryVersion } from '../shared/adlc/product-method-contracts.mjs';
import { createAdlcHostApi } from '../shared/adlc/runtime/host-api.mjs';
import { cloudflareAuditRevision } from '../shared/adlc/runtime/engineering-principles.mjs';
import { councilSeats, opinionKind, publisher, councilReport, publishCouncilReview } from '../shared/adlc/runtime/code-council.mjs';
import { validatePortableCouncil } from '../runtime/code-council.mjs';
import { attestationSigningMessage, hook, startCouncil, status, submit } from '../runtime/engine.mjs';
import { projectPath } from '../runtime/project-path.mjs';

const pr = { repository: 'project/sample', pullNumber: 11, headSha: 'a'.repeat(40) };
const graph = pack.graphs.find(g => g.id === 'implementation' && g.version === '0.1.14');
const actor = name => ({ kind: 'agent', id: name, executionId: 'session-' + name,
  roles: [graph.nodes.find(n => n.id === name)?.role ?? 'lead-engineer'] });
const opinion = seat => ({ id: seat, version: '1', ...pr, seat, summary: 'Reviewed the complete diff',
  findings: ['src/service:42 handles retries'], score: 8, reviewer: { model: 'forged' } });
function gitHub() {
  const rows = [];
  let head = pr.headSha, loseResponse = true;
  return { rows, move: () => { head = 'b'.repeat(40); }, async request(method, path, data) {
    if (path === '') return { number: 11, state: 'open', head: { sha: head }, base: { repo: { full_name: pr.repository } } };
    if (method === 'GET') return path.includes('?') ? structuredClone(rows) : structuredClone(rows[0]);
    if (path === '/reviews') {
      assert.equal(rows.length, 0);
      rows.push({ id: 4, commit_id: data.commit_id, body: data.body, state: 'PENDING', html_url: 'https://github.com/project/sample/pull/11#pullrequestreview-4' });
      if (loseResponse) { loseResponse = false; throw new Error('Lost response'); }
    } else {
      assert.equal(path, '/reviews/4/events'); assert.equal(data.event, 'COMMENT');
      rows[0].state = 'COMMENTED';
    }
    return rows[0];
  } };
}
test('only new contracted implementation runs fan out after independent review and join before acceptance', () => {
  assert.equal(targetEntryVersion(pack,'implementation',{contract_merge_receipt:{}}),graph.version);
  const outgoing = (g, id) => g.edges.filter(e => e.from === id).map(e => e.to);
  const prior = pack.graphs.find(g => g.id === graph.id && g.version === '0.1.13');
  assert.deepEqual(outgoing(prior,'independent-implementation-review'),['implementation-gate']);
  assert.deepEqual(outgoing(graph,'independent-implementation-review'),councilSeats);
  for (const seat of councilSeats) {
    assert.deepEqual(outgoing(graph,seat),['code-council-join']);
    assert.ok(graph.nodes.find(n => n.id === seat).freshContextRequired);
  }
  assert.deepEqual(outgoing(graph,'code-council-join'),[publisher]);
  assert.deepEqual(outgoing(graph,publisher),['implementation-gate']);
});

test('host binds three actual executions, publishes on the pinned PR and recovers a lost write', async () => {
  const run = { id: 'run', graph, packId: 'adlc', input: {contract_pins:[]}, nodeStates: {} };
  function complete(id, kind, value, who) {
    const artifacts = [{ kind, id: value.id, version: value.version }], output = { adlcProductMethods: { [kind]: value } };
    run.nodeStates[id] = { status: 'completed', artifacts, output, attempts: [{ actor: who, artifacts, output }] };
  }
  complete('integrate-candidate','implementation_pr',{...pr,id:'pr',version:'1'},actor('lead'));
  run.nodeStates[publisher] = {status:'pending',attempts:[]};
  run.nodeStates['code-council-join'] = {status:'completed'};
  const gh = gitHub();
  const api = createAdlcHostApi({ engine: { getRun: async () => run, getReadyNodes: async () => [{id:publisher}], submitNode: async args => args },
    resolveActor: async x => x.claimedActor, runValidationDigest: () => 'fixture', services: {
      getCouncilExecution: async ({nodeId}) => ({model:'actual-' + nodeId,vendor:'vendor-' + nodeId}),
      codeCouncilRequest: async () => gh.request,
    } });
  function submit(id,kind,value,who = actor(id)) {
    const result = {status:'unaffected',finding:'Checked',evidenceRef:'diff'};
    const evidence = [{kind:'engineering-guardrails',subjectRefs:[{artifactId:value.id,version:value.version}],
      principles:[], noneReason:'Review only',cleanArchitecture:result,ddd:result,
      securityAudit:{mode:'reference',referenceRevision:cloudflareAuditRevision,evidenceRef:'diff'}}];
    return api.submitNode({ runId:run.id,nodeId:id,actor:who,payloads:{[kind]:value},
      artifacts:[{kind,id:value.id,version:value.version}], evidence });
  }
  const publish = () => submit(publisher,'code_council_publication',{id:'published',version:'1'});
  await assert.rejects(publish(),/three independently/);
  for (const seat of councilSeats) {
    const kind = opinionKind(seat), value = opinion(seat);
    await assert.rejects(submit(seat,kind,{...value,headSha:'b'.repeat(40)}),/exact PR/);
    await assert.rejects(submit(seat,kind,value,actor('lead')),/independently dispatched/);
    const out = await submit(seat,kind,value);
    const verified = out.output.adlcProductMethods[kind];
    assert.equal(verified.reviewer.model,'actual-' + seat);
    complete(seat,kind,verified,actor(seat));
  }
  await assert.rejects(publish(),/Lost response/);
  const out = await publish(), repeated = await publish();
  const receipt = out.output.adlcProductMethods.code_council_publication;
  assert.deepEqual(repeated.output,out.output);
  assert.equal(receipt.reviewId,4); assert.equal(gh.rows.length,1);
  assert.match(gh.rows[0].body, /^## PolyForge Juries implementation PR review/);
  for (const seat of councilSeats) assert.ok(gh.rows[0].body.includes('actual-' + seat));
  gh.move(); await assert.rejects(publish(),/different head/);
});

test('portable recovery rejects missing seat evidence and the reporter rejects reused executions', async () => {
  const members = councilSeats.map(seat => ({opinion:opinion(seat), reviewer:{agentId:seat, executionId:'same', vendor:seat, model:seat}}));
  assert.throws(() => councilReport('run',pr,members),/three independently/);
  assert.throws(() => validatePortableCouncil({artifacts:{implementation_pr:{value:pr}},completed:{[publisher]:{}},assignments:{}},null,'recover',{}), /operator to run polyforge juries-start/);
  members.forEach(m => { m.reviewer.executionId = m.reviewer.agentId; });
  const gh = gitHub(); gh.move();
  await assert.rejects(publishCouncilReview(pr,councilReport('run',pr,members),gh.request),/different head/);
  assert.equal(gh.rows.length,0);
});

test('standalone hook waits for an explicit start bound to the current PR and review attempt', t => {
  const project = projectPath(mkdtempSync(join(tmpdir(), 'polyforge-council-')));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const priorAuthority = process.env.POLYFORGE_AUTHORITY;
  t.after(() => {
    if (priorAuthority === undefined) delete process.env.POLYFORGE_AUTHORITY;
    else process.env.POLYFORGE_AUTHORITY = priorAuthority;
  });
  process.env.POLYFORGE_AUTHORITY = join(project, 'authority.json');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const keys = [{ id: 'observer', kind: 'attestor', roles: ['evidence-attestor'], publicKey: publicKey.export({ type: 'spki', format: 'pem' }) }];
  writeFileSync(process.env.POLYFORGE_AUTHORITY, JSON.stringify({ project, keys, models: councilSeats.map(seat => ({
    agentId: seat, model: seat, vendor: seat, seats: [seat]
  })) }));
  const dispatcher = fileURLToPath(new URL('../bin/polyforge.mjs', import.meta.url));
  execFileSync(process.execPath, [dispatcher, 'init', '--scope', 'project', '--project', project, '--stacks', 'adlc',
    '--harnesses', 'codex', '--hooks', '--default-mode', 'manual']);
  const installRoot = join(project, '.agents', 'polyforge');
  const releaseRoot = join(installRoot, 'releases', JSON.parse(readFileSync(join(installRoot, 'stack.lock.json'))).release);
  const opts = { project, releaseRoot, runId: 'manual-council' };
  const bytes = readFileSync(join(releaseRoot, 'dist', 'portable', 'adlc', 'definition.json'));
  const hash = data => createHash('sha256').update(data).digest('hex');
  const folder = join(project, '.polyforge', 'local', 'runs');
  mkdirSync(folder, { recursive: true });
  const checkpoint = { schemaVersion: 1, ...opts, releaseId: basename(releaseRoot), stack: 'adlc', packId: 'adlc',
    packVersion: JSON.parse(bytes).version, definitionDigest: hash(bytes), graphId: graph.id, graphVersion: graph.version,
    mode: 'assisted', active: councilSeats, inputs: { contract_pins: [] }, artifacts: { implementation_pr: { value: pr } },
    completed: { 'integrate-candidate': { attempt: 1 }, 'independent-implementation-review': { attempt: 1 } },
    revision: 10, events: [], ends: [], reviews: [], decisions: [], attempts: {}, assignments: {}, artifactHistory: [] };
  const file = join(folder, opts.runId + '.json');
  const save = state => writeFileSync(file, JSON.stringify({ ...state, checksum: hash(JSON.stringify(state)) }));
  save(checkpoint);
  const before = hook(opts);
  assert.ok(before.routes.every(route => route.action === 'wait-juries-start' && !route.subagent));
  assert.throws(() => validatePortableCouncil(checkpoint, { id: councilSeats[0] }, 'submit', {}), /operator to run/);
  assert.equal(status(opts).revision, 10);
  const request = 'PolyForge Juries ' + opts.runId;
  function prompt(message, extra = {}, env = {}) {
    return spawnSync(process.execPath, [join(installRoot, 'harness-hook.mjs'), 'codex'], {
      cwd: project, input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: message, ...extra }),
      encoding: 'utf8', env: { ...process.env, ...env },
    });
  }
  for (const ignored of [prompt('Can I start ' + request + '?'), prompt('PolyForge Juries'),
    prompt(request, { agent_id: 'child' }), prompt(request, {}, { PAPERCLIP_RUN_ID: 'host' })])
    assert.equal(ignored.status, 0, ignored.stderr);
  assert.match(prompt(request, {}, { POLYFORGE_RUN_ID: 'another-run' }).stderr, /different run/);
  assert.equal(status(opts).revision, 10);
  for (let i = 0; i < 2; i++) {
    const reply = prompt(request);
    assert.equal(reply.status, 0, reply.stderr);
    assert.equal(status(opts).revision, 11);
  }
  assert.equal(startCouncil(opts).revision, 11);
  const after = hook(opts);
  assert.deepEqual(after.routes.map(route => route.subagent.agentId), councilSeats);
  assert.ok(after.routes.every(route => route.action === 'dispatch' && route.subagent.readOnly));
  const { checksum, ...started } = JSON.parse(readFileSync(file));
  for (const update of [
    { artifacts: { implementation_pr: { value: { ...pr, headSha: 'b'.repeat(40) } } } },
    { completed: { ...started.completed, 'independent-implementation-review': { attempt: 2 } } },
  ]) {
    save({ ...started, ...update });
    assert.ok(hook(opts).routes.every(route => route.action === 'wait-juries-start'));
  }
  save(started);
  for (const seat of councilSeats) {
    const payload = { nodeId: seat, actor: seat, session: 'child-' + seat, model: seat,
      isolationEvidence: 'Separate child execution', artifacts: { [opinionKind(seat)]: { version: '1', value: opinion(seat) } },
      attestation: { keyId: 'observer', claims: { executionVerified: true } } };
    payload.attestation.signature = sign(null, Buffer.from(attestationSigningMessage(opts, payload)), privateKey).toString('base64');
    submit(opts, payload);
  }
  assert.deepEqual(hook(opts).routes.map(row => row.nodeId), [publisher]);
});
