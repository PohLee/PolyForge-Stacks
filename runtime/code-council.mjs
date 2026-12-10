import { execFileSync } from 'node:child_process';
import { councilSeats, opinionKind, checkOpinion, councilReport, checkReceipt, checkLivePull, checkSubject,
  observedReceipt, publishCouncilReview, publisher } from '../shared/adlc/runtime/code-council.mjs';

export const prJuries = 'pr-juries';
export function councilPull(state) {
  return state.graphId === prJuries ? state.inputs?.implementation_pr : state.artifacts?.implementation_pr?.value;
}

// PR-only reviews use the pinned review tasks, with their own terminal and no implementation gate.
export function prJuriesGraph(implementation) {
  const ids = [...councilSeats, 'code-council-join', publisher];
  return { id: prJuries, version: '1', requiredRunInputs: ['implementation_pr', 'contract_pins'],
    nodes: [...implementation.nodes.filter(n => ids.includes(n.id)).map(n => ({ ...n, independentOf: [] })),
      { id: 'published', type: 'end', output: 'pr_review_published' }],
    edges: [...implementation.edges.filter(e => ids.includes(e.from) && ids.includes(e.to)),
      { from: publisher, to: 'published' }] };
}

export function councilStartSubject(state) {
  const pr = state.artifacts.implementation_pr?.value;
  checkSubject(pr);
  const integration = state.completed['integrate-candidate']?.attempt;
  const independentReview = state.completed['independent-implementation-review']?.attempt;
  if (!integration || !independentReview) throw new Error('Complete integration and independent implementation review first');
  return { repository: pr.repository, pullNumber: pr.pullNumber, headSha: pr.headSha, integration, independentReview };
}

export function councilStarted(state) {
  if (state.graphId === prJuries) return state.events.some(event => event.type === 'start');
  const start = state.events?.findLast(event => event.type === 'council-start');
  return !!start && Object.entries(councilStartSubject(state)).every(([key, value]) => start[key] === value);
}

function requireManualStart(state) {
  if (!councilStarted(state)) throw new Error('Waiting for the operator to run polyforge juries-start --run ' + state.runId);
}

export function councilAuthors(state) {
  return new Set(['build-tickets','integrate-candidate','independent-implementation-review'].map(id => state.assignments?.[id]?.actor)
    .concat((state.artifacts.technical_tickets?.value?.tickets ?? []).map(t => t.assignee),
      state.graphId === prJuries ? state.inputs.implementationAuthors : []));
}

function verifiedMembers(state) {
  const authors = councilAuthors(state);
  return councilSeats.map(id => {
    const assignment = state.assignments?.[id], record = state.artifacts[opinionKind(id)];
    if (!record || record.nodeId !== id || record.attempt !== state.completed?.[id]?.attempt ||
        assignment?.attempt !== record.attempt || assignment.seat?.agentId !== record.actor ||
        assignment.actor !== record.actor || assignment.session !== record.session || authors.has(record.actor))
      throw new Error('Restore the authenticated independent seat for ' + id);
    return { opinion: record.value, reviewer: { ...assignment.seat, executionId: record.session } };
  });
}

function originRepository(project) {
  const remote = execFileSync('git', ['remote', 'get-url', 'origin'], {cwd: project, encoding: 'utf8'}).trim();
  const repo = /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)\/?(?:\.git)?$/i.exec(remote)?.[1];
  if (!repo || repo.split('/').some(segment => ['.','..'].includes(segment))) throw new Error('Expected a GitHub project origin');
  return repo;
}

export function currentJuriesPull(project, pullNumber) {
  if (!Number.isSafeInteger(pullNumber) || pullNumber < 1) throw new Error('Expected a positive GitHub PR number');
  const repository = originRepository(project);
  const pull = githubRequest(project, { repository, pullNumber })('GET', '');
  const subject = { repository, pullNumber, headSha: pull.head?.sha };
  checkSubject(subject);
  checkLivePull(pull, subject);
  return subject;
}

function requestFor(project, pr) {
  checkSubject(pr);
  if (originRepository(project).toLowerCase() !== pr.repository.toLowerCase()) throw new Error('Council PR must belong to the project origin');
  return githubRequest(project, pr);
}

function githubRequest(project, pr) {
  return (method, suffix, body) => JSON.parse(execFileSync('gh', ['api','--hostname','github.com','--method',method,
    'repos/' + pr.repository + '/pulls/' + pr.pullNumber + suffix, ...(body ? ['--input','-'] : [])],
    { cwd: project, input: body && JSON.stringify(body), encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024 }));
}

export function publishPortableCouncil(state) {
  requireManualStart(state);
  const pr = councilPull(state);
  return publishCouncilReview(pr, councilReport(state.runId, pr, verifiedMembers(state)), requestFor(state.project, pr));
}

export function validatePortableCouncil(state, node, action, payload) {
  const pr = councilPull(state);
  if (action === 'submit' && councilSeats.includes(node.id)) {
    requireManualStart(state);
    if (councilAuthors(state).has(payload.actor)) throw new Error('PolyForge Juries requires an independent reviewer');
    checkOpinion(payload.artifacts[opinionKind(node.id)]?.value, pr, node.id);
  }
  if (action === 'recover') for (const seat of councilSeats) if (state.completed[seat]) {
    requireManualStart(state);
    checkOpinion(state.artifacts[opinionKind(seat)]?.value, pr, seat);
  }
  const submitting = action === 'submit' && node.id === publisher;
  const accepting = action === 'decide' && node.id === 'implementation-gate' && payload.outcome === 'accept';
  if (!submitting && !accepting && !(action === 'recover' && state.completed[publisher])) return;
  requireManualStart(state);
  const report = councilReport(state.runId, pr, verifiedMembers(state));
  const receipt = submitting ? payload.artifacts.code_council_publication?.value : state.artifacts.code_council_publication?.value;
  checkReceipt(receipt, pr, report);
  if (submitting || accepting) {
    const request = requestFor(state.project, pr);
    checkLivePull(request('GET', ''), pr);
    observedReceipt(request('GET', '/reviews/' + receipt.reviewId), pr, report);
  }
}
