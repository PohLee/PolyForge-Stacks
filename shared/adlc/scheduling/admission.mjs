import { normalizePolicy, effectivePolicy } from './policy.mjs';
import { occupies } from './ledger.mjs';
import { balanceStatus, observationIdentity, poolAdmission } from './quota.mjs';
export function scopesFor(request) {
  const scopes = request.kind === 'matrix' ? [] : ['company', `project:${request.projectId}`];
  if (request.waveId && request.kind !== 'matrix') scopes.push(`wave:${request.waveId}`);
  if (request.deliveryKey && request.kind !== 'matrix') scopes.push(`delivery:${request.deliveryKey}`);
  if (request.role === 'review') scopes.push(`role:review:${request.projectId}`);
  if (request.pool && request.kind !== 'matrix') scopes.push(`provider:${request.projectId}:${request.pool}`, `pool:${request.pool}`);
  for (const resource of request.resources ?? []) scopes.push(`resource:${resource.kind}`);
  return scopes;
}
const compare = (a, b) => ((a.skips ?? 0) >= 2 ? 0 : 1) - ((b.skips ?? 0) >= 2 ? 0 : 1) || ({ 'blocking-repair': 0, signoff: 0, 'unlocks-dependencies': 1, 'other-ready': 2 }[a.class] ?? 2) - ({ 'blocking-repair': 0, signoff: 0, 'unlocks-dependencies': 1, 'other-ready': 2 }[b.class] ?? 2) || String(a.readyAt ?? '').localeCompare(String(b.readyAt ?? ''), 'en') || String(a.ticketId ?? '').localeCompare(String(b.ticketId ?? ''), 'en') || String(a.requestId).localeCompare(String(b.requestId), 'en');
function incompleteEntry(entry, companyId) {
  const scopes = entry.holds ?? entry.scopes;
  // Graph reads other companies' occupancy for a shared provider pool. These
  // entries consume that pool, but cannot consume the requesting company's
  // project, delivery or organization limits. Only a host-scoped snapshot can
  // distinguish them; missing company identity must retain the stricter rule.
  if (typeof companyId === 'string' && companyId && typeof entry.companyId === 'string' && entry.companyId && entry.companyId !== companyId) {
    return !entry.pool || !Array.isArray(scopes) || scopes.length !== 1 || scopes[0] !== `pool:${entry.pool}` ||
      !Array.isArray(entry.resources) || entry.resources.length !== 0;
  }
  return Array.isArray(scopes) ? !scopes.includes('company') || !scopes.some(scope => scope.startsWith('project:')) || !scopes.some(scope => scope.startsWith('pool:')) : (!entry.projectId || !entry.pool || !entry.deliveryKey);
}
export function nextAction(waits = [], blocks = [], reservations = []) {
  if (reservations.length) return { code: 'confirm-start', owner: 'scheduler', reason: null };
  const item = waits[0] ?? blocks[0]; if (!item) return { code: 'stop', owner: 'scheduler', reason: null };
  const code = item.cause === 'reconcile_required' ? 'reconcile' : item.state === 'dependency-wait' ? 'wait-dependency' : item.state === 'resource-wait' ? 'wait-resource' : item.state === 'quota-wait' ? 'wait-quota' : item.state === 'waiting-for-person' ? 'wait-human' : item.state === 'blocked' ? 'replan' : 'wait-capacity';
  return { code, owner: item.owner, reason: item.cause };
}
export function planDispatch(snapshot) {
  if ((typeof snapshot.now !== 'string' && typeof snapshot.now !== 'number') || !Number.isFinite(typeof snapshot.now === 'number' ? snapshot.now : Date.parse(snapshot.now))) throw new TypeError('Valid time required');
  const policy = normalizePolicy(snapshot.policy), active = (snapshot.ledger ?? []).filter(occupies).map(({ plannedPool, plannedCost, ...entry }) => ({ ...entry, scopes: entry.scopes ?? entry.holds ?? scopesFor(entry) }));
  const pools = snapshot.pools ?? [], waits = [], blocks = [], reservations = [], dispatched = [], ready = []; let bindingLimit = null;
  const requests = [...(snapshot.requests ?? [])].sort(compare);
  const incompleteOccupancy = !Array.isArray(snapshot.ledger) || (snapshot.ledger ?? []).filter(occupies).some(entry => incompleteEntry(entry, snapshot.companyId));
  const gate = !snapshot.policy || incompleteOccupancy ? 'policy_unverifiable' : policy.paused ? 'policy_paused' : snapshot.policyUnverifiable ? 'policy_unverifiable' : snapshot.writerLease !== true ? 'policy_unverifiable' : snapshot.legacyDispatchers !== 'drained' && !(Number.isSafeInteger(snapshot.legacyDispatchers?.isolated?.maxAgents) && snapshot.legacyDispatchers.isolated.maxAgents > 0) ? 'legacy_snapshot_insufficient' : null;
  const fail = (r, cause, state = 'resource-wait', owner = 'scheduler') => ({ id: r.ticketId ?? r.requestId, requestId: r.requestId, state, cause, owner, release: { kind: 'event', event: cause === 'reconcile_required' ? 'entry.reconciled' : 'capacity.changed' } });
  const eligibility = r => {
    if (gate) return fail(r, gate, 'blocked');
    if (r.role === 'development' && r.kind != null && r.kind !== 'agent') return fail(r, 'unsupported_execution_kind', 'blocked');
    // The host's eligibility map is authoritative by key; an explicit binding must agree.
    const proof = snapshot.eligibility?.[r.requestId];
    if (!proof || proof.trusted !== true || (Object.hasOwn(proof, 'requestId') && proof.requestId !== r.requestId)) return fail(r, 'eligibility_unverified', 'blocked', 'pe');
    if (r.unmanagedExecution) return fail(r, 'unmanaged_execution', 'blocked', 'pe');
    if (proof.dependenciesSatisfied !== true) return fail(r, 'dependency', 'dependency-wait', 'pe');
    if (r.role === 'review' && proof.preReview?.status !== 'pass') return fail(r, 'pre_review_evidence_missing', 'blocked', 'pe');
    if (proof.baselineReport?.status !== 'accept') return fail(r, 'baseline_rejected', 'blocked', 'pe');
    if (proof.seatResolvable !== true) return fail(r, 'seat_unavailable', 'blocked', 'pe');
    if (r.retry && active.some(e => e.ticketId === r.ticketId && e.role === r.role && e.attempt === r.attempt && ['sent','starting','cancel-pending','unknown'].includes(e.state))) return fail(r, 'reconcile_required');
    if (snapshot.capabilities?.sharedCounters === false && !snapshot.shares?.some(s => s.hostId === snapshot.hostId && s.projectId === r.projectId && s.poolId === r.pool)) return fail(r, 'share_unassigned', 'blocked');
    return null;
  };
  const tryOne = (r, working) => {
    const poolId = r.pool ?? r.pools?.[0]; r = { ...r, pool: poolId };
    const pool = pools.find(p => p.poolId === poolId || p.aliases?.includes(poolId)); if (pool) r.pool = pool.poolId;
    if (r.kind !== 'matrix' && (!r.pool || !pool || !r.projectId || !Array.isArray(snapshot.ledger))) return { failure: fail(r, 'pool_snapshot_insufficient', 'blocked') };
    const scopes = scopesFor(r); const count = scope => working.filter(e => e.scopes.includes(scope)).length;
    const limits = [ [`project:${r.projectId}`, 'maxAgentsPerProject', policy.maxAgentsPerProject, 'project_cap', 'project'], ...(r.waveId ? [[`wave:${r.waveId}`, 'maxAgentsPerWave', effectivePolicy([{source:'project',value:policy.maxAgentsPerWave}, ...(policy.waveOverrides[r.waveId] ? [{source:'waveOverrides',value:policy.waveOverrides[r.waveId].maxAgentsPerWave}] : [])]).value, 'wave_cap', 'waveOverrides']] : []), ...(r.deliveryKey ? [[`delivery:${r.deliveryKey}`, 'parallelAgents', policy.legacy.parallelAgents, 'delivery_cap', 'legacy']] : []), ...(r.role === 'review' ? [[`role:review:${r.projectId}`, 'maxReviewers', policy.maxReviewers, 'reviewer_cap', 'project']] : []), ...(r.pool ? [[`provider:${r.projectId}:${r.pool}`, 'maxAgentsPerProvider', policy.maxAgentsPerProvider, 'provider_cap', 'project'], [`pool:${r.pool}`, 'maxAgents', pool?.maxAgents ?? 1, 'pool_cap', 'pool']] : []) ];
    if (r.kind === 'matrix') limits.length = 0;
    const share = snapshot.shares?.find(s => s.hostId === snapshot.hostId && s.projectId === r.projectId && s.poolId === r.pool);
    if (r.kind !== 'matrix' && snapshot.capabilities?.sharedCounters === false && share) limits.push([`pool:${r.pool}`, 'maxAgents', share.maxAgents, 'pool_cap', 'share']);
    if (r.kind !== 'matrix' && snapshot.organizationLimit != null) limits.unshift(['company', 'maxAgents', snapshot.organizationLimit, 'project_cap', 'organization']);
    for (const [scope,key,value,cause,source] of limits) if (!Number.isSafeInteger(value) || count(scope) >= value) return { failure: fail(r, cause), binding: {scope,key,value,source} };
    let estimatedCost = null, commitment = null;
    if (r.pool && r.kind !== 'matrix') {
      // Pending reservations can start at any time, including after their
      // reservation timestamp has aged out of a rolling window.
      const pendingStarts = (snapshot.ledger ?? []).filter(e => e.pool === r.pool && occupies(e) && e.everStarted !== true && !e.startedAt && e.state !== 'never-started-proved').map(() => snapshot.now);
      const plannedStarts = [...pendingStarts, ...working.filter(e => e.plannedPool === r.pool).map(() => snapshot.now)];
      const proof = snapshot.eligibility?.[r.requestId];
      const verifiedEligibility = proof?.trusted === true ? { ...proof, requestId: r.requestId } : undefined;
      const commitments = (snapshot.ledger ?? []).filter(e => { const ids = [e.pool, e.commitment?.pool, ...(e.scopes ?? e.holds ?? []).filter(s => s.startsWith('pool:')).map(s => s.slice(5))].filter(Boolean); return !ids.length || ids.includes(r.pool); });
      const balance = balanceStatus(pool ?? {}, snapshot.now, policy.balanceTolerance ?? 0);
      if (commitments.some(e => {
        const c = e.commitment;
        const settlement = e.costSettlement;
        const settled = e.costReconciled === true && (settlement?.kind === 'no-charge' || settlement?.kind === 'observation' && settlement.pool === r.pool && settlement.unit === c?.unit && balance.status === 'known' && balance.source === settlement.source && balance.unit === settlement.unit && Number.isFinite(Date.parse(settlement.observedAt)) && (Date.parse(balance.observedAt) > Date.parse(settlement.observedAt) || observationIdentity(balance) === settlement.observationIdentity));
        return !c || c.pool !== r.pool || (e.pool && e.pool !== c.pool) || typeof c.outstanding !== 'boolean' || (!c.outstanding && !settled) || !['provider', 'unverified'].includes(c.basis) || (c.basis === 'provider' ? typeof c.unit !== 'string' || !c.unit || typeof c.amount !== 'number' || !Number.isFinite(c.amount) || c.amount < 0 || c.amount > Number.MAX_SAFE_INTEGER : c.unit !== null || c.amount !== null) || (c.outstanding && (c.basis !== 'provider' || (balance.status === 'known' && c.unit !== balance.unit)));
      })) return { failure: fail(r, 'reconcile_required', 'quota-wait') };
      const plannedCost = commitments.filter(e => e.commitment.outstanding).reduce((sum, e) => sum + e.commitment.amount, 0) + working.filter(e => e.plannedPool === r.pool).reduce((sum, e) => sum + (e.plannedCost ?? 0), 0);
      const quota = poolAdmission({ ...pool, startLog: [...(pool?.startLog ?? []), ...plannedStarts] }, r, { now: snapshot.now, policy, occupied: count(`pool:${r.pool}`), share, verifiedEligibility, plannedCost });
      if (!quota.allowed) return { failure: { ...fail(r, quota.cause, 'quota-wait'), nextEligibleAt: quota.nextEligibleAt ?? null } };
      estimatedCost = quota.estimatedCost;
      commitment = quota.balance.status === 'known' ? { pool: r.pool, amount: estimatedCost, unit: quota.balance.unit, basis: 'provider', outstanding: true } : { pool: r.pool, amount: null, unit: null, basis: 'unverified', outstanding: true };
    }
    if (r.role === 'development' && r.class === 'other-ready' && requests.some(other => other.requestId !== r.requestId && other.class === 'signoff' && other.awaitingFinalReview === true && !dispatched.some(item => item.requestId === other.requestId) && !eligibility(other) && scopesFor({ ...other, pool: other.pool ?? other.pools?.[0] }).some(scope => limits.some(([key,,value]) => key === scope && count(scope) === value - 1)))) return { failure: fail(r, 'reviewer_cap') };
    for (const resource of r.resources ?? []) {
      const holders = working.filter(e => (e.resources ?? []).some(x => x.kind === resource.kind) && (resource.kind !== 'browserJob' || (e.pool ?? e.plannedPool ?? e.scopes?.find(scope => scope.startsWith('pool:'))?.slice(5)) === r.pool));
      const cap = resource.kind === 'databaseJob' ? Math.min(policy.maxDatabaseJobs, policy.legacy.testDatabases) : resource.kind === 'fullSuite' ? policy.maxFullSuites : resource.kind === 'browserJob' ? (pool?.maxBrowserJobs ?? policy.maxBrowserJobs ?? 1) : Infinity;
      if (holders.length && (resource.mode === 'exclusive' || holders.some(e => e.resources.some(x => x.kind === resource.kind && x.mode === 'exclusive'))) || holders.length >= cap) return { failure: fail(r, resource.mode === 'exclusive' ? 'resource_exclusive' : 'resource_unavailable') };
    }
    return { request: r, scopes, estimatedCost, commitment };
  };
  const consumed = new Set();
  for (const request of requests) {
    if (consumed.has(request.requestId)) continue;
    const group = request.groupId ? requests.filter(r => r.groupId === request.groupId) : [request]; group.forEach(r => consumed.add(r.requestId));
    if (group.some(r => r.groupSize != null && (!r.groupId || !Number.isSafeInteger(r.groupSize) || r.groupSize < 1 || r.groupSize !== group.length))) { group.forEach(r => blocks.push(fail(r, 'coupled_incomplete', 'blocked'))); continue; }
    const eligible = group.map(eligibility); if (eligible.some(Boolean)) { group.forEach((r,i) => { const failure = eligible[i] ?? fail(r,'coupled_incomplete','blocked'); (failure.state === 'blocked' ? blocks : waits).push(failure); }); continue; }
    group.forEach(r => ready.push({ id: r.ticketId ?? r.requestId, class: r.class, readyAt: r.readyAt }));
    const working = [...active], planned = []; let failure;
    for (const r of group) { const attempt = tryOne(r, working); if (attempt.failure) { failure = attempt; break; } planned.push(attempt); working.push({ scopes: attempt.scopes, resources: r.resources ?? [], plannedPool: attempt.request.pool, plannedCost: attempt.estimatedCost }); }
    if (failure) { bindingLimit ??= failure.binding ?? null; group.forEach(r => waits.push({ ...failure.failure, id: r.ticketId ?? r.requestId, requestId: r.requestId })); continue; }
    for (const {request:r,scopes,estimatedCost,commitment} of planned) { const entry = { ...Object.fromEntries(['requestId','ticketId','projectId','deliveryKey','waveId','role','attempt','pool'].filter(key => r[key] !== undefined).map(key => [key, r[key]])), entryId: r.requestId, ...(commitment ? { commitment } : {}), state: 'reserved', holds: scopes, scopes, resources: r.resources ?? [] }; active.push({ ...entry, plannedPool: r.pool, plannedCost: estimatedCost }); reservations.push(entry); dispatched.push({ requestId: r.requestId, ticketId: r.ticketId ?? null, role: r.role, pool: r.pool ?? null, scopes, resources: r.resources ?? [] }); }
  }
  return { schema: 'polyforge.scheduling-decision/1', policyRevision: policy.revision, bindingLimit, ready, dispatched, waits, blocks, reservations, nextAction: nextAction(waits, blocks, reservations) };
}

