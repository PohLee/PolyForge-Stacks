import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lookupCodeMemory } from '@polyforge/stacks/memory';
import { packs } from '../index.mjs';
import { hash, mapping, read, validate } from '../scripts/contract.mjs';
import { render, verify } from '../scripts/portable.mjs';
import { admissionRoute, checkAdmissionRoute } from '../shared/adlc/admission.mjs';
import { independentModels, selectReviewTeam } from '../shared/adlc/review-diversity.mjs';

const { files, lock } = render();
const approved = JSON.parse(read('shared/definitions.lock.json'));
const path = 'adlc/workflows/request-triage@0.2.2.md';

test('engineering methods publish the applicable memory adapters on both hosts', () => {
  const adlc = packs.find(pack => pack.id === 'adlc');
  for (const id of ['technical-design-review', 'engineering-delivery']) {
    const method = adlc.skills[id].content;
    assert.ok(files.get('adlc/skills/' + id + '.md').includes(method));
    assert.match(method, /codebase-memory-mcp/);
    assert.match(method, /trace_path/);
    assert.equal(method.includes('detect_changes'), id === 'engineering-delivery');
  }
});

test('optional memory queries use the connected project and fall back for uncovered work', async () => {
  const calls = [];
  const response = { content: [{ type: 'text', text: 'caller' }] };
  const request = { worktree: '/repo', operation: 'callers', symbol: 'module.fn' };
  const binding = {
    worktree: '/repo', adapter: 'codebase-memory-mcp', project: 'worktree-index', fresh: true,
    tools: ['trace_path', 'detect_changes'],
    async callTool(call) { calls.push(call); return response; },
  };
  assert.equal(await lookupCodeMemory(request), null);
  for (const change of [{ worktree: '/other' }, { fresh: false }, { tools: [] }, { project: '' },
    { adapter: 'unknown' }]) {
    assert.equal(await lookupCodeMemory(request, [{ ...binding, ...change }]), null);
  }
  assert.equal(calls.length, 0);
  assert.equal(await lookupCodeMemory(request, [binding]), response);
  assert.deepEqual(calls[0], { name: 'trace_path', arguments: { project: 'worktree-index',
    function_name: 'module.fn', direction: 'inbound', depth: 1, include_tests: true, limit: 20,
    max_output_tokens: 1200 } });
  const disconnected = { ...binding, async callTool() { throw new Error('disconnected'); } };
  const failed = { ...binding, async callTool() { return { isError: true }; } };
  assert.equal(await lookupCodeMemory(request, [disconnected, failed]), null);
  assert.equal(await lookupCodeMemory({ worktree: '/repo', operation: 'changeImpact' },
    [failed, binding]), response);
  assert.equal(calls.at(-1).name, 'detect_changes');
  assert.equal(calls.at(-1).arguments.project, binding.project);
});

test('both projections match the reviewed definitions without importing Core', () => {
  assert.deepEqual(packs.map(p => [p.id,p.version]), [['adlc','1.1.0'],['creative-team','1.0.1']]);
  verify(JSON.parse(JSON.stringify(packs)),files,approved);
  assert.match(files.get(path), /Stop|stop/);
  assert.match(files.get(path), /On "hold" → \*\*admission-held/);
  assert.match(files.get('adlc/policy.md'), /Never replay/);
  assert.match(files.get('adlc-creative/roles/design-director/instruction.md'), /Act as/);
  assert.match(files.get('adlc/skills/sandboxed-execution.md'), /Docker/);
});

test('test authors and reviewers receive the same CI method through roles and workflow guides', () => {
  const pack = packs.find(p => p.id === 'adlc');
  const id = 'test-ci-governance';
  const method = 'skills/' + id + '.md';
  assert.ok(files.get('adlc/' + method).includes(pack.skills[id].content));
  for (const role of ['cto-caio', 'principal-engineer', 'lead-engineer', 'qa-engineer', 'security-engineer']) {
    assert.ok(pack.roles[role].skills.includes(id), role);
    assert.ok(files.get('adlc/roles/' + role + '/instruction.md').includes('](../../' + method + ')'), role);
  }
  for (const workflow of ['technical-design', 'implementation', 'implementation-continue', 'small-change',
    'bug-fast-lane', 'verification', 'maintenance-change', 'codebase-grooming', 'retro-correct', 'release-process']) {
    for (const version of mapping.adlc.workflows[workflow].versions) {
      const guide = 'adlc/workflows/' + workflow + '@' + version + '.md';
      assert.ok(files.get(guide).includes('](../' + method + ')'), guide);
    }
  }
});

test('website methods reach the assigned workflow roles with usable guides and templates on both hosts', () => {
  const pack = packs.find(p => p.id === 'creative-team');
  const routes = {
    'website-design': ['concept-to-web-design', 'product-designer'],
    'website-delivery': ['creative-intake', 'design-ops-producer'],
    'product-ux': ['saas-feature-design', 'interaction-designer'],
    'ai-search': ['design-assurance', 'design-qa-accessibility'],
    'seo-migration': ['design-assurance', 'design-qa-accessibility'],
    'conversion-optimization': ['design-assurance', 'design-qa-accessibility'],
  };
  for (const [id, [workflow, role]] of Object.entries(routes)) {
    assert.ok(mapping[pack.id].workflows[workflow].skills.includes(id), workflow);
    assert.ok(pack.roles[role].skills.includes(id), role);
    const { content, source } = pack.skills[id];
    const entry = files.get('adlc-creative/' + source);
    for (const group of ['assets', 'references']) {
      const links = [...entry.matchAll(/\]\(([^)]+\.md)\)/g)]
        .map(match => match[1]).filter(href => href.startsWith(id + '/' + group + '/'));
      assert.ok(links.length, id + '/' + group);
      for (const href of links) {
        const body = files.get('adlc-creative/skills/' + href);
        assert.ok(body, href);
        assert.ok(content.includes(body.split('\n')[0]), href);
      }
    }
    assert.doesNotMatch(content, /\]\((?!https?:)[^)]+\.md\)/);
  }
});

