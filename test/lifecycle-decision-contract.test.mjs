import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { start, hook } from '../runtime/engine.mjs';
import {
  DECISION_CONTRACT_VERSION, decide, checkInvariants, tallyVotes, negotiateContract, auditRecord, digestOf, canonicalJson,
  nonDelegableActions, decisionTypeClasses, classifyDecisionType, controlMap, controlMayActivate,
  legacyPortableRoute, legacyGraphRoute, buildReplaySubjects, runShadow, summarize, compareHosts, enumerateDecisionNodes
} from '../shared/adlc/decision/index.mjs';
import { pack as adlc } from '../shared/adlc/index.mjs';
import { pack as creative } from '../shared/adlc-creative-team/index.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const vectorFile = path.join(root, 'shared/adlc/decision/vectors/decision-vectors.v1.json');
const vectors = JSON.parse(readFileSync(vectorFile, 'utf8'));

const merge = (base, patch) => {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return patch;
  const out = { ...(base && typeof base === 'object' && !Array.isArray(base) ? base : {}) };
  for (const [key, value] of Object.entries(patch)) out[key] = merge(out[key], value);
  return out;
};
export const expandVector = vector => {
  const patch = structuredClone(vector.patch ?? {});
  if (Array.isArray(patch.delegations)) {
    patch.delegations = patch.delegations.map(({ $from, ...override }) => ({ ...structuredClone(vectors.delegationTemplates[$from]), ...override }));
  }
  return merge(structuredClone(vectors.base), patch);
};

test('every shared decision vector produces its expected outcome', () => {
  for (const vector of vectors.vectors) {
    const input = expandVector(vector);
    const out = decide(input);
    const label = vector.id;
    assert.equal(out.outcome, vector.expect.outcome, `${label}: ${JSON.stringify(out)}`);
    if (vector.expect.decider) assert.equal(out.decider, vector.expect.decider, label);
    if (vector.expect.delegationId) assert.equal(out.delegationId, vector.expect.delegationId, label);
    if (vector.expect.interruptions !== undefined) assert.equal(out.interruptions, vector.expect.interruptions, label);
    for (const reason of vector.expect.reasonsInclude ?? []) assert.ok(out.reasons.includes(reason), `${label}: missing ${reason} in ${out.reasons}`);
    assert.deepEqual(checkInvariants(input, out), [], label);
  }
});

test('decide is pure and never mutates its input', () => {
  for (const vector of vectors.vectors) {
    const input = expandVector(vector);
    const before = canonicalJson(input);
    decide(input);
    assert.equal(canonicalJson(input), before, vector.id);
    assert.equal(canonicalJson(decide(input)), canonicalJson(decide(structuredClone(input))), vector.id);
  }
});

test('no combination of modes, risks, actions and delegations breaks an invariant', () => {
  const types = Object.keys(decisionTypeClasses).concat(['made-up-type']);
  const kinds = ['decide', 'merge', 'release', ...nonDelegableActions];
  let proceeded = 0;
  for (const type of types) for (const mode of ['manual', 'assisted', 'autonomous', 'full-auto']) {
    for (const level of ['low', 'medium', 'high', 'unknown']) for (const kind of kinds) for (const evidence of [true, false]) {
      for (const delegated of [false, true]) {
        const input = merge(structuredClone(vectors.base), {
          mode, decision: { type }, risk: { level }, action: { kind }, facts: { evidenceComplete: evidence, specialistEvidence: level === 'high' },
          delegations: delegated ? [{ ...vectors.delegationTemplates.project, riskCeiling: 'high', exact: true,
            allowedClasses: ['g1-commitment', 'g2-behavior', 'g3-visual', 'g4-architecture', 'g5-delivery'],
            allowedActions: kinds, workItemId: 'w1', scope: mode === 'autonomous' || mode === 'full-auto' ? 'project' : 'task' }] : []
        });
        const out = decide(input);
        assert.deepEqual(checkInvariants(input, out), [], JSON.stringify({ type, mode, level, kind, evidence, delegated, out }));
        if (out.outcome === 'proceed') proceeded++;
      }
    }
  }
  assert.ok(proceeded > 0, 'the sweep must exercise the proceed path');
});

