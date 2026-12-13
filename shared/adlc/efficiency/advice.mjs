// Advice describes the scheduler's decision and does not alter it.
export function adviseQuota(snapshot = {}, policy = {}) {
  const decision = snapshot.decision ?? {};
  const pool = snapshot.pool ?? {};
  const rawLimit = decision.bindingLimit?.value ?? decision.bindingLimit ?? policy.cap;
  const limit = Number.isFinite(rawLimit) ? Math.max(0, rawLimit) : 0;
  const ramp = Number.isFinite(pool.rampLimit) ? Math.min(limit, pool.rampLimit) : limit;
  const effective = pool.status === 'probing' ? Math.min(1, ramp) : ramp;
  const waiting = (snapshot.backlog ?? []).filter(x => !x.completed && !x.verified);
  const completed = (snapshot.backlog ?? []).filter(x => x.completed || x.verified);
  const proposed = snapshot.recommendation?.proposed;
  return {
    policyRevision: policy.revision,
    bindingLimit: decision.bindingLimit ?? null,
    parallel: { effective, ceiling: limit },
    recommendation: proposed === undefined ? null : { ...snapshot.recommendation, state: 'proposed', applies: false, needs: 'settings-authority' },
    balance: pool.balance ?? { state: 'missing' },
    probe: { inFlight: !!pool.probeInFlight, attempts: pool.probeAttempts ?? 0, nextProbeAt: pool.nextProbeAt ?? null },
    ramp: { limit: ramp, ceiling: limit },
    backlog: { waiting: waiting.length, alreadyCompleted: completed.map(x => x.id) },
    waits: structuredClone(decision.waits ?? []), reservations: structuredClone(decision.reservations ?? []),
    pool: { status: pool.status ?? 'unknown', resetAt: pool.resetAt ?? null, otherActivity: 'not-shown' },
    reserves: 'nothing', applies: false
  };
}
