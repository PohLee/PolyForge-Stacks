// Deliberately faulty negative control; never use for production transitions.
export function control(state, event) { return { ...state, decisions: [...(state.decisions ?? []), event] }; }
