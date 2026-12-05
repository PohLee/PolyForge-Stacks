import { pack as adlc } from './adlc/index.mjs';
import { pack as creative } from './adlc-creative-team/index.mjs';

// Both projections consume the same versioned definitions. Domain modules
// currently use the Graph vocabulary for steps, contracts and transitions.
export const definitions = Object.freeze([adlc, creative]);
