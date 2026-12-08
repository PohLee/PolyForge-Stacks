import { requiredCreativeFields } from '../shared/adlc-creative-team/contracts/validate.mjs';
import { readdirSync } from 'node:fs';
import { read, root } from './contract.mjs';
import { posix } from 'node:path';
import { checks } from '../shared/validators.mjs';
import { definitions } from '../shared/definitions.mjs';
import { differences, stopRules } from '../shared/targets.mjs';
import { hash, key, mapping, requireThat, resources, validate } from './contract.mjs';

const json = (value) => JSON.stringify(value, null, 2);
const block = (value) => ['~~~~json', json(value), '~~~~'].join('\n');
const link = (label, path) => '[' + label + '](' + path + ')';
const method = (id) => link(id, '../skills/' + id + '.md');
const role = (id) => link(id, '../roles/' + id + '/instruction.md');

function virtualText(text) {
  return (
    text
      .split(/(?=^## )/m)
      .filter(
        (section) =>
          !/^## (Entry point|Entry|Company scope|Coordination|Organization)\s*$/m.test(
            section.split('\n')[0],
          ),
      )
      .join('')
      .trimEnd() + '\n'
  );
}

function workflow(p, g, methods) {
  const lines = [
    '# ' + p.id + ' / ' + key(g),
    g.description,
    'Use the project dispatcher to start or resume this exact workflow. Follow the current active nodes returned by next. Read [authority and evidence](../policy.md) before acting.',
    'Start at **' + g.start + '**. Start permission requires ' + p.graphStartRoles[g.id].join(' or ') + '.',
    'Methods include ' + methods.map(method).join(', ') + '.',
    'Use submit for tasks, review for pending supervisor checks, decide for gates, and child-start then child-collect for composition. See docs/running.md in the pinned release. Never start another run for a Paperclip assignment.',
    'Follow only matching outcomes. An array accepts any listed outcome. Preserve every active branch and its join. Apply review, rework limits and evidence rules in the exact contract below. Stop if a required check is unavailable.',
  ];
  for (const n of g.nodes) {
    lines.push('## ' + n.id + ' (' + n.type + ')');
    if (n.role) lines.push('Act as ' + role(n.role) + ' for this step. Verify authority separately.');
    if (n.purpose) lines.push(n.purpose);
    if (p.id === 'creative-team')
      for (const name of n.produces ?? []) {
        const fields = requiredCreativeFields(name);
        if (fields.length)
          lines.push(
            'Required fields for ' +
              name +
              ' include ' +
              fields.join(', ') +
              '. Check shared/adlc-creative-team/contracts/validate.mjs in the release for value and lineage constraints.',
          );
      }
    if (n.requiredInputs?.length) lines.push('Required inputs include ' + n.requiredInputs.join(', ') + '.');
    if (n.produces?.length) lines.push('Record exact versions of ' + n.produces.join(', ') + '.');
    if (n.review)
      lines.push('Submit to ' + role(n.review.supervisorRole) + ' under ' + n.review.decisionType + '.');
    if (n.independentOf) lines.push('Keep execution independent of ' + n.independentOf.join(', ') + '.');
    if (n.decisionType)
      lines.push('Apply the authority and evidence rule for `' + n.decisionType + '` in the active mode.');
    if (n.reworkTarget)
      lines.push(
        'On ' +
          (n.reworkOutcome ?? 'rework') +
          ' return to ' +
          n.reworkTarget +
          ' within the limit of ' +
          (n.maxReworks ?? 3) +
          '. Preserve history.',
      );
    if (n.workflow)
      lines.push(
        'Use the exact child ' +
          n.workflow.packId +
          '@' +
          n.workflow.packVersion +
          '/' +
          n.workflow.graphId +
          '@' +
          n.workflow.graphVersion +
          '.',
      );
    if (n.type === 'end') lines.push('End with `' + n.output + '`.', stopRules[n.output]);
    for (const e of g.edges.filter((e) => e.from === n.id))
      lines.push(
        (e.when === undefined ? 'Continue' : 'On ' + JSON.stringify(e.when)) + ' → **' + e.to + '**.',
      );
  }
  lines.push(
    '## Exact contract',
    block({ pack: p.id, version: p.version, startRoles: p.graphStartRoles[g.id], methods, workflow: g }),
  );
  return lines.filter(Boolean).join('\n\n') + '\n';
}

export function render(packs = definitions) {
  validate(packs);
  const files = new Map();
  const runtime = Object.fromEntries(
    readdirSync(new URL('runtime/', root), { recursive: true })
      .map((p) => p.replaceAll('\\', '/'))
      .filter((p) => p.endsWith('.mjs'))
      .sort()
      .map((p) => [p, hash(read('runtime/' + p))]),
  );
  const lock = {
    format: 2,
    workflowContracts: hash(read('shared/workflow-contracts.mjs')),
    runtime,
    differences: hash({ differences, stopRules }),
    stacks: {},
  };
  for (const p of packs) {
    const { stack, directory, workflows } = mapping[p.id];
    const assets = resources(directory);
    const validators = checks[p.id];
    for (const file of [...validators.host, ...Object.values(validators.portable)])
      requireThat(assets[file], 'Missing validator ' + file);
    const fingerprints = (rows) =>
      Object.fromEntries(Object.entries(rows).map(([id, value]) => [id, hash(value)]));
    const { graphs, roles, skills, policyDocuments, release, ...policy } = p;
    const entry = (lock.stacks[stack] = {
      pack: p.id,
      version: p.version,
      release: release.digest,
      policy: hash(policy),
      documents: fingerprints(policyDocuments),
      roles: fingerprints(roles),
      skills: fingerprints(skills),
      resources: fingerprints(assets),
      workflows: {},
      portable: {},
    });
    const add = (path, text) => {
      requireThat(
        !files.has(stack + '/' + path) && !path.split('/').includes('..'),
        'Duplicate or unsafe output ' + path,
      );
      files.set(stack + '/' + path, text);
      entry.portable[path] = hash(text);
    };
    const workflowMethods = Object.fromEntries(Object.entries(workflows).map(([id, w]) => [id, w.skills]));
    add('definition.json', json({ ...p, workflowMethods }) + '\n');
    const index = [
      '# ' + stack + ' ' + p.version,
      'Read docs/running.md in the pinned release. Match the workflow version returned by the dispatcher. Read its method links and the current role instruction before each task.',
      'Use one generic agent or sub-agent per authorized task. Virtual roles supply instructions. A new role prompt cannot create a new identity, independent review, or human authority.',
      link('Authority, evidence and host differences', 'policy.md'),
      '## Workflows',
    ];
    for (const g of graphs) {
      const methods = workflows[g.id].skills,
        path = 'workflows/' + key(g) + '.md';
      entry.workflows[key(g)] = hash({ g, methods });
      add(path, workflow(p, g, methods));
      index.push('- ' + link(key(g), path));
    }
    index.push('', '## Methods');
    const skillsWithResources = new Set();
    for (const [path, text] of Object.entries(assets)) {
      if (path.startsWith('skills/')) {
        skillsWithResources.add(path.split('/')[1]);
        add(path, text);
      }
    }
    for (const [id, { content, ...metadata }] of Object.entries(skills)) {
      index.push('- ' + link(id, 'skills/' + id + '.md') + ' — ' + metadata.description);
      add(
        'skills/' + id + '.md',
        'Use this method within the current assignment. Treat host-specific operations as capability requirements. Stop when a required service, permission or receipt is missing.\n\n' +
          (skillsWithResources.has(id) ? read('shared/' + directory + '/' + metadata.source) : content),
      );
    }
    index.push('', '## Virtual roles');
    const bindings = {};
    for (const [id, { documents, ...binding }] of Object.entries(roles)) {
      bindings[id] = binding;
      index.push('- ' + link(id, 'roles/' + id + '/instruction.md'));
      for (const [name, text] of Object.entries(documents))
        add(
          'roles/' + id + '/' + name + '.md',
          name === 'instruction'
            ? 'Act as ' +
                binding.name +
                ' for the current assignment. Apply [host boundaries](../../policy.md). Paperclip operations require that host. Stop when a required binding is absent.\n\n' +
                virtualText(text)
            : virtualText(text),
        );
    }
    for (const [id, text] of Object.entries(policyDocuments))
      add('policies/' + id + '.md', text.replaceAll('](skills/', '](../skills/'));
    add(
      'policy.md',
      [
        '# Authority, evidence and capabilities',
        ...differences.map((d) => '## ' + d.concern + '\n\nGraph — ' + d.graph + '\n\nLocal — ' + d.portable),
        ...Object.values(stopRules),
        ...Object.keys(policyDocuments).map((id) => link(id, 'policies/' + id + '.md')),
        '## Exact rules by mode and virtual role',
        block({ policy, bindings, validators, differences, stopRules }),
      ].join('\n\n') + '\n',
    );
    if (p.id === 'creative-team')
      index.push(
        '',
        '## Optional tools',
        'The release includes shared/adlc-creative-team/adapters with brand helpers, media and interview adapters and their usage notes. Verify external tools and permissions separately. The four optional method references are attribution only.',
      );
    if (Object.keys(validators.portable).length) {
      index.push('', '## Shared checks');
      for (const name of Object.values(validators.portable)) {
        add('tools/' + name, assets[name]);
        index.push('- ' + link(name, 'tools/' + name));
      }
    }
    index.push('', '## Templates');
    for (const [path, text] of Object.entries(assets))
      if (path.startsWith('templates/')) {
        add(path, text);
        index.push('- ' + link(path, path));
      }
    index.push(
      '',
      '## Execution requirements',
      'All routes require a permitted start and current evidence. The following inventory highlights additional checks. Read the exact workflow and domain guide for external facts, approval and side effects.',
      '',
      '| Workflow | Inputs at start | Additional steps |',
      '| --- | --- | --- |',
    );
    for (const g of graphs) {
      const needs = [];
      if (g.nodes.some((n) => n.review)) needs.push('supervisor');
      if (g.nodes.some((n) => n.type === 'decision')) needs.push('authorized decision');
      if (g.nodes.some((n) => n.seat)) needs.push('verified model inventory');
      if (g.nodes.some((n) => n.independentOf)) needs.push('independent execution');
      if (g.nodes.some((n) => n.workflow)) needs.push('child workflow');
      if (g.hostAdmission) needs.push('checkout inspection');
      const inputs = [
        ...(g.requiredRunInputs || []),
        ...(g.inputContracts || []),
        ...(g.workflowContract ? ['workflowInput'] : []),
      ];
      index.push(
        '| ' +
          key(g) +
          ' | ' +
          (inputs.join(', ') || 'See node inputs') +
          ' | ' +
          (needs.join(', ') || 'See workflow') +
          ' |',
      );
    }
    add('README.md', index.join('\n') + '\n');
  }
  for (const [path, text] of files) {
    if (!path.endsWith('.md')) continue;
    for (const [, href] of text.matchAll(/\]\(([^)#\s]+)/g)) {
      if (/^[a-z]+:/i.test(href)) continue;
      const target = posix.join(posix.dirname(path), href);
      requireThat(
        files.has(target) || (target.endsWith('/') && [...files.keys()].some((k) => k.startsWith(target))),
        'Broken portable link ' + path + ' -> ' + href,
      );
    }
  }
  return { files, lock };
}

// Read the actual portable contracts back. Graph adapters may evolve separately
// from the renderer, so compare the serialized public Graph export, too.
export function verify(graphPacks, actual, approved) {
  const { files, lock } = render();
  requireThat(JSON.stringify(graphPacks) === JSON.stringify(definitions), 'Graph export drift');
  for (const p of graphPacks)
    for (const g of p.graphs) {
      const path = mapping[p.id].stack + '/workflows/' + key(g) + '.md';
      const body = actual.get(path)?.split('~~~~json\n').at(-1)?.split('\n~~~~')[0];
      requireThat(
        body && JSON.stringify(JSON.parse(body).workflow) === JSON.stringify(g),
        'Workflow drift ' + path,
      );
    }
  for (const [path, text] of files) requireThat(actual.get(path) === text, 'Portable drift ' + path);
  requireThat(actual.size === files.size, 'Unmapped portable file');
  requireThat(
    JSON.stringify(approved) === JSON.stringify(lock),
    'Unreviewed definition change. Inspect the diff from npm run snapshot.',
  );
}
