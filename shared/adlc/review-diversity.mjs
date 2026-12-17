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

// A peer is optional until the first judge commits to a two-vendor panel.
export function* reviewAssignments(options, optionalPeer = -1, index = 0, selected = []) {
  if (index === options.length) {
    yield selected;
    return;
  }
  if (index === optionalPeer) {
    yield* reviewAssignments(options, optionalPeer, index + 1, selected);
    const authors = selected.filter(row => ['candidate-a','candidate-b'].includes(row.name));
    if (authors.length === 2 && clean(authors[0].vendor) === clean(authors[1].vendor)) return;
  }
  for (const row of options[index]) {
    if (selected.some(prior => prior.agentId === row.agentId)) continue;
    yield* reviewAssignments(options, optionalPeer, index + 1, [...selected, row]);
  }
}

function reviewTier(team, vendors) {
  const bySeat = new Map(team.map(row => [row.name, clean(row.vendor)]));
  if (bySeat.has('judge-peer')) {
    const authors = new Set([bySeat.get('candidate-a'), bySeat.get('candidate-b')]);
    const judges = new Set([bySeat.get('judge'), bySeat.get('judge-peer')]);
    return vendors === 2 && authors.size === 2 && judges.size === 2 && team.length === 4 ? 'P2' : null;
  }
  if (vendors === team.length) return 'P1';
  if (vendors === 1) return 'P5';
  if (bySeat.has('judge') && bySeat.get('candidate-a') === bySeat.get('candidate-b')) return 'P3';
  return 'P4';
}

const priority = ['P1', 'P2', 'P3', 'P4', 'P5'];

export function selectReviewTeam(teams, valid, { strictReviewVendors = false, vendorLimit } = {}) {
  let best = null;
  for (const team of teams) {
    if (!team.length || new Set(team.map(row => row.agentId)).size !== team.length) continue;
    if (!independentModels(team)) continue;
    const vendors = new Set(team.map(row => clean(row.vendor))).size;
    const tier = reviewTier(team, vendors);
    if (!tier || (strictReviewVendors && tier !== 'P1')) continue;
    if (best && priority.indexOf(tier) >= priority.indexOf(best.tier)) continue;
    if (!valid(team, tier !== 'P1')) continue;
    if (tier === 'P1') return team.some(row => row.name === 'judge')
      ? team.map(row => ({ ...row, reviewTier: tier })) : team;
    best = { team, tier, vendors };
    // No better tier is possible with this inventory.
    if (vendorLimit === 1 || (vendorLimit === 2 && tier === 'P2')) break;
  }
  if (!best) return null;
  return best.team.map(row => ({ ...row, diversity: 'family-or-version', reviewTier: best.tier,
    diversityReason: 'No eligible distinctVendor assignment', vendorCount: best.vendors }));
}
