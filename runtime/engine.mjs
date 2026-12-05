import { requiredCreativeFields } from '../shared/adlc-creative-team/contracts/validate.mjs';
import { createHash, randomUUID, verify } from 'node:crypto';
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  renameSync,
  unlinkSync,
  openSync,
  closeSync,
  existsSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateAdmission, evaluateSubmission } from '../shared/adlc/runtime/small-change.mjs';
import { validateWorkflowInput, childInputs, mappedOutputs } from './composition.mjs';
import { checkSeat } from './seats.mjs';
import { validateDomain } from './domain.mjs';
import { targetEntryVersion } from '../shared/adlc/product-method-contracts.mjs';

const defaultRelease = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hash = (data) => createHash('sha256').update(data).digest('hex');
const fail = (message) => {
  throw new Error(message);
};
const safe = (s) => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(s) && s !== '..';
const root = (project) => path.resolve(project || process.cwd());
const runs = (project) => path.join(root(project), '.polyforge', 'local', 'runs');
const location = (project, runId) => {
  if (!safe(runId)) fail('Invalid run ID');
  return path.join(runs(project), `${runId}.json`);
};
const fileFor = (releaseRoot, stack) => {
  if (!safe(stack)) fail('Invalid stack');
  return path.join(releaseRoot || defaultRelease, 'dist', 'portable', stack, 'definition.json');
};
function loadDefinition(releaseRoot, stack) {
  const bytes = readFileSync(fileFor(releaseRoot, stack));
  return { definition: JSON.parse(bytes), digest: hash(bytes) };
}
function checkDomain(args) {
  const result = validateDomain(args);
  if (!result?.ok) fail(`Domain validation: ${(result?.errors || ['validation unavailable']).join('; ')}`);
  return result;
}
function graphFor(definition, id, version) {
  const matches = definition.graphs.filter((g) => g.id === id && (!version || g.version === version));
  if (!matches.length) fail('Workflow version missing');
  return matches[0];
}
function save(project, state) {
  delete state.checksum;
  state.checksum = hash(JSON.stringify(state));
  mkdirSync(runs(project), { recursive: true });
  const dest = location(project, state.runId);
  const tmp = `${dest}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    renameSync(tmp, dest);
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
  }
}
function lock(project, id, fn) {
  mkdirSync(runs(project), { recursive: true });
  const name = `${location(project, id)}.lock`;
  let fd;
  try {
    fd = openSync(name, 'wx', 0o600);
  } catch (e) {
    if (e.code === 'EEXIST')
      fail(
        `Run is locked: ${name}. Inspect and remove a stale lock only after confirming no process is using it.`,
      );
    throw e;
  }
  try {
    return fn();
  } finally {
    closeSync(fd);
    unlinkSync(name);
  }
}
export function readCheckpoint({ project, runId, releaseRoot } = {}) {
  const p = root(project);
  const state = JSON.parse(readFileSync(location(p, runId), 'utf8'));
  const { checksum, ...body } = state;
  if (checksum !== hash(JSON.stringify(body)))
    fail('Checkpoint checksum mismatch. Restore a verified backup.');
  if (state.schemaVersion !== 1 || state.runId !== runId || state.project !== p)
    fail('Invalid checkpoint or project binding');
  const { definition, digest } = loadDefinition(releaseRoot, state.stack);
  if (
    state.releaseId !== path.basename(path.resolve(releaseRoot || defaultRelease)) ||
    digest !== state.definitionDigest ||
    definition.id !== state.packId ||
    definition.version !== state.packVersion
  )
    fail('Pinned definition is unavailable or changed');
  const graph = graphFor(definition, state.graphId, state.graphVersion);
  return { state, definition, graph };
}
function event(state, type, details) {
  state.events.push({ sequence: state.events.length + 1, time: new Date().toISOString(), type, ...details });
  state.revision++;
}
function guard() {
  if (process.env.PAPERCLIP_RUN_ID || process.env.PAPERCLIP_TASK_ID)
    fail('Paperclip dispatch detected. Continue in the host.');
}
function mutation(opts, action, fn) {
  guard();
  return lock(opts.project, opts.runId, () => {
    const c = readCheckpoint(opts);
    if (c.state.handoff) fail('Run is frozen for handoff');
    checkDomain({ ...c, action: 'recover', node: null, payload: {} });
    const result = fn(c);
    save(opts.project, c.state);
    return result ?? c.state;
  });
}
function artifactValue(state, key) {
  return state.artifacts[key]?.value ?? state.inputs[key];
}
function requireInputs(state, node) {
  for (const group of node.requiredInputAny || [])
    if (!group.some((k) => artifactValue(state, k) != null)) fail('Missing one of ' + group.join(', '));
  for (const key of node.requiredInputs || [])
    if (artifactValue(state, key) === undefined || artifactValue(state, key) === null)
      fail(`Missing required input: ${key}`);
}
function current(c, id, type) {
  const node = c.graph.nodes.find((n) => n.id === id);
  if (!node || !c.state.active.includes(id) || (type && node.type !== type))
    fail('Node is not active or has the wrong type');
  return node;
}
function matches(edge, outcome) {
  return edge.when === undefined || [edge.when].flat().includes(outcome);
}
function move(c, node, outcome) {
  const { state, graph } = c;
  state.active = state.active.filter((x) => x !== node.id);
  state.completed[node.id] = { outcome: outcome ?? null, attempt: state.attempts[node.id] || 1 };
  let edges = graph.edges.filter((e) => e.from === node.id && matches(e, outcome));
  if (!edges.length) fail('No route for ' + node.id + ' / ' + outcome);
  for (const e of edges) if (!state.active.includes(e.to)) state.active.push(e.to);
}
function canReach(graph, starts, target, blocked) {
  const queue = [...starts],
    seen = new Set();
  while (queue.length) {
    const id = queue.shift();
    if (id === target) return true;
    if (id === blocked || seen.has(id)) continue;
    seen.add(id);
    for (const edge of graph.edges) if (edge.from === id) queue.push(edge.to);
  }
  return false;
}
function advance(c) {
  const { state, graph } = c;
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of [...state.active]) {
      const n = graph.nodes.find((x) => x.id === id);
      if (!n) fail(`Unknown node ${id}`);
      if (n.type === 'end') {
        state.active = state.active.filter((x) => x !== id);
        state.completed[id] = { output: n.output };
        state.ends.push({ nodeId: id, output: n.output });
        event(state, 'end', { nodeId: id, output: n.output });
        changed = true;
      } else if (n.type === 'join') {
        const incoming = graph.edges.filter((e) => e.to === id);
        if (
          incoming.some((e) => state.completed[e.from] && matches(e, state.completed[e.from].outcome)) &&
          incoming.every(
            (e) =>
              state.completed[e.from] ||
              !canReach(
                graph,
                state.active.filter((x) => x !== id),
                e.from,
                id,
              ),
          )
        ) {
          move(c, n);
          event(state, 'join', { nodeId: id });
          changed = true;
        }
      }
    }
  }
}
export function start({
  project,
  releaseRoot,
  stack,
  graphId,
  graphVersion,
  mode,
  inputs = {},
  runId = randomUUID(),
  dispatch,
  childOf,
  attestation,
} = {}) {
  project = root(project);
  if (dispatch === 'paperclip' || process.env.PAPERCLIP_RUN_ID || process.env.PAPERCLIP_TASK_ID)
    fail('Paperclip dispatch detected; continue in the existing host run instead of starting another run');
  if (!['manual', 'assisted', 'autonomous'].includes(mode))
    fail('Explicit mode must be manual, assisted or autonomous');
  if (!safe(runId)) fail('Invalid run ID');
  if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) fail('Inputs must be an object');
  const { definition, digest } = loadDefinition(releaseRoot, stack);
  const target = targetEntryVersion(definition, graphId, inputs);
  if (graphVersion && target && graphVersion !== target)
    fail('Explicit graph version conflicts with the contracted entry version for these inputs');
  const graph = graphFor(definition, graphId, graphVersion || target);
  const state = {
    schemaVersion: 1,
    runId,
    project,
    stack,
    packId: definition.id,
    packVersion: definition.version,
    graphId: graph.id,
    graphVersion: graph.version,
    definitionDigest: digest,
    releaseId: path.basename(path.resolve(releaseRoot || defaultRelease)),
    mode,
    inputs,
    childOf,
    artifacts: {},
    artifactHistory: [],
    reviews: [],
    decisions: [],
    attempts: {},
    active: [graph.start],
    completed: {},
    ends: [],
    events: [],
    revision: 0,
  };
  const allowed = definition.graphStartRoles?.[graph.id];
  if (allowed) {
    const grant = trust(project).starter;
    if (
      !grant?.id ||
      !Array.isArray(grant.roles) ||
      !allowed.some((role) => grant.roles.includes(role)) ||
      !grant.modes?.includes(mode)
    )
      fail('The local operator needs a permitted start role and mode');
    state.startedBy = { id: grant.id, roles: grant.roles };
  }
  validateWorkflowInput(graph, inputs);
  for (const name of graph.requiredRunInputs || [])
    if (inputs[name] == null) fail('Missing required run input: ' + name);
  const attestor = verifyStartAttestation({
    project,
    releaseRoot,
    mode,
    stack,
    runId,
    graphId: graph.id,
    graphVersion: graph.version,
    inputs,
    attestation,
  });
  if (attestation && !attestor) fail('Invalid start attestation');
  if (attestor) state.startAttestation = attestation;
  if (graph.hostAdmission) {
    if (!attestor?.roles.includes('evidence-attestor'))
      fail('Small change requires attested checkout inspection');
    state.admission = evaluateAdmission({ input: inputs, mode }, attestation.claims.checkout);
    if (state.admission.outcome !== 'eligible')
      fail(state.admission.reason + '. Use ' + graph.hostAdmission.standardGraphId);
  }
  checkDomain({
    definition,
    graph,
    node: null,
    state,
    action: 'start',
    payload: {
      inputs,
      attestationVerified: !!attestor,
      verifiedClaims: attestor ? attestation.claims : undefined,
      attestorRoles: attestor?.roles || [],
    },
  });
  return lock(project, runId, () => {
    if (existsSync(location(project, runId))) fail('Run already exists');
    event(state, 'start', {});
    advance({ state, definition, graph });
    save(project, state);
    return state;
  });
}
export function status(opts) {
  const c = readCheckpoint(opts);
  return {
    ...c.state,
    instructions: c.state.active.map((id) => {
      const n = c.graph.nodes.find((x) => x.id === id);
      const fields =
        c.definition.id === 'creative-team'
          ? Object.fromEntries((n.produces || []).map((k) => [k, requiredCreativeFields(k)]))
          : undefined;
      const rules = (c.definition.decisionRules || []).filter(
        (r) => r.mode === c.state.mode && r.type === (n.decisionType ?? n.review?.decisionType),
      );
      return { ...n, fields, rules, methods: c.definition.workflowMethods?.[c.graph.id] || [] };
    }),
  };
}
export const next = status;

// A passive integration point. It never submits work or resumes a gate.
export function hook(opts) {
  if (process.env.PAPERCLIP_RUN_ID || process.env.PAPERCLIP_TASK_ID)
    return { action: 'host', dispatch: false };
  const s = status(opts);
  const action = s.handoff
    ? 'frozen'
    : s.ends.some((e) => e.output === 'backlog_held')
      ? 'held'
      : !s.active.length
        ? 'ended'
        : 'inspect';
  return { action, dispatch: false, runId: s.runId, revision: s.revision, active: s.active, ends: s.ends };
}
export function submit(opts, payload) {
  return mutation(opts, 'submit', (c) => {
    const n = current(c, payload.nodeId, 'task');
    requireInputs(c.state, n);
    if (c.state.pendingReview?.[n.id]) fail('Attempt is awaiting review');
    if (
      ![payload.actor, payload.session].every((x) => typeof x === 'string' && x.trim()) ||
      !payload.artifacts ||
      typeof payload.artifacts !== 'object'
    )
      fail('Actor, session and artifacts are required');
    for (const key of n.produces || []) {
      const a = payload.artifacts[key];
      if (!a || !a.version || a.value === undefined) fail(`Missing versioned artifact: ${key}`);
    }
    if (c.graph.hostAdmission?.reviewedNodeId === n.id) {
      const key = verifiedAttestation(opts, payload);
      if (!key?.roles.includes('evidence-attestor')) fail('Attested committed diff and checks required');
      const result = evaluateSubmission(
        c.state,
        Object.entries(payload.artifacts).map(([kind, a]) => ({ ...a, kind })),
        payload.attestation.claims.checkout,
      );
      if (result.outcome !== 'eligible') fail(result.reason);
      c.state.submissionInspection = { result, attestation: payload.attestation };
    }
    const observer = verifiedAttestation(opts, payload);
    if (payload.attestation && !observer) fail('Invalid submission attestation');
    if (
      n.seat &&
      (!observer?.roles.includes('evidence-attestor') || !payload.attestation.claims.executionVerified)
    )
      fail('Model seats need a signed observation of the actual execution');
    checkDomain({
      ...c,
      node: n,
      action: 'submit',
      payload: {
        ...payload,
        attestationVerified: !!observer,
        verifiedClaims: observer ? payload.attestation.claims : undefined,
        attestorRoles: observer?.roles || [],
      },
    });
    for (const k of Object.keys(payload.artifacts))
      if (!(n.produces || []).includes(k)) fail('Undeclared artifact ' + k);
    for (const id of n.independentOf || []) {
      const other = c.state.assignments?.[id];
      if (other && (payload.actor === other.actor || payload.session === other.session))
        fail('Independent execution required for ' + n.id);
    }
    if ((n.independentOf?.length || n.freshContextRequired || n.isolation) && !payload.isolationEvidence)
      fail('Record isolation evidence for this assignment');
    const seat = n.seat ? checkSeat(c, n, payload, trust(c.state.project)) : undefined;
    (c.state.assignments ??= {})[n.id] = {
      actor: payload.actor,
      session: payload.session,
      isolationEvidence: payload.isolationEvidence,
      attestation: payload.attestation,
      seat,
    };
    const attempt = (c.state.attempts[n.id] || 0) + 1;
    c.state.attempts[n.id] = attempt;
    for (const [name, a] of Object.entries(payload.artifacts)) {
      if (
        !a ||
        typeof a.version !== 'string' ||
        !a.version.trim() ||
        a.value == null ||
        (a.ref &&
          ((a.value.id !== undefined && (a.ref.id ?? a.ref.artifactId) !== a.value.id) ||
            (a.ref.version && a.ref.version !== a.version))) ||
        (typeof a.value.version === 'string' && a.value.version !== a.version)
      )
        fail(`Invalid artifact: ${name}`);
      c.state.artifacts[name] = {
        ...a,
        nodeId: n.id,
        actor: payload.actor,
        session: payload.session,
        attempt,
      };
      c.state.artifactHistory.push({ name, ...c.state.artifacts[name] });
    }
    event(c.state, 'submit', { nodeId: n.id, actor: payload.actor, session: payload.session, attempt });
    if (n.review)
      c.state.pendingReview = {
        ...(c.state.pendingReview || {}),
        [n.id]: { actor: payload.actor, session: payload.session, attempt },
      };
    else {
      move(c, n);
      if (c.graph.workflowContract && c.definition.id === 'creative-team')
        c.state.completed[n.id].output = {
          creativeArtifacts: Object.fromEntries(
            Object.entries(payload.artifacts).map(([k, a]) => [k, a.value]),
          ),
        };
    }
    advance(c);
    return c.state;
  });
}
export function review(opts, payload) {
  return mutation(opts, 'review', (c) => {
    const n = current(c, payload.nodeId, 'task');
    const pending = c.state.pendingReview?.[n.id];
    if (!pending) fail('No submitted attempt awaiting review');
    if (
      ![payload.actor, payload.session, payload.rationale].every((x) => typeof x === 'string' && x.trim()) ||
      !['approve', 'rework'].includes(payload.outcome)
    )
      fail('Review requires actor, session, rationale and approve or rework');
    if (payload.actor === pending.actor || payload.session === pending.session || !payload.isolationEvidence)
      fail('Review requires a distinct actor and session and isolation evidence');
    if (n.review.decisionType) {
      const key = authority(c.state.project, payload, c.state, n);
      const rules = c.definition.decisionRules.filter(
        (r) => r.type === n.review.decisionType && r.mode === c.state.mode,
      );
      if (
        !key ||
        !rules.length ||
        rules.some(
          (r) =>
            !r.allowedKinds.includes(key.kind) ||
            !r.allowedRoles.some((role) => key.roles.includes(role)) ||
            (r.requiresHuman && key.kind !== 'human'),
        )
      )
        fail('Authorized supervisor signature required');
      if (key.kind === 'agent' && !key.roles.includes(n.review.supervisorRole)) fail('Wrong supervisor role');
      if (c.definition.id === 'adlc' && c.graph.id === 'architecture-improvement' &&
          n.id === 'prioritize-tech-debt' && !key.roles.includes(n.review.supervisorRole)) fail('Prioritization review requires the Principal Engineer role');
    }
    checkDomain({ ...c, node: n, action: 'review', payload });
    c.state.reviews.push({
      ...payload,
      signedCheckpoint: hash(JSON.stringify(c.state)),
      attempt: pending.attempt,
    });
    delete c.state.pendingReview[n.id];
    event(c.state, 'review', {
      nodeId: n.id,
      actor: payload.actor,
      outcome: payload.outcome,
      attempt: pending.attempt,
    });
    if (payload.outcome === 'approve') move(c, n);
    else {
      if ((c.state.attempts[n.id] || 0) >= (n.review.maxSelfReviews || 0))
        fail('Review rework limit reached');
      for (const [key, a] of Object.entries(c.state.artifacts))
        if (a.nodeId === n.id) delete c.state.artifacts[key];
    }
    advance(c);
    return c.state;
  });
}
export function startSigningMessage({
  project,
  releaseRoot,
  mode,
  stack,
  runId,
  graphId,
  graphVersion,
  inputs,
  attestation,
}) {
  if (!safe(runId) || !graphId || !graphVersion || !attestation?.claims)
    fail('Start attestation needs run ID, exact graph version and claims');
  if (!mode || !stack) fail('Specify stack and mode for the start attestation');
  return JSON.stringify({
    project: root(project),
    mode,
    stack,
    definitionDigest: loadDefinition(releaseRoot, stack).digest,
    runId,
    graphId,
    graphVersion,
    nodeId: 'start',
    attempt: 1,
    revision: 0,
    outcome: 'start',
    inputsDigest: hash(JSON.stringify(inputs)),
    claims: attestation.claims,
  });
}
function trust(project) {
  const file = process.env.POLYFORGE_AUTHORITY;
  if (!file || !path.isAbsolute(file)) fail('Set POLYFORGE_AUTHORITY to a protected absolute trust file');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  if (root(config.project) !== root(project) || !config.project) fail('Wrong authority project');
  return config;
}
function verifyStartAttestation(options) {
  const a = options.attestation;
  if (!a?.keyId || !a.signature || !a.claims) return null;
  let config;
  try {
    config = trust(options.project);
  } catch {
    return null;
  }
  const key = config.keys?.find((k) => k.id === a.keyId && k.kind === 'attestor' && Array.isArray(k.roles));
  if (!key) return null;
  try {
    return verify(
      null,
      Buffer.from(startSigningMessage(options)),
      key.publicKey,
      Buffer.from(a.signature, 'base64'),
    )
      ? key
      : null;
  } catch {
    return null;
  }
}
function decisionBytes(state, node, payload, checkpoint = hash(JSON.stringify(state))) {
  return JSON.stringify({
    purpose: 'polyforge-local-decision-v1',
    checkpoint,
    nodeId: node.id,
    actor: payload.actor,
    outcome: payload.outcome,
    rationale: payload.rationale,
    evidence: payload.evidence,
    supportingEvidence: payload.supportingEvidence,
    attestation: payload.attestation,
    session: payload.session,
    isolationEvidence: payload.isolationEvidence,
  });
}
export function decisionSigningMessage(opts, payload) {
  const { state, graph } = readCheckpoint(opts);
  const node = current({ state, graph }, payload.nodeId);
  return decisionBytes(state, node, payload);
}
export function attestationSigningMessage(opts, payload) {
  const { state, graph } = readCheckpoint(opts);
  const node = current({ state, graph }, payload.nodeId);
  const artifacts = Object.fromEntries(
    Object.entries(state.artifacts)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, record]) => [
        name,
        { version: record.version, digest: hash(JSON.stringify(record.value)) },
      ]),
  );
  return JSON.stringify({
    checkpoint: hash(JSON.stringify(state)),
    project: state.project,
    runId: state.runId,
    graphId: state.graphId,
    graphVersion: state.graphVersion,
    nodeId: node.id,
    attempt: state.attempts[node.id] || 1,
    revision: state.revision,
    outcome: payload.outcome,
    actor: payload.actor,
    evidence: payload.evidence,
    inputsDigest: hash(JSON.stringify(state.inputs)),
    artifacts,
    session: payload.session,
    model: payload.model,
    isolationEvidence: payload.isolationEvidence,
    submission: payload.artifacts,
    claims: payload.attestation?.claims,
  });
}
function verifiedAttestation(opts, payload) {
  const a = payload.attestation;
  if (!a?.keyId || !a.signature || !a.claims || typeof a.claims !== 'object') return null;
  let config;
  try {
    config = trust(opts.project);
  } catch {
    return null;
  }
  const key = config.keys?.find((k) => k.id === a.keyId && k.kind === 'attestor' && Array.isArray(k.roles));
  if (!key) return null;
  try {
    return verify(
      null,
      Buffer.from(attestationSigningMessage(opts, payload)),
      key.publicKey,
      Buffer.from(a.signature, 'base64'),
    )
      ? key
      : null;
  } catch {
    return null;
  }
}
function authority(project, payload, state, node, checkpoint) {
  const auth = payload.authority;
  if (!auth?.keyId || !auth?.signature) return false;
  let config;
  try {
    config = trust(project);
  } catch {
    return false;
  }
  const key = config.keys?.find(
    (k) => k.id === auth.keyId && ['human', 'agent'].includes(k.kind) && Array.isArray(k.roles),
  );
  if (!key || payload.actor !== key.id) return null;
  const message = decisionBytes(state, node, payload, checkpoint);
  try {
    return verify(null, Buffer.from(message), key.publicKey, Buffer.from(auth.signature, 'base64'))
      ? key
      : null;
  } catch {
    return false;
  }
}
export function decide(opts, payload) {
  return mutation(opts, 'decide', (c) => {
    const n = current(c, payload.nodeId, 'decision');
    requireInputs(c.state, n);
    if (Object.keys(payload.supportingEvidence || {}).some((k) => artifactValue(c.state, k) !== undefined))
      fail('Supporting evidence cannot replace a stored value');
    if (Object.hasOwn(payload, 'artifacts')) fail('Decision cannot supply artifacts');
    if (
      !n.outcomes?.includes(payload.outcome) ||
      !payload.actor ||
      !payload.rationale ||
      !Array.isArray(payload.evidence)
    )
      fail('Decision requires a permitted outcome, actor, rationale and evidence array');
    const rules = (c.definition.decisionRules || []).filter(
      (r) => r.type === n.decisionType && r.mode === c.state.mode,
    );
    if (!rules.length) fail(`No decision rule for ${n.decisionType} in ${c.state.mode}`);
    for (const r of rules)
      for (const key of r.requiredEvidence || [])
        if (
          (artifactValue(c.state, key) === undefined && !payload.supportingEvidence?.[key]?.ref) ||
          !payload.evidence.includes(key)
        )
          fail(`Missing decision evidence: ${key}`);
    for (const kind of n.candidateKinds || []) {
      const record = c.state.artifacts[kind];
      if (!record || (n.candidateNodes && !n.candidateNodes.includes(record.nodeId)))
        fail('Missing current candidate ' + kind);
    }
    const key = authority(c.state.project, payload, c.state, n);
    if (!key) fail('A trusted decision signature is required');
    if (c.state.escalated?.[n.id] && key.kind !== 'human') fail('Escalated decision requires a human');
    if (
      rules.some(
        (r) =>
          (r.requiresHuman && key.kind !== 'human') ||
          (r.allowedKinds && !r.allowedKinds.includes(key.kind)) ||
          (r.allowedRoles && !r.allowedRoles.some((role) => key.roles.includes(role))),
      )
    )
      fail('Signing key is not authorized by the decision rule');
    const verified = true;
    const attestor = verifiedAttestation(opts, payload);
    const checked = {
      ...payload,
      signedCheckpoint: hash(JSON.stringify(c.state)),
      kind: key.kind,
      roles: key.roles,
      authorityVerified: verified,
      attestationVerified: !!attestor,
      verifiedClaims: attestor ? payload.attestation.claims : undefined,
      attestorRoles: attestor?.roles || [],
    };
    checkDomain({ ...c, node: n, action: 'decide', payload: checked });
    if (payload.outcome === 'human') {
      (c.state.escalated ??= {})[n.id] = true;
    } else if (n.reworkTarget && payload.outcome === (n.reworkOutcome ?? 'rework')) {
      const count = (c.state.reworks?.[n.id] || 0) + 1;
      if (!n.reworkTarget || count > (n.maxReworks ?? 3)) fail('Rework limit reached or target missing');
      c.state.reworks = { ...(c.state.reworks || {}), [n.id]: count };
      const affected = new Set(
        c.graph.nodes.filter((x) => canReach(c.graph, [n.reworkTarget], x.id, null)).map((x) => x.id),
      );
      c.state.active = c.state.active.filter((x) => !affected.has(x));
      c.state.active.push(n.reworkTarget);
      for (const id of affected) {
        delete c.state.completed[id];
        for (const field of ['assignments', 'children', 'escalated'])
          if (c.state[field]) delete c.state[field][id];
        if (c.state.pendingReview) delete c.state.pendingReview[id];
      }
      for (const [name, a] of Object.entries(c.state.artifacts))
        if (affected.has(a.nodeId)) delete c.state.artifacts[name];
    } else move(c, n, payload.outcome);
    c.state.decisions.push({
      ...checked,
      id: randomUUID(),
      revision: c.state.revision,
      subjects: Object.fromEntries(
        Object.entries(c.state.artifacts).map(([k, a]) => [
          k,
          { id: a.value?.id, version: a.version, digest: hash(JSON.stringify(a.value)) },
        ]),
      ),
      authority: payload.authority
        ? { keyId: payload.authority.keyId, signature: payload.authority.signature }
        : undefined,
    });
    event(c.state, 'decision', {
      nodeId: n.id,
      outcome: payload.outcome,
      actor: payload.actor,
      authorityVerified: verified,
    });
    advance(c);
    return c.state;
  });
}
export function recover(opts) {
  return mutation(opts, 'recover', (c) => {
    for (const record of [...c.state.decisions, ...c.state.reviews]) {
      const node = c.graph.nodes.find((n) => n.id === record.nodeId);
      if (!node) fail('Unknown recorded node');
      if (node.type === 'decision' || node.review?.decisionType) {
        const key = authority(c.state.project, record, c.state, node, record.signedCheckpoint);
        if (
          !key ||
          (node.type === 'decision' &&
            (key.kind !== record.kind || !record.roles.every((r) => key.roles.includes(r))))
        )
          fail('Recorded approval no longer verifies');
      }
    }
    const { warnings } = checkDomain({ ...c, action: 'recover', node: null, payload: {} });
    event(c.state, 'recover', { warnings });
    return c.state;
  });
}
export async function freezeForHandoff(opts) {
  guard();
  if (!safe(opts.transferId)) fail('Invalid transfer ID');
  return lock(opts.project, opts.runId, () => {
    const c = readCheckpoint(opts);
    if (opts.expectedRevision !== undefined && opts.expectedRevision !== c.state.revision)
      fail('Checkpoint changed during transfer');
    if (c.state.handoff && c.state.handoff.transferId !== opts.transferId)
      fail('Run already frozen for another transfer');
    if (!c.state.handoff) {
      if (
        c.state.ends.some((e) => e.output === 'backlog_held') ||
        c.state.childOf ||
        c.state.active.some((id) => c.state.children?.[id])
      )
        fail('Cannot transfer a held or attached workflow');
      checkDomain({ ...c, node: null, action: 'recover', payload: {} });
      c.state.handoff = { transferId: opts.transferId, time: new Date().toISOString() };
      event(c.state, 'handoff-freeze', { transferId: opts.transferId });
      save(opts.project, c.state);
    }
    return c;
  });
}

// A child only succeeds on an explicitly identified terminal contract.
const childSuccess = {
  'system-architecture-workflow@1.0.1': ['architecture_acceptance'],
  'brand-foundation-contract@1.0.0': ['brand_foundation_ready'],
};
export function startChild(opts, nodeId) {
  return mutation(opts, 'child-start', (c) => {
    const node = current(c, nodeId, 'workflow');
    if (c.state.children?.[nodeId]) fail('Child workflow already started');
    if (!node.workflow || !node.inputMapping) fail('Child workflow contract missing');
    const stack = node.workflow.packId === 'creative-team' ? 'adlc-creative' : node.workflow.packId;
    const loaded = loadDefinition(opts.releaseRoot, stack);
    if (
      loaded.definition.id !== node.workflow.packId ||
      loaded.definition.version !== node.workflow.packVersion
    )
      fail('Pinned child pack unavailable');
    const childGraph = graphFor(loaded.definition, node.workflow.graphId, node.workflow.graphVersion);
    const inputs = {};
    for (const [key, mapping] of Object.entries(node.inputMapping)) {
      if (mapping.source !== 'input' || !Array.isArray(mapping.path)) fail('Unsupported child input mapping');
      let value = c.graph.workflowContract ? c.state.inputs.workflowInput : c.state.inputs;
      for (const part of mapping.path) value = value?.[part];
      if (value === undefined) fail(`Missing child input: ${key}`);
      inputs[key] = value;
    }
    const childId = hash(`${c.state.runId}:child:${nodeId}:${c.state.revision}`).slice(0, 32);
    if (existsSync(location(c.state.project, childId))) {
      const existing = readCheckpoint({ ...opts, runId: childId });
      if (
        existing.state.childOf?.runId !== c.state.runId ||
        existing.state.childOf?.nodeId !== nodeId ||
        existing.state.childOf?.revision !== c.state.revision
      )
        fail('Existing child has a different parent');
    } else
      start({
        project: c.state.project,
        releaseRoot: opts.releaseRoot,
        runId: childId,
        stack,
        graphId: node.workflow.graphId,
        graphVersion: node.workflow.graphVersion,
        mode: c.state.mode,
        inputs: childGraph.workflowContract ? childInputs(childGraph, inputs) : inputs,
        childOf: { runId: c.state.runId, nodeId, revision: c.state.revision },
      });
    c.state.children = { ...(c.state.children || {}), [nodeId]: childId };
    event(c.state, 'child-start', { nodeId, childId });
    return c.state;
  });
}
export function collectChild(opts, nodeId) {
  return mutation(opts, 'child-collect', (c) => {
    const node = current(c, nodeId, 'workflow');
    const childId = c.state.children?.[nodeId];
    if (!childId) fail('Child workflow has not been started');
    return lock(opts.project, childId, () => {
      const child = readCheckpoint({ ...opts, runId: childId });
      if (child.state.childOf?.runId !== c.state.runId || child.state.childOf?.nodeId !== nodeId)
        fail('Child parent binding mismatch');
      if (child.state.active.length || child.state.ends.length !== 1)
        fail('Child has not reached a single terminal state');
      const allowed = childSuccess[`${child.state.graphId}@${child.state.graphVersion}`] || [];
      if (!allowed.includes(child.state.ends[0].output))
        fail('Child terminal outcome is not an approved success');
      const output = mappedOutputs(child.graph, child.state);
      if (!output)
        for (const name of Object.keys(child.state.artifacts))
          if (c.state.artifacts[name]) fail(`Child output conflicts with parent artifact: ${name}`);
      const transferId = `child-${c.state.runId}`;
      if (child.state.handoff && child.state.handoff.transferId !== transferId)
        fail('Child is frozen for another transfer');
      if (!child.state.handoff) {
        child.state.handoff = { transferId, time: new Date().toISOString() };
        event(child.state, 'child-freeze', { parentRunId: c.state.runId });
        save(opts.project, child.state);
      }
      if (!output)
        for (const [name, record] of Object.entries(child.state.artifacts)) {
          c.state.artifacts[name] = { ...record, childRunId: childId };
          c.state.artifactHistory.push({ name, ...c.state.artifacts[name] });
        }
      move(c, node);
      if (output) c.state.completed[node.id].output = output;
      event(c.state, 'child-collect', { nodeId, childId, output: child.state.ends[0].output });
      advance(c);
      if (c.graph.workflowContract && !c.state.active.length)
        c.state.workflowOutput = mappedOutputs(c.graph, c.state);
      return c.state;
    });
  });
}
