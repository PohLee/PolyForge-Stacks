import { canonical } from './canonical.mjs';

// Invariants here apply to the ledger projection; callers supply the earlier
// state when checking transition invariants.
export function evaluateInvariants(state, previous = {}) {
  const violations = [];
  for (const entry of state.ledger ?? []) {
    if ((entry.releaseCount ?? 0) > 1) violations.push({ invId: 'INV-CAP-03', entryId: entry.entryId });
  }
  if (previous.votes && state.dispositionApplied && canonical(previous.votes) !== canonical(state.votes)) {
    violations.push({ invId: 'INV-REV-02' });
  }
  return violations;
}
