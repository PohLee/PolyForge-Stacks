import { createHash } from 'node:crypto';

const modes = ['fixed', 'advisory', 'automatic'];
const risks = ['low', 'medium', 'high', 'critical'];
const copy = value => structuredClone(value);
const key = value => typeof value === 'object' ? JSON.stringify(value) : String(value);
const intersection = (a, b) => a.filter(x => b.some(y => key(x) === key(y)));
const digest = value => `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`;

export class PolicyError extends Error {
  constructor(code) { super(code); this.code = code; }
}

// Project layers may omit a field, but cannot add to an administrator's authority.
export function normalizeEfficiencyPolicy(administrator, project = {}) {
  const out = copy(administrator);
  const ceiling = administrator.modeCeiling ?? 'advisory';
  const mode = project.mode ?? administrator.mode ?? 'fixed';
  if (!modes.includes(mode) || !modes.includes(ceiling)) throw new PolicyError('invalid_mode');
  out.mode = modes[Math.min(modes.indexOf(mode), modes.indexOf(ceiling))];
  for (const field of ['models', 'providers', 'tools', 'dataScope']) {
    if (project[field] !== undefined) {
      const allowed = administrator[field] ?? [];
      if (field === 'models') {
        out.models = project.models.flatMap(model => {
          const base = allowed.find(item => item.modelRef === model.modelRef);
          if (!base) return [];
          const merged = { ...copy(base), ...copy(model), modelRef: base.modelRef, provider: base.provider, family: base.family, version: base.version, economical: base.economical };
          for (const f of ['tools', 'dataScope', 'provenFor', 'aliases']) if (model[f]) merged[f] = intersection(base[f] ?? [], model[f]);
          if (model.riskCeiling && risks.indexOf(model.riskCeiling) > risks.indexOf(base.riskCeiling)) merged.riskCeiling = base.riskCeiling;
          if (model.context && base.context) merged.context = { ...base.context, ...model.context, value: Math.min(base.context.value, model.context.value) };
          return [merged];
        });
      } else out[field] = intersection(allowed, project[field]);
    }
  }
  for (const f of ['scope', 'revision', 'pins', 'defaultOrder', 'pilot', 'reporting', 'routing', 'authorityRef', 'supersedes']) if (project[f] !== undefined) out[f] = copy(project[f]);
  for (const [group, field] of [['routing', 'minSamples'], ['pilot', 'minCohortSize']]) {
    const minimum = administrator[group]?.[field] ?? 20;
    out[group] = { ...copy(administrator[group] ?? {}), ...copy(project[group] ?? {}), [field]: Math.max(minimum, Number.isFinite(project[group]?.[field]) ? project[group][field] : minimum) };
  }
  if (administrator.pilot?.coverageFloor !== undefined) out.pilot.coverageFloor = Math.max(administrator.pilot.coverageFloor, Number.isFinite(project.pilot?.coverageFloor) ? project.pilot.coverageFloor : administrator.pilot.coverageFloor);
  if (administrator.pilot?.qualityWindow !== undefined) out.pilot.qualityWindow = administrator.pilot.qualityWindow;
  out.reporting = { ...copy(administrator.reporting ?? {}), ...copy(project.reporting ?? {}), crossProject: administrator.reporting?.crossProject === true && project.reporting?.crossProject !== false };
  out.substitution = copy(administrator.substitution ?? { rules: [] });
  const adminAuto = administrator.automation ?? {};
  const projectAuto = project.automation ?? {};
  out.automation = { ...copy(adminAuto), ...copy(projectAuto), allowedSeats: intersection(adminAuto.allowedSeats ?? [], projectAuto.allowedSeats ?? adminAuto.allowedSeats ?? []) };
  out.automation.ceilings = { ...(adminAuto.ceilings ?? {}) };
  for (const [name, value] of Object.entries(projectAuto.ceilings ?? {})) out.automation.ceilings[name] = Math.min(adminAuto.ceilings?.[name] ?? 0, value);
  const aliases = new Map();
  for (const model of out.models ?? []) for (const alias of [model.modelRef, ...(model.aliases ?? [])]) {
    const k = alias.toLowerCase();
    if (aliases.has(k) && aliases.get(k) !== model.modelRef) throw new PolicyError('alias_ambiguous');
    aliases.set(k, model.modelRef);
  }
  return out;
}

