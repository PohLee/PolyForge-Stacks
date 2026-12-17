import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const token = value => typeof value === 'string' && /^[a-z0-9][a-z0-9_.:/+-]{0,199}$/i.test(value);
const usable = row => row && row.enabled !== false && row.available !== false &&
  row.disabled !== true && row.canRunChildTask !== false && row.hidden !== true &&
  !['paused', 'disabled', 'error', 'offline', 'unavailable'].includes(row.status) &&
  (!row.visibility || row.visibility === 'list');

// Match the upstream model, including when a gateway prefixes the dispatch ID.
// Only recognized family/version components count as evidence of a different model.
function identify(id) {
  const name = id.split('/').at(-1).toLowerCase();
  let match = /^gpt-(\d+(?:\.\d+)?)(?:-(astra|sol|terra|luna|mini|nano|codex|pro))?$/.exec(name);
  if (match) return ['openai', match[2] ?? 'gpt', match[1]];
  match = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:[-.](\d{1,2}))?(?:-\d{8})?$/.exec(name);
  if (match) return ['anthropic', match[1], [match[2], match[3]].filter(Boolean).join('.')];
  match = /^gemini-(\d+(?:\.\d+)?)-(flash-lite|flash|pro|neon|carbon|hydrogen)$/.exec(name);
  if (match) return ['google', match[2], match[1]];
  match = /^deepseek-(v\d+(?:\.\d+)?|r\d+)(?:-(pro|flash))?$/.exec(name);
  if (match) return ['deepseek', match[2] ?? 'deepseek', match[1]];
}

// Keep only routing fields. A host model is a dispatch target, not an actor.
// The harness must supply the actual independent actor and session at submission.
export function normalizeReviewCatalog(catalog) {
  const providers = catalog?.providers ?? [catalog];
  if (!Array.isArray(providers)) throw Error('Expected a host model catalog');
  const unique = new Map();
  for (const provider of providers) {
    if (!usable(provider) || !Array.isArray(provider.models)) continue;
    if (provider.canRunCrossProviderChildTask === false &&
        (!catalog.inheritedProviderInstanceId || provider.providerInstanceId !== catalog.inheritedProviderInstanceId)) continue;
    for (const item of provider.models) {
      const model = typeof item === 'string' ? { id: item } : item;
      if (!usable(model)) continue;
      const id = model.id ?? model.slug;
      if (!token(id)) continue;
      const known = identify(id);
      const vendor = known?.[0] ?? model.vendor?.toLowerCase?.();
      const family = known?.[1] ?? model.identity?.family;
      const version = known?.[2] ?? model.identity?.version;
      if (!token(vendor) || ['default','unknown','unverified','latest'].includes(vendor)) continue;
      const identity = token(family) ? { family, ...(token(version) && { version }) } : undefined;
      const key = JSON.stringify([vendor, identity ?? id]).toLowerCase();
      const target = { model: id, vendor, ...(identity && { identity }),
        ...(token(provider.driverKind) && { driverKind: provider.driverKind }),
        ...(token(provider.providerInstanceId) && { providerInstanceId: provider.providerInstanceId }) };
      if (!unique.has(key) || (unique.get(key).model.includes('/') && !id.includes('/'))) unique.set(key, target);
    }
  }
  return [...unique.values()];
}

export function discoverReviewCatalog(env = process.env) {
  try {
    if (env.POLYFORGE_MODEL_CATALOG) {
      const data = JSON.parse(readFileSync(env.POLYFORGE_MODEL_CATALOG, 'utf8'));
      return { source: 'host', models: normalizeReviewCatalog(data) };
    }
    if (!env.CODEX_THREAD_ID && !env.CODEX_SESSION_ID && !env.CODEX_HOME) return;
    const file = path.join(env.CODEX_HOME || path.join(homedir(), '.codex'), 'models_cache.json');
    const data = JSON.parse(readFileSync(file, 'utf8'));
    const age = Date.now() - Date.parse(data.fetched_at);
    if (!(age >= 0 && age < 24 * 60 * 60 * 1000)) return;
    const models = normalizeReviewCatalog({ driverKind: 'codex', models: data.models });
    if (models.length) return { source: 'codex-cache', models };
  } catch {
    // Hosts without a readable catalog can still declare actual executions.
    return;
  }
}

export function reviewTarget(seat) {
  if (!seat) return {};
  const { agentId, model, vendor, driverKind, providerInstanceId, reviewTier } = seat;
  return { model, ...(reviewTier && { reviewTier }), ...(seat.discovered
    ? { vendor, driverKind, providerInstanceId, declare: ['actor', 'session', 'model', 'vendor'] }
    : { agentId }) };
}
