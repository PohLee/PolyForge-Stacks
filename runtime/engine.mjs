import { requiredCreativeFields } from '../shared/adlc-creative-team/contracts/validate.mjs';
import { createHash, randomUUID, verify } from 'node:crypto';
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  renameSync,
  unlinkSync,
  existsSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { localSchedulingEnabled, localUnsettledEntries } from './scheduler-local-state.mjs';
import { sha256 } from '../shared/adlc/scheduling/canonical.mjs';
import { normalizePolicy } from '../shared/adlc/scheduling/index.mjs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { evaluateAdmission, evaluateSubmission } from '../shared/adlc/runtime/small-change.mjs';
import { verificationQueueBlock } from './merge-queue.mjs';
import { validateWorkflowInput, childInputs, mappedChildInputs, mappedOutputs } from './composition.mjs';
import { checkSeat } from './seats.mjs';
import { discoverReviewCatalog, normalizeReviewCatalog, reviewTarget } from './review-catalog.mjs';
import { arenaFeedback, blindArenaPacket, validateArenaRubric } from '../shared/adlc/arena.mjs';
import { councilGraph, councilSeats, publisher } from '../shared/adlc/runtime/code-council.mjs';
import { councilAuthors, councilPull, councilStarted, councilStartSubject, currentJuriesPull,
  prJuries, prJuriesGraph, publishPortableCouncil } from './code-council.mjs';
import { triageSummary, defectCaseReview } from '../shared/adlc/review-summaries.mjs';
import { isRunId } from './run-id.mjs';
import { readRunFile, withRunLocks } from './run-files.mjs';
import { decisionBytes, decisionSubjects } from './decision-signing.mjs';
import { readProjectMemory } from './project-memory.mjs';
import { checkGrantProposal, resolveSyncGrant } from './sync-authorization.mjs';
const delegatedSync = new WeakMap();
import { statusDrift } from './status-drift.mjs';
import { hasPaperclipAssignment } from './harness-context.mjs';
import { confirmation, localOwner } from './harness-confirmation.mjs';
import { readPendingConfirmation, recordConfirmation, readConfirmation } from '../install/harness-hook.mjs';
import { projectPath, runStorage, sameProjectPath } from './project-path.mjs';
import { verifyFrozenRedTests } from './frozen-red-tests.mjs';
import { verifyLocalContractRevision } from './local-contract-revision.mjs';
import { hasScopedProductPin, verifyInitialImplementationBaseline, verifyScopedProductBaseline } from './initial-contract-baseline.mjs';
import { projectContractRun, validateDomain } from './domain.mjs';
import { reviewHandoffs } from '../shared/adlc-creative-team/contracts/review-handoff.mjs';
import { feasibilityGuidance, spikeExecutionGuidance } from '../shared/adlc/target-technical-graphs.mjs';
import { enabled, repair, requireRepair, captureRepair, metrics } from './delivery-policy.mjs';
import { previousContractedEntry, targetEntryVersion } from '../shared/adlc/product-method-contracts.mjs';
import { reviewPacket, validateSelfReviews, validateSupervisorEvidence } from './review-evidence.mjs';
import { schedulerStatus } from './scheduler-host.mjs';
import { schedulingRoot, withLocks } from './scheduler-store.mjs';
import { gitFacts } from './git-facts.mjs';
import { isGitObjectId } from '../shared/adlc-creative-team/contracts/git-object-id.mjs';
import { verifySyncChain, scopeDigest, successorRunId, decideDisposition } from './main-drift.mjs';
import {
  HostEvidenceError, collectClaims, hostObserver, isHostAttestation, mergeClaims, observableClaimKeys,
  observationContext, observationVersion, observedRequirement, observedStartGraphs, observeStart, suppliedClaims,
} from './host-observation.mjs';
import { groomingStartClaims, recordArchitectureOffer, recordDownstreamGrooming, syncGroomingLedger, withholdSelfReview } from './grooming-host.mjs';

