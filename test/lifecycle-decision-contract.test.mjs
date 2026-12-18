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
  legacyPortableRoute, legacyGraphRoute, buildReplaySubjects, runShadow, summarize, compareHosts, enumerateDecisionNodes, classifyDifference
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
            allowedActions: kinds, workItemId: 'w1', scope: mode === 'autonomous' || mode === 'full-auto' ? 'project' : 'task',
            boundTo: { target: 'prd', environment: 'none', candidateSha: 'a'.repeat(40) } }] : []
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
    ['no-allowedKinds', { allowedRoles: ['cpo'] }, 'cpo'],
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

test('compareHosts needs one-to-one coverage and a conclusion on every record', () => {
  const rec = (graph, next = { outcome: 'proceed', decider: 'team' }) => ({ graph, node: 'n', mode: 'manual', profile: 'p', ...(next && { next }) });
  assert.deepEqual(compareHosts([rec('a')], []).map(item => item.problem), ['missing-in-graph']);
  assert.deepEqual(compareHosts([], [rec('a')]).map(item => item.problem), ['missing-in-portable']);
  assert.deepEqual(compareHosts([rec('a'), rec('a')], [rec('a')]).map(item => item.problem), ['duplicate-portable-subject']);
  assert.deepEqual(compareHosts([rec('a', null)], [rec('a')]).map(item => item.problem), ['record-without-conclusion']);
});

// A decider that lies must not be able to hide behind the expected-difference labels.
const lyingSubject = (patch, legacy = { route: 'decide', human: false, decider: 'agent' }) => ({ id: 'z', host: 'portable', graph: 'g@1', node: 'n',
  mode: 'assisted', profile: 'no-delegation', legacy, input: expandVector({ patch }) });
const withDecider = (outcome, extra) => input => ({ ...decide(input), outcome, ...extra });

test('shadow classification rejects a refusal, gate or delegation the input does not justify', () => {
  const kindOf = (subject, decideFn) => runShadow([subject], { decideFn }).records[0].difference;
  const deny = withDecider('deny', { reasons: ['invented-reason'], decider: 'none' });
  assert.equal(kindOf(lyingSubject({}), deny).kind, 'defect');
  assert.equal(kindOf(lyingSubject({}), withDecider('deny', { reasons: ['on-hold'], decider: 'none' })).kind, 'defect', 'on-hold without state.held');
  assert.equal(kindOf(lyingSubject({ state: { held: true } }), withDecider('deny', { reasons: ['on-hold'], decider: 'none' })).kind, 'expected-tightening');
  assert.equal(kindOf(lyingSubject({}), withDecider('wait-evidence', { reasons: ['evidence-incomplete'], decider: 'none' })).kind, 'defect', 'evidence is complete');
  assert.equal(kindOf(lyingSubject({ facts: { evidenceComplete: false } }), withDecider('wait-evidence', { reasons: ['evidence-incomplete'], decider: 'none' })).kind, 'expected-tightening');
  const fakeGrant = withDecider('proceed', { reasons: ['delegated-decision'], decider: 'delegated-role', delegationId: 'not-present' });
  const human = { route: 'wait-human', human: true, decider: 'human' };
  assert.equal(kindOf(lyingSubject({}, human), fakeGrant).kind, 'defect');
  assert.match(kindOf(lyingSubject({}, human), fakeGrant).reasons.join(), /delegation-not-in-input/);
  const denyEverything = runShadow(buildReplaySubjects({ packs: [adlc], host: 'portable', legacyFor: portableLegacy }).slice(0, 400), { decideFn: deny });
  assert.ok(denyEverything.summary.counts.defect > 0, 'a decider that refuses everything must be visible');
});

test('shadow classification catches a team decider that settles a commitment', () => {
  const human = { route: 'wait-human', human: true, decider: 'human' };
  const wrongTeam = withDecider('proceed', { reasons: ['team-decision'], decider: 'team' });
  const difference = runShadow([lyingSubject({}, human)], { decideFn: wrongTeam }).records[0].difference;
  assert.equal(difference.kind, 'defect');
  assert.ok(difference.reasons.includes('team-decider-outside-team-class'));
});

