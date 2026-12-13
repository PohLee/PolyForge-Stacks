import { sha256 } from '../scheduling/canonical.mjs';
import { projectAllowlisted } from '../continuity/evidence.mjs';
import { assertScope } from './scope.mjs';

export const ROLE_PROFILES = Object.freeze({
  developer: Object.freeze({ mandatory: ['scope', 'criteria', 'specifications', 'dependencies', 'write-boundaries', 'decisions', 'tests'], optional: ['callers', 'upstream-evidence'] }),
  integrator: Object.freeze({ mandatory: ['base', 'parents', 'diff', 'shared-files', 'generators', 'gaps', 'validation-matrix'], optional: ['evidence'] }),
  'independent-reviewer': Object.freeze({ mandatory: ['candidate', 'change', 'contracts', 'criteria', 'evidence', 'verdict-template'], optional: [] }),
  successor: Object.freeze({ mandatory: ['plan', 'state', 'resources', 'decisions', 'last-failures', 'next-actions'], optional: ['durable-history'] })
});
const fields = ['fragmentId', 'source', 'sourceRef', 'revision', 'digest', 'locator', 'tier', 'atomic', 'reason', 'visibility', 'size'];
export function cacheKey({ scope, role, visibility, version, digest }) {
  assertScope(scope, [scope]);
  return sha256([scope.companyId, scope.projectId, role, visibility, version, digest]);
}
export function cacheGet(entries, request) {
  const key = cacheKey(request);
  const entry = entries.find(e => e.key === key);
  return entry && cacheKey(entry) === key ? entry.pack : null;
}
export function walkClosure(scope, roots, records, audience, seat) {
  assertScope(scope, records);
  const byId = new Map(records.map(r => [r.id, r]));
  const seen = new Set(), allowed = [], withheld = [];
  function visit(id, pointer) {
    if (seen.has(id)) return;
    seen.add(id);
    const record = byId.get(id);
    if (!record) { withheld.push({ pointer, digest: null }); return; }
    const projection = projectAllowlisted(record.kind, record.value, audience, seat);
    if (projection.view === null) { withheld.push({ pointer, digest: record.digest ?? sha256(record.value) }); return; }
    allowed.push({ id, view: projection.view });
    for (const path of projection.withheld) withheld.push({ pointer: `${pointer}${path}`, digest: record.digest ?? sha256(record.value) });
    for (const link of record.references ?? []) {
      if (!link.pointer || projection.withheld.some(path => link.pointer === path || link.pointer.startsWith(`${path}/`))) continue;
      visit(link.id, link.pointer);
    }
  }
  for (const root of roots) visit(root.id, root.pointer ?? '/');
  return { allowed, withheld };
}
export function packFreshness(pack, current) {
  const staleBecause = ['frozen', 'subject', 'taskDigest', 'policyRevision'].filter(k => sha256(pack[k] ?? null) !== sha256(current[k] ?? null));
  return { state: staleBecause.length ? 'stale' : 'current', staleBecause };
}
export function requireFreshPack(pack, current) { if (packFreshness(pack, current).state !== 'current') throw new Error('context_stale'); return pack; }
export function buildContextPack(input) {
  const { scope, role, visibility, frozen, subject, fragments = [], window, reserve = 0 } = input;
  assertScope(scope, fragments);
  if (!ROLE_PROFILES[role]) throw new Error('unknown_role');
  const safe = fragments.filter(f => f.visibility === visibility && (ROLE_PROFILES[role].mandatory.includes(f.source) || ROLE_PROFILES[role].optional.includes(f.source)));
  const mandatory = safe.filter(f => f.tier === 'mandatory');
  const missing = ROLE_PROFILES[role].mandatory.filter(source => !mandatory.some(f => f.source === source)).map(source => ({ source, reason: 'missing' }));
  const gaps = [...missing, ...mandatory.filter(f => f.truncated || /\[truncated;|\[nested content omitted;/.test(f.content ?? '') || f.accessible === false).map(f => ({ fragmentId: f.fragmentId, source: f.source, owner: f.owner ?? null }))];
  const measured = safe.every(f => f.size?.unit === 'tokens' && f.size?.basis === 'measured-tokens' && Number.isFinite(f.size.value) && f.size.value >= 0);
  const limit = window?.unit === 'tokens' && Number.isFinite(window.value) ? window.value - reserve : null;
  const required = mandatory.reduce((a, f) => a + (f.size?.value ?? 0), 0);
  let state = gaps.length ? 'blocked' : !measured || limit === null ? 'unknown-fit' : required <= limit ? 'fits' : input.fitOptions?.split ? 'split' : input.fitOptions?.trackedSections ? 'tracked-sections' : input.fitOptions?.approvedLargerModel?.eligible && input.fitOptions.approvedLargerModel.window >= required + reserve ? 'approved-larger-model' : 'blocked';
  const selected = [...mandatory], omitted = [];
  let used = required;
  for (const f of safe.filter(f => f.tier !== 'mandatory').sort((a,b) => (b.riskScore ?? 0) - (a.riskScore ?? 0) || (a.proximity ?? 0) - (b.proximity ?? 0) || String(a.fragmentId).localeCompare(String(b.fragmentId)))) {
    if (state === 'fits' && used + f.size.value <= limit) { selected.push(f); used += f.size.value; } else omitted.push({ fragmentId: f.fragmentId, reason: 'budget', expandable: true });
  }
  if (state === 'blocked' && !gaps.length) gaps.push(...mandatory.map(f => ({ fragmentId: f.fragmentId, source: f.source, owner: f.owner ?? null })));
  const manifest = { schema: 'polyforge.context-pack/1', scope, role, visibility, frozen, subject, taskDigest: input.taskDigest ?? null, policyRevision: input.policyRevision ?? null, fragments: selected.map(f => Object.fromEntries(fields.filter(k => f[k] !== undefined).map(k => [k, f[k]]))), withheld: input.withheld ?? [], omitted, fit: { state, window: window ?? null, gaps }, freshness: { state: 'current', staleBecause: [] } };
  const packDigest = sha256(manifest);
  return { ...manifest, packDigest, cacheKey: cacheKey({ scope, role, visibility, version: frozen.version, digest: packDigest }) };
}
export function detectLeak(pack, accessLog) {
  const allowed = new Set(pack.fragments.map(f => f.digest));
  const leaked = accessLog.some(a => a.packetDigest !== pack.packDigest || !allowed.has(a.digest));
  return leaked ? { state: 'leak', action: 'review.opinion_isolated' } : { state: 'clear' };
}