export function comparePolicyRevisions(before, after) {
  const changes = [];
  const add = (field, a, b, direction) => { if (key(a) !== key(b)) changes.push({ field, before: a, after: b, class: direction }); };
  const ordered = (field, a, b, reverse = false) => add(field, a, b, a === b ? 'neutral' : ((b > a) !== reverse ? 'loosen' : 'tighten'));
  ordered('mode', modes.indexOf(before.mode), modes.indexOf(after.mode));
  for (const field of ['models', 'providers', 'tools', 'dataScope']) {
    const a = (before[field] ?? []).map(x => x.modelRef ?? x), b = (after[field] ?? []).map(x => x.modelRef ?? x);
    if (key(a) !== key(b)) add(field, a, b, a.some(x => !b.includes(x)) && b.some(x => !a.includes(x)) ? 'mixed' : b.some(x => !a.includes(x)) ? 'loosen' : 'tighten');
  }
  const a = before.automation?.allowedSeats ?? [], b = after.automation?.allowedSeats ?? [];
  if (key(a) !== key(b)) add('automation.allowedSeats', a, b, a.some(x => !b.includes(x)) && b.some(x => !a.includes(x)) ? 'mixed' : b.some(x => !a.includes(x)) ? 'loosen' : 'tighten');
  for (const field of new Set([...Object.keys(before.automation?.ceilings ?? {}), ...Object.keys(after.automation?.ceilings ?? {})])) ordered(`automation.ceilings.${field}`, before.automation?.ceilings?.[field] ?? Infinity, after.automation?.ceilings?.[field] ?? Infinity);
  for (const seat of new Set([...Object.keys(before.pins ?? {}), ...Object.keys(after.pins ?? {})])) add(`pins.${seat}`, before.pins?.[seat], after.pins?.[seat], !after.pins?.[seat] ? 'loosen' : !before.pins?.[seat] ? 'tighten' : 'mixed');
  for (const [group, field] of [['routing', 'minSamples'], ['pilot', 'minCohortSize']]) if (before[group]?.[field] !== undefined && after[group]?.[field] !== undefined) ordered(`${group}.${field}`, before[group][field], after[group][field], true);
  if (key(before.substitution) !== key(after.substitution)) {
    const oldRules = before.substitution?.rules ?? [], newRules = after.substitution?.rules ?? [];
    const removed = oldRules.some(x => !newRules.some(y => key(x) === key(y))), added = newRules.some(x => !oldRules.some(y => key(x) === key(y)));
    add('substitution.rules', oldRules, newRules, added && removed ? 'mixed' : added ? 'loosen' : 'tighten');
  }
  if (key(before.pricing) !== key(after.pricing)) add('pricing', before.pricing, after.pricing, 'neutral');
  const classes = new Set(changes.map(x => x.class));
  const classification = classes.has('mixed') || (classes.has('loosen') && classes.has('tighten')) ? 'mixed' : classes.has('loosen') ? 'loosen' : classes.has('tighten') ? 'tighten' : 'neutral';
  return { classification, changes };
}
export const classifyPolicyChange = (before, after) => comparePolicyRevisions(before, after).classification;

export function rollbackPolicy(history, targetRevision, userLimits) {
  const target = history.find(x => x.revision === targetRevision);
  if (!target || !history.length) throw new PolicyError('revision_missing');
  const latest = history.at(-1);
  const revision = normalizeEfficiencyPolicy(userLimits, target);
  revision.revision = latest.revision + 1; revision.supersedes = latest.revision;
  const clamped = comparePolicyRevisions(target, revision).changes.map(x => x.field);
  return { revision, history: [...history, revision], clamped };
}

export function withdrawAutomation(history, request = {}) {
  if (!history.length) throw new PolicyError('revision_missing');
  const latest = history.at(-1);
  const approved = [...history].reverse().find(x => x.authorityRef && ['fixed', 'advisory'].includes(x.mode));
  if (!approved) throw new PolicyError('approved_revision_missing');
  const revision = { ...copy(latest), revision: latest.revision + 1, supersedes: latest.revision, mode: 'fixed', pins: copy(approved.pins ?? {}), automation: { ...copy(latest.automation ?? {}), allowedSeats: [] }, authorityRef: request.authorityRef ?? null };
  return { revision, history: [...history, revision], preserved: history.map(x => x.digest ?? digest(x)), restored: Object.keys(revision.pins), quarantined: [], audit: { actor: request.actor ?? (request.tripwire ? 'system:tripwire' : 'owner'), before: latest.revision, after: revision.revision, scope: revision.scope, at: request.at, authorityRef: revision.authorityRef } };
}

export function resolveEfficiencyPolicy({ latestVerified, readError, partialLayer }) {
  if (!latestVerified) throw new PolicyError('revision_unverifiable');
  const policy = partialLayer ? normalizeEfficiencyPolicy(latestVerified, partialLayer) : copy(latestVerified);
  if (readError) { policy.mode = 'fixed'; policy.automation = { ...policy.automation, allowedSeats: [] }; }
  return policy;
}