test('authority predicates fail closed on unbound, mismatched or malformed grants', () => {
  const run = patch => decide(expandVector({ patch }));
  const bound = { target: 'prd', candidateSha: 'a'.repeat(40) };
  assert.equal(run({ risk: { level: 'high' }, facts: { specialistEvidence: true }, delegations: [{ $from: 'task', riskCeiling: 'high', exact: true, boundTo: bound }] }).outcome, 'proceed');
  assert.equal(run({ delegations: [{ $from: 'task', allowedActions: ['merge'] }] }).outcome, 'ask-user', 'a grant for merge does not cover a decide action');
  assert.equal(run({ mode: 'autonomous', delegations: [{ $from: 'project', scope: 'taks', workItemId: 'other' }] }).outcome, 'ask-user');
  assert.equal(run({ mode: 'autonomous', delegations: [{ $from: 'task' }] }).outcome, 'proceed', 'a task grant for this item still works in Autonomous');
  assert.equal(run({ mode: 'full-auto', delegations: [{ $from: 'task', workItemId: 'other' }] }).outcome, 'ask-user');
  // Merge through a delegation that lacks any one of target, environment or candidate.
  for (const missing of ['target', 'environment', 'candidateSha']) {
    const boundTo = { target: 'pr-1', environment: 'main', candidateSha: 'a'.repeat(40) };
    delete boundTo[missing];
    const out = run({ decision: { type: 'implementation-merge-approval' }, action: { kind: 'merge', target: 'pr-1', environment: 'main' }, delegations: [{ $from: 'merge', boundTo }] });
    assert.equal(out.outcome, 'ask-user', missing);
    assert.ok(out.reasons.some(reason => reason.endsWith('binding-incomplete')), missing);
  }
});

test('malformed input fails closed instead of throwing', () => {
  assert.doesNotThrow(() => decide(expandVector({ patch: { decision: { type: 'constructor' } } })));
  assert.equal(decide(expandVector({ patch: { decision: { type: 'constructor' } } })).outcome, 'ask-user');
  assert.equal(decide(expandVector({ patch: { decision: { type: '__proto__' } } })).classification.decisionClass, 'unclassified');
  const out = decide({ ...expandVector({ patch: {} }), delegations: [null, 'x', { id: 7 }] });
  assert.equal(out.outcome, 'ask-user');
  assert.ok(out.reasons.some(reason => reason.includes('malformed')));
});

test('free-text evidence names never reach reasons', () => {
  const out = decide(expandVector({ patch: { facts: { evidenceComplete: false, missing: ['ci-green', 'the CEO said so, see my email'] } } }));
  assert.deepEqual(out.reasons, ['evidence-incomplete', 'missing:ci-green', 'missing:unnamed']);
});

test('the audit digest commits to the input, the time and the normalized mode', () => {
  const one = expandVector({ patch: { decision: { type: 'review-disposition' } } });
  const two = structuredClone(one); two.workItem = { id: 'w2' };
  const a = auditRecord(one, decide(one), { at: 't1' }), b = auditRecord(two, decide(two), { at: 't1' });
  assert.notEqual(a.inputDigest, b.inputDigest);
  assert.notEqual(a.digest, b.digest);
  assert.notEqual(a.digest, auditRecord(one, decide(one), { at: 't2' }).digest);
  const alias = structuredClone(one); alias.mode = 'full-auto';
  const canonical = structuredClone(one); canonical.mode = 'autonomous';
  assert.equal(auditRecord(alias, decide(alias), { at: 't' }).subject.mode, 'autonomous');
  assert.equal(auditRecord(canonical, decide(canonical), { at: 't' }).subject.mode, 'autonomous');
});

test('vote tally gives the same answer for every ordering of the same votes', () => {
  const policy = { kind: 'joint', quorum: 2, eligible: ['a', 'b', 'c'] };
  const votes = [{ voter: 'a', vote: 'approve', seq: 1, batch: 'x' }, { voter: 'b', vote: 'reject', seq: 1, batch: 'y' }, { voter: 'c', vote: 'approve', seq: 2, batch: 'x' }];
  const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  const states = new Set(orders.map(order => canonicalJson(tallyVotes(policy, order.map(i => votes[i])))));
  assert.equal(states.size, 1);
});

