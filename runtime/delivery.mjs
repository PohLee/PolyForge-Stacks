import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { resolve, isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { currentConfirmations } from '../install/harness-hook.mjs';
import { homedir } from 'node:os';
import { readFileSync, existsSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hook, readCheckpoint, checkpointState } from './engine.mjs';
import { driverPolicy, commit, paths, reusable, metrics, repair } from './delivery-policy.mjs';
import { verificationQueueBlock } from './merge-queue.mjs';

const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');

// The trusted host atomically claims an id or returns its existing receipt.
// Never hold the checkpoint lock during a worker or provider call.
function dispatch(job) {
  const file = process.env.POLYFORGE_DELIVERY_DISPATCH;
  if (!file || !isAbsolute(file)) throw Error('Set POLYFORGE_DELIVERY_DISPATCH to an absolute executable path');
  return new Promise((resolve, reject) => {
    const child = spawn(file, [], { cwd: job.project, timeout: 15000, windowsHide: true, stdio: ['pipe','pipe','ignore'] });
    let output = '';
    child.on('error', reject);
    child.stdin.on('error', reject);
    child.stdout.setEncoding('utf8').on('data', chunk => {
      output += chunk;
      if (output.length > 262144) { child.kill(); reject(Error('Oversized receipt')); }
    });
    child.on('close', code => {
      try {
        if (code !== 0) throw Error('Delivery host failed');
        resolve(JSON.parse(output));
      } catch (error) { reject(error); }
    });
    child.stdin.end(JSON.stringify(job));
  });
}

function validate(rows, key, dependencies) {
  if (!Array.isArray(rows) || !rows.length) throw Error('Expected a nonempty list');
  const ids = new Set(rows.map(r => r[key]));
  if (ids.size !== rows.length || [...ids].some(id => typeof id !== 'string' || !id.trim())) throw Error('Invalid or duplicate ID');
  const remaining = new Set(ids), ordered = [];
  while (remaining.size) {
    const count = remaining.size;
    for (const row of rows) {
      const deps = row[dependencies] ?? [];
      if (!Array.isArray(deps) || deps.some(d => !ids.has(d))) throw Error('Unknown dependency');
      if (!deps.some(d => remaining.has(d)) && remaining.delete(row[key])) ordered.push(row);
    }
    if (remaining.size === count) throw Error('Dependency cycle');
  }
  return ordered;
}

async function build(state, enqueue, waits) {
  const plan = state.artifacts.technical_tickets?.value;
  if (!state.completed['plan-tickets'] || !plan) throw Error('Reviewed plan required');
  const ordered = validate(plan.tickets, 'id', 'blockedBy');
  const reuse = reusable(state, plan);
  const done = new Map(), blocked = new Set();
  const files = new Map(ordered.map(t => [t,paths(t)]));
  const overlaps = (a,b) => !a.length || !b.length || a.some(x => b.some(y =>
    x === y || x.startsWith(y + '/') || y.startsWith(x + '/') || /[*?]/.test(x+y)));
  for (const t of plan.tickets) if (t.blockedPrerequisites?.length) blocked.add(t.id);
  for (let size = -1; size !== blocked.size;) {
    size = blocked.size;
    for (const t of plan.tickets) if (t.blockedBy.some(id => blocked.has(id))) blocked.add(t.id);
  }
  // Orient conflicts in a stable topological order so replay cannot reverse two writers.
  const predecessors = new Map(ordered.map((t,i) => [t,ordered.slice(0,i)
    .filter(other => overlaps(files.get(t),files.get(other))).map(other => other.id)]));
  // Reuse depends on upstream commits and on every writer of the same files,
  // including later writers. Only the read-only probes can run out of order.
  const sources = new Map(ordered.map(t => [t.id, new Set(t.blockedBy)]));
  for (const [t, earlier] of predecessors) for (const id of earlier) {
    sources.get(t.id).add(id);
    sources.get(id).add(t.id);
  }
  const probes = new Map();
  const planDigest = digest(plan);
  function probe(t) {
    if (!probes.has(t.id)) {
      const evidence = reuse.get(t.id);
      probes.set(t.id, enqueue('verify-reuse', {
        nodeId: 'build-tickets', ticketId: t.id, planDigest,
        dependencies: t.blockedBy.map(id => reuse.get(id).greenCommit),
        headSha: evidence.greenCommit, evidence
      }));
    }
    return probes.get(t.id);
  }
  async function verify(t) {
    const required = new Set([t.id]);
    for (const id of required) {
      if (!reuse.has(id) || blocked.has(id)) return 'rebuild';
      for (const source of sources.get(id)) required.add(source);
    }
    const results = await Promise.all(ordered.filter(x => required.has(x.id)).map(probe));
    if (results.some(r => !r.error && ['invalid','failed'].includes(r.status))) return 'rebuild';
    return results.every(r => r.status === 'done') ? 'reuse' : 'wait';
  }
  const remaining = ordered.filter(t => !blocked.has(t.id));
  const pending = new Map(), failed = new Map();
  function failTicket(t, receipts) {
    failed.set(t.id, { ticketId: t.id, receipts: receipts.map(r => r.id) });
    waits.push({ ticketId: t.id, reason: 'failed ticket needs lead review' });
    for (let size = -1; size !== blocked.size;) {
      size = blocked.size;
      for (const next of remaining) if (next.blockedBy.some(id => failed.has(id) || blocked.has(id))) blocked.add(next.id);
    }
  }
  while (remaining.length || pending.size) {
    const ready = [];
    for (const t of remaining) {
      if (blocked.has(t.id) || !t.blockedBy.every(id => done.has(id)) ||
          predecessors.get(t).some(id => !done.has(id) && !failed.has(id) && !blocked.has(id))) continue;
      ready.push(t);
    }
    for (const t of ready) pending.set(t, (async () => {
      remaining.splice(remaining.indexOf(t),1);
      const base = { nodeId: 'build-tickets', ticketId: t.id, planDigest,
        dependencies: t.blockedBy.map(id => done.get(id).headSha) };
      const previous = t.blockedBy.every(id => done.get(id).reused) && reuse.get(t.id);
      if (previous) {
        const outcome = await verify(t);
        if (outcome === 'wait') return;
        if (outcome === 'reuse') {
          done.set(t.id, { ticketId: t.id, headSha: previous.greenCommit, reused: (await probe(t)).id });
          return;
        }
      }
      const dev = await enqueue('develop', { ...base, isolatedWorktree: true });
      if (dev.status === 'failed' && !dev.error) return failTicket(t,[dev]);
      if (dev.status !== 'done') return;
      const subject = { ...base, headSha: dev.headSha, readOnly: true };
      const checks = await Promise.all(['functional','self-review'].map(phase => enqueue(phase, subject)));
      if (checks.every(c => !c.error && ['done','failed'].includes(c.status)) && checks.some(c => c.status === 'failed'))
        return failTicket(t,checks);
      if (!checks.every(c => c.status === 'done')) return;
      done.set(t.id, { ticketId: t.id, headSha: dev.headSha, receipts: checks.map(c => c.id) });
    })().then(() => t));
    if (!pending.size) break;
    pending.delete(await Promise.race(pending.values()));
  }
  for (const t of remaining) waits.push({ ticketId: t.id, reason: blocked.has(t.id) ? 'failed dependency' : 'dependency or shared file' });
  if (done.size + failed.size + blocked.size === plan.tickets.length)
    await enqueue('ledger', { nodeId: 'build-tickets', repair: repair(state,'build-tickets'), tickets: plan.tickets.map(t => done.get(t.id)).filter(Boolean), notDone: plan.tickets.map(t => failed.get(t.id)).filter(Boolean), blocked: plan.tickets.filter(t => blocked.has(t.id)).map(t => t.id) });
}

const isHumanWait = route => route.owner === 'human-owner' ||
  ['wait-human', 'waiting_human', 'pendingHuman'].includes(route.action) ||
  route.pendingHuman === true || route.waiting_human === true;

const isViewHumanWait = view => ['waiting_human', 'wait-human', 'wait-confirmation'].includes(view?.action) ||
  view?.pendingHuman === true || view?.waiting_human === true;

const isViewEnded = (state, view) => ['ended', 'superseded', 'frozen', 'held'].includes(view?.action) ||
  (Array.isArray(state?.ends) && state.ends.length > 0 && (!Array.isArray(state?.active) || state.active.length === 0));

const isExecutableRoute = (route, view) => !isHumanWait(route) &&
  ['dispatch', 'review', 'decide'].includes(route.action) && !(route.seat && view?.modelDiscovery);

export async function driveWorkflow(state, view, options = {}) {
  const maxSteps = Number.isInteger(options.maxSteps) && options.maxSteps > 0 ? options.maxSteps : 50;
  const steps = [];
  let currentState = state;
  let currentView = view;
  while (true) {
    if (isViewEnded(currentState, currentView)) {
      return { runId: currentState?.runId, status: 'ended', reason: currentView?.action ?? 'ended', steps, state: currentState, view: currentView };
    }
    if (isViewHumanWait(currentView)) {
      return { runId: currentState?.runId, status: 'waiting_human', reason: currentView?.action ?? 'waiting_human', steps, state: currentState, view: currentView };
    }
    if (currentView?.action && currentView.action !== 'inspect') {
      return { runId: currentState?.runId, status: 'stopped', reason: currentView.action, steps, state: currentState, view: currentView };
    }
    const routes = Array.isArray(currentView?.routes) ? currentView.routes : [];
    const executable = routes.filter(route => isExecutableRoute(route, currentView));
    if (!executable.length) {
      const pendingHuman = routes.filter(isHumanWait);
      if (pendingHuman.length) {
        return { runId: currentState?.runId, status: 'waiting_human', reason: 'wait-human', pendingHuman, steps, state: currentState, view: currentView };
      }
      const waits = routes.map(route => ({ nodeId: route.nodeId, reason: (route.seat && currentView?.modelDiscovery) || route.action }));
      return { runId: currentState?.runId, status: 'stopped', reason: waits.length ? 'waiting' : 'no-executable-step', waits, steps, state: currentState, view: currentView };
    }
    if (steps.length >= maxSteps) {
      return { runId: currentState?.runId, status: 'max-steps', reason: 'max-steps', steps, state: currentState, view: currentView };
    }
    const step = executable[0];
    if (typeof options.runNode !== 'function') {
      return { runId: currentState?.runId, status: 'ready', reason: 'preview', nextStep: step, steps, state: currentState, view: currentView };
    }
    const outcome = await options.runNode({ step, state: currentState, view: currentView, freshSession: true });
    steps.push({ index: steps.length, nodeId: step.nodeId, action: step.action, freshSession: true, outcome });
    const nextState = outcome?.state ?? currentState;
    const nextView = outcome?.view ?? currentView;
    if (outcome?.waiting_human || outcome?.pendingHuman || ['waiting_human', 'wait-human', 'pendingHuman'].includes(outcome?.status)) {
      return { runId: nextState?.runId, status: 'waiting_human', reason: outcome.reason ?? 'wait-human', steps, state: nextState, view: nextView };
    }
    if (outcome?.status === 'ended') {
      return { runId: nextState?.runId, status: 'ended', reason: outcome.reason ?? 'ended', steps, state: nextState, view: nextView };
    }
    if (outcome?.status === 'waiting-worker') {
      return { runId: nextState?.runId, status: 'stopped', reason: 'waiting-worker', steps, state: nextState, view: nextView };
    }
    if (['failed', 'error'].includes(outcome?.status)) {
      return { runId: nextState?.runId, status: 'error', reason: outcome.error ?? outcome.reason ?? 'step-failed', steps, state: nextState, view: nextView };
    }
    if (outcome?.state && outcome?.view) {
      currentState = outcome.state;
      currentView = outcome.view;
    } else if (typeof options.inspect === 'function') {
      const refreshed = await options.inspect(nextState, nextView);
      currentState = refreshed.state;
      currentView = refreshed.view;
    } else if (outcome?.view) {
      currentState = nextState;
      currentView = outcome.view;
    } else {
      return { runId: nextState?.runId, status: 'stopped', reason: 'no-state-update', steps, state: nextState, view: currentView };
    }
  }
}

export async function coordinate(state, view, send, opts = {}) {
  const policy = driverPolicy(state);
  const generic = opts?.generic === true;
  if ((!policy && !generic) || state.scheduling || view.revision !== state.revision)
    throw Error('Expected a stable portable workflow checkpoint');
  const jobs = [], waits = [];
  const stateMetrics = Array.isArray(state.events)
    ? metrics(state)
    : { workMs: 0, reviewMs: 0, decisionMs: 0, reworkMs: 0, idleMs: 0 };
  const result = { runId: state.runId, action: view.action, metrics: stateMetrics, jobs, waits };
  if (view.action !== 'inspect') return result;
  if (state.graphId === 'verification' && state.inputs?.pr_head?.pullNumber) {
    const queue = verificationQueueBlock(state.project, state.inputs.pr_head);
    if (queue) return { ...result, action: 'wait-merge-queue', queue };
  }
  async function enqueue(phase, data) {
    const job = { project: state.project, runId: state.runId, revision: state.revision, phase, ...data };
    // Parallel seat submissions advance the revision without changing other seats' work.
    const id = digest({ ...job, revision: undefined, definition: state.definitionDigest, attempt: state.attempts?.[data.nodeId] ?? 0,
      round: phase === 'ci' ? undefined : state.deliveryRepair?.rounds });
    const row = { id, phase, nodeId: data.nodeId, ticketId: data.ticketId, status: 'preview' };
    jobs.push(row);
    if (!send) return row;
    try {
      const receipt = await send({ ...job, id });
      if (receipt?.id !== id || !['accepted','running','done','waiting','failed','invalid'].includes(receipt.status) ||
          (receipt.status === 'invalid' && phase !== 'verify-reuse') ||
          (receipt.status === 'done' && phase === 'develop' && !commit(receipt.headSha)) ||
          (data.headSha && receipt.headSha !== data.headSha)) throw Error('Invalid or stale delivery receipt');
      for (const key of ['queueMs','executionMs']) if (Number.isSafeInteger(receipt[key]) && receipt[key] >= 0)
        result.metrics[key] = (result.metrics[key] ?? 0) + receipt[key];
      return Object.assign(row, { status: receipt.status, headSha: receipt.headSha });
    } catch (error) { return Object.assign(row, { status: 'failed', error: error.message }); }
  }
  const headSha = policy?.ticketDag
    ? state.artifacts?.implementation_pr?.value?.headSha
    : (state.artifacts?.implementation_pr?.value?.headSha ?? state.inputs?.pr_head?.headSha);
  const tasks = [];
  if ((policy?.ciProbe ?? false) && commit(headSha)) tasks.push(enqueue('ci', { headSha, readOnly: true }));
  for (const route of view.routes) {
    const { action, nodeId } = route;
    if (isHumanWait(route) || !['dispatch','review','decide'].includes(action) || (route.seat && view.modelDiscovery)) {
      waits.push({ nodeId, reason: (route.seat && view.modelDiscovery) || (isHumanWait(route) ? 'wait-human' : action) });
    } else if (policy?.ticketDag && nodeId === policy.buildNode && action === 'dispatch') tasks.push(build(state, enqueue, waits));
    else if (policy?.ticketDag) tasks.push(enqueue(action, { nodeId, route, repair: repair(state,nodeId), ...(commit(headSha) && { headSha }) }));
    else tasks.push(enqueue(action, { nodeId, route, freshSession: true, ...(commit(headSha) && { headSha }) }));
  }
  await Promise.all(tasks);
  return result;
}

function inspect(opts) {
  if (process.env.POLYFORGE_RUN_ID && process.env.POLYFORGE_RUN_ID !== opts.runId) throw Error('Run outside bound host');
  const { releaseId } = checkpointState(opts.project, opts.runId);
  const current = dirname(dirname(fileURLToPath(import.meta.url)));
  if (releaseId !== basename(current)) {
    if (!/^[a-f0-9]{64}$/.test(releaseId)) throw Error('Invalid pinned release ID');
    // Read only the pinned definition. No executable code is loaded from the old release.
    for (const base of [resolve(opts.project,'.agents/polyforge'),resolve(homedir(),'.polyforge')]) {
      const meta = resolve(base,'release-manifests',releaseId+'.json');
      if (!existsSync(meta)) continue;
      const manifest = JSON.parse(readFileSync(meta,'utf8').replace(/^\uFEFF/, ''));
      if (createHash('sha256').update(JSON.stringify(manifest,null,2)+'\n').digest('hex') !== releaseId)
        throw Error('Pinned release manifest integrity check failed');
      const root = resolve(base,'releases',releaseId);
      const file = 'dist/portable/adlc/definition.json';
      if (createHash('sha256').update(readFileSync(resolve(root,file))).digest('hex') !== manifest[file])
        throw Error('Pinned release definition integrity check failed');
      opts.releaseRoot = root;
      break;
    }
    if (!opts.releaseRoot) throw Error('Pinned release unavailable');
  }
  const view = hook(opts, { brief: true });
  const { state } = readCheckpoint(opts);
  const confirmations = currentConfirmations(state.project, opts.runId);
  if (confirmations.length) view.action = confirmations.some(c => c.status === 'awaiting-confirmation')
    ? 'wait-confirmation' : 'apply-confirmation';
  return { state, view };
}

export async function delivery({ runs }, opts, read = inspect, send = dispatch) {
  validate(runs,'runId','dependsOn');
  if (runs.some(r => r.successOutputs !== undefined && (!Array.isArray(r.successOutputs) || !r.successOutputs.length ||
      r.successOutputs.some(o => typeof o !== 'string' || !o.trim())))) throw Error('successOutputs must list terminal outputs');
  const declared = new Map(runs.map(r => [r.runId, r.successOutputs]));
  const ticks = Number(opts.ticks ?? 1);
  if (!Number.isInteger(ticks) || ticks < 1 || ticks > 720 || (!opts.apply && ticks > 1)) throw Error('Expected 1-720 apply ticks');
  const project = resolve(opts.project ?? '.');
  const generic = opts.generic === 'yes' || opts.generic === true;
  if (opts.generic !== undefined && !generic) throw Error('Expected --generic yes');
  let results;
  for (let i = 0; i < ticks; i++) {
    if (i) await delay(5000);
    const snapshots = new Map(runs.map(({ runId }) => {
      try { return [runId, read({ project, runId })]; }
      catch (error) { return [runId, { error: error.message }]; }
    }));
    results = await Promise.all(runs.map(async ({ runId, dependsOn = [] }) => {
      try {
        const { state, view, error } = snapshots.get(runId);
        if (error) throw Error(error);
        const upstream = dependsOn.filter(id => {
          const prior = snapshots.get(id);
          const priorPolicy = driverPolicy(prior.state);
          // Ending is not success. Without an acceptance gate, every terminal must be one the caller declared.
          const ends = prior.state?.ends ?? [];
          const accepted = priorPolicy
            ? prior.state?.completed?.[priorPolicy.acceptanceGate]?.outcome === priorPolicy.acceptanceOutcome
            : generic && ends.length > 0 && ends.every(end => declared.get(id)?.includes(end.output));
          return prior.view?.action !== 'ended' || !accepted;
        });
        if (upstream.length) return { runId, action: 'wait-dependency', upstream };
        const policy = driverPolicy(state);
        const apply = opts.apply === 'yes';
        if (apply && generic && !policy?.ticketDag) {
          const steps = [];
          const driven = await driveWorkflow(state, view, {
            async runNode({ step, state, view }) {
              const coordinated = await coordinate(state, { ...view, routes: [step] }, send, { generic });
              steps.push(...coordinated.jobs);
              if (!coordinated.jobs.length || coordinated.jobs.some(job => job.status !== 'done'))
                return { status: 'waiting-worker' };
              const next = await read({ project, runId });
              return next.state.revision === state.revision ? { status: 'waiting-worker' } : next;
            },
          });
          return { runId, action: driven.reason, status: driven.status, jobs: steps };
        }
        return await coordinate(state, view, apply ? send : null, { generic });
      } catch (error) { return { runId, action: 'error', error: error.message }; }
    }));
    // A run that advanced within this pass may have just released a waiting dependent.
    const released = results.some(r => r.status && r.jobs.length) && results.some(r => r.action === 'wait-dependency');
    if (!released && !results.some(r => (r.action === 'inspect' && r.jobs.length) || r.action === 'waiting-worker')) break;
  }
  return results;
}
