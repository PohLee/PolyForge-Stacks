// Deliberately faulty test-only control: counts every release receipt.
export function releaseTwice(state, event) {
  const ledger = state.ledger.map(entry => entry.entryId === event.entryId
    ? { ...entry, state: 'released', releaseCount: (entry.releaseCount ?? 0) + 1 }
    : entry);
  return { ...state, ledger };
}
