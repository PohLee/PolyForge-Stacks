import { occupies } from './ledger.mjs';
const nextFive = n => (Math.floor(n / 5) + 1) * 5;
export function plannedUsage(plan = {}, budget = {}) {
  const candidates = plan.plannedCandidates ?? plan.waves?.length ?? 0, extras = plan.approvedExtras ?? 0, needed = candidates + extras;
  return { candidateRegressions: needed, epicRegressions: plan.plannedEpics ?? 0, warnings: budget.candidateRegressions != null && budget.candidateRegressions < needed ? ['candidate_regressions_insufficient'] : [] };
}
export function reworkAdmission(counters = {}, reserve = []) {
  const remaining = Array.isArray(reserve) ? reserve.length - (counters.used ?? 0) : (reserve.approved ?? 0) - (counters.used ?? 0);
  return remaining > 0 ? { allowed: true, remaining } : { allowed: false, reason: 'amend_before_unreserved_rework', remaining: 0 };
}
export function validateSegmentBoundary(state = {}) {
  const segment = state.segment ?? state, waves = segment.waves ?? [];
  if (!waves.length && !segment.acceptance) return { valid: false, reason: 'segment_empty' };
  if (state.authorized === false || segment.authorized === false) return { valid: false, reason: 'segment_unauthorized' };
  if (waves.some(w => typeof w !== 'object' || w === null || w.status !== 'promoted')) return { valid: false, reason: 'segment_mid_wave' };
  if ((state.ledger ?? []).some(occupies) || (state.effects ?? []).some(e => !['settled','released','completed'].includes(e.state))) return { valid: false, reason: 'segment_unsettled' };
  if (state.delivery?.status && state.delivery.status !== 'active' || state.stop || state.deliveryLimit || state.resetChainStopped) return { valid: false, reason: 'delivery_stopped' };
  return { valid: true, reason: null };
}
export function checkSegmentResume(resume = {}, delivery = {}) {
  if (delivery.status && delivery.status !== 'active' || delivery.stop || delivery.resetChainStopped) return { valid: false, reason: 'delivery_stopped' };
  for (const key of ['deliveryKey','goalDigest','acceptanceDigest','verificationPlanDigest','ledgerDigest','remainingQuota','counters','unproductiveActiveMs','approvals']) {
    if (JSON.stringify(resume[key]) !== JSON.stringify(delivery[key])) return { valid: false, reason: 'segment_resume_mismatch', field: key };
  }
  return { valid: true, reason: null, activeMs: 0, lastProgressActiveMs: -(delivery.unproductiveActiveMs ?? 0) };
}
export function estimateTimeline(plan = {}, policy = {}, options = {}) {
  const limits = { sliceMs: 120*60000, idleMs: 30*60000, hardMaxSliceMs: 240*60000, hardMaxIdleMs: 60*60000, ...options.limits };
  if (Object.values(limits).some(value => !Number.isFinite(value) || value <= 0)) throw new TypeError('Invalid timeline limits');
  limits.hardMaxSliceMs = Math.min(limits.hardMaxSliceMs, 240*60000); limits.hardMaxIdleMs = Math.min(limits.hardMaxIdleMs, 60*60000);
  limits.sliceMs = Math.min(limits.sliceMs, limits.hardMaxSliceMs); limits.idleMs = Math.min(limits.idleMs, limits.hardMaxIdleMs);
  const waves = plan.waves ?? [], segments = [], milestones = [], warnings = [], needsReplan = [];
  let global = 0, segmentStart = 0, last = 0, maxGap = 0;
  const mark = (time, type, id) => { milestones.push({ atMinutes: time, type, id }); maxGap = Math.max(maxGap, time - last); last = time; };
  const groups = plan.segments ?? [{ waves: waves.map(w => w.id) }];
  for (const group of groups) {
    segmentStart = global; last = global; let segmentGapStart = milestones.length;
    for (const waveRef of group.waves ?? []) {
      const wave = typeof waveRef === 'object' ? waveRef : waves.find(w => w.id === waveRef); if (!wave) { needsReplan.push('unknown_wave'); continue; }
      const tickets = wave.tickets ?? [], concurrency = Math.max(1, Math.min(policy.maxAgentsPerWave ?? Infinity, policy.maxAgentsPerProject ?? Infinity, wave.maxAgents ?? Infinity, wave.dagWidth ?? Infinity, tickets.length || 1));
      const machines = Array(concurrency).fill(global), finished = new Map(), pending = [...tickets];
      while (pending.length) {
        const index = pending.findIndex(t => (t.dependencies ?? []).every(d => finished.has(d)));
        if (index < 0) { needsReplan.push('invalid_dependencies'); break; }
        const ticket = pending.splice(index,1)[0], available = Math.min(...machines), machine = machines.indexOf(available), dep = Math.max(global, ...(ticket.dependencies ?? []).map(d => finished.get(d)));
        const finish = Math.max(available, dep) + (ticket.devMinutes ?? 0); machines[machine] = finish; finished.set(ticket.id, finish);
      }
      for (const [id, time] of [...finished].sort((a,b) => a[1]-b[1] || String(a[0]).localeCompare(String(b[0])))) mark(time, 'first-check', id);
      global = Math.max(global, ...machines);
      global += wave.integrationMinutes ?? plan.integrationMinutes ?? 0;
      for (const [i, repair] of (wave.repairReserve ?? plan.repairReserve ?? []).entries()) {
        global += repair.returnAfterMinutes ?? 0;
        global += (repair.repairMinutes ?? 0) + (repair.verifyMinutes ?? 0);
        if (repair.verification?.scheduled && (repair.verification.receiptWithinMinutes ?? 0) <= (repair.rebuildMinutes ?? 0) + (repair.reviewMinutes ?? 0) + (wave.promotionMinutes ?? plan.promotionMinutes ?? 0)) mark(global + (repair.verification.receiptWithinMinutes ?? 0), 'verified-repair', repair.scope ?? i);
        global += (repair.rebuildMinutes ?? 0) + (repair.reviewMinutes ?? 0);
      }
      const seats = wave.seats ?? plan.seats ?? 1, review = Math.max(1, Math.min(policy.maxReviewers ?? seats, seats));
      global += (wave.reviewMinutes ?? plan.reviewMinutes ?? 0) * Math.ceil(seats / review) + (wave.promotionMinutes ?? plan.promotionMinutes ?? 0);
      mark(global, 'promotion', wave.id);
    }
    const times = milestones.slice(segmentGapStart).map(m => m.atMinutes); let prev = segmentStart, gap = 0; for (const time of times) { gap = Math.max(gap, time-prev); prev = time; }
    segments.push({ activeMinutes: global-segmentStart, maxGapMinutes: gap, waves: group.waves });
  }
  const activeMinutes = global, segmentMax = Math.max(0, ...segments.map(s => s.activeMinutes));
  if (segmentMax >= limits.hardMaxSliceMs/60000) needsReplan.push('slice_hard_max');
  if (maxGap >= limits.hardMaxIdleMs/60000) needsReplan.push('idle_hard_max');
  const usage = plannedUsage(plan, options.budget ?? plan.budget); warnings.push(...usage.warnings);
  return { feasible: !needsReplan.length && segments.every(s => s.activeMinutes < limits.sliceMs/60000 && s.maxGapMinutes < limits.idleMs/60000), segments, milestones, activeMinutes, maxGapMinutes: maxGap, limits, headroom: { sliceMinutes: limits.sliceMs/60000-segmentMax, idleMinutes: limits.idleMs/60000-maxGap }, suggest: { slice: Math.min(nextFive(segmentMax), limits.hardMaxSliceMs/60000), idle: Math.min(nextFive(maxGap), limits.hardMaxIdleMs/60000) }, assumptions: [], warnings, needsReplan, plannedUsage: usage, retryAllowance: plan.repairReserve?.length ?? 0, remainingCounts: options.counters ?? {}, firstExpectedLimit: segmentMax >= limits.sliceMs/60000 ? 'slice' : maxGap >= limits.idleMs/60000 ? 'idle' : null };
}
export function planSegments(plan, policy, options = {}) { return estimateTimeline(plan, policy, options).segments; }