test('vote tally follows the quorum, ordering, same-batch and late-vote rules', () => {
  for (const vector of vectors.tallyVectors) {
    const out = tallyVotes(vector.policy, vector.votes);
    assert.equal(out.state, vector.expect.state, vector.id);
    if (vector.expect.approvals !== undefined) assert.equal(out.approvals, vector.expect.approvals, vector.id);
    if (vector.expect.error) assert.equal(out.error, vector.expect.error, vector.id);
    for (const item of vector.expect.ignored ?? []) assert.ok(out.ignored.some(entry => entry.voter === item.voter && entry.reason === item.reason), `${vector.id}: ${JSON.stringify(out.ignored)}`);
  }
  const votes = [{ voter: 'a', vote: 'approve', seq: 1 }, { voter: 'b', vote: 'approve', seq: 2 }, { voter: 'c', vote: 'reject', seq: 3 }];
  const policy = { kind: 'joint', quorum: 2, eligible: ['a', 'b', 'c'] };
  assert.deepEqual(tallyVotes(policy, votes), tallyVotes(policy, [...votes].reverse()), 'replay order must not matter');
});

test('contract version negotiation falls back to the legacy path', () => {
  for (const vector of vectors.negotiationVectors) {
    const out = negotiateContract(vector.producer, vector.consumer);
    for (const [key, value] of Object.entries(vector.expect)) assert.equal(out[key], value, vector.id);
  }
});

test('audit records are deterministic and carry identifiers, not raw evidence', () => {
  const input = expandVector(vectors.vectors.find(item => item.id === 'V-DELEGATED-G2'));
  input.facts.rawEvidenceText = 'secret text that must not be copied';
  const out = decide(input);
  const one = auditRecord(input, out, { at: '2026-12-19T00:00:00Z' });
  assert.deepEqual(one, auditRecord(structuredClone(input), decide(structuredClone(input)), { at: '2026-12-19T00:00:00Z' }));
  assert.equal(one.schema, 'polyforge.decision-audit/1');
  assert.equal(one.contractVersion, DECISION_CONTRACT_VERSION);
  assert.ok(!JSON.stringify(one).includes('secret text'));
  assert.match(one.digest, /^sha256:[a-f0-9]{64}$/);
  const superseding = auditRecord(input, out, { at: 'later', supersedes: one.digest });
  assert.equal(superseding.supersedes, one.digest);
  assert.notEqual(superseding.digest, one.digest);
});

test('every decision type in every shipped pack is classified', () => {
  const missing = new Set();
  for (const pack of [adlc, creative]) {
    for (const rule of pack.decisionRules) if (classifyDecisionType(rule.type).decisionClass === 'unclassified') missing.add(rule.type);
    for (const node of enumerateDecisionNodes(pack)) if (classifyDecisionType(node.decisionType).decisionClass === 'unclassified') missing.add(node.decisionType);
  }
  assert.deepEqual([...missing], []);
});

test('the control map proposes changes but activates none', () => {
  assert.deepEqual(controlMap.map(control => control.id).sort(), ['C-BUDGET-RETRY', 'C-DUAL-DRAFT-EGM', 'C-FULL-RE-REVIEW', 'C-HUMAN-PROOF']);
  for (const control of controlMap) {
    assert.equal(control.approval, 'proposed', control.id);
    assert.equal(control.qaVerdict, 'pending', control.id);
    assert.equal(controlMayActivate(control.id), false, control.id);
    assert.ok(control.fallbackWhenUnproven && control.rollbackVersion && control.counterexamples.length, control.id);
  }
});

// ---- legacy parity: the frozen routers must equal the real Portable engine ----