const defaultRelease = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hash = (data) => createHash('sha256').update(data).digest('hex');
const fail = (message) => {
  throw new Error(message);
};
const root = (project) => projectPath(project || process.cwd());
const localImplementationPurpose = {
  'inspect-spike': 'Read the technical files at the reviewed baseline. Record whether a spike is needed. If needed, specify the hypothesis, threshold and positive time budget.',
  'run-spike': 'Ask an independent local execution to test the spike in an isolated worktree within the recorded budget. Record its execution reference, the result against the threshold and the pass, PE or product outcome. Discard prototype code.',
  'plan-tickets': 'Plan independently verifiable vertical slices. Assign each ticket to a local developer, cite the contract pins, and record blocking dependencies, likely files and acceptance checks.',
  'build-tickets': 'Use an isolated worktree for each assigned ticket in dependency order. Commit a failing test before changes, implement and self-review. Record done, notDone, skipped, blocked and unverified tickets. For done tickets cite the worktree, red and green commits, self-review and actual developer execution reference. Pause affected tickets at spec blockers.',
};
function location(project, runId, storage = runStorage(project)) {
  if (!isRunId(runId)) fail('Invalid run ID');
  return storage.locate('runs', runId + '.json');
}
function writeLocation(project, runId) {
  if (!isRunId(runId)) fail('Invalid run ID');
  const directory = path.join(runStorage(project, { create: true }).primary, 'runs');
  mkdirSync(directory, { recursive: true });
  return path.join(directory, runId + '.json');
}
function runIds(storage) {
  return storage.entries('runs').filter(name => name.endsWith('.json'))
    .map(name => name.slice(0, -5)).filter(isRunId);
}
const fileFor = (releaseRoot, stack) => {
  if (!isRunId(stack)) fail('Invalid stack');
  return path.join(releaseRoot || defaultRelease, 'dist', 'portable', stack, 'definition.json');
};
function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}
function loadDefinition(releaseRoot, stack) {
  const bytes = readFileSync(fileFor(releaseRoot, stack));
  return { definition: JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')), digest: hash(bytes) };
}
function checkDomain(args) {
  if (args.action === 'recover') checkLocalImplementationContract(args.state, args.releaseRoot);
  const approvalSources = loadApprovalSources(args);
  const result = validateDomain({ ...args, approvalSources });
  if (!result?.ok) fail(`Domain validation: ${(result?.errors || ['validation unavailable']).join('; ')}`);
  return result;
}
function checkLocalImplementationContract(state, releaseRoot) {
  verifyRefreshLineage(state);
  if (state.approvalMode === 'harness') verifyHarnessBaselineApproval(state, releaseRoot);
  if (state.localContractRevision) {
    const current = verifyLocalContractRevision(state.project, state.inputs);
    if (!isDeepStrictEqual({ ...current, verifiedHead: state.localContractRevision.verifiedHead }, state.localContractRevision))
      fail('The local contract revision no longer matches this run');
    return;
  }
  const admitted = state.initialContractBaseline;
  if (state.inputs?.initial_contract_baseline?.version === 2 || admitted?.version === 2) {
    if (admitted?.version !== 2 || state.inputs?.initial_contract_baseline?.version !== 2)
      fail('Missing scoped contract admission');
    if (state.approvalMode !== 'harness') verifySignedScopedApproval(state, releaseRoot);
  }
  if (!admitted) return;
  const current = state.graphId === 'technical-design'
    ? verifyScopedProductBaseline(state.project, state.inputs)
    : verifyInitialImplementationBaseline(state.project, state.inputs);
  if (!isDeepStrictEqual({ ...current, verifiedHead: admitted.verifiedHead }, admitted)) {
    fail('The initial contract baseline no longer matches this run');
  }
}
function graphFor(definition, id, version) {
  if (definition.id === 'adlc' && id === prJuries && (!version || version === '1'))
    return prJuriesGraph(graphFor(definition, 'implementation', '0.1.14'));
  const matches = definition.graphs.filter((g) => g.id === id && (!version || g.version === version));
  if (!matches.length) fail('Workflow version missing');
  return matches[0];
}
function save(project, state) {
  delete state.checksum;
  state.checksum = hash(JSON.stringify(state));
  const dest = writeLocation(project, state.runId);
  const tmp = `${dest}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    renameSync(tmp, dest);
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
  }
}
function lock(project, id, fn) {
  return withRunLocks(runStorage(project, { create: true }).roots, id, fn);
}
export function checkpointState(project, runId, storage = runStorage(project)) {
  const p = root(project);
  const state = readRunFile(location(p, runId, storage), runId);
  if (!sameProjectPath(p, state.project)) fail('Invalid checkpoint or project binding');
  return state;
}
export function readCheckpoint({ project, runId, releaseRoot } = {}) {
  const state = checkpointState(project, runId);
  const { definition, digest } = loadDefinition(releaseRoot, state.stack);
  if (
    state.releaseId !== path.basename(path.resolve(releaseRoot || defaultRelease)) ||
    digest !== state.definitionDigest ||
    definition.id !== state.packId ||
    definition.version !== state.packVersion
  )
    fail('Pinned definition is unavailable or changed');
  const graph = graphFor(definition, state.graphId, state.graphVersion);
  const parentId = state.refreshLineage?.predecessorRunId;
  if (parentId && checkpointState(state.project, parentId).supersededBy?.runId !== runId)
    fail('Refresh did not finish. Retry refresh on the predecessor before continuing.');
  if (state.syncPredecessor && state.graphId === 'verification' && state.mode === 'manual') {
    const readSource = sourceId => {
      const source = checkpointState(state.project, sourceId);
      if (!source.syncPredecessor) {
        const g5 = source.decisions.findLast(d => d.nodeId === 'g5');
        if (g5?.supportingEvidence?.sync_grant) {
          checkRecordedDecision(source, graph.nodes.find(n => n.id === 'g5'), g5, definition);
          const bound = decisionSubjects(source);
          for (const name of ['modernize_report', 'verification_manifest', 'merge_context']) {
            if (!bound[name] || !isDeepStrictEqual(g5.subjects?.[name], bound[name]))
              fail('Original authorization no longer covers this evidence');
          }
        }
      }
      return source;
    };
    let approval;
    try { approval = resolveSyncGrant(state, readSource); }
    catch {
      // Optional delegation can fail independently of the checkpoint. Without
      // it normal manual rules apply and delegated merge submission is blocked.
      return { state, definition, graph, releaseRoot };
    }
    if (approval) {
      // A new risk assessment may no longer fit the owner's scope. In that case
      // route G5 back to its normal rule before assigning a reviewer.
      if (state.active.includes('g5')) {
        try { approval.execution(); } catch { return { state, definition, graph, releaseRoot }; }
      }
      delegatedSync.set(state, approval);
    }
  }
  return { state, definition, graph, releaseRoot };
}
// A checksummed local file does not make a scheduled run executable. Until an
// authenticated broker can reserve and dispatch the graph, no engine path may
// turn a manufactured checkpoint into legacy instructions or side effects.
function requireSchedulingHost(c) {
  if (c.graph.id === 'implementation-continue' && c.graph.version === '0.1.0')
    fail('parent_obligation_state_and_inherited_budgets_required');
  // A scheduled run may start and plan its tickets without a host. Once
  // plan-tickets has completed, status, submit, review, decide and the other
  // gated calls refuse until the local host has an enable
  // record for this run and this exact plan. That is an enable check, not proof
  // of admission: no reservation is required to continue.
  if ((c.graph.id === 'implementation' && c.graph.version === '0.2.0' || c.state.inputs?.delivery_scheduling) &&
      c.state.completed?.['plan-tickets']) {
    const plan = c.state.artifacts?.technical_tickets?.value;
    if (!plan || !localSchedulingEnabled(c.state.project, c.state.runId, sha256(plan)))
      fail('scheduler_host_unavailable: run `schedule propose` and `schedule enable` for the current plan before continuing a scheduled run');
  }
}
function event(state, type, details) {
  state.events.push({ sequence: state.events.length + 1, time: new Date().toISOString(), type, ...details });
  state.revision++;
}
function guard() {
  if (hasPaperclipAssignment())
    fail('Paperclip dispatch detected. Continue in the host.');
}
function rulesFor(state, node, definition) {
  const type = node.type === 'task' ? node.review?.decisionType : node.decisionType;
  const grant = delegatedSync.get(state)?.grant;
  const mode = grant?.gates.includes(type) && !state.escalated?.[node.id] ? grant.successorMode : state.mode;
  return (definition.decisionRules ?? []).filter(rule => rule.mode === mode && rule.type === type);
}
function harnessAgentRole(state, node, rules) {
  const role = node.type === 'decision' ? node.role : node.review?.supervisorRole;
  if (state.approvalMode === 'harness' && !state.escalated?.[node.id] && role && rules.length &&
      rules.every(rule => !rule.requiresHuman && rule.allowedKinds?.includes('agent') &&
        (!rule.allowedRoles || rule.allowedRoles.includes(role)))) return role;
}
function hasExecutionIdentity(payload) {
  return typeof payload.actor === 'string' && !!payload.actor.trim() && payload.actor !== localOwner.id &&
    typeof payload.session === 'string' && !!payload.session.trim();
}
function harnessExecution() {
  const codex = process.env.CODEX_THREAD_ID;
  const t3 = process.env.T3CODE_THREAD_ID;
  if (codex || t3) return [
    ...(codex ? [hash(`codex:${codex}`)] : []),
    ...(t3 ? [hash(`t3:${t3}`)] : []),
  ];
}
function mutation(opts, action, fn, proposal) {
  guard();
  return lock(opts.project, opts.runId, () => {
    const c = readCheckpoint(opts);
    requireSchedulingHost(c);
    if (c.state.handoff) fail('Run is frozen for handoff');
    // A replaced run takes no further input, so a late reply cannot act on it.
    if (c.state.supersededBy)
      fail('Run was superseded by ' + c.state.supersededBy.runId + ' after the PR changed. Continue there; this run accepts no further input.');
    c.hostFacts = opts.hostFacts;
    checkDomain({ ...c, action: 'recover', node: null, payload: {} });
    let receipt, localActor;
    const localNode = proposal && c.state.approvalMode === 'harness' &&
      current(c, proposal.nodeId, action === 'review' ? 'task' : 'decision');
    if (localNode && (localNode.type === 'decision' || localNode.review?.decisionType)) {
      if (proposal.authority !== undefined) fail('Harness proposals must omit authority');
      const role = harnessAgentRole(c.state, localNode, rulesFor(c.state, localNode, c.definition));
      if (role) {
        if (!hasExecutionIdentity(proposal)) fail(`Supply the actual agent actor and session executing the ${role} role`);
        if (proposal.role !== undefined && proposal.role !== role) fail(`This node assigns the ${role} role`);
        localActor = { id: proposal.actor, kind: 'agent', roles: [role] };
        delete proposal.confirmsClaims;
        proposal = { ...proposal, harnessExecution: harnessExecution(), authority: { method: 'harness-agent', role } };
        const digest = hash(decisionBytes(c.state, localNode, proposal));
        proposal = { ...proposal, kind: localActor.kind, roles: localActor.roles, authority: { ...proposal.authority, digest } };
      } else {
        if (proposal.actor !== undefined && proposal.actor !== localOwner.id)
          fail('For a harness confirmation omit actor or use local-owner');
        localActor = localOwner;
        proposal = { ...proposal, actor: localOwner.id, kind: localOwner.kind, roles: localOwner.roles };
        // The owner review of a submission also confirms the claims it carried.
        const claims = action === 'review' ? c.state.pendingReview?.[localNode.id]?.harnessClaims : undefined;
        if (claims) proposal.confirmsClaims = claims;
        else delete proposal.confirmsClaims;
        const risk = proposal.supportingEvidence?.risk_brief;
        if (c.state.riskBriefVersion === 1 && (risk !== undefined || riskRequired(localNode.id, proposal.outcome)))
          riskSummary(risk);
        receipt = confirmation(c.state, decisionBytes(c.state, localNode, proposal));
        proposal.authority = { method: 'harness', digest: receipt.digest };
      }
    }
    if (opts.confirmDigest && (!c.state.confirmationReplay || receipt?.digest !== opts.confirmDigest))
      fail('The checkpoint or proposal changed. Request the current proposal.');
    const result = fn(c, proposal, localActor);
    // Validate the whole transition before presenting it. Only persist it after consent.
    if (opts.confirmDigest) recordConfirmation({ state: c.state, digest: receipt.digest }, 'confirm');
    if (receipt && !receipt.accepted()) return receipt.request(opts.replyContext);
    if (c.harnessAttestation && !c.harnessAttestation.accepted()) return c.harnessAttestation.request(opts.replyContext);
    save(opts.project, c.state);
    // submit has no harness proposal, so it names its node for the grooming ledger here.
    return afterGroomingTransition(opts.project, c.state, action, proposal ?? (c.submittedNode && { nodeId: c.submittedNode }), result ?? c.state);
  });
}
// Grooming ledger writes and architecture offers follow a saved transition. A failed write
// leaves the run applied and reports the idempotent repair command.
function afterGroomingTransition(project, state, action, proposal, result) {
  const extra = {};
  try {
    if (state.graphId === 'codebase-grooming' && ['submit', 'decide'].includes(action) && proposal?.nodeId) {
      const decision = action === 'decide' ? state.decisions.at(-1) : undefined;
      const ledger = syncGroomingLedger(state, { action, nodeId: proposal.nodeId, outcome: decision?.outcome,
        decisionId: decision?.nodeId === proposal.nodeId ? decision.id : undefined, attempt: state.attempts?.[proposal.nodeId] });
      if (ledger) extra.groomingLedger = ledger;
    }
    if (state.inputs?.grooming_handoff && state.graphId !== 'codebase-grooming' && action === 'submit' && proposal?.nodeId) {
      const ledger = recordDownstreamGrooming(state, { action, nodeId: proposal.nodeId });
      if (ledger) extra.groomingLedger = ledger;
    }
    if (state.graphId === 'architecture-improvement' && !state.active.length) {
      const offer = recordArchitectureOffer(project, state);
      if (offer && ['pending', 'later'].includes(offer.status)) extra.groomingOffer = offer;
    }
  } catch (error) {
    extra.groomingLedgerError = { message: error.message, repair: state.graphId === 'architecture-improvement'
      ? 'polyforge grooming offers' : 'polyforge grooming sync --run ' + state.runId };
  }
  return Object.keys(extra).length && result === state ? Object.assign(result, extra) : result;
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
  if (enabled(state)) {
    const last = state.events.at(-1);
    last.decisionPending = state.active.some(id => graph.nodes.find(n => n.id === id)?.type === 'decision');
    last.idle = state.active.some(id => councilSeats.includes(id)) && !councilStarted(state);
  }
  if (
    graph.workflowContract &&
    !state.active.length &&
    !state.ends.some(({ output }) => ['human_decision_pending', 'rework_required'].includes(output))
  )
    state.workflowOutput = mappedOutputs(graph, state);
}
const prJuriesRequest = Symbol('explicit project PR review');
// Only startRefreshSuccessor holds this key, after it re-verified the Git proof itself.
const refreshSuccessorRequest = Symbol('verified refresh successor');

export function start({
  project,
  releaseRoot,
  stack,
  graphId,
  graphVersion,
  mode,
  inputs = {},
  runId,
  dispatch,
  childOf,
  [prJuriesRequest]: requestedPrReview,
  [refreshSuccessorRequest]: refreshSuccessor,
  inheritedReview,
  attestation,
  hostFacts,
  approvalMode = Object.hasOwn(process.env, 'POLYFORGE_AUTHORITY') ? 'signed' : 'harness',
} = {}) {
  project = root(project);
  if (dispatch === 'paperclip' || hasPaperclipAssignment())
    fail('Paperclip dispatch detected; continue in the existing host run instead of starting another run');
  if (!['manual', 'assisted', 'autonomous'].includes(mode))
    fail('Explicit mode must be manual, assisted or autonomous');
  if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) fail('Inputs must be an object');
  if (runId === undefined && inputs.initial_contract_baseline?.version === 2)
    fail('Specify a stable --run ID for scoped baseline approval');
  if (runId === undefined) runId = randomUUID();
  if (!isRunId(runId)) fail('Invalid run ID');
  const { definition, digest } = loadDefinition(releaseRoot, stack);
  const target = targetEntryVersion(definition, graphId, inputs);
  if (graphVersion && target) {
    let compatible = target;
    while (compatible && compatible !== graphVersion) compatible = previousContractedEntry[graphId]?.[compatible];
    if (!compatible) fail('Explicit graph version conflicts with the contracted entry version for these inputs');
  }
  const graph = graphFor(definition, graphId, graphVersion || target);
  if (graph.id === 'verification' && Number.isSafeInteger(inputs.pr_head?.pullNumber)) {
    const block = verificationQueueBlock(project, inputs.pr_head);
    if (block) fail('Verification waits for the queued PR #' + block.nextPullNumber + ' (' + block.reason + ')');
  }
  if (graph.id === prJuries && !requestedPrReview) fail('Start the PR review with juries-start --pr NUMBER');
  const usesInitialBaseline = Object.hasOwn(inputs, 'initial_contract_baseline');
  const usesLocalRevision = Object.hasOwn(inputs, 'local_contract_revision');
  const scoped = inputs.initial_contract_baseline?.version === 2;
  const harness = approvalMode === 'harness';
  const signedAssisted = approvalMode === 'signed' && mode === 'assisted';
  const harnessBaseline = harness && !attestation;
  if (definition.id === 'adlc' && graph.id === 'technical-design' && !scoped && hasScopedProductPin(project, inputs.contract_pins))
    fail('Technical design with a v2 baseline pin requires scoped inputs from import-baseline --contract ID');
  if (usesInitialBaseline && usesLocalRevision) fail('Select either an initial baseline or a local contract revision');
  if (usesLocalRevision) {
    if (definition.id !== 'adlc' || graph.id !== 'implementation' || !['0.1.13', '0.1.14', '0.1.15', '0.1.16', '0.1.17'].includes(graph.version) ||
        childOf || !(harnessBaseline || signedAssisted))
      fail('Reviewed contract revisions require local implementation@0.1.13, 0.1.14, 0.1.15, 0.1.16 or 0.1.17 with harness or signed assisted approval');
  }
  if (usesInitialBaseline) {
    const scopedDesign = scoped && graph.id === 'technical-design' &&
      ['0.1.7', '0.1.8', '0.1.9', '0.1.10'].includes(graph.version);
    const implementation = graph.id === 'implementation' && ['0.1.11', '0.1.12', '0.1.13', '0.1.14', '0.1.15', '0.1.16', '0.1.17'].includes(graph.version);
    if (definition.id !== 'adlc' || !(implementation || scopedDesign) ||
        childOf || !(harnessBaseline || signedAssisted)) {
      if (scoped) fail('Scoped baselines require a supported local technical-design or implementation workflow with harness or signed assisted approval');
      fail('Reviewed initial baselines require local implementation@0.1.11, 0.1.12, 0.1.13, 0.1.14, 0.1.15, 0.1.16 or 0.1.17 with harness or signed assisted approval');
    }
  }
  if (harnessBaseline) {
    const claims = harnessBaselineClaims(mode, inputs);
    if (claims) attestation = { method: 'harness', claims };
  }
  for (const reserved of ['syncPredecessor', 'repairPredecessor', 'refreshLineage'])
    if (Object.hasOwn(inputs, reserved)) fail(reserved + ' is created only by polyforge refresh');
  if (Object.hasOwn(inputs, 'hostObservation') && inputs.hostObservation !== true) fail('hostObservation must be true');
  // A refresh successor keeps the predecessor's inputs exactly, so its opt-in travels with the trusted request.
  // New personal PR runs with no legacy attestation use live facts by default.
  // Leave the immutable inputs intact. Existing checkpoints keep their original path.
  const observeNewPull = harness && !attestation && definition.id === 'adlc' && graph.id === 'verification' &&
    graph.requiredRunInputs?.includes('contract_pins') && inputs.pr_head?.repository &&
    inputs.pr_head.pullNumber && Array.isArray(inputs.contract_pins);
  const hostObserved = inputs.hostObservation === true || !!refreshSuccessor || Boolean(observeNewPull);
  if (hostObserved && !harness) fail('Host observation is available only in a personal harness run');
  // Pin-based starts need current, published contracts. The host reads them from Git.
  // The owner is never asked to confirm a boolean the host can establish.
  const observeStartClaims = hostObserved && definition.id === 'adlc' && observedStartGraphs.includes(graph.id) &&
    !usesInitialBaseline && !usesLocalRevision && Array.isArray(inputs.contract_pins) &&
    (!graph.version || graph.requiredRunInputs?.includes('contract_pins'));
  let hostStart;
  if (observeStartClaims) {
    if (attestation !== undefined && (!isHostAttestation(attestation) || Object.keys(attestation).some(key => key !== 'method') ))
      fail('A host-observed start takes no attestation claims');
    hostStart = observeStart(observationContext({ project, hostFacts }), inputs);
    attestation = { method: 'host-observation', claims: hostStart.claims, observations: hostStart.records };
  } else if (isHostAttestation(attestation)) fail('No host observation is defined for this start');
  if (graph.id === 'implementation-continue' && graph.version === '0.1.0')
    fail('parent_obligation_state_and_inherited_budgets_required');
  if (inputs.delivery_scheduling && !(graph.id === 'implementation' && graph.version === '0.2.0'))
    fail('delivery_scheduling_requires_implementation_0.2.0');
  const state = {
    schemaVersion: 1,
    ...(harness && { riskBriefVersion: 1 }),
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
    active: graph.id === prJuries ? [...councilSeats] : [graph.start],
    completed: {},
    ends: [],
    events: [],
    revision: 0,
  };
  const allowed = definition.graphStartRoles?.[graph.id];
  if (harness) {
    if (!refreshSuccessor && Object.hasOwn(process.env, 'POLYFORGE_AUTHORITY'))
      fail('Harness confirmation requires an environment without a configured operator authority');
    state.approvalMode = 'harness';
    state.confirmationStore = 'project';
    if (inheritedReview) state.inheritedReview = inheritedReview;
    if (!inputs.reviewModels && !inheritedReview?.models && graph.nodes.some(n => n.seat?.distinctVendor)) {
      const catalog = inheritedReview?.catalog ?? discoverReviewCatalog();
      if (catalog) state.reviewCatalog = catalog;
    }
    if (inputs.confirmationReplay === true) state.confirmationReplay = true;
    if (hostObserved) state.hostObservation = { version: observationVersion };
  }
  if (allowed) {
    const grant = harness ? { ...localOwner, modes: [mode] } : trust(project).starter;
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
  const startMessage = {
    project,
    releaseRoot,
    mode,
    stack,
    runId,
    graphId: graph.id,
    graphVersion: graph.version,
    inputs,
    attestation,
  };
  const harnessStart = isHarnessAttestation(attestation);
  if (harnessStart) checkHarnessAttestation(state, attestation);
  const attestor = harnessStart ? harnessAttestor : hostStart ? hostObserver : verifyStartAttestation(startMessage);
  if (attestation && !attestor) fail('Invalid start attestation');
  if (attestor) state.startAttestation = attestation;
  if (usesInitialBaseline) {
    state.initialContractBaseline = graph.id === 'technical-design'
      ? verifyScopedProductBaseline(project, inputs)
      : verifyInitialImplementationBaseline(project, inputs);
    if (state.initialContractBaseline.version === 2 && !harnessStart) checkPrApproval(inputs, attestation, attestor);
  }
  if (usesLocalRevision) state.localContractRevision = verifyLocalContractRevision(project, inputs);
  if (refreshSuccessor) Object.assign(state, refreshSuccessor);
  if (graph.hostAdmission) {
    if (!attestor?.roles.includes('evidence-attestor'))
      fail('Small change requires attested checkout inspection');
    if (!(graph.hostAdmission.modes ?? ['manual']).includes(mode))
      fail('Small-change graph does not support this mode');
    state.admission = evaluateAdmission({ input: inputs, mode, graphVersion: graph.version }, attestation.claims.checkout,
      { autonomousApproved: !harnessStart && !hostStart && attestor.roles.includes('human-owner') });
    if (state.admission.outcome !== 'eligible')
      fail(state.admission.reason + '. Use ' + graph.hostAdmission.standardGraphId);
  }
  checkDomain({
    definition,
    graph,
    node: null,
    state,
    releaseRoot,
    action: 'start',
    payload: {
      inputs,
      attestation,
      attestationVerified: !!attestor,
      verifiedClaims: attestor ? attestation.claims : undefined,
      attestorRoles: attestor?.roles || [],
    },
  });
  // Validate the whole start before asking the owner to confirm its claims.
  if (harnessStart) {
    const receipt = confirmation(state, harnessAttestationMessage(startSigningMessage(startMessage)), { replay: false });
    if (existsSync(location(project, runId))) fail('Run already exists');
    if (!receipt.accepted()) return receipt.request();
    state.startAttestation = { ...attestation, confirmation: receipt.digest };
  }
  return lock(project, runId, () => {
    if (existsSync(location(project, runId))) fail('Run already exists');
    event(state, 'start', {});
    advance({ state, definition, graph });
    save(project, state);
    if (state.graphId === 'codebase-grooming') {
      try { const ledger = syncGroomingLedger(state, { action: 'start' }); if (ledger) state.groomingLedger = ledger; }
      catch (error) { state.groomingLedgerError = { message: error.message, repair: 'polyforge grooming sync --run ' + runId }; }
    } else if (state.inputs?.grooming_handoff) {
      // The receiving run and its PR are recorded so a later run for the PR cannot omit the handoff.
      try { const ledger = recordDownstreamGrooming(state, { action: 'start', at: state.events[0]?.time }); if (ledger) state.groomingLedger = ledger; }
      catch (error) { state.groomingLedgerError = { message: error.message, repair: 'polyforge grooming sync --run ' + runId }; }
    }
    return state;
  });
}
export function portableReviewSummary(state) {
  const route = reviewHandoffs[state?.graphId];
  const record = state?.artifacts?.review_handoff_receipt;
  if (record && record.nodeId === route?.receiver && state.ends.some(end => end.nodeId === route.terminal))
    return { reviewHandoff: record.value };
  if (state?.packId !== 'adlc') return {};
  if (state.graphId === 'implementation' && ['0.1.13', '0.1.14', '0.1.15', '0.1.16', '0.1.17'].includes(state.graphVersion) &&
      state.ends.some(end => end.output === 'spike_prerequisites_blocked'))
    return { spikeReadiness: state.artifacts.spike_readiness.value };
  if (state.graphId === 'implementation' && ['0.1.12', '0.1.13', '0.1.14', '0.1.15', '0.1.16', '0.1.17'].includes(state.graphVersion)) {
    const receipt = state.artifacts.spike_return_receipt?.value;
    if (receipt && state.ends.some(end => end.output === 'return_to_' + receipt.outcome)) {
      const { sourceDecisionId, outcome, ownerId, trackingRef, nextAction, resumeWhen, dependencies, evidenceRefs } = receipt;
      return { spikeReturn: { sourceDecisionId, outcome, ownerId, trackingRef, nextAction, resumeWhen, dependencies, evidenceRefs } };
    }
  }
  if (state.graphId === 'request-triage') {
    const gate = 'triage-disposition';
    const decision = state.decisions.findLast(item => item.nodeId === gate);
    const outcome = state.completed[gate]?.outcome;
    if (!decision || decision.outcome !== outcome) return {};
    const summary = triageSummary(state.artifacts.triage_report?.value, outcome, decision.rationale);
    if (summary) {
      if (outcome === 'ready' && state.completed.g1?.outcome === 'hold') summary.deliveryStatus = 'held';
      return { triageSummary: summary };
    }
  }
  if (state.graphId === 'bug-fast-lane') {
    const pr = state.artifacts.implementation_pr;
    const assignment = state.assignments?.['integrate-candidate'];
    if (pr?.nodeId === 'integrate-candidate' && assignment?.defectCaseReview &&
        (assignment.attempt ?? state.attempts?.['integrate-candidate']) === pr.attempt)
      return { defectCaseReview: assignment.defectCaseReview };
  }
  return {};
}

function workflowStatus(opts) {
  const c = readCheckpoint(opts);
  requireSchedulingHost(c);
  return {
    ...withholdSelfReview(c.state),
    ...(enabled(c.state) && { deliveryMetrics: metrics(c.state) }),
    ...(delegatedSync.has(c.state) && { syncGrantId: delegatedSync.get(c.state).grant.id }),
    ...(c.state.scheduling ? { scheduler: schedulerStatus({ project: c.state.project, deliveryKey: c.state.runId }) } : {}),
    ...portableReviewSummary(c.state),
    instructions: c.state.active.map((id) => {
      const n = c.graph.nodes.find((x) => x.id === id);
      const fields =
        c.definition.id === 'creative-team'
          ? Object.fromEntries((n.produces || []).map((k) => [k, requiredCreativeFields(k)]))
          : undefined;
      const rules = rulesFor(c.state, n, c.definition);
      const pending = c.state.pendingReview?.[id];
      const role = (pending || n.type === 'decision') && harnessAgentRole(c.state, n, rules);
      const packet = pending && n.review?.decisionType ? reviewPacket(c.state, id, pending.attempt) : undefined;
      // Portable execution stays local regardless of how the contract was admitted.
      const portableImplementation = c.graph.id === 'implementation' && ['0.1.15', '0.1.16', '0.1.17'].includes(c.graph.version);
      const local = portableImplementation || c.state.initialContractBaseline || c.state.localContractRevision;
      const reviewedPlan = ['0.1.13', '0.1.14', '0.1.15', '0.1.16', '0.1.17'].includes(c.graph.version) && n.id === 'inspect-spike';
      const localSpike = portableImplementation && n.id === 'run-spike' &&
        (['0.1.16', '0.1.17'].includes(c.graph.version) ? feasibilityGuidance : spikeExecutionGuidance);
      const localPurpose = local && !reviewedPlan && localImplementationPurpose[n.id];
      const acceptanceGuidance = c.state.inputs?.ticketAcceptance && {
        'plan-tickets': 'Assign the preregistered capacityCriteria IDs and review functional and capacity checks separately.',
        'build-tickets': 'Bind ticketPlan and record functional evidence for each ledger entry. Capacity may remain pending.',
        'integrate-candidate': 'Bind ticketPlan and capacityResults to the integrated head. See Preregister ticket acceptance in docs/running.md.'
      }[n.id];
      const readinessGuidance = c.state.inputs?.projectReadiness && {
        'assess-spike-readiness': 'Check the run-wide IDs in implementationPrerequisites against the pinned project inventory and reuse their owner and tracking reference.',
        'plan-tickets': 'Cite baseCommit and catalogPath. Cross-check requires and blockedPrerequisites on each ticket against the reviewed capability and DDL inventory.',
        'build-tickets': 'Record tickets held by shared prerequisites and their dependents as blocked. Independent tickets can proceed.'
      }[n.id];
      const selfReviewGuidance = c.state.inputs?.ticketAcceptance?.version === 2 && {
        'plan-tickets': 'For high-risk tickets name the targeted regression in focusedCheck.',
        'build-tickets': 'Check each ticket diff against its acceptanceCheck once. Reuse passing evidence in selfReviewRef and record selfReviewMs. For a planned risk or a corrected finding attach focusedResult on the green commit. See Ticket self-review pilot in docs/running.md.'
      }[n.id];
      const waitingForStart = councilGraph(c.graph) && councilSeats.includes(id) && !councilStarted(c.state);
      const optimization = enabled(c.state) && {
        'run-spike': 'Use a distinct developer actor and session and record executionRef on spike_conclusion.',
        'plan-tickets': 'Record exact likelyFiles and only true dependencies. Keep unrelated tickets independently dispatchable.',
        'build-tickets': 'Use delivery to start all ready tickets. Reuse verified evidence for unaffected work. On scoped rework cite supportingEvidence.reworkScope with ticketIds and ref.',
        'implementation-gate': 'For scoped rework cite supportingEvidence.reworkScope with ticketIds and ref. Omit it if the impact is uncertain.'
      }[id];
      const purpose = waitingForStart ? 'Wait for the operator to request PolyForge Juries ' + c.state.runId + ' in chat or run polyforge juries-start --run ' + c.state.runId :
        [localPurpose || n.purpose, localSpike, acceptanceGuidance, readinessGuidance, selfReviewGuidance, optimization].filter(Boolean).join(' ');
      return { ...n, ...(purpose && { purpose }), fields, rules,
        ...(repair(c.state, id) && { repair: repair(c.state, id) }),
        ...(role && { harnessAgentRole: role }), reviewPacket: packet, methods: c.definition.workflowMethods?.[c.graph.id] || [] };
    }),
  };
}
function arenaSource(state) {
  const scope = state.artifacts.product_scope ?? state.artifacts.scope_record;
  return { rubric: scope?.value?.rubric, authorExecution: state.assignments['candidate-a'].session,
    draftA: state.artifacts.draft_a?.value, draftB: state.artifacts.draft_b?.value };
}

function blindJudge(node) {
  return node?.seat?.preferVendorOutside && ['judge', 'judge-peer'].includes(node.id);
}

function judgeBrief(state, node) {
  return { runId: state.runId, nodeId: node.id, revision: state.revision, instruction: node.purpose,
    produces: node.produces, packet: blindArenaPacket(arenaSource(state), node.id === 'judge-peer') };
}

function candidateBrief(state, node) {
  return { runId: state.runId, nodeId: node.id, revision: state.revision, instruction: node.purpose,
    produces: node.produces, scope: (state.artifacts.product_scope ?? state.artifacts.scope_record)?.value,
    accepted_intent: state.inputs.accepted_intent };
}

function isolatedBrief(state) {
  const judge = state.instructions.find(blindJudge);
  if (judge) return judgeBrief(state, judge);
  const second = state.instructions.find(node => node.id === 'candidate-b' && node.seat?.name === 'candidate-b');
  if (second) return candidateBrief(state, second);
}

export function status(opts) {
  const state = workflowStatus(opts);
  return isolatedBrief(state) ?? state;
}

function queuedVerification(state) {
  const pull = state.inputs?.pr_head;
  return state.graphId === 'verification' && Number.isSafeInteger(pull?.pullNumber)
    ? verificationQueueBlock(state.project, pull)
    : null;
}

export function next(opts) {
  const state = workflowStatus(opts);
  const queue = state.active.length && queuedVerification(state);
  if (queue) return { ...state, instructions: [], action: 'wait-merge-queue', queue };
  const brief = isolatedBrief(state);
  if (brief) return brief;
  if (state.handoff) return { ...state, instructions: [] };
  if (!state.instructions.length) return state;
  checkLocalImplementationContract(state, opts.releaseRoot);
  const feature = artifactValue(state, 'feature') ?? state.inputs.workflowInput?.feature;
  return { ...state, projectMemory: readProjectMemory(state.project, feature) };
}

// A first-pass reviewer must not inherit the coordinator's checkpoint or author narrative.
export function reviewBrief(opts, nodeId, { observations = false } = {}) {
  guard();
  const c = readCheckpoint(opts);
  requireSchedulingHost(c);
  const { state, graph } = c;
  const selected = graph.nodes.find(node => node.id === nodeId);
  if (!state.handoff && state.active.includes(nodeId) && blindJudge(selected)) return judgeBrief(state, selected);
  const attempt = state.pendingReview?.[nodeId]?.attempt;
  if (state.handoff || !state.active.includes(nodeId) || !attempt)
    fail('Select an active node with a pending review');
  checkLocalImplementationContract(state, opts.releaseRoot);
  const node = graph.nodes.find(node => node.id === nodeId);
  const { candidateRefs } = reviewPacket(state, nodeId, attempt);
  const measurements = [];
  if (observations) for (const record of state.artifactHistory.filter(row => row.nodeId === nodeId && row.attempt === attempt)) {
    const facts = {};
    // Only typed numeric facts can enter the optional blind extract.
    for (const key of ['expectedSamples', 'observedSamples', 'testsPassed', 'testsFailed', 'testsSkipped', 'durationMs']) {
      const value = record.value?.measurements?.[key];
      if (Number.isSafeInteger(value) && value >= 0) facts[key] = value;
    }
    if (Object.keys(facts).length) measurements.push({ kind: record.name, version: record.version, facts });
  }
  return { runId: state.runId, revision: state.revision, graphId: graph.id, graphVersion: graph.version,
    ...(repair(state, nodeId) && { repair: repair(state, nodeId) }),
    nodeId, attempt, supervisorRole: node.review.supervisorRole, candidateRefs, ...(observations && { measurements }),
    ...(graph.id === 'implementation' && graph.version === '0.1.15' && nodeId === 'inspect-spike' && {
      scopeReview: 'Reject full regression, duplicate checks or acceptance matrices hidden in a probe. Verify ordinary tests cannot resolve the uncertainty, each probe can change the decision, and the budget and early stop are minimal.'
    }),
    instruction: observations
      ? 'Verify the reported measurements against the pinned candidate. Treat omitted facts as unknown. Record independent findings before reading author commentary.'
      : 'Inspect the versioned candidate using separately prepared technical evidence. Save your initial findings and disposition before reading the author guide, self-review or full checkpoint. Ask the coordinator for a clean technical extract if it is missing.' };
}

function personalModels(state) {
  return state.inputs.reviewModels ?? state.inheritedReview?.models;
}

// The coordinating harness can enumerate more providers than a standalone CLI.
// Refreshing a catalog cannot change recorded executions or operator assignments.
export function recordReviewCatalog(opts, catalog) {
  return mutation(opts, 'review-catalog', ({ state, graph }) => {
    if (state.approvalMode !== 'harness' || personalModels(state)) fail('Only automatic personal inventories can be refreshed');
    if (!graph.nodes.some(n => n.seat?.distinctVendor) || !state.active.length) fail('Expected an active review workflow');
    if (!Array.isArray(catalog?.providers) && !Array.isArray(catalog?.models)) fail('Expected a host model catalog');
    const models = normalizeReviewCatalog(catalog);
    state.reviewCatalog = { source: 'host', models };
    event(state, 'review-catalog', { count: models.length });
    return { runId: state.runId, count: models.length };
  });
}

function nextRoute(state, node, opts) {
  const nodeId = node.id;
  if (state.scheduler && nodeId === 'build-tickets')
    return { nodeId, action: ['confirm-start', 'stop'].includes(state.scheduler.nextAction?.code) ? 'schedule-request' : state.scheduler.nextAction?.code ?? 'schedule-request', scheduler: state.scheduler };
  if (state.pendingReview?.[nodeId]) return { nodeId, action: 'review', ...(node.harnessAgentRole && { role: node.harnessAgentRole }) };
  if (node.type === 'join') return { nodeId, action: 'wait-join' };
  const childRunId = state.children?.[nodeId];
  if (childRunId) return { nodeId, action: 'inspect-child', childRunId };
  try {
    requireInputs(state, node);
  } catch (error) {
    return { nodeId, action: 'wait-input', reason: error.message };
  }
  if (node.type === 'workflow') return { nodeId, action: 'child-start' };
  if (state.graphId === 'codebase-grooming' && nodeId === 'first-assessment')
    return { nodeId, action: 'dispatch', subagent: { freshContext: true, readOnly: true, withhold: ['le_self_review'],
      declare: ['actor', 'session', 'isolationEvidence'], inputs: ['grooming_report', 'audit_scope', 'check_manifest'] }, instruction: node.purpose };
  if ((state.graphId === prJuries || (state.graphId === 'implementation' && ['0.1.14', '0.1.15', '0.1.16', '0.1.17'].includes(state.graphVersion))) && councilSeats.includes(nodeId)) {
    if (!councilStarted(state)) return { nodeId, action: 'wait-juries-start', reason: node.purpose };
    if (state.approvalMode === 'harness' && !personalModels(state) && !state.reviewCatalog) {
      const { repository, pullNumber, headSha } = councilPull(state);
      const avoidVendors = councilSeats.map((id) => state.assignments?.[id]?.seat?.vendor).filter(Boolean);
      return { nodeId, action: 'dispatch', subagent: { freshContext: true, readOnly: true, declare: ['actor', 'session', 'model', 'vendor'],
        ...(avoidVendors.length && { avoidVendors }), subject: { repository, pullNumber, headSha },
        contractPins: state.inputs.contract_pins }, instruction: node.purpose };
    }
    try {
      const c = readCheckpoint(opts);
      const seat = checkSeat(c, node, null, seatRoster(c, node));
      const { repository, pullNumber, headSha } = councilPull(state);
      return { nodeId, action: 'dispatch', subagent: { ...reviewTarget(seat), freshContext: true, readOnly: true,
        subject: { repository, pullNumber, headSha }, contractPins: state.inputs.contract_pins }, instruction: node.purpose };
    } catch (error) { return { nodeId, action: 'wait-seat', reason: error.message }; }
  }
  if (node.seat) {
    try {
      const c = readCheckpoint(opts);
      const roster = seatRoster(c, node);
      const assigned = state.approvalMode !== 'harness' || personalModels(state) || state.reviewCatalog
        ? checkSeat(c, node, null, roster) : null;
      return { nodeId, action: 'dispatch', subagent: { freshContext: true,
        ...reviewTarget(assigned),
        ...(blindJudge(node) && { readOnly: true }),
        ...(node.seat.name === 'candidate-a' ? candidateBrief(state, node) : isolatedBrief(state)) },
        instruction: node.purpose };
    } catch (error) { return { nodeId, action: 'wait-seat', reason: error.message,
      ...(error.reviewTier && { reviewTier: error.reviewTier }) }; }
  }
  if (node.type === 'decision') {
    if (!node.rules.length) return { nodeId, action: 'wait-rule' };
    if (node.harnessAgentRole) return { nodeId, action: 'decide', role: node.harnessAgentRole };
    const human = state.approvalMode === 'harness' || state.escalated?.[nodeId] === true || node.rules.some((rule) => rule.requiresHuman ||
      (rule.allowedKinds && !rule.allowedKinds.includes('agent')));
    return { nodeId, action: human ? 'wait-human' : 'decide' };
  }
  return { nodeId, action: 'dispatch' };
}

// A passive integration point. It never submits work or resumes a gate.
import { riskRequired, riskSummary } from './risk-brief.mjs';
import { ownerLanguage, ownerHints } from './owner-language.mjs';
export function hook(opts, { brief = false, target } = {}) {
  if (hasPaperclipAssignment()) return { action: 'host', dispatch: false };
  const s = workflowStatus(opts);
  const action = s.supersededBy
    ? 'superseded'
    : s.handoff
    ? 'frozen'
    : s.ends.some((e) => e.output === 'backlog_held')
      ? 'held'
      : !s.active.length
        ? 'ended'
        : 'inspect';
  const queue = action === 'inspect' && queuedVerification(s);
  if (queue) return { action: 'wait-merge-queue', dispatch: false, routes: [], queue,
    runId: s.runId, graphId: s.graphId, version: s.graphVersion, revision: s.revision, active: s.active, ends: s.ends };
  let baselineError;
  if (action === 'inspect') {
    try { checkLocalImplementationContract(s, opts.releaseRoot); }
    catch (error) { if (!brief) throw error; baselineError = error.message; }
  }
  const routes = action === 'inspect' ? s.instructions.map(node => {
    const route = nextRoute(s, node, opts);
    if (brief) route.owner = ['wait-human','wait-juries-start','wait-seat'].includes(route.action) ? 'human-owner' :
      route.action === 'review' ? (node.harnessAgentRole || (s.approvalMode === 'harness' && node.review?.decisionType ?
        'human-owner' : node.review?.supervisorRole)) : node.role;
    if (brief && enabled(s)) {
      if (node.seat) route.seat = true;
      if (route.action === 'review' && node.review?.decisionType && (!node.rules.length ||
          node.rules.some(r => r.requiresHuman || (r.allowedKinds && !r.allowedKinds.includes('agent')))))
        route.owner = 'human-owner';
    }
    return route;
  }) : [];
  const discovery = s.approvalMode === 'harness' && !personalModels(s) && s.reviewCatalog?.source !== 'host' &&
    s.instructions.some(node => node.seat && routes.some(route => route.nodeId === node.id &&
      ['dispatch', 'wait-seat'].includes(route.action))) ? {
      modelDiscovery: 'Before dispatch, read the host child model catalog (orchestrator_capabilities on T3) and run review-catalog --run ' +
        s.runId + ' --data FILE. Refresh the hook. Otherwise use the current routes.',
    } : {};
  const ownerSubjects = baselineError ? [] : routes.map(r => ownerHints(r.nodeId).subject).filter(Boolean);
  if (brief) return { ...discovery, ownerLanguage, ownerSubjects, runId: s.runId, graphId: s.graphId, version: s.graphVersion, revision: s.revision,
    action: baselineError ? 'wait-baseline' : action, routes: baselineError ? [] : routes, ...(baselineError && { reason: baselineError }),
    ...(target && { drift: statusDrift(s, target) }),
    ...(s.supersededBy && { supersededBy: s.supersededBy }),
    ...(action === 'inspect' && s.hostObservation && s.inputs?.pr_head && { refresh: localRefreshHint(s) }),
    ends: s.ends.map(e => e.output), ...(s.spikeReadiness?.outcome === 'blocked' && { blockers: s.spikeReadiness.prerequisites
      .filter(r => r.status === 'missing').map(({ capabilityId, owner, trackingRef }) => ({ capabilityId, owner, trackingRef })) }) };
  return { ...discovery, ownerLanguage, ownerSubjects, action, dispatch: false, runId: s.runId, revision: s.revision, active: s.active, ends: s.ends, routes,
    ...(s.supersededBy && { supersededBy: s.supersededBy }),
    ...(action === 'ended' && s.spikeReadiness && { spikeReadiness: s.spikeReadiness }),
    ...(action === 'ended' && s.spikeReturn && { spikeReturn: s.spikeReturn }),
    ...(s.scheduler ? { scheduler: s.scheduler } : {}),
    ...(action === 'ended' && s.reviewHandoff && { reviewHandoff: s.reviewHandoff }) };
}

// Local Git only: the hook is passive and never reaches the network. The live check is `polyforge drift`.
function localRefreshHint(state) {
  const command = 'polyforge refresh --run ' + state.runId;
  try {
    const git = gitFacts(state.project);
    const target = git.defaultTarget();
    const head = state.inputs.pr_head.headSha;
    if (!target || !git.has(head)) return { command, upToDate: null, source: 'local-git' };
    return { command, source: 'local-git', targetRef: target.ref, target: target.sha,
      upToDate: git.isAncestor(target.sha, head), ...(git.isAncestor(target.sha, head) ? {} : { advice: 'The target branch advanced. Run the command to synchronize and verify without asking the owner.' }) };
  } catch { return { command, upToDate: null, source: 'local-git' }; }
}

const nextTaskAttempt = (state, nodeId) => (state.attempts[nodeId] ?? 0) + 1;

function retainLegacySubmissionAttestation(state, nodeId) {
  const assignment = state.assignments?.[nodeId];
  const attempt = assignment?.attempt ?? state.attempts[nodeId];
  if (!assignment?.attestation || !attempt ||
      state.submissionAttestations?.some((record) => record.nodeId === nodeId && record.attempt === attempt)) return;
  // Older checkpoints saved the attestation but did not retain its signing bytes.
  (state.submissionAttestations ??= []).push({ nodeId, attempt, attestation: assignment.attestation });
}

export function submit(opts, payload) {
  return mutation(opts, 'submit', (c) => {
    const queue = queuedVerification(c.state);
    if (queue) fail('Verification waits for the queued PR #' + queue.nextPullNumber + ' (' + queue.reason + ')');
    const n = current(c, payload.nodeId, 'task');
    c.submittedNode = n.id;
    if (n.id === 'request-merge') {
      const record = c.state.decisions.findLast(d => d.nodeId === 'g5');
      if (record?.syncAuthorization || (c.state.syncPredecessor && c.state.mode === 'manual' && record?.kind === 'agent')) {
        const live = delegatedSync.get(c.state)?.execution();
        if (!live || !isDeepStrictEqual(live, record.syncAuthorization))
          fail('Clean sync authorization expired, revoked or changed. Reopen the merge decision.');
      }
    }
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
    if (['candidate-a', 'candidate-b'].includes(n.id) && c.graph.nodes.some(item => item.id === 'judge-peer')) {
      const draft = payload.artifacts[n.produces[0]].value;
      if (typeof draft?.text !== 'string' || !draft.text.trim()) fail('Submit anonymous draft text');
    }
    const defectLane = c.state.packId === 'adlc' && c.graph.id === 'bug-fast-lane' && ['0.1.1', '0.1.2'].includes(c.graph.version);
    if (defectLane && (n.id === 'fix-defect' || n.id === 'integrate-candidate')) {
      const red = c.state.artifacts.red_test_commit;
      if (red?.nodeId !== 'defect-red-check' || !c.state.completed['defect-red-check']) fail('Missing recorded red test');
      if (n.id === 'fix-defect') {
        verifyFrozenRedTests(c.state.project, red.value, payload.artifacts.defect_fix_proof?.value);
      } else {
        const proof = c.state.artifacts.defect_fix_proof;
        if (proof?.nodeId !== 'fix-defect' || !c.state.completed['fix-defect']) fail('Missing recorded defect fix proof');
        verifyFrozenRedTests(c.state.project, red.value, proof.value,
          { headSha: payload.artifacts.implementation_pr?.value?.headSha });
      }
    }
    // When the local owner reviews this node, that review confirms the claims too.
    const ownerReview = c.state.approvalMode === 'harness' && !!n.review?.decisionType &&
      !harnessAgentRole(c.state, n, rulesFor(c.state, n, c.definition));
    c.hostFacts = opts.hostFacts;
    const host = hostObserve(c, n, 'submit', payload);
    const ownerClaims = host ? host.owned : isHarnessAttestation(payload.attestation) ? payload.attestation.claims : undefined;
    const deferClaims = ownerReview && !!ownerClaims && Object.keys(ownerClaims).length > 0;
    const verified = attestationFor(c, n, payload, deferClaims, host);
    const observer = verified?.key;
    if (c.graph.hostAdmission?.reviewedNodeId === n.id) {
      if (!observer?.roles.includes('evidence-attestor')) fail('Attested committed diff and checks required');
      const result = evaluateSubmission(
        c.state,
        Object.entries(payload.artifacts).map(([kind, a]) => ({ ...a, kind })),
        payload.attestation.claims.checkout,
      );
      if (result.outcome !== 'eligible') fail(result.reason);
      c.state.submissionInspection = { result, attestation: payload.attestation };
    }
    if (payload.attestation && !observer) fail('Invalid submission attestation');
    const declaredSeat = n.seat && c.state.approvalMode === 'harness' && !payload.attestation?.claims?.executionVerified;
    if (declaredSeat && ![payload.model, payload.vendor].every((x) => typeof x === 'string' && x.trim()))
      fail('Record the model and vendor that executed this seat');
    if (
      n.seat && !declaredSeat &&
      (!observer?.roles.includes('evidence-attestor') || !payload.attestation.claims.executionVerified)
    )
      fail('Model seats need a signed observation of the actual execution');
    if (enabled(c.state) && n.id === 'run-spike') {
      const plan = c.state.artifacts.spike_plan;
      const ref = payload.artifacts.spike_conclusion?.value?.executionRef;
      if (!plan || plan.actor === payload.actor || plan.session === payload.session || typeof ref !== 'string' || !ref.trim())
        fail('Spike requires a distinct developer, session and executionRef');
    }
    requireRepair(c.state, n, payload.artifacts);
    checkDomain({
      ...c,
      node: n,
      action: 'submit',
      payload: {
        ...payload,
        attestationVerified: !!observer,
        verifiedClaims: observer ? (verified.claims ?? payload.attestation.claims) : undefined,
        attestorRoles: observer?.roles || [],
        hostObserved: !!host,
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
    const seat = n.seat ? { ...checkSeat(c, n, payload, seatRoster(c, n, payload)),
      ...(declaredSeat && { declared: true }) } : undefined;
    let arenaRoute;
    if (blindJudge(n)) {
      const peer = n.id === 'judge-peer';
      const ballot = payload.artifacts[n.produces[0]].value;
      const reports = peer ? [c.state.artifacts.arena_report.value, ballot] : [ballot];
      const feedback = arenaFeedback(arenaSource(c.state), reports);
      if (!peer) arenaRoute = seat.reviewTier === 'P2' ? 'dual' : 'single';
      if (arenaRoute !== 'dual') c.state.arenaFeedback = feedback;
    }
    const attempt = nextTaskAttempt(c.state, n.id);
    retainLegacySubmissionAttestation(c.state, n.id);
    (c.state.assignments ??= {})[n.id] = {
      attempt,
      actor: payload.actor,
      session: payload.session,
      isolationEvidence: payload.isolationEvidence,
      attestation: payload.attestation,
      seat,
    };
    if (defectLane && n.id === 'integrate-candidate' && observer?.roles.includes('evidence-attestor') &&
        Object.hasOwn(payload.attestation.claims, 'defectCaseReports')) {
      c.state.assignments[n.id].defectCaseReview = defectCaseReview({
        pr: payload.artifacts.implementation_pr?.value, red: c.state.artifacts.red_test_commit?.value,
        proof: c.state.artifacts.defect_fix_proof?.value,
      }, payload.attestation.claims.defectCaseReports, 'local-attestor');
    }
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
    if (n.review?.decisionType) {
      const { candidateRefs } = reviewPacket(c.state, n.id, attempt);
      validateSelfReviews(payload.selfReviews, candidateRefs, n.review.maxSelfReviews ?? 5);
      (c.state.selfReviews ??= []).push({ nodeId: n.id, attempt, rounds: payload.selfReviews });
    }
    if (verified) (c.state.submissionAttestations ??= []).push({
      nodeId: n.id, attempt, attestation: payload.attestation, signedMessage: verified.signedMessage,
      ...(verified.digest && { confirmation: verified.digest }),
      ...(deferClaims && { confirmation: 'owner-review' }),
      ...(verified.hostObservation && { hostObservation: verified.hostObservation }),
    });
    event(c.state, 'submit', { ...(enabled(c.state) && { needsReview: !!n.review }), nodeId: n.id, actor: payload.actor, session: payload.session, attempt });
    if (n.review)
      c.state.pendingReview = {
        ...(c.state.pendingReview || {}),
        [n.id]: { actor: payload.actor, session: payload.session, attempt,
          ...(deferClaims && { harnessClaims: ownerClaims }),
          ...(harnessAgentRole(c.state, n, rulesFor(c.state, n, c.definition)) && {
            harnessExecution: harnessExecution(),
          }),
        },
      };
    else {
      move(c, n, arenaRoute);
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
export function startCouncil(opts, expectedSubject) {
  return mutation(opts, 'council-start', ({ graph, state }) => {
    if (!councilGraph(graph) || !councilSeats.some(id => state.active.includes(id)))
      fail('Select an implementation run waiting for PolyForge Juries');
    const subject = councilStartSubject(state);
    if (expectedSubject && !sameCouncilPull(subject, expectedSubject)) fail('The implementation PR changed during selection');
    if (!councilStarted(state)) event(state, 'council-start', subject);
    return { runId: state.runId, revision: state.revision, ...subject };
  });
}

function sameCouncilPull(pr, subject) {
  return typeof pr?.repository === 'string' && pr.repository.toLowerCase() === subject.repository.toLowerCase() &&
    pr.pullNumber === subject.pullNumber && pr.headSha === subject.headSha;
}

export function startCouncilForPull(opts, number) {
  guard();
  const project = root(opts.project);
  const subject = currentJuriesPull(project, number);
  const { repository, pullNumber, headSha } = subject;
  const reviewId = 'juries-' + hash(JSON.stringify([repository.toLowerCase(), pullNumber, headSha]));
  const candidates = [];
  const authors = new Set();
  const binding = state => {
    const receipt = state.completed[publisher] && state.artifacts.code_council_publication?.value;
    const publication = receipt?.headSha === headSha && Number.isSafeInteger(receipt.reviewId) && receipt.reviewId > 0
      ? { url: 'https://github.com/' + repository + '/pull/' + pullNumber + '#pullrequestreview-' + receipt.reviewId } : undefined;
    return { runId: state.runId, subject, review: state.graphId === prJuries ? 'pr-only' : 'implementation',
      ...(publication && { publication }) };
  };
  // Serialize duplicate PR prompts without holding an implementation lock during discovery.
  return lock(project, 'select-' + reviewId, () => {
    if (existsSync(location(project, reviewId))) {
      const prior = checkpointState(project, reviewId);
      if (prior.graphId !== prJuries || !sameCouncilPull(councilPull(prior), subject)) fail('Conflicting PR review checkpoint');
      return binding(prior);
    }
    const storage = runStorage(project);
    for (const id of runIds(storage)) {
      let state;
      try { state = checkpointState(project, id, storage); } catch { continue; }
      if (state.packId !== 'adlc' || state.graphId !== 'implementation' || !state.completed || !Array.isArray(state.active) ||
          !sameCouncilPull(councilPull(state), subject)) continue;
      try { for (const author of councilAuthors(state)) if (author) authors.add(author); } catch { continue; }
      if (!['0.1.14', '0.1.15', '0.1.16', '0.1.17'].includes(state.graphVersion) || state.handoff || state.childOf ||
          state.releaseId !== path.basename(path.resolve(opts.releaseRoot || defaultRelease))) continue;
      if (state.active.some(id => councilSeats.includes(id)) || state.active.includes(publisher) || state.completed[publisher])
        candidates.push(state);
    }
    const selected = process.env.POLYFORGE_RUN_ID ? candidates.find(s => s.runId === process.env.POLYFORGE_RUN_ID) :
      (candidates.length === 1 ? candidates[0] : undefined);
    if (selected) {
      try {
        const current = readCheckpoint({ ...opts, runId: selected.runId }).state;
        if (sameCouncilPull(councilPull(current), subject) && !current.handoff) {
          if (current.active.some(id => councilSeats.includes(id))) startCouncil({ ...opts, runId: selected.runId }, subject);
          else if (!councilStarted(current)) throw new Error('Pending manual start');
          return binding(current);
        }
      } catch (error) { console.error('Starting a separate PR review because the implementation run is unavailable: ' + error.message); }
    }
    const review = start({ ...opts, project, runId: reviewId, stack: 'adlc', graphId: prJuries, mode: 'manual',
      [prJuriesRequest]: true, inputs: { implementation_pr: subject, contract_pins: [], implementationAuthors: [...authors] } });
    return binding(review);
  });
}

export function publishCouncil(opts) {
  guard();
  const c = readCheckpoint(opts);
  if ((!councilGraph(c.graph) && c.graph.id !== prJuries) || c.state.handoff) fail('Expected an active PolyForge Juries review');
  current(c, publisher, 'task');
  checkDomain({ ...c, action: 'recover', node: null, payload: {} });
  return publishPortableCouncil(c.state);
}

export function confirmAndApply(opts, code) {
  guard();
  if (!/^[0-9a-f]{20}$/.test(code)) fail('Invalid confirmation code');
  const c = readCheckpoint(opts);
  requireSchedulingHost(c);
  const { state, graph } = c;
  if (!state.confirmationReplay || state.approvalMode !== 'harness') fail('Start a new personal run with confirmationReplay enabled');
  const prior = [...state.reviews, ...state.decisions].find(row =>
    row.authority?.method === 'harness' && row.authority.digest.startsWith(code));
  if (prior && readConfirmation(state, prior.authority.digest, { recorded: true }) === 'confirm')
    return { runId: state.runId, revision: state.revision, code, applied: true };
  const pending = readPendingConfirmation(state.project, code);
  if (!pending || pending.runId !== state.runId) fail('No matching pending proposal in this run');
  if (pending.message?.purpose === 'polyforge-harness-attestation-v1')
    fail('This code confirms observed claims. Run polyforge confirm with it, then retry the original command');
  const proposal = {};
  for (const key of ['nodeId', 'actor', 'session', 'outcome', 'rationale', 'evidence', 'supportingEvidence', 'attestation', 'isolationEvidence'])
    if (Object.hasOwn(pending.message, key)) proposal[key] = pending.message[key];
  const node = current({ state, graph }, proposal.nodeId);
  const apply = node.type === 'decision' ? decide : review;
  const result = apply({ ...opts, confirmDigest: pending.digest }, proposal);
  return { runId: state.runId, revision: result.revision, code, applied: true };
}

export function review(opts, proposal) {
  return mutation(opts, 'review', (c, payload, owner) => {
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
    if (owner?.kind === 'agent' &&
        payload.harnessExecution?.some(id => [pending.harnessExecution].flat().includes(id)))
      fail('Review requires a different harness execution from the author');
    if (pending.harnessClaims && (owner?.id !== localOwner.id || !isDeepStrictEqual(payload.confirmsClaims, pending.harnessClaims)))
      fail('The owner review must confirm the claims of this submission');
    if (n.review.decisionType) checkSupervisor(c, n, payload, pending.attempt, false, owner);
    checkDomain({ ...c, node: n, action: 'review', payload });
    c.state.reviews.push({
      ...payload,
      signedCheckpoint: hash(JSON.stringify(c.state)),
      attempt: pending.attempt,
    });
    // Stamp after recording: the review's checkpoint is the one the owner confirmed.
    if (pending.harnessClaims && payload.outcome === 'approve') {
      const row = (c.state.submissionAttestations ?? []).findLast((x) => x.nodeId === n.id && x.attempt === pending.attempt);
      if (row) row.confirmation = payload.authority.digest;
    }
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
      if (enabled(c.state) && n.id === 'build-tickets')
        c.state.buildRepair = captureRepair(c.state, n.id, pending.attempt, payload.supportingEvidence?.reworkScope);
      retainLegacySubmissionAttestation(c.state, n.id);
      for (const [key, a] of Object.entries(c.state.artifacts))
        if (a.nodeId === n.id) delete c.state.artifacts[key];
    }
    advance(c);
    return c.state;
  }, proposal);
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
  if (!isRunId(runId) || !graphId || !graphVersion || !attestation?.claims)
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
// Only use declared executions and open seats when the host has no inventory.
function seatRoster(c, node, payload) {
  if (c.state.approvalMode !== 'harness') return trust(c.state.project);
  const models = personalModels(c.state);
  const strictReviewVendors = c.state.inheritedReview?.strictReviewVendors;
  if (models) return { models, strictReviewVendors };
  if (c.state.reviewCatalog) {
    const seats = c.graph.nodes.filter(n => n.seat).map(n => n.seat.name);
    return { discovered: true, strictReviewVendors, models: c.state.reviewCatalog.models.map((row, index) =>
      ({ ...row, agentId: 'target-' + index, seats })) };
  }
  const rows = [];
  for (const other of c.graph.nodes.filter((x) => x.seat)) {
    const prior = c.state.assignments?.[other.id]?.seat;
    if (prior) rows.push({ ...prior, seats: [other.seat.name] });
    else if (other.seat.name === 'judge-peer' && other.id !== node.id) continue;
    else if (other.id !== node.id || !payload) rows.push({ agentId: 'open:' + other.seat.name, model: 'open-' + other.seat.name,
      vendor: 'open:' + other.seat.name, seats: [other.seat.name] });
  }
  if (payload && !c.state.assignments?.[node.id]?.seat) rows.push({ agentId: payload.actor, model: payload.model,
    vendor: payload.vendor, ...(payload.identity && { identity: payload.identity }), seats: [node.seat.name] });
  return { models: rows, strictReviewVendors };
}
function trust(project) {
  const file = process.env.POLYFORGE_AUTHORITY;
  if (!file || !path.isAbsolute(file)) fail('Set POLYFORGE_AUTHORITY to a protected absolute trust file');
  const config = readJson(file);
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
function harnessBaselineClaims(mode, inputs) {
  // A grooming settings deviation needs the owner to confirm the cited PE decision and, where
  // the change widens a limit, the human decision too.
  const grooming = groomingStartClaims(inputs);
  if (grooming) return grooming;
  const baseline = inputs.initial_contract_baseline;
  if (baseline && (baseline.version === 2 || mode !== 'manual'))
    return { currentContracts: true, initialBaselineReviewed: true,
      reviewedScope: baseline, contractId: inputs.versioned_requirement?.id };
  if (inputs.local_contract_revision && mode !== 'manual')
    return { currentContracts: true, localRevisionReviewed: true, reviewedRevision: inputs.local_contract_revision };
}

function checkPrApproval(inputs, attestation, attestor) {
  const claims = attestation?.claims;
  const review = claims?.approvedPullRequest;
  if (!attestor?.roles?.includes('evidence-attestor') || claims.currentContracts !== true ||
      claims.initialBaselineReviewed !== true || review?.headSha !== inputs.initial_contract_baseline.commit ||
      typeof review.repository !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(review.repository) ||
      !Number.isSafeInteger(review.pullNumber) || review.pullNumber < 1 ||
      !Number.isSafeInteger(review.reviewId) || review.reviewId < 1)
    fail('Scoped contracts require a signed attestation of the approved PR and exact reviewed head');
}

function verifyHarnessBaselineApproval(state, releaseRoot) {
  const claims = harnessBaselineClaims(state.mode, state.inputs);
  if (!claims) return;
  const attestation = state.startAttestation;
  if (!isHarnessAttestation(attestation) || !isDeepStrictEqual(attestation.claims, claims))
    fail('Missing contract owner approval');
  const message = harnessAttestationMessage(startSigningMessage({ ...state, releaseRoot, attestation }));
  const receipt = confirmation(state, message, { recorded: true });
  if (receipt.digest !== attestation.confirmation || !receipt.accepted())
    fail('Missing contract owner confirmation receipt');
}

function verifySignedScopedApproval(state, releaseRoot) {
  const attestation = state.startAttestation;
  const attestor = verifyStartAttestation({ ...state, releaseRoot, attestation });
  if (!attestor)
    fail('Cannot verify the scoped start signature. Set POLYFORGE_AUTHORITY to the project trust file that includes the original attestor public key.');
  checkPrApproval(state.inputs, attestation, attestor);
}

export function decisionSigningMessage(opts, payload) {
  const c = readCheckpoint(opts);
  requireSchedulingHost(c);
  const { state, graph } = c;
  const node = current({ state, graph }, payload.nodeId);
  return decisionBytes(state, node, payload);
}
export function attestationSigningMessage(opts, payload) {
  const c = readCheckpoint(opts);
  requireSchedulingHost(c);
  const { state, graph } = c;
  const node = current({ state, graph }, payload.nodeId);
  return attestationBytes(state, node, payload);
}

function attestationBytes(state, node, payload) {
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
    attempt: node.type === 'task' ? nextTaskAttempt(state, node.id) : state.attempts[node.id] || 1,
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
    selfReviews: payload.selfReviews,
    claims: payload.attestation?.claims,
  });
}
function verifiedAttestation(state, node, payload) {
  const a = payload.attestation;
  if (!a?.keyId || !a.signature || !a.claims || typeof a.claims !== 'object') return null;
  let config;
  try {
    config = trust(state.project);
  } catch {
    return null;
  }
  const key = config.keys?.find((k) => k.id === a.keyId && k.kind === 'attestor' && Array.isArray(k.roles));
  if (!key) return null;
  try {
    const signedMessage = attestationBytes(state, node, payload);
    return verify(
      null,
      Buffer.from(signedMessage),
      key.publicKey,
      Buffer.from(a.signature, 'base64'),
    )
      ? { key, signedMessage }
      : null;
  } catch {
    return null;
  }
}
// A personal harness run has no operator key file. The local owner confirms the
// observed claims in chat instead, exactly as they confirm a harness decision.
const harnessAttestor = Object.freeze({ id: localOwner.id, kind: 'attestor', roles: Object.freeze(['evidence-attestor']) });
const isHarnessAttestation = (attestation) => attestation?.method === 'harness';
function checkHarnessAttestation(state, attestation) {
  if (state.approvalMode !== 'harness') fail('A harness attestation requires a personal harness run');
  const { claims } = attestation;
  if (Object.keys(attestation).some((key) => !['method', 'claims'].includes(key)) ||
      !claims || typeof claims !== 'object' || Array.isArray(claims) || !Object.keys(claims).length)
    fail('A harness attestation has only method and non-empty claims');
}
const harnessAttestationMessage = (bytes) =>
  JSON.stringify({ purpose: 'polyforge-harness-attestation-v1', ...JSON.parse(bytes) });
// Returns the attesting key. A harness attestation not already covered by a
// confirmed owner proposal adds its own owner confirmation to the mutation.
function plainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
// Claims the agent supplied beyond what the host observed. Only these can need the owner.
function ownedClaims(supplied, observed) {
  const owned = {};
  for (const [key, value] of Object.entries(supplied)) {
    if (!Object.hasOwn(observed, key)) owned[key] = value;
    else if (plainObject(value) && plainObject(observed[key])) {
      const rest = Object.fromEntries(Object.entries(value).filter(([inner]) => !Object.hasOwn(observed[key], inner)));
      if (Object.keys(rest).length) owned[key] = rest;
    }
  }
  return owned;
}
// Observe what the host can establish for this step. Returns null for any other step or run.
function hostObserve(c, node, action, payload) {
  // A hold or refusal needs no live fact. Only an approval leans on observed claims.
  const approving = action !== 'decide' || ['approve', 'accept'].includes(payload.outcome);
  const rule = approving && c.state.hostObservation && observedRequirement(c.graph, node.id, action);
  if (!rule) {
    if (isHostAttestation(payload.attestation)) fail('No host observation is defined for this step');
    return null;
  }
  // A protected project attestor can supply independent review, execution
  // identity and risk. Its signature covers this checkpoint and all artifacts.
  // Git and repository facts must still be read again, even for signed input.
  const supplemental = payload.attestation?.keyId !== undefined;
  const signed = supplemental && verifiedAttestation(c.state, node, payload);
  if (supplemental && !signed?.key?.roles?.includes('evidence-attestor'))
    fail('Independent review evidence needs a current signature from a project evidence attestor');
  const supplied = supplemental ? payload.attestation.claims : suppliedClaims(payload.attestation);
  if (supplemental && !plainObject(supplied)) fail('Expected named supplemental evidence');
  const observed = collectClaims(observationContext({ project: c.state.project, hostFacts: c.hostFacts }),
    c.state, c.graph, node.id, action, supplemental ? supplied.mergeReceipt : undefined);
  for (const key of Object.keys(supplied))
    if (observableClaimKeys.has(key) && !Object.hasOwn(observed.claims, key))
      fail('Claim ' + key + ' is not observed at this step. Omit it.');
  const owned = ownedClaims(supplied, observed.claims);
  if (delegatedSync.has(c.state) && !supplemental && ['g5','acceptance-gate'].includes(node.id) &&
      (!observed.claims.reviewIndependence || Object.keys(owned).length))
    fail('Independent reviewer evidence is missing. Obtain a signed review for this candidate from the project evidence attestor before continuing.');
  return { claims: mergeClaims(supplied, observed.claims), owned: supplemental ? {} : owned, records: observed.records,
    ...(supplemental && { attestor: signed.key.id }) };
}
function hostAttestation(c, node, payload, ownerConfirmed, host) {
  const signedMessage = attestationBytes(c.state, node, payload);
  let digest;
  // Claims no host can observe keep their owner confirmation. Observed facts never need it.
  if (Object.keys(host.owned).length && !ownerConfirmed) {
    const receipt = confirmation(c.state, harnessAttestationMessage(signedMessage), { replay: false });
    c.harnessAttestation = receipt;
    digest = receipt.digest;
  }
  return { key: hostObserver, signedMessage, claims: host.claims, ...(digest && { digest }),
    hostObservation: { version: observationVersion, claims: host.claims, records: host.records,
      ...(host.attestor && { supplementalAttestor: host.attestor }) } };
}
function attestationFor(c, node, payload, ownerConfirmed = false, host = null) {
  if (host) return hostAttestation(c, node, payload, ownerConfirmed, host);
  if (!isHarnessAttestation(payload.attestation)) return verifiedAttestation(c.state, node, payload);
  checkHarnessAttestation(c.state, payload.attestation);
  const signedMessage = attestationBytes(c.state, node, payload);
  if (ownerConfirmed) return { key: harnessAttestor, signedMessage };
  const receipt = confirmation(c.state, harnessAttestationMessage(signedMessage), { replay: false });
  c.harnessAttestation = receipt;
  return { key: harnessAttestor, signedMessage, digest: receipt.digest };
}
function authority(project, payload, state, node, checkpoint) {
  const auth = payload.authority;
  if (auth?.method === 'harness-agent') {
    const role = node.type === 'decision' ? node.role : node.review?.supervisorRole;
    if (state.approvalMode !== 'harness' || !checkpoint || !role ||
        role !== auth.role || !hasExecutionIdentity(payload) ||
        hash(decisionBytes(state, node, payload, checkpoint)) !== auth.digest) return null;
    return { id: payload.actor, kind: 'agent', roles: [role] };
  }
  if (auth?.method === 'harness') {
    if (state.approvalMode !== 'harness' || !checkpoint || payload.actor !== localOwner.id)
      return null;
    const receipt = confirmation(state, decisionBytes(state, node, payload, checkpoint), { recorded: true });
    return receipt.digest === auth.digest && receipt.accepted() ? localOwner : null;
  }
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
function checkSupervisor(c, node, payload, attempt, recorded = false, owner) {
  const key = owner ?? authority(c.state.project, payload, c.state, node, recorded ? payload.signedCheckpoint : undefined);
  const rules = rulesFor(c.state, node, c.definition);
  if (!key || !rules.length || rules.some((rule) =>
    (rule.allowedKinds && !rule.allowedKinds.includes(key.kind)) ||
    (rule.allowedRoles && !rule.allowedRoles.some((role) => key.roles.includes(role))) ||
    (rule.requiresHuman && key.kind !== 'human')
  )) fail('Authorized supervisor signature required');
  if (recorded && payload.authority?.method === 'harness-agent' &&
      (payload.kind !== key.kind || !Array.isArray(payload.roles) ||
        payload.roles.length !== 1 || payload.roles[0] !== key.roles[0]))
    fail('Recorded supervisor role no longer verifies');
  if (key.kind === 'agent' && !key.roles.includes(node.review.supervisorRole)) fail('Wrong supervisor role');
  // In a personal harness run the local owner holds every human authority. The CTO
  // author still cannot review its own ranking because the actor must differ.
  const harnessOwner = c.state.approvalMode === 'harness' && key.id === localOwner.id && key.kind === 'human';
  if (c.definition.id === 'adlc' && c.graph.id === 'architecture-improvement' &&
      node.id === 'prioritize-tech-debt' && !key.roles.includes(node.review.supervisorRole) && !harnessOwner)
    fail('Prioritization review requires the Principal Engineer role');
  const packet = reviewPacket(c.state, node.id, attempt);
  // Retained releases can contain reviews created before the evidence protocol.
  const citesHistory = Array.isArray(payload.evidence) &&
    payload.evidence.some((item) => item?.kind === 'self_review_history' && item.selfReviewRef);
  if (!recorded || packet.selfReviewRef || citesHistory)
    validateSupervisorEvidence(payload.evidence, rules.flatMap((rule) => rule.requiredEvidence ?? []), packet);
}
function approvalDefinition(state, releaseRoot) {
  let current;
  try {
    current = loadDefinition(releaseRoot, state.stack);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (current?.digest === state.definitionDigest) return current.definition;
  if (!/^[a-f0-9]{64}$/.test(state.releaseId)) fail('Source approval definition is unavailable');
  const file = `dist/portable/${state.stack}/definition.json`;
  for (const store of [path.join(state.project, '.agents', 'polyforge'), path.join(homedir(), '.polyforge')]) {
    const manifest = path.join(store, 'release-manifests', state.releaseId + '.json');
    if (!existsSync(manifest)) continue;
    const hashes = readJson(manifest);
    if (hash(JSON.stringify(hashes, null, 2) + '\n') !== state.releaseId ||
        hashes[file] !== state.definitionDigest) fail('Source approval release manifest does not verify');
    const retained = loadDefinition(path.join(store, 'releases', state.releaseId), state.stack);
    if (retained.digest !== state.definitionDigest) fail('Source approval definition changed');
    return retained.definition;
  }
  fail('Source approval definition is unavailable');
}
function findApprovalRun(project, reference) {
  if (reference.runId !== undefined) return checkpointState(project, reference.runId);
  const matches = [];
  const storage = runStorage(project);
  for (const runId of runIds(storage)) {
    let checkpoint;
    try {
      checkpoint = readJson(location(project, runId, storage));
    } catch (error) {
      if (error instanceof SyntaxError || error.code === 'ENOENT') continue;
      throw error;
    }
    if (Array.isArray(checkpoint?.decisions) && checkpoint.decisions.some((record) => record?.id === reference.decisionId))
      matches.push(runId);
  }
  if (matches.length !== 1) fail('Specify a unique source run for the recorded approval');
  return checkpointState(project, matches[0]);
}
function loadApprovalSources({ state, graph, releaseRoot }) {
  const input = graph.evidenceInputSource === 'workflowInput' ? state.inputs?.workflowInput : state.inputs;
  const contracts = graph.inputContracts ?? [];
  const architecture = contracts.includes('architecture-context') && input?.architecture_context?.disposition === 'baseline'
    ? input.architecture_context : undefined;
  const previous = graph.nodes?.some((node) => node.outputContract === 'architecture-baseline')
    ? input?.previous_architecture : undefined;
  const design = contracts.includes('technical-design-context-optional') || contracts.includes('design-drift-target')
    ? input?.technical_design_context : undefined;
  const sources = [];
  for (const [reference, type, kind] of [
    [architecture, 'architecture-approval', 'architecture_baseline'],
    [previous, 'architecture-approval', 'architecture_baseline'],
    [design, 'technical-design-approval', 'technical_design'],
  ]) {
    if (!reference) continue;
    if (typeof reference.decisionId !== 'string' || !reference.decisionId.trim())
      fail('A source decision ID is required');
    const source = findApprovalRun(state.project, reference);
    const definition = approvalDefinition(source, releaseRoot);
    if (source.runId === state.runId || source.packId !== 'adlc' ||
        definition.id !== source.packId || definition.version !== source.packVersion ||
        (state.inputs?.projectId !== undefined && source.inputs?.projectId !== undefined &&
          source.inputs.projectId !== state.inputs.projectId))
      fail('Source approval must belong to a different run in the same project');
    const sourceGraph = graphFor(definition, source.graphId, source.graphVersion);
    const record = source.decisions.find((decision) => decision.id === reference.decisionId);
    if (['harness', 'harness-agent'].includes(record?.authority?.method) && state.approvalMode !== 'harness')
      fail('A signed run requires a signed source approval');
    const gate = sourceGraph.nodes.find((node) => node.id === record?.nodeId);
    if (gate?.decisionContract?.type !== type || record?.outcome !== 'accept' ||
        source.active.length || source.completed?.[gate.id]?.outcome !== 'accept' ||
        source.decisions.findLast((decision) => decision.nodeId === gate.id) !== record)
      fail('Source decision is not a current recorded acceptance');
    checkRecordedDecision(source, gate, record, definition);
    const expected = decisionSubjects(source)[kind];
    const pinned = record.subjects?.[kind];
    // Older decisions used the value ID even when the artifact envelope supplied its ID.
    const legacyId = !record.subjectsSigned && pinned?.id === source.artifacts[kind]?.value?.id;
    if (!expected?.id || !pinned || (pinned.id !== expected.id && !legacyId) ||
        pinned.version !== expected.version || pinned.digest !== expected.digest)
      fail('Source approval does not bind the current artifact version and content');
    if (type === 'architecture-approval' && input.system_id !== undefined &&
        input.system_id !== reference.systemId)
      fail('Previous architecture belongs to another system');
    const run = projectContractRun(sourceGraph, source);
    if (sourceGraph.evidenceInputSource === 'workflowInput')
      run.input = { ...run.input, ...run.input.workflowInput };
    run.nodeStates[gate.id].attempts = [{ decisionId: record.id }];
    sources.push({
      run,
      decision: {
        id: record.id, runId: run.id, nodeId: gate.id, outcome: record.outcome,
        evidence: [{ subjectRefs: [{ artifactId: expected.id, version: expected.version }] }],
      },
    });
  }
  return sources;
}
function checkRecordedDecision(state, node, record, definition) {
  if (!/^[a-f0-9]{64}$/.test(record.signedCheckpoint) || record.authorityVerified !== true)
    fail('Recorded approval no longer verifies');
  const key = authority(state.project, record, state, node, record.signedCheckpoint);
  if (!key || key.kind !== record.kind || !Array.isArray(record.roles) ||
      !record.roles.every((role) => key.roles.includes(role)))
    fail('Recorded approval no longer verifies');
  const rules = rulesFor(state, node, definition);
  if (!rules?.length || rules.some((rule) =>
    (rule.requiresHuman && key.kind !== 'human') ||
    (rule.allowedKinds && !rule.allowedKinds.includes(key.kind)) ||
    (rule.allowedRoles && !rule.allowedRoles.some((role) => key.roles.includes(role)))
  )) fail('Recorded approval is no longer authorized');
}
export function decide(opts, proposal) {
  return mutation(opts, 'decide', (c, payload, owner) => {
    const n = current(c, payload.nodeId, 'decision');
    requireInputs(c.state, n);
    if (n.id === 'scope-route' && payload.outcome === 'large' && c.graph.nodes.some(item => item.id === 'judge-peer')) {
      const scope = c.state.artifacts.product_scope ?? c.state.artifacts.scope_record;
      validateArenaRubric(scope?.value?.rubric);
    }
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
    const rules = rulesFor(c.state, n, c.definition);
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
    const key = owner ?? authority(c.state.project, payload, c.state, n);
    if (!key) fail('A trusted decision signature is required');
    checkGrantProposal(c.state, payload, key);
    const delegation = n.id === 'g5' && payload.outcome === 'accept' && key.kind === 'agent'
      ? delegatedSync.get(c.state)?.execution() : undefined;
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
    c.hostFacts = opts.hostFacts;
    const host = hostObserve(c, n, 'decide', payload);
    const attested = attestationFor(c, n, payload, owner === localOwner, host);
    const attestor = attested?.key;
    if (payload.attestation && !attestor) fail('Invalid decision attestation');
    const checked = {
      ...payload,
      signedCheckpoint: hash(JSON.stringify(c.state)),
      kind: key.kind,
      roles: key.roles,
      authorityVerified: verified,
      attestationVerified: !!attestor,
      verifiedClaims: attestor ? (attested.claims ?? payload.attestation.claims) : undefined,
      attestorRoles: attestor?.roles || [],
      ...(attested?.digest && { attestationConfirmation: attested.digest }),
      ...(attested?.hostObservation && { hostObservation: attested.hostObservation }),
      hostObserved: !!host,
    };
    checkDomain({ ...c, node: n, action: 'decide', payload: checked,
      ...(delegation && { state: { ...c.state, mode: 'assisted' } }) });
    if (delegation) checked.syncAuthorization = delegation;
    const subjects = decisionSubjects(c.state);
    if (payload.outcome === 'human') {
      (c.state.escalated ??= {})[n.id] = true;
    } else if (n.reworkTarget && payload.outcome === (n.reworkOutcome ?? 'rework') &&
      !(n.id === 'review-route' && payload.outcome === 'rework-code')) {
      const count = (c.state.reworks?.[n.id] || 0) + 1;
      if (!n.reworkTarget || count > (n.maxReworks ?? 3)) fail('Rework limit reached or target missing');
      c.state.reworks = { ...(c.state.reworks || {}), [n.id]: count };
      if (enabled(c.state) && n.id === 'implementation-gate') {
        delete c.state.buildRepair;
        c.state.deliveryRepair = captureRepair(c.state, n.reworkTarget, count, checked.supportingEvidence?.reworkScope);
      }
      const affected = new Set(
        c.graph.nodes.filter((x) => canReach(c.graph, [n.reworkTarget], x.id, null)).map((x) => x.id),
      );
      c.state.active = c.state.active.filter((x) => !affected.has(x));
      c.state.active.push(n.reworkTarget);
      for (const id of affected) {
        retainLegacySubmissionAttestation(c.state, id);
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
      subjects,
      subjectsSigned: !owner,
      authority: owner ? payload.authority : { keyId: payload.authority.keyId, signature: payload.authority.signature },
    });
    event(c.state, 'decision', {
      ...(enabled(c.state) && n.reworkTarget && { target: n.reworkTarget }),
      nodeId: n.id,
      outcome: payload.outcome,
      actor: payload.actor,
      authorityVerified: verified,
    });
    advance(c);
    return c.state;
  }, proposal);
}
// Records the lead's scheduling proposal (policy, pools, project config and
// delivery limits) in the checkpoint through the engine's own locked write.
// It runs before the enable gate by design: enable needs this proposal.
export function proposeScheduling(opts, proposal) {
  guard();
  return lock(opts.project, opts.runId, () => {
    const c = readCheckpoint(opts);
    if (!(c.graph.id === 'implementation' && c.graph.version === '0.2.0' || c.state.inputs?.delivery_scheduling))
      fail('Run is not a scheduled delivery');
    if (c.state.handoff) fail('Run is frozen for handoff');
    if (!c.state.completed?.['plan-tickets']) fail('approved_plan_checkpoint_required');
    const plain = value => value && typeof value === 'object' && !Array.isArray(value);
    if (!plain(proposal) || !plain(proposal.policy) || !Array.isArray(proposal.pools) || !plain(proposal.projectConfig) || !plain(proposal.deliveryLimits))
      fail('Scheduling proposal requires policy, pools, projectConfig and deliveryLimits');
    const next = { policy: proposal.policy, pools: proposal.pools, projectConfig: proposal.projectConfig, deliveryLimits: proposal.deliveryLimits };
    // Reject what enable would reject, before saving: a saved bad proposal cannot be replaced.
    try { normalizePolicy(next.policy); } catch (error) { fail(`Invalid scheduling policy: ${error.message}`); }
    const caps = [next.policy.maxAgentsPerProject, next.policy.maxAgentsPerProvider].filter(v => v !== undefined);
    if (caps.some(v => !Number.isSafeInteger(v) || v < 1)) fail('Invalid scheduling policy: agent caps must be positive integers');
    if (c.state.schedulingProposal && sha256(c.state.schedulingProposal) === sha256(next)) return { status: 'unchanged' };
    if (c.state.schedulingProposal) fail('scheduling_proposal_exists');
    c.state.schedulingProposal = structuredClone(next);
    event(c.state, 'propose-scheduling', { digest: sha256(next) });
    save(opts.project, c.state);
    return { status: 'proposed', digest: sha256(next) };
  });
}
export function recover(opts) {
  return mutation(opts, 'recover', (c) => {
    for (const record of [...c.state.decisions, ...c.state.reviews]) {
      const node = c.graph.nodes.find((n) => n.id === record.nodeId);
      if (!node) fail('Unknown recorded node');
      if (node.type === 'task' && node.review?.decisionType) {
        checkSupervisor(c, node, record, record.attempt, true);
      } else if (node.type === 'decision') {
        checkRecordedDecision(c.state, node, record, c.definition);
      }
    }
    const { warnings } = checkDomain({ ...c, action: 'recover', node: null, payload: {} });
    event(c.state, 'recover', { warnings });
    return c.state;
  });
}
export async function freezeForHandoff(opts, stage) {
  guard();
  if (!isRunId(opts.transferId)) fail('Invalid transfer ID');
  return lock(opts.project, opts.runId, () => {
    const c = readCheckpoint(opts);
    if (c.state.supersededBy) fail('Cannot hand off a superseded run');
    requireSchedulingHost(c);
    const freeze = () => {
    if (opts.expectedRevision !== undefined && opts.expectedRevision !== c.state.revision)
      fail('Checkpoint changed during transfer');
    if (c.state.handoff && c.state.handoff.transferId !== opts.transferId)
      fail('Run already frozen for another transfer');
    const previous = c.state.handoff ? undefined : structuredClone(c.state);
    if (previous) {
      const scheduler = c.state.scheduling && schedulerStatus({ project: c.state.project, deliveryKey: c.state.runId });
      if (scheduler?.unsettled.length) fail('scheduler_unsettled: active executions require reconciliation before handoff');
      if ((c.graph.id === 'implementation' && c.graph.version === '0.2.0' || c.state.inputs?.delivery_scheduling) &&
          localUnsettledEntries(c.state.project, c.state.runId).length) fail('scheduler_unsettled: local host reservations require exit and reconciliation before handoff');
      if (
        c.state.ends.some((e) => e.output === 'backlog_held') ||
        c.state.childOf ||
        c.state.active.some((id) => c.state.children?.[id])
      )
        fail('Cannot transfer a held or attached workflow');
      checkDomain({ ...c, node: null, action: 'recover', payload: {} });
      c.state.handoff = { transferId: opts.transferId, time: new Date().toISOString(), ...(scheduler && { schedulingStateDigest: scheduler.stateDigest }) };
      event(c.state, 'handoff-freeze', { transferId: opts.transferId });
    }
    const pending = stage?.(c.state, previous !== undefined);
    try {
      if (previous) {
        if (pending) c.state.handoff.packet = pending.packet;
        save(opts.project, c.state);
      }
      if (!pending) return c;
      try {
        return pending.publish();
      } catch (error) {
        if (previous) {
          try {
            save(opts.project, previous);
          } catch (rollbackError) {
            throw new AggregateError([error, rollbackError], 'Could not publish or restore handoff; retry the same export');
          }
        }
        throw error;
      }
    } finally {
      pending?.discard();
    }
    };
    const scheduledRun = c.state.scheduling || c.graph.id === 'implementation' && c.graph.version === '0.2.0' || c.state.inputs?.delivery_scheduling;
    return scheduledRun ? withLocks([schedulingRoot(c.state.project)], freeze) : freeze();
  });
}

const lineageKeys = ['runId', 'baseSha', 'headSha'];
function refreshLink(state) {
  const sync = state.syncPredecessor, repair = state.repairPredecessor;
  if (sync === undefined && repair === undefined) return undefined;
  if (sync !== undefined && repair !== undefined) fail('A run cannot be both a clean synchronization and a repair');
  const link = sync ?? repair;
  if (!plainObject(link) || Object.keys(link).sort().join() !== [...lineageKeys].sort().join() || !isRunId(link.runId) ||
      !isGitObjectId(link.baseSha) || !isGitObjectId(link.headSha)) fail('Invalid refresh lineage');
  return link;
}
// A forged checkpoint cannot claim to be a clean sync: the Git proof is recomputed on every recovery.
function verifyRefreshLineage(state) {
  const link = refreshLink(state);
  if (!link) return;
  const lineage = state.refreshLineage;
  const pr = state.inputs?.pr_head;
  if (state.graphId !== 'verification' || state.approvalMode !== 'harness' || !state.hostObservation || !plainObject(lineage) ||
      !isGitObjectId(lineage.originHeadSha) || !isGitObjectId(lineage.targetTip) || link.headSha === pr?.headSha)
    fail('Invalid refresh lineage');
  const parent = checkpointState(state.project, link.runId);
  if (parent.inputs?.pr_head?.headSha !== link.headSha || parent.inputs.pr_head.repository !== pr.repository ||
      parent.inputs.pr_head.pullNumber !== pr.pullNumber) fail('Refresh lineage does not match its predecessor');
  if (state.syncPredecessor) {
    const git = gitFacts(state.project);
    const chain = verifySyncChain(git, { originHead: lineage.originHeadSha, head: pr.headSha, targetTip: lineage.targetTip });
    if (!chain.ok || chain.hops.length < 1 || chain.hops.at(-1).previousHead !== link.headSha)
      fail('The recorded clean synchronization no longer verifies: ' + (chain.reasons ?? ['unexpected history']).join('; '));
  }
}
// The base the predecessor head was verified against.
function recordedBase(git, state, targetTip) {
  const head = state.inputs.pr_head.headSha;
  if (state.syncPredecessor) return git.parents(head)[1];
  const report = state.artifacts?.modernize_report?.value;
  if (isGitObjectId(report?.baseSha) && report.headSha === head) return report.baseSha;
  return git.mergeBase(head, targetTip);
}
/**
 * Start the successor of a refreshed PR. The caller names the new head. This
 * function verifies the Git proof itself and is the only code that can write
 * syncPredecessor or repairPredecessor. The successor keeps the predecessor's
 * inputs, takes no decision, review or QA result from it and starts all checks again.
 */
export function withRefreshSource(opts, expected, action) {
  guard();
  return lock(opts.project, expected.runId, () => {
    const { state } = readCheckpoint({ ...opts, runId: expected.runId });
    if (state.checksum !== expected.checksum || state.childOf || state.ends.length ||
        decideDisposition({ state }).disposition === 'hold-reconcile')
      fail('Refresh source changed or stopped. Inspect the current run before retrying.');
    return action(state);
  });
}

export function startRefreshSuccessor(opts, spec) {
  return withRefreshSource(opts, spec.predecessor, p => createRefreshSuccessor(opts, spec, p));
}

function createRefreshSuccessor(opts, spec, p) {
  const project = root(opts.project);
  const pr = p.inputs?.pr_head;
  if (p.packId !== 'adlc' || p.graphId !== 'verification' || p.approvalMode !== 'harness' || p.childOf || p.handoff ||
      !pr?.repository || !pr.pullNumber || !isGitObjectId(pr.headSha))
    fail('Only a personal verification run bound to a PR head can be refreshed');
  if (!['sync', 'repair'].includes(spec.kind) || !isGitObjectId(spec.headSha) || !isGitObjectId(spec.targetTip) || spec.headSha === pr.headSha)
    fail('A refresh successor needs a new head and the target tip it was checked against');
  const git = gitFacts(project);
  if (git.ensure([pr.headSha, spec.headSha, spec.targetTip], { fetch: opts.hostFacts?.fetch !== false }).length)
    fail('The commits needed to verify the refresh are not available locally');
  const originHeadSha = spec.kind === 'repair' ? spec.headSha : p.refreshLineage?.originHeadSha ?? pr.headSha;
  const previousBase = recordedBase(git, p, spec.targetTip);
  if (!isGitObjectId(previousBase)) fail('The base of the predecessor candidate cannot be established');
  let kind = spec.kind, baseSha, tree;
  if (kind === 'sync') {
    const chain = verifySyncChain(git, { originHead: originHeadSha, head: spec.headSha, targetTip: spec.targetTip });
    if (!chain.ok) fail('The new head is not a clean synchronization: ' + chain.reasons.join('; '));
    if (!chain.hops.some(hop => hop.previousHead === pr.headSha)) fail('The synchronization does not continue from the predecessor head');
    baseSha = chain.baseSha;
    tree = chain.tree;
    // Only one merge directly on the predecessor head can be proven hop by hop. A longer chain is a plain successor.
    if (chain.hops.at(-1).previousHead !== pr.headSha) kind = 'resync';
  } else {
    if (!git.isAncestor(pr.headSha, spec.headSha) || !git.isAncestor(spec.targetTip, spec.headSha))
      fail('A repair must extend the predecessor head and include the target tip');
    if (typeof spec.repair?.summary !== 'string' || !spec.repair.summary.trim() || !Array.isArray(spec.repair.tests) || !spec.repair.tests.length)
      fail('A repair needs its own change record and tests');
    baseSha = spec.targetTip;
  }
  const scope = scopeDigest(p);
  const runId = successorRunId({ predecessorRunId: p.runId, headSha: spec.headSha, baseSha, scope, kind });
  if (p.supersededBy && p.supersededBy.runId !== runId) fail('Run was already superseded by ' + p.supersededBy.runId);
  const link = { runId: p.runId, baseSha: previousBase, headSha: pr.headSha };
  const lineage = { kind, predecessorRunId: p.runId, generation: spec.generation ?? null, originHeadSha, originRunId: p.refreshLineage?.originRunId ?? p.runId,
    newBaseSha: baseSha, targetTip: spec.targetTip, ...(tree && { tree }), scope,
    ...(spec.impact && { impact: spec.impact }), ...(kind === 'repair' && { repair: spec.repair }) };
  const request = { ...(kind === 'sync' && { syncPredecessor: link }), ...(kind === 'repair' && { repairPredecessor: link }),
    refreshLineage: lineage };
  let successor;
  if (existsSync(location(project, runId))) {
    successor = checkpointState(project, runId);
    if (successor.refreshLineage?.scope !== scope || successor.inputs?.pr_head?.headSha !== spec.headSha) fail('Existing successor does not match this refresh');
  } else {
    const inputs = structuredClone(p.inputs);
    inputs.pr_head = { ...inputs.pr_head, headSha: spec.headSha };
    successor = start({ project, releaseRoot: opts.releaseRoot, stack: p.stack, graphId: p.graphId, graphVersion: p.graphVersion,
      mode: p.mode, runId, inputs, approvalMode: 'harness', hostFacts: opts.hostFacts, [refreshSuccessorRequest]: request });
    if (successor?.status === 'awaiting-confirmation') fail('A refresh successor must start without owner confirmation');
  }
  p.supersededBy = { runId, kind, headSha: spec.headSha, baseSha, at: new Date().toISOString() };
  event(p, 'superseded', { runId, kind });
  save(project, p);
  return { runId, predecessorRunId: p.runId, kind, headSha: spec.headSha, baseSha, previousBaseSha: previousBase, tree,
    definitionChanged: successor.definitionDigest !== p.definitionDigest };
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
    const inputs = mappedChildInputs(c.graph, c.state, node.inputMapping);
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
        approvalMode: c.state.approvalMode ?? 'signed',
        inputs: childGraph.workflowContract ? childInputs(childGraph, inputs) : inputs,
        inheritedReview: c.state.approvalMode === 'harness' && (personalModels(c.state) ||
          c.state.reviewCatalog || c.state.inputs.strictReviewVendors || c.state.inheritedReview?.strictReviewVendors)
          ? { models: personalModels(c.state), catalog: c.state.reviewCatalog,
            strictReviewVendors: c.state.inputs.strictReviewVendors || c.state.inheritedReview?.strictReviewVendors }
          : undefined,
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
      return c.state;
    });
  });
}