test('the committed human touchpoint matrix and shadow report are current', () => {
  const dir = path.join(root, 'docs/delivery-optimization/lifecycle-p0');
  const matrix = path.join(dir, 'human-touchpoint-matrix.json');
  const shadow = path.join(dir, 'portable-shadow-report.json');
  const out = execFileSync(process.execPath, [path.join(root, 'scripts/lifecycle-inventory.mjs'), '--check', '--matrix', matrix, '--shadow', shadow], { encoding: 'utf8' });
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

// ---- Council round 2: a replacement decider must not be able to hide behind the labels ----

const allSubjects = () => buildReplaySubjects({ packs: [adlc, creative], host: 'portable', legacyFor: portableLegacy });
const defectsOf = decideFn => runShadow(allSubjects(), { decideFn }).summary.counts;

test('replacement deciders that ignore grants, relabel classes or invent reasons produce defects', () => {
  const ignoreGrants = input => decide({ ...input, delegations: [] });
  assert.ok(defectsOf(ignoreGrants).defect > 0, 'ignoring every supplied grant must be visible');
  const mismatchOnDelivery = input => (classifyDecisionType(input.decision.type).decisionClass === 'g5-delivery'
    ? { ...decide(input), outcome: 'deny', decider: 'none', reasons: ['action-class-mismatch'], delegationId: null } : decide(input));
  assert.ok(defectsOf(mismatchOnDelivery).defect > 0, 'a mismatch denial on a delivery type is not justified');
  const inherited = input => ({ ...decide(input), outcome: 'deny', decider: 'none', reasons: ['constructor'], delegationId: null });
  const counts = defectsOf(inherited);
  assert.ok(counts['expected-tightening'] === 0 && counts['expected-removal'] === 0, 'an inherited property name must never count as a reason');
  const relabel = input => (input.decision.type === 'requirements-acceptance'
    ? decide({ ...input, decision: { type: 'review-disposition' } }) : decide(input));
  assert.ok(defectsOf(relabel).defect > 0, 'relabeling a G2 commitment as a team decision must be visible');
});

test('classification checks class and risk against the input, not against the result', () => {
  const human = { route: 'wait-human', human: true, decider: 'human' };
  const input = expandVector({ patch: { mode: 'manual', decision: { type: 'architecture-acceptance' } } });
  const misreported = { ...decide({ ...input, decision: { type: 'review-disposition' } }) };
  const difference = classifyDifference(human, misreported, input);
  assert.equal(difference.kind, 'defect');
  assert.ok(difference.reasons.includes('reported-class-differs-from-input'));
  const high = expandVector({ patch: { risk: { level: 'high' }, delegations: [{ $from: 'task', riskCeiling: 'high' }] } });
  const lowReport = { ...decide(expandVector({ patch: { delegations: [{ $from: 'task' }] } })) };
  assert.ok(classifyDifference(human, lowReport, high).reasons.includes('reported-risk-differs-from-input'));
  // Specialist evidence, blocking findings and scope are enforced on every proceed.
  const needsSpecialist = expandVector({ patch: { mode: 'manual', risk: { level: 'high' }, decision: { type: 'review-disposition' } } });
  assert.ok(checkInvariants(needsSpecialist, { ...decide(expandVector({ patch: { decision: { type: 'review-disposition' } } })), classification: { decisionClass: 'internal-process', risk: 'high' } })
    .includes('proceed-at-high-risk-without-specialist-evidence'));
  const blocking = expandVector({ patch: { decision: { type: 'review-disposition' }, facts: { blockingFindings: ['f1'] } } });
  assert.ok(checkInvariants(blocking, decide(expandVector({ patch: { decision: { type: 'review-disposition' } } }))).includes('proceed-with-blocking-findings'));
  const outOfScope = expandVector({ patch: { facts: { outOfScope: true }, delegations: [{ $from: 'task' }] } });
  assert.ok(checkInvariants(outOfScope, decide(expandVector({ patch: { delegations: [{ $from: 'task' }] } }))).includes('commitment-proceeded-out-of-scope'));
});

test('every ask, gate and refusal is checked against the input that supposedly caused it', () => {
  const agent = { route: 'decide', human: false, decider: 'agent' };
  const next = (outcome, reason) => ({ ...decide(expandVector({ patch: {} })), outcome, decider: 'none', delegationId: null, reasons: [reason] });
  const kind = (patch, outcome, reason, legacy = agent) => classifyDifference(legacy, next(outcome, reason), expandVector({ patch })).kind;
  assert.equal(kind({ delegations: [{ $from: 'task' }] }, 'ask-user', 'no-covering-delegation'), 'defect', 'a valid covering grant is present');
  assert.equal(kind({ delegations: [{ $from: 'task', riskCeiling: 'low', expiresAt: 5 }] }, 'ask-user', 'no-covering-delegation'), 'expected-tightening');
  assert.equal(kind({}, 'ask-user', 'no-delegation'), 'expected-tightening');
  assert.equal(kind({ delegations: [{ $from: 'task' }] }, 'ask-user', 'no-delegation'), 'defect');
  assert.equal(kind({ project: { orgProhibitions: ['decide'] } }, 'ask-user', 'no-delegation', { route: 'wait-human', human: true, decider: 'human' }), 'defect', 'a prohibition requires deny');
  assert.equal(kind({ state: { held: true } }, 'wait-evidence', 'evidence-incomplete'), 'defect', 'a hold outranks the evidence gate');
  assert.equal(kind({ phase: 'execute', accepted: { delegationId: 'd1' }, delegations: [{ $from: 'task' }] }, 'deny', 'authority-no-longer-valid'), 'defect', 'the accepted grant is still valid');
  assert.equal(kind({ phase: 'execute', delegations: [{ $from: 'task' }] }, 'deny', 'execution-needs-accepted-decision'), 'expected-tightening');
  assert.equal(kind({ phase: 'execute', accepted: { delegationId: 'd1' } }, 'deny', 'authority-no-longer-valid'), 'expected-tightening');
  assert.equal(kind({ decision: { type: 'implementation-merge-approval' }, action: { kind: 'merge', target: 'pr-1', environment: 'main' } }, 'deny', 'action-class-mismatch'), 'defect', 'the type is a delivery type');
  for (const reason of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) assert.equal(kind({}, 'deny', reason), 'defect', reason);
});

test('ambiguous or malformed context is refused before any authority is considered', () => {
  const run = patch => decide(expandVector({ patch }));
  const out = run({ delegations: [{ $from: 'task' }, { $from: 'task' }] });
  assert.deepEqual(out.reasons, ['invalid-context', 'duplicate-delegation-id']);
  for (const revocationVersion of ['3', 3.5, -1, null]) assert.equal(run({ revocationVersion, delegations: [{ $from: 'task' }] }).outcome, 'deny', String(revocationVersion));
  const named = run({ delegations: [{ $from: 'task', id: 'the CEO said so, password=hunter2', expiresAt: 5 }] });
  assert.ok(named.reasons.every(reason => !reason.includes('hunter2')), JSON.stringify(named.reasons));
  assert.equal(run({ phase: 'execute', delegations: [] }).outcome, 'deny', 'execution needs an accepted decision even when no grant is supplied');
  for (const kind of ['merge', 'release', 'deploy', 'deploy-production', 'publish', 'accept-candidate']) {
    assert.equal(run({ mode: 'manual', decision: { type: 'retro-governance-approval' }, action: { kind } }).reasons[0], 'action-class-mismatch', kind);
  }
});

test('vote tally keeps a same-voter reject, separates batch key types and never reads inherited names', () => {
  const policy = { kind: 'any', eligible: ['a', 'b'] };
  const votes = [{ voter: 'a', vote: 'approve', seq: 1, batch: 1 }, { voter: 'b', vote: 'reject', seq: 1 }];
  assert.equal(canonicalJson(tallyVotes(policy, votes)), canonicalJson(tallyVotes(policy, [...votes].reverse())));
  const collide = [{ voter: 'a', vote: 'approve', seq: 1 }, { voter: 'b', vote: 'reject', seq: 2, batch: 'seq:1' }];
  assert.equal(tallyVotes(policy, collide).state, 'approved', 'an explicit batch named like a generated key must not merge with it');
});

// ---- Council round 3 ----

test('open blocking findings stop every outcome, and decide agrees with its own invariants', () => {
  for (const patch of [
    { facts: { blockingFindings: ['F-1'] }, delegations: [{ $from: 'task' }] },
    { phase: 'execute', accepted: { delegationId: 'd1' }, facts: { blockingFindings: ['F-1'] }, delegations: [{ $from: 'task' }] },
    { decision: { type: 'implementation-merge-approval' }, action: { kind: 'merge', target: 'pr-1', environment: 'main' }, facts: { blockingFindings: ['F-1'] }, delegations: [{ $from: 'merge' }] }
  ]) {
    const input = expandVector({ patch }), out = decide(input);
    assert.equal(out.outcome, 'internal-fix');
    assert.deepEqual(checkInvariants(input, out), []);
    assert.equal(classifyDifference({ route: 'decide', human: false, decider: 'agent' }, out, input).kind, 'expected-tightening');
  }
});

test('classification must match the input on every outcome, not only on proceed', () => {
  const agent = { route: 'decide', human: false, decider: 'agent' };
  const input = expandVector({ patch: {} });
  const real = decide(input);
  assert.equal(real.outcome, 'ask-user');
  const falsified = { ...real, classification: { decisionClass: 'internal-process', stage: real.classification.stage, risk: 'high' } };
  assert.equal(classifyDifference(agent, falsified, input).kind, 'defect');
  const liar = fn => runShadow(allSubjects(), { decideFn: fn }).summary.counts.defect;
  assert.ok(liar(i => { const out = decide(i); return out.outcome === 'ask-user' ? { ...out, classification: { ...out.classification, decisionClass: 'internal-process' } } : out; }) > 0);
  // A proceed must carry the decider and reason that match, even when the legacy route is already automatic.
  const team = decide(expandVector({ patch: { decision: { type: 'review-disposition' } } }));
  assert.equal(classifyDifference(agent, { ...team, decider: 'none', reasons: ['whatever'] }, expandVector({ patch: { decision: { type: 'review-disposition' } } })).kind, 'defect');
});

test('blank accepted ids mean the same thing to decide and to the classifier', () => {
  for (const id of [' ', '', 5, null]) {
    const input = expandVector({ patch: { phase: 'execute', accepted: { delegationId: id }, delegations: [{ $from: 'task' }] } });
    const out = decide(input);
    assert.deepEqual(out.reasons, ['execution-needs-accepted-decision'], String(id));
    assert.equal(classifyDifference({ route: 'decide', human: false, decider: 'agent' }, out, input).kind, 'expected-tightening', String(id));
  }
});

test('batch keys keep their type, and a key that is neither string nor number is ignored', () => {
  const policy = { kind: 'any', eligible: ['a', 'b'] };
  const votes = [{ voter: 'a', vote: 'approve', seq: 1, batch: 1 }, { voter: 'b', vote: 'reject', seq: 2, batch: '1' }];
  for (const order of [votes, [...votes].reverse()]) assert.equal(tallyVotes(policy, order).state, 'approved');
  const odd = tallyVotes(policy, [{ voter: 'a', vote: 'approve', seq: 1, batch: { x: 1 } }]);
  assert.equal(odd.state, 'pending');
  assert.ok(odd.ignored.some(entry => entry.reason === 'invalid-batch'));
});

test('a malformed automatic proceed and blocking-findings guidance are classified correctly', () => {
  const agent = { route: 'decide', human: false, decider: 'agent' };
  const input = expandVector({ patch: { decision: { type: 'review-disposition' } } });
  assert.equal(classifyDifference(agent, { ...decide(input), decider: 'none', reasons: [] }, input).kind, 'defect');
  const findings = expandVector({ patch: { facts: { blockingFindings: ['F-1'] }, delegations: [{ $from: 'task' }] } });
  const difference = classifyDifference(agent, decide(findings), findings);
  assert.equal(difference.kind, 'expected-tightening');
  assert.match(difference.migration, /Resolve the findings/);
});
