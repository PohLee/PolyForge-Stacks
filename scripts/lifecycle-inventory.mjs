#!/usr/bin/env node
// P0-1 inventory and P0-3 shadow replay for the Portable host.
//   node scripts/lifecycle-inventory.mjs [--root <stacks checkout>] [--matrix <file>] [--shadow <file>] [--check]
// --root reads packs from another checkout (for example a worktree pinned to the baseline commit).
// The decision module always comes from this repository, so a baseline checkout needs no new files.
// The script reads pack definitions only. It starts no run and calls no engine.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import {
  classifyDecisionType, enumerateDecisionNodes, legacyPortableRoute, legacyGraphRoute, modes, approvalModes,
  buildReplaySubjects, runShadow, canonicalJson
} from '../shared/adlc/decision/index.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const option = name => { const at = args.indexOf(name); return at < 0 ? undefined : args[at + 1]; };
const root = resolve(option('--root') ?? resolve(here, '..'));
const matrixPath = option('--matrix');
const shadowPath = option('--shadow');
const check = args.includes('--check');

const load = async path => (await import(pathToFileURL(resolve(root, path)).href));
const adlc = (await load('shared/adlc/index.mjs')).pack;
const creative = (await load('shared/adlc-creative-team/index.mjs')).pack;
const packs = [adlc, creative];

const rulesFor = (pack, type, mode) => pack.decisionRules.filter(rule => rule.type === type && rule.mode === mode);

export function portableLegacy({ node, mode, approvalMode, pack }) {
  return legacyPortableRoute({ approvalMode, node: { role: node.role, rules: rulesFor(pack, node.decisionType, mode) } });
}
export function graphLegacy({ node, mode, pack }) {
  return legacyGraphRoute({ node: { role: node.role }, rule: rulesFor(pack, node.decisionType, mode)[0] });
}

function buildMatrix() {
  const rows = [];
  for (const pack of packs) {
    for (const node of enumerateDecisionNodes(pack)) {
      const { decisionClass, stage } = classifyDecisionType(node.decisionType);
      for (const mode of modes) {
        const rules = rulesFor(pack, node.decisionType, mode);
        const portable = Object.fromEntries(approvalModes.map(approvalMode =>
          [approvalMode, portableLegacy({ node, mode, approvalMode, pack }).route]));
        const graph = graphLegacy({ node, mode, pack });
        rows.push({
          pack: pack.id, graph: node.graphId, version: node.version, node: node.nodeId, kind: node.kind,
          decisionType: node.decisionType, role: node.role, mode, decisionClass, stage,
          ruleCount: rules.length, requiresHuman: rules.some(rule => rule.requiresHuman),
          portable, graphRoute: graph.route, owner: portable.signed === 'wait-human' ? 'human-owner' : portable.signed === 'decide' ? 'agent' : 'unresolved'
        });
      }
    }
  }
  rows.sort((a, b) => canonicalJson([a.pack, a.graph, a.version, a.node, a.mode]).localeCompare(canonicalJson([b.pack, b.graph, b.version, b.node, b.mode])));
  const count = predicate => rows.filter(predicate).length;
  const byMode = Object.fromEntries(modes.map(mode => [mode, {
    nodes: count(row => row.mode === mode),
    portableHarnessHuman: count(row => row.mode === mode && row.portable.harness === 'wait-human'),
    portableSignedHuman: count(row => row.mode === mode && row.portable.signed === 'wait-human'),
    graphHuman: count(row => row.mode === mode && row.graphRoute === 'human'),
    unresolved: count(row => row.mode === mode && (row.portable.signed === 'wait-rule' || row.graphRoute === 'blocked'))
  }]));
  const signedVsGraph = rows.filter(row => (row.portable.signed === 'wait-human') !== (row.graphRoute === 'human'))
    .map(row => ({ graphVersion: `${row.graph}@${row.version}`, node: row.node, mode: row.mode, decisionType: row.decisionType,
      portableSigned: row.portable.signed, graphRoute: row.graphRoute }));
  const unclassified = [...new Set(rows.filter(row => row.decisionClass === 'unclassified').map(row => row.decisionType))].sort();
  const startRoles = Object.entries({ ...adlc.graphStartRoles, ...(creative.graphStartRoles ?? {}) })
    .filter(([, roles]) => roles.length === 1 && roles[0] === 'human-owner').map(([id]) => id).sort();
  return {
    schema: 'polyforge.human-touchpoint-matrix/1',
    source: { packs: packs.map(pack => ({ id: pack.id, version: pack.version, releaseDigest: pack.release?.digest ?? null,
      graphVersions: pack.graphs.length })) },
    counts: { rows: rows.length, decisionTypes: new Set(rows.map(row => row.decisionType)).size, byMode },
    unclassifiedDecisionTypes: unclassified,
    startRestrictedToHumanOwner: startRoles,
    signedVersusGraphDifferences: signedVsGraph,
    rows
  };
}

