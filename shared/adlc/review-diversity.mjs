// Identity comes from the trusted host's model inventory, never from an opinion.
const clean = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const known = value => !!clean(value) && !['unknown', 'unverified', 'default', 'latest'].includes(clean(value));

export function differentModels(a, b) {
  const first = a.requested?.model ?? a.model, second = b.requested?.model ?? b.model;
  if (!known(first) || !known(second) || clean(first) === clean(second)) return false;
  const left = a.identity, right = b.identity;
  if (!known(left?.family) || !known(right?.family)) return false;
  return clean(left.family) !== clean(right.family) ||
    (known(left.version) && known(right.version) && clean(left.version) !== clean(right.version));
}

export function independentModels(receipts) {
  return receipts.every((a, i) => known(a.vendor) && receipts.slice(0, i).every(b =>
    clean(a.vendor) !== clean(b.vendor) || differentModels(a, b)));
}

// A full vendor split always wins. Keep the most vendors among feasible alternatives.
// The caller supplies only authorized, available candidates, including any pinned executions.
export function selectReviewTeam(teams, valid) {
  let best = null, count = 0;
  for (const team of teams) {
    if (new Set(team.map(row => row.agentId)).size !== team.length) continue;
    if (!independentModels(team)) continue;
    const vendors = new Set(team.map(row => clean(row.vendor))).size;
    if (vendors === team.length && valid(team, false)) return team;
    if (vendors < team.length && vendors > count && valid(team, true)) {
      best = team;
      count = vendors;
    }
  }
  return best?.map(row => ({ ...row, diversity: 'family-or-version',
    diversityReason: 'No eligible distinctVendor assignment', vendorCount: count })) ?? null;
}