function engineFixture(name, rule, role, approvalMode) {
  const dir = mkdtempSync(path.join(tmpdir(), 'polyforge-lifecycle-'));
  const release = path.join(dir, 'release'), project = path.join(dir, 'project');
  mkdirSync(path.join(release, 'dist', 'portable', 'example'), { recursive: true });
  mkdirSync(path.join(project, '.polyforge'), { recursive: true });
  const graph = { id: 'sample', version: '1', start: 'gate', nodes: [
    { id: 'gate', type: 'decision', decisionType: 'approve', outcomes: ['accept', 'hold'], ...(role && { role }) },
    { id: 'done', type: 'end', output: 'accepted' }, { id: 'held', type: 'end', output: 'held' }],
  edges: [{ from: 'gate', to: 'done', when: 'accept' }, { from: 'gate', to: 'held', when: 'hold' }] };
  const definition = { id: 'example', version: '1', graphs: [graph], decisionRules: rule ? [{ type: 'approve', mode: 'manual', requiredEvidence: [], ...rule }] : [] };
  writeFileSync(path.join(release, 'dist', 'portable', 'example', 'definition.json'), JSON.stringify(definition));
  const { publicKey } = generateKeyPairSync('ed25519');
  const trust = path.join(dir, 'trust.json');
  writeFileSync(trust, JSON.stringify({ project, keys: [{ id: 'owner', kind: 'human', roles: ['human-owner'], publicKey: publicKey.export({ type: 'spki', format: 'pem' }) }] }));
  return { dir, opts: { project, releaseRoot: release, runId: `${name}-${approvalMode}` }, trust };
}

test('frozen Portable legacy router equals the real engine for every rule shape', () => {
  const shapes = [
    ['human-only', { requiresHuman: true, allowedKinds: ['human'], allowedRoles: ['human-owner'] }, 'cpo'],
    ['agent-role-allowed', { allowedKinds: ['agent', 'human'], allowedRoles: ['cpo'] }, 'cpo'],
    ['agent-role-not-allowed', { allowedKinds: ['agent', 'human'], allowedRoles: ['cto-caio'] }, 'cpo'],
    ['agent-without-role', { allowedKinds: ['agent'] }, undefined],
    ['agent-only', { allowedKinds: ['agent'], allowedRoles: ['cpo'] }, 'cpo'],
    ['human-kind-only', { allowedKinds: ['human'] }, 'cpo'],
    ['no-rule', null, 'cpo']
  ];
  const previous = process.env.POLYFORGE_AUTHORITY;
  for (const [name, rule, role] of shapes) for (const approvalMode of ['harness', 'signed']) {
    const f = engineFixture(name, rule, role, approvalMode);
    if (approvalMode === 'signed') process.env.POLYFORGE_AUTHORITY = f.trust; else delete process.env.POLYFORGE_AUTHORITY;
    try {
      start({ ...f.opts, stack: 'example', graphId: 'sample', mode: 'manual', approvalMode });
      const actual = hook(f.opts).routes.find(route => route.nodeId === 'gate');
      const expected = legacyPortableRoute({ approvalMode, node: { role, rules: rule ? [{ type: 'approve', mode: 'manual', ...rule }] : [] } });
      assert.equal(actual.action, expected.route, `${name}/${approvalMode}: ${JSON.stringify(actual)}`);
    } finally {
      if (previous === undefined) delete process.env.POLYFORGE_AUTHORITY; else process.env.POLYFORGE_AUTHORITY = previous;
      rmSync(f.dir, { recursive: true, force: true });
    }
  }
});

test('Graph legacy router agrees with the signed Portable route on every shipped decision node', () => {
  const rulesFor = (pack, type, mode) => pack.decisionRules.filter(rule => rule.type === type && rule.mode === mode);
  const differences = [];
  for (const pack of [adlc, creative]) for (const node of enumerateDecisionNodes(pack)) for (const mode of ['manual', 'assisted', 'autonomous']) {
    const rules = rulesFor(pack, node.decisionType, mode);
    const portable = legacyPortableRoute({ approvalMode: 'signed', node: { role: node.role, rules } });
    const graph = legacyGraphRoute({ node: { role: node.role }, rule: rules[0] });
    if ((portable.route === 'wait-human') !== (graph.route === 'human')) differences.push(`${node.graphId}@${node.version}/${node.nodeId}/${mode}`);
  }
  assert.deepEqual(differences, [], 'documented cross-host routing differences must be listed in the matrix');
});

// ---- P0-3: shadow replay over every shipped decision node ----

const rulesFor = (pack, type, mode) => pack.decisionRules.filter(rule => rule.type === type && rule.mode === mode);
const portableLegacy = ({ node, mode, approvalMode, pack }) =>
  legacyPortableRoute({ approvalMode, node: { role: node.role, rules: rulesFor(pack, node.decisionType, mode) } });