const matrix = buildMatrix();
const portable = runShadow(buildReplaySubjects({ packs, host: 'portable', legacyFor: portableLegacy }));
// Group the records by behavior so the committed report stays reviewable. Every record is still counted.
export function signaturesOf(records) {
  const groups = new Map();
  for (const record of records) {
    const { kind, reasons = [], controlId = null, vectorId = null, ruleBasis = null, affectedUsers = null, migration = null } = record.difference;
    const signature = { kind, decisionClass: record.next?.decisionClass ?? null, mode: record.mode, profile: record.profile,
      legacy: record.legacy ? `${record.legacy.route}/${record.legacy.decider}` : null,
      next: record.next ? `${record.next.outcome}/${record.next.decider}` : null, reasons, controlId, vectorId, ruleBasis, affectedUsers, migration };
    const key = canonicalJson(signature);
    const group = groups.get(key) ?? { ...signature, count: 0, decisionTypes: new Set() };
    group.count++;
    if (record.decisionType) group.decisionTypes.add(record.decisionType);
    groups.set(key, group);
  }
  return [...groups.values()].map(group => ({ ...group, decisionTypes: [...group.decisionTypes].sort() }))
    .sort((a, b) => canonicalJson([a.kind, a.decisionClass, a.mode, a.profile]).localeCompare(canonicalJson([b.kind, b.decisionClass, b.mode, b.profile])));
}
const shadow = { schema: 'polyforge.shadow-report/1', host: 'portable', source: matrix.source, summary: portable.summary,
  signatures: signaturesOf(portable.records) };

// Rows go one per line so a regenerated matrix produces a reviewable diff.
const stable = value => (Array.isArray(value?.rows)
  ? JSON.stringify({ ...value, rows: '@@ROWS@@' }, null, 1).replace('"@@ROWS@@"', `[\n${value.rows.map(row => ' ' + JSON.stringify(row)).join(',\n')}\n ]`)
  : JSON.stringify(value, null, 1)) + '\n';
const digest = value => `sha256:${createHash('sha256').update(stable(value)).digest('hex')}`;

// --check compares each artifact it is given with a fresh run and fails when one is stale. It needs at least one.
if (check && !matrixPath && !shadowPath) { console.error('--check needs --matrix and/or --shadow so there is something to compare.'); process.exit(1); }
for (const [path, value, label, flag] of [[matrixPath, matrix, 'Human touchpoint matrix', '--matrix'], [shadowPath, shadow, 'Shadow report', '--shadow']]) {
  if (!path) continue;
  if (check) {
    const current = readFileSync(resolve(path), 'utf8').replace(/\r\n/g, '\n');
    if (current !== stable(value)) { console.error(`${label} is stale. Regenerate it with ${flag}.`); process.exit(1); }
  } else { mkdirSync(dirname(resolve(path)), { recursive: true }); writeFileSync(resolve(path), stable(value)); }
}

console.log(JSON.stringify({ root, matrixDigest: digest(matrix), counts: matrix.counts, unclassified: matrix.unclassifiedDecisionTypes,
  signedVersusGraphDifferences: matrix.signedVersusGraphDifferences.length, shadow: shadow.summary }, null, 1));
