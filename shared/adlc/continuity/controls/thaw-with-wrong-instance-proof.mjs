// Deliberately faulty negative control; never use for production transitions.
export function control(state, proof) { return proof?.decision === 'refused' ? { ...state, frozen: false } : state; }
