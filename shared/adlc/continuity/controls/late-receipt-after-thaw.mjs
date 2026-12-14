// Deliberately faulty negative control; never use for production transitions.
export function control(state, receipt) { return { ...state, decision: receipt.decision, epoch: receipt.epoch }; }
