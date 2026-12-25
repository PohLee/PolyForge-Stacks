import { checks } from '../shared/validators.mjs';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { differences, stopRules } from '../shared/targets.mjs';
import { historicalWorkflowDependencies } from '../shared/adlc/historical-workflow-dependencies.mjs';

export const root = new URL('../', import.meta.url);
export const read = path => readFileSync(new URL(path, root), 'utf8').replace(/\r\n/g, '\n');
export const mapping = JSON.parse(read('shared/workflows.json'));
export const hash = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
export const key = g => g.id + '@' + g.version;
export function requireThat(ok, reason) { if (!ok) throw new Error(reason); }
function fields(value, names, where) {
  for (const k of Object.keys(value)) requireThat(names.split(' ').includes(k), 'Unmapped field ' + where + '.' + k);
}
function exact(actual, expected, where) {
  requireThat(new Set(actual).size === actual.length &&
    JSON.stringify([...actual].sort()) === JSON.stringify([...expected].sort()), 'Unmapped or duplicate ' + where);
}

export function validate(packs, map = mapping) {
  exact(packs.map(p => p.id), Object.keys(map), 'stack');
  exact(differences.map(row => row.concern), ['execution','roles','approval','review','validation','state','scheduling','capacity state','quota observation','efficiency policy storage','efficiency identity','efficiency trigger','efficiency facts','efficiency export','efficiency authority','codebase grooming'], 'target difference');
  for (const p of packs) {
    const { workflows } = map[p.id];
    const contracts = checks[p.id].core;
    const used = { input: p.graphs.flatMap(g=>g.inputContracts ?? []),
      output: p.graphs.flatMap(g=>g.nodes.map(n=>n.outputContract).filter(Boolean)),
      decision: p.graphs.flatMap(g=>g.nodes.map(n=>n.decisionContract?.type).filter(Boolean)) };
    for (const type of Object.keys(used)) exact([...new Set(used[type])],contracts[type],type+' validator');
    fields(p, 'id version schemaVersion compatibility organization dashboard handoffContracts incomingHandoffs productMethodContracts productMethodDecisionContracts graphs roles skills decisionRules productSeats technicalSeats graphStartRoles policyDocuments policyDocumentDigests runtimeRequirements optionalExternalMethods methodReferences policies release brandMethods', p.id);
    const { release, ...body } = p;
    requireThat(release.digest === 'sha256:' + hash(body), 'Stale release digest ' + p.id);
    exact(p.graphs.map(key), Object.entries(workflows).flatMap(([id,w]) => w.versions.map(v => id+'@'+v)), 'workflow in ' + p.id);
    exact(Object.keys(p.graphStartRoles), Object.keys(workflows), 'start permission');
    const role = id => requireThat(Object.hasOwn(p.roles, id), 'Unknown virtual role ' + id);
    const skill = id => requireThat(Object.hasOwn(p.skills, id), 'Unknown skill ' + id);
    for (const [id,r] of Object.entries(p.roles)) {
      r.skills.forEach(skill);
      for (const [name,text] of Object.entries(r.documents))
        requireThat(hash(text) === r.documentDigests[name], 'Stale instruction ' + id + '/' + name);
    }
    for (const s of Object.values(p.skills)) requireThat(hash(s.content) === s.digest, 'Stale skill ' + s.id);
    for (const [id,text] of Object.entries(p.policyDocuments))
      requireThat(hash(text) === p.policyDocumentDigests[id], 'Stale policy ' + id);
    for (const g of p.graphs) {
      const where = p.id + '/' + key(g);
      fields(g, 'id version start inputContracts description nodes edges compatibility deliveryContract maxRunResets hostAdmission requiredRunInputs evidenceInputSource workflowContract visualCandidatePolicy', where);
      const parentPins = historicalWorkflowDependencies.filter(pin => pin.parentPackId === p.id && pin.parentGraphId === g.id && pin.parentGraphVersion === g.version);
      requireThat(parentPins.every(pin => pin.parentGraphDigest === 'sha256:' + hash(g)), 'Unresolved child ' + where);
      const w = workflows[g.id];
      requireThat(w.skills.length, 'Missing methods ' + where);
      w.skills.forEach(skill);
      p.graphStartRoles[g.id].filter(r => r !== 'human-owner').forEach(role);
      const nodes = new Map(g.nodes.map(n => [n.id,n]));
      const ref = id => requireThat(nodes.has(id), 'Dangling node ' + where + '/' + id);
      requireThat(nodes.size === g.nodes.length, 'Duplicate node ' + where);
      ref(g.start);
      for (const n of g.nodes) {
        fields(n, 'id type role purpose produces decisionTraceRequired review requiredInputs outputContract deliveryMilestone decisionType outcomes candidateNodes candidateKinds decisionContract output mode reworkTarget reworkOutcome maxReworks requiredInputAny deliveryCheck independentOf shadow verificationReportSources freshContextRequired workflow inputMapping seat isolation accessPhase', where+'/'+n.id);
        if (n.accessPhase !== undefined) requireThat(n.type === 'task' && ['clean','diagnostics'].includes(n.accessPhase), 'Invalid access phase ' + where + '/' + n.id);
        requireThat(['task','decision','join','workflow','end'].includes(n.type), 'Unmapped node type ' + n.type);
        if (n.role) role(n.role);
        if (n.review?.supervisorRole) role(n.review.supervisorRole);
        for (const id of [...n.independentOf ?? [], ...n.candidateNodes ?? []]) ref(id);
        if (n.reworkTarget) ref(n.reworkTarget);
        for (const type of [n.decisionType,n.review?.decisionType].filter(Boolean))
          requireThat(p.decisionRules.some(r => r.type === type), 'Missing authority rule ' + type);
        if (n.type === 'workflow') {
          const child = n.workflow;
          const local = packs.some(q => q.id === child.packId && q.version === child.packVersion &&
            q.graphs.some(h => h.id === child.graphId && h.version === child.graphVersion));
          const historical = historicalWorkflowDependencies.some(pin =>
            pin.parentPackId === p.id && pin.parentGraphId === g.id && pin.parentGraphVersion === g.version &&
            pin.parentGraphDigest === 'sha256:' + hash(g) && pin.nodeId === n.id &&
            pin.packId === child.packId && pin.packVersion === child.packVersion &&
            pin.graphId === child.graphId && pin.graphVersion === child.graphVersion);
          const pinned = parentPins.some(pin => pin.nodeId === n.id);
          requireThat(pinned ? historical : local, 'Unresolved child ' + where);
        }
        if (n.id === 'g1') {
          const hold = g.edges.find(e => e.from === n.id && e.when === 'hold');
          const end = nodes.get(hold?.to);
          requireThat(end?.type === 'end' && end.output === 'backlog_held' && stopRules[end.output] &&
            !g.edges.some(e => e.from === end.id), 'G1 hold must stop ' + where);
        }
      }
      for (const e of g.edges) {
        fields(e, 'from to when', where);
        ref(e.from); ref(e.to);
        const conditions = Array.isArray(e.when) ? e.when : [e.when];
        requireThat(conditions.length && conditions.every(c => c === undefined || nodes.get(e.from).outcomes?.includes(c)), 'Unknown condition ' + where);
      }
    }
  }
}

// Bind non-Graph sources too. A validator or template edit must appear in
// the reviewed lock even if it leaves the serialized Graph unchanged.
export function resources(directory) {
  const base = 'shared/' + directory + '/';
  return Object.fromEntries(readdirSync(new URL(base, root), { recursive: true, withFileTypes: true })
    .filter(f => f.isFile()).map(f => relative(fileURLToPath(new URL(base,root)), f.parentPath+'/'+f.name).replaceAll('\\','/'))
    .filter(path => /^(templates|runtime|contracts|adapters)\//.test(path) || /^skills\/[^/]+\/(assets|references)\/.+\.md$/.test(path) || /^[^/]+\.mjs$/.test(path))
    .sort().map(path => [path,read(base+path)]));
}