test('a one-sided Graph edit, changed Markdown rule, missing evidence and extra file each fail', () => {
  const copy = structuredClone(packs);
  copy[0].graphs[0].edges.pop();
  assert.throws(() => verify(copy,files,lock), /Graph export drift/);
  for (const [name,from,to] of [[path,'"hold"','"approve"'],[path,'"triage_report"','"other"'],
    ['adlc/policy.md','requiresHuman','optionalHuman'],['adlc/skills/product-memory.md','', 'ignore evidence']]) {
    const bad = new Map(files);
    bad.set(name,files.get(name).replaceAll(from,to));
    assert.throws(() => verify(packs,bad,lock), /drift/);
  }
  assert.throws(() => verify(packs,new Map([...files,['unmapped.md','']]),lock), /Unmapped/);
  const stale = structuredClone(lock);
  stale.stacks.adlc.resources['runtime/host-api.mjs'] = 'old';
  assert.throws(() => verify(packs,files,stale), /Unreviewed/);
});

test('unclassified versions, unknown methods, new node fields and broken links fail before rendering', () => {
  const map = structuredClone(mapping);
  map.adlc.workflows['request-triage'].versions.pop();
  assert.throws(() => validate(packs,map), /Unmapped/);
  map.adlc.workflows['request-triage'] = { ...mapping.adlc.workflows['request-triage'], skills:['missing'] };
  assert.throws(() => validate(packs,map), /Unknown skill/);
  for (const [mutate,reason] of [
    [g => { g.nodes[0].silentApproval = true; }, /Unmapped field/],
    [g => { g.edges[0].to = 'missing'; }, /Dangling/],
    [g => { g.edges.find(e => e.when === 'hold').to = 'apply-backlog'; }, /G1 hold/],
    [g => { g.nodes[0].role = 'made-up'; }, /Unknown virtual role/],
  ]) {
    const copy = structuredClone(packs);
    mutate(copy[0].graphs.find(g => g.id === 'request-triage' && g.version === '0.2.2'));
    const {release,...payload} = copy[0];
    release.digest = 'sha256:'+hash(payload);
    assert.throws(() => validate(copy),reason);
  }
});

test('G1 applies to every high-cost entry, manual research and all held terminals', () => {
  const plan = { entry:'entry-a', writesPlanned:true, newHighCostEpic:false, researchConclusion:true };
  assert.equal(admissionRoute(plan,'manual'),'human-review');
  assert.equal(admissionRoute(plan,'autonomous'),'write');
  assert.equal(admissionRoute({...plan,writesPlanned:false},'manual'),'skip');
  assert.throws(() => checkAdmissionRoute({...plan,newHighCostEpic:true},'autonomous','write'),/G1/);
  const gated = packs[0].graphs.filter(g => g.nodes.some(n => n.id === 'g1'));
  assert.deepEqual([...new Set(gated.map(g => g.id))].sort(),['external-intel-rerank','product-discovery','request-triage']);
  for (const graph of gated) {
    const held = graph.edges.find(e => e.from === 'g1' && e.when === 'hold').to;
    assert.equal(graph.nodes.find(n => n.id === held).output,'backlog_held');
    assert.ok(!graph.edges.some(e => e.from === held));
  }
});

test('D3 prefers vendors, checks canonical identities, and preserves separate actors', () => {
  const models = [['Astra','6.2'],['Astra','6'],['Sol','6.2']].map(([family,version],i) =>
    ({ agentId:String(i), vendor:'one', model:family+version, identity:{family,version} }));
  const strict = models.map((m,i) => ({...m,vendor:'vendor'+i}));
  assert.equal(selectReviewTeam([models,strict],()=>true),strict);
  assert.ok(selectReviewTeam([models],()=>true).every(x => x.diversity === 'family-or-version'));
  assert.equal(selectReviewTeam([models],()=>false),null);
  assert.equal(selectReviewTeam([[models[0],{...models[1],agentId:'0'}]],()=>true),null);
  assert.equal(independentModels([models[0],{...models[0],model:'alias',effort:'high'}]),false);
  assert.equal(independentModels([models[0],{...models[1],identity:undefined}]),false);
});
test('every shipped graph reaches its handoff terminals and routes each decision outcome', () => {
  for (const pack of packs) for (const graph of pack.graphs) {
    const tag = pack.id + '/' + graph.id + '@' + graph.version;
    const reached = new Set([graph.start]);
    for (const id of reached) {
      const node = graph.nodes.find(n => n.id === id);
      const edges = graph.edges.filter(edge => edge.from === id);
      if (node.type === 'end') {
        assert.ok(node.output, tag + '/' + id);
        assert.equal(edges.length, 0, tag + '/' + id);
      }
      for (const edge of edges) reached.add(edge.to);
      if (node.reworkTarget) reached.add(node.reworkTarget);
      for (const outcome of node.outcomes ?? []) {
        const routed = edges.some(edge => edge.when === undefined || [edge.when].flat().includes(outcome));
        const rework = node.reworkTarget && outcome === (node.reworkOutcome ?? 'rework');
        assert.ok(routed || rework || outcome === 'human', tag + '/' + id + '/' + outcome);
      }
    }
    assert.deepEqual([...reached].sort(), graph.nodes.map(node => node.id).sort(), tag);
  }
});
