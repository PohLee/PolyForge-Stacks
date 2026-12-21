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
import { enabled, commit, paths, reusable, metrics, repair } from './delivery-policy.mjs';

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

export async function coordinate(state, view, send) {
  if (!enabled(state) || state.scheduling || view.revision !== state.revision) throw Error('Expected a stable portable implementation@0.1.16 checkpoint');
  const jobs = [], waits = [];
  const result = { runId: state.runId, action: view.action, metrics: metrics(state), jobs, waits };
  if (view.action !== 'inspect') return result;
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
  const headSha = state.artifacts.implementation_pr?.value?.headSha;
  const tasks = [];
  if (commit(headSha)) tasks.push(enqueue('ci', { headSha, readOnly: true }));
  for (const route of view.routes) {
    const { action, nodeId } = route;
    if (route.owner === 'human-owner' || !['dispatch','review','decide'].includes(action) || (route.seat && view.modelDiscovery)) {
      waits.push({ nodeId, reason: (route.seat && view.modelDiscovery) || (route.owner === 'human-owner' ? 'wait-human' : action) });
    } else if (nodeId === 'build-tickets' && action === 'dispatch') tasks.push(build(state, enqueue, waits));
    else tasks.push(enqueue(action, { nodeId, route, repair: repair(state,nodeId), ...(commit(headSha) && { headSha }) }));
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
      const manifest = JSON.parse(readFileSync(meta,'utf8'));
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
  const ticks = Number(opts.ticks ?? 1);
  if (!Number.isInteger(ticks) || ticks < 1 || ticks > 720 || (!opts.apply && ticks > 1)) throw Error('Expected 1-720 apply ticks');
  const project = resolve(opts.project ?? '.');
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
          return prior.view?.action !== 'ended' || !enabled(prior.state) ||
            prior.state.completed['implementation-gate']?.outcome !== 'accept';
        });
        if (upstream.length) return { runId, action: 'wait-dependency', upstream };
        return await coordinate(state, view, opts.apply === 'yes' ? send : null);
      } catch (error) { return { runId, action: 'error', error: error.message }; }
    }));
    if (!results.some(r => r.action === 'inspect' && r.jobs.length)) break;
  }
  return results;
}
