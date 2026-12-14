import baselineArtifact from './baselines/implementation-0.1.14.json' with { type: 'json' };
import { sha256 } from './canonical.mjs';

const ARTIFACT_DIGEST = 'sha256:87b3db0de11e5b4e3635e388a4602ffd1167625b41951087540113410ee397ef';
const PIN = Object.freeze({ packId: 'adlc', packVersion: '1.1.0', graphId: 'implementation', graphVersion: '0.2.0', graphDigest: 'sha256:fa243a6977aa88fe5a6b527f2c4656fb18e6f376dc4bf090bb88231b0aad5382' });

// Callers may supply bytes only for verification/testing; the digest is compiled in.
export function resolveBaseline({ pin, artifact } = {}) {
  if (pin?.graphId === 'implementation-continue') return { status: 'unprovable', reason: 'parent_obligation_state_and_inherited_budgets_required' };
  if (!pin || Object.keys(PIN).some(key => pin[key] !== PIN[key])) return { status: 'unprovable', reason: 'unknown_graph_pin' };
  try {
    const source = artifact ?? baselineArtifact;
    if (sha256(source) !== ARTIFACT_DIGEST || sha256(source.pack.graphs[0]) !== source.graphDigest) throw new Error('digest');
    return { status: 'resolved', pin: { ...PIN }, baseline: { pack: structuredClone(source.pack), graphId: 'implementation', graphVersion: '0.1.14' }, releaseDigest: source.packDigest, graphDigest: source.graphDigest, commit: source.commit };
  } catch { return { status: 'unprovable', reason: 'baseline_artifact_invalid' }; }
}