test('shadow replay meets the P0-3 exit criteria on Portable', () => {
  const subjects = buildReplaySubjects({ packs: [adlc, creative], host: 'portable', legacyFor: portableLegacy });
  const before = digestOf(subjects);
  const { records, summary } = runShadow(subjects);
  assert.equal(digestOf(subjects), before, 'shadow replay must leave its inputs untouched');
  assert.equal(summary.total, subjects.length);
  const kinds = Object.groupBy(records, record => record.difference.kind);
  assert.deepEqual((kinds.unknown ?? []).slice(0, 3), [], 'unknown differences must be zero');
  assert.deepEqual((kinds.defect ?? []).slice(0, 3), [], 'defects must be zero');
  assert.ok(summary.exitCriteria.unknownIsZero && summary.exitCriteria.defectIsZero);
  for (const record of kinds['expected-removal'] ?? []) {
    assert.ok(record.difference.controlId && record.difference.vectorId, record.id);
    assert.ok(controlMap.some(control => control.id === record.difference.controlId), record.id);
    assert.ok(vectors.vectors.some(vector => vector.id === record.difference.vectorId), `${record.id}: vector ${record.difference.vectorId} is missing`);
  }
  for (const record of kinds['expected-tightening'] ?? []) {
    assert.ok(record.difference.ruleBasis && record.difference.affectedUsers && record.difference.migration, record.id);
  }
  // Today no delegation exists, so a commitment is never settled without a person unless the legacy rule already had an agent.
  for (const record of records.filter(item => item.profile === 'no-delegation' && item.next.outcome === 'proceed')) {
    assert.ok(['internal-process', 'routine-engineering'].includes(record.next.decisionClass), record.id);
  }
});

test('shadow replay reports a defect when the new path would proceed past a legacy dead end', () => {
  const subject = { id: 'x', host: 'portable', graph: 'g@1', node: 'n', mode: 'assisted', profile: 'no-delegation',
    legacy: { route: 'wait-rule', human: false, decider: 'none' }, input: expandVector({ patch: { decision: { type: 'review-disposition' } } }) };
  const { summary } = runShadow([subject]);
  assert.equal(summary.counts.defect, 1);
  assert.equal(summary.exitCriteria.defectIsZero, false);
});

test('shadow replay turns an input mutation into a defect instead of a side effect', () => {
  const subject = { id: 'y', host: 'portable', graph: 'g@1', node: 'n', mode: 'manual', profile: 'no-delegation',
    legacy: { route: 'wait-human', human: true, decider: 'human' }, input: expandVector({ patch: {} }) };
  const { records } = runShadow([subject], { decideFn: input => { input.mode = 'autonomous'; return decide(input); } });
  assert.equal(records[0].difference.kind, 'defect');
  assert.match(records[0].difference.reasons[0], /shadow-threw/);
});

test('compareHosts flags a conclusion that differs between hosts for equal inputs', () => {
  const rec = (graph, outcome) => ({ graph, node: 'n', mode: 'manual', profile: 'p', next: { outcome, decider: 'team' } });
  assert.deepEqual(compareHosts([rec('a', 'proceed')], [rec('a', 'proceed')]), []);
  assert.equal(compareHosts([rec('a', 'proceed')], [rec('a', 'ask-user')]).length, 1);
});

test('the committed human touchpoint matrix is current', () => {
  const matrix = path.join(root, 'docs/delivery-optimization/lifecycle-p0/human-touchpoint-matrix.json');
  const out = execFileSync(process.execPath, [path.join(root, 'scripts/lifecycle-inventory.mjs'), '--check', '--matrix', matrix], { encoding: 'utf8' });
  const report = JSON.parse(out);
  assert.equal(report.unclassified.length, 0);
  assert.equal(report.shadow.exitCriteria.unknownIsZero, true);
  assert.equal(report.shadow.exitCriteria.defectIsZero, true);
});

test('the pinned vector digest is stable for the Graph consumer', () => {
  const digest = `sha256:${createHash('sha256').update(readFileSync(vectorFile)).digest('hex')}`;
  const pin = JSON.parse(readFileSync(path.join(root, 'docs/delivery-optimization/lifecycle-p0/contract-pin.json'), 'utf8'));
  assert.equal(pin.vectorDigest, digest, 'Update contract-pin.json and the Graph pin together with the vectors');
  assert.equal(pin.contractVersion, DECISION_CONTRACT_VERSION);
});
