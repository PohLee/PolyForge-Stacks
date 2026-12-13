// Deliberately faulty negative control; never use for production transitions.
export function control(state) { return { ...state, decision: 'accepted' }; }
