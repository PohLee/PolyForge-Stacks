import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { selfReviewRounds } from './review-evidence-fixture.mjs';

function fixture(t, harness) {
  const project = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'polyforge native hook ')));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const config = path.join(project, 'claude-home');
  mkdirSync(config);
  const env = {
    ...process.env,
    CLAUDE_CONFIG_DIR: config,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    POLYFORGE_AUTHORITY: path.join(project, 'authority.json'),
  };
  for (const key of ['CLAUDECODE', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'POLYFORGE_RUN_ID',
    'PAPERCLIP_RUN_ID', 'PAPERCLIP_TASK_ID']) delete env[key];

  const invoke = (bin, args, environment = env) => {
    const processResult = spawnSync(bin, args, { cwd: project, env: environment,
      encoding: 'utf8', input: '', timeout: 25000, windowsHide: true });
    if (processResult.error) throw processResult.error;
    assert.equal(processResult.status, 0, processResult.stderr);
    return processResult.stdout;
  };
  const entry = fileURLToPath(new URL('../bin/polyforge.mjs', import.meta.url));
  const polyforge = (...args) => invoke(process.execPath, [entry, ...args, '--project', project]);
  const write = (name, data) => writeFileSync(path.join(project, name), JSON.stringify(data));

  invoke('git', ['init', '--quiet']);
  polyforge('init', '--scope', 'project', '--stacks', 'adlc', '--harnesses', harness, '--hooks');
  write('authority.json', { project, starter: { id: 'owner', roles: ['human-owner'], modes: ['manual'] }, keys: [] });
  const request = { id: 'hook-request', version: '1' };
  write('inputs.json', { source_request: request });
  const memory = 'Release notes are verified against the approved rollout plan.';
  writeFileSync(path.join(project, 'knowledge/intents/overview.md'), memory);
  polyforge('start', '--stack', 'adlc', '--graph', 'request-triage', '--mode', 'manual',
    '--inputs', 'inputs.json', '--run', 'native-hook');
  return { project, env, invoke, polyforge, write, request, memory };
}

test('Claude Code SessionStart receives the installed PolyForge route and project context', (t) => {
  const { project, env, invoke, polyforge, write, request, memory } = fixture(t, 'claude');
  const session = (name, environment = env) => {
    const log = path.join(project, `${name}.log`);
    invoke(env.POLYFORGE_CLAUDE_BIN || 'claude', ['--init-only', '--setting-sources', 'project',
      '--debug-file', log], environment);
    const lines = readFileSync(log, 'utf8').split(/\r?\n/);
    assert(lines.some((line) => line.includes('Hook SessionStart') && line.includes('provided additionalContext')));
    const prefix = 'Hooks: Parsed initial response: ';
    const payload = lines.find((line) => line.includes(prefix) && line.includes('PolyForge route:'));
    assert(payload, 'Claude Code must observe PolyForge output from its native hook');
    const { hookEventName, additionalContext } = JSON.parse(payload.split(prefix)[1]).hookSpecificOutput;
    assert.equal(hookEventName, 'SessionStart');
    return additionalContext;
  };
  const summary = (context) => JSON.parse(context.split('\n').at(-1));

  const before = polyforge('status', '--run', 'native-hook');
  const dispatch = summary(session('dispatch'));
  assert.deepEqual(dispatch.routes, [{ nodeId: 'assess-request', action: 'dispatch' }]);
  assert.equal(dispatch.projectMemory.sources[0].content, memory);
  assert.equal(polyforge('status', '--run', 'native-hook'), before);

  const { release } = JSON.parse(readFileSync(path.join(project, '.agents/polyforge/stack.lock.json')));
  const opts = { project, runId: 'native-hook', releaseRoot: path.join(project, '.agents/polyforge/releases', release) };
  const art = (value) => ({ version: '1', value });
  const lookup = { result: 'none', sourceRef: 'search' };
  const artifacts = {
    triage_report: art({ id: 'report', version: '1', requestRefs: [request], category: 'bug', surface: 'issue',
      disposition: 'needs-info', reason: 'Reproduction is missing', questions: ['Which screen?'],
      duplicateCheck: lookup, priorDecisionCheck: lookup, claimCheck: { result: 'confirmed', sourceRef: 'request' } }),
    request_brief: art({ id: 'brief', version: '1', sourceRef: request.id, literalAsk: 'Fix export',
      underlyingProblem: 'Export fails', affectedUser: 'reader', desiredOutcome: 'Read exported rows',
      acceptanceBoundary: 'Export completes', owner: 'owner', mustHaves: [], hardConstraints: [],
      exclusions: [], unknowns: [], problemStatus: 'confirmed' }),
    grill_record: art({ itemId: request.id, itemVersion: request.version, sentAt: '2026-01-01', asOf: '2026-01-02',
      humanQuestions: [], factualAnswers: [], status: 'answered' }),
  };
  write('submit.json', { nodeId: 'assess-request', actor: 'author', session: 'author-session', artifacts,
    selfReviews: selfReviewRounds(opts, 'assess-request', artifacts) });
  polyforge('submit', '--run', 'native-hook', '--data', 'submit.json');
  const review = summary(session('review'));
  assert.deepEqual(review.routes, [{ nodeId: 'assess-request', action: 'review' }]);
  assert.equal(review.projectMemory, undefined);
  assert.match(session('host', { ...env, PAPERCLIP_RUN_ID: 'assigned' }), /PolyForge route: host\./);
});

test('Codex SessionStart includes the installed hook context in the model request', async (t) => {
  const { project, env, memory } = fixture(t, 'codex');
  const requests = [];
  const server = createServer(async (request, response) => {
    const body = Buffer.concat(await Array.fromAsync(request)).toString('utf8');
    if (request.method === 'POST' && request.url.endsWith('/responses')) requests.push(body);
    response.writeHead(400, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { message: 'Offline hook fixture complete' } }));
  });
  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const args = ['exec', '--ephemeral', '--json', '--sandbox', 'read-only',
    // The test owns this disposable project and only runs the installed hook it generated.
    '--dangerously-bypass-hook-trust',
    '-c', `projects={${JSON.stringify(project)}={trust_level="trusted"}}`,
    '-c', 'model_provider="polyforge_fixture"',
    '-c', 'model_providers.polyforge_fixture.name="Local hook fixture"',
    '-c', `model_providers.polyforge_fixture.base_url="http://127.0.0.1:${server.address().port}/v1"`,
    '-c', 'model_providers.polyforge_fixture.wire_api="responses"',
    '-c', 'model_providers.polyforge_fixture.request_max_retries=0',
    '-c', 'model_providers.polyforge_fixture.stream_max_retries=0',
    '-m', 'gpt-5', 'Inspect the current workflow.'];
  const child = spawn(env.POLYFORGE_CODEX_BIN || 'codex', args, {
    cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  child.stderr.resume();
  const timeout = setTimeout(() => child.kill(), 25000);
  try {
    const [chunks, [exitCode]] = await Promise.all([Array.fromAsync(child.stdout), once(child, 'close')]);
    assert.equal(exitCode, 1);
    assert.match(Buffer.concat(chunks).toString('utf8'), /Offline hook fixture complete/);
    assert(requests.some((body) => body.includes(memory) && body.includes('PolyForge route: inspect') &&
      body.includes('native-hook') && body.includes('assess-request') && body.includes('dispatch')));
  } finally {
    clearTimeout(timeout);
  }
});
