import { createHash } from 'node:crypto';
import { independentModels } from '../review-diversity.mjs';
import { checkSeatConstraints } from '../product-method-contracts.mjs';

const known = value => typeof value === 'string' && !!value.trim() && !['unknown', 'unverified', 'default', 'latest'].includes(value.toLowerCase());
const refOf = model => model?.modelRef ?? model?.ref;
const modelFor = (name, inventory) => (inventory.models ?? []).find(m => [m.modelRef, ...(m.aliases ?? [])].some(x => x?.toLowerCase() === name?.toLowerCase()));
const hash = value => `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`;

export function resolveExecutedIdentity(observation = {}, inventory = {}) {
  const { model, harness, source, observedAt, evidenceDigest } = observation;
  const base = { ref: null, provider: null, family: null, version: null, model, harness, source, observedAt, evidenceDigest, reasons: [] };
  if (observation.conflicting || observation.previous && (observation.previous.model !== model || observation.previous.harness !== harness)) return { ...base, state: 'mismatch', reasons: ['identity_changed'] };
  if (source === 'agent-claim' || !['heartbeat', 'harness-receipt', 'operator-binding'].includes(source)) return { ...base, state: 'unknown', reasons: [source === 'agent-claim' ? 'identity_agent_claim' : 'identity_missing'] };
  if (!known(model)) return { ...base, state: 'unknown', reasons: ['identity_missing'] };
  const match = modelFor(model, inventory);
  if (!match) return { ...base, state: 'unmapped', reasons: ['identity_unmapped'] };
  const verified = source !== 'operator-binding' && inventory.adapters?.[harness]?.reportsModel === true;
  return { ...base, ref: match.modelRef, provider: match.provider, family: match.family, version: match.version, state: verified ? 'verified' : 'mapped-unverified', reasons: verified ? [] : [source === 'operator-binding' ? 'identity_operator_attested' : 'adapter_reports_unverified'] };
}

export function effectiveReceipt(selection, identity, operatorBinding = false) {
  const reliable = identity?.state === 'verified' || (operatorBinding && identity?.state === 'mapped-unverified' && identity.source === 'operator-binding');
  return { agentId: selection.agentId, name: selection.name, vendor: reliable ? identity.provider : 'unverified', model: reliable ? identity.ref : identity?.model, requested: { model: reliable ? identity.ref : identity?.model }, identity: reliable ? { family: identity.family, version: identity.version } : undefined };
}

// This function reads declarations and identities only, never pool or price facts.
export function diversityEligible(identities, declarations = {}, options = {}) {
  if (!Array.isArray(identities)) { declarations = identities.declarations ?? {}; identities = identities.identities ?? []; }
  const receipts = identities.map((x, i) => effectiveReceipt({ agentId: x.agentId ?? String(i) }, x.identity ?? x, options.allowOperatorBinding === true));
  if (!independentModels(receipts)) return false;
  if (declarations.distinctVendor && new Set(receipts.map(x => x.vendor.toLowerCase())).size !== receipts.length) return false;
  const judges = declarations.judgeVendorNotIn ?? [];
  return !receipts.some((x, i) => identities[i].judge && judges.includes(x.vendor));
}

export function proveSeatIndependence(seats, declarations = [], options = {}) {
  if (!Array.isArray(seats)) return { status: 'unproven', seats: [], canPromote: false };
  const rules = Array.isArray(declarations) ? declarations : declarations?.name ? [declarations] : [];
  const records = seats.map(seat => {
    const identity = seat.executed ?? seat.identity ?? {};
    const reliable = identity.state === 'verified' || (options.allowOperatorBinding && identity.state === 'mapped-unverified' && identity.source === 'operator-binding');
    return { seat: seat.seat ?? seat.name, attributedTo: refOf(identity) ?? null, state: identity.state ?? 'unknown', reasons: identity.reasons ?? [], identity, reliable };
  });
  const verified = records.filter(x => x.reliable);
  let violation = seats.some(x => x.unauthorized || x.quarantined);
  const executionKeys = ['agentId', 'executionId', 'sessionId'];
  const completeExecution = options.executionReceiptsVerified === true && known(options.authorAgentId) &&
    seats.every(seat => executionKeys.every(key => known(seat[key])) && !!seat.isolationEvidence) &&
    known(options.currentExecution?.agentId) && known(options.currentExecution?.executionId) &&
    seats.some(seat => seat.agentId === options.currentExecution.agentId && seat.executionId === options.currentExecution.executionId);
  for (const key of ['seat', ...executionKeys]) {
    const values = seats.map(seat => key === 'seat' ? seat.seat ?? seat.name : seat[key]).filter(known);
    if (new Set(values).size !== values.length) violation = true;
  }
  if (known(options.authorAgentId) && seats.some(seat => seat.agentId === options.authorAgentId)) violation = true;
  if (options.currentExecution && !seats.some(seat => seat.agentId === options.currentExecution.agentId && seat.executionId === options.currentExecution.executionId)) violation = true;
  if (verified.length > 1) violation ||= !independentModels(verified.map(x => effectiveReceipt({ name: x.seat, agentId: x.seat }, x.identity, options.allowOperatorBinding === true)));
  if (verified.length === records.length && records.length) {
    violation ||= !independentModels(verified.map(x => effectiveReceipt({ name: x.seat, agentId: x.seat }, x.identity, options.allowOperatorBinding === true)));
    try {
      const assignments = verified.map(x => ({ name: x.seat, vendor: x.identity.provider }));
      if (rules.some(rule => !assignments.some(a => a.name === rule.name))) violation = true;
      for (const rule of rules) checkSeatConstraints(assignments, rule);
    } catch { violation = true; }
  }
  const status = violation ? 'violated' : !completeExecution || !rules.length || !records.length || verified.length !== records.length ? 'unproven' : 'proven';
  return { status, seats: records.map(({ identity, reliable, ...r }) => r), team: { distinctVendor: new Set(verified.map(x => x.identity.provider)).size === verified.length, distinctFamilyOrVersion: !violation, checkedWith: 'executed' }, canPromote: status === 'proven' };
}
export const proveTeamIndependence = proveSeatIndependence;

export function canFallback(from, to, seat, policy, identity, group = []) {
  if (!(policy.models ?? []).some(x => x.modelRef === to)) return { allowed: false, reason: 'not_allowlisted' };
  const rule = (policy.substitution?.rules ?? []).find(r => r.seat === seat && (r.allow ?? [r]).some(a => a.from === from && a.to === to && (!a.on || a.on.includes('infrastructure'))));
  if (!rule) return { allowed: false, reason: 'fallback_not_authorized' };
  if (identity?.state !== 'verified' || refOf(identity) !== to) return { allowed: false, reason: 'identity_unreliable' };
  if (!group.length) return { allowed: false, reason: 'team_unproven' };
  const team = [...group, { seat, identity }];
  const rules = Array.isArray(policy.declarations) ? policy.declarations : [];
  if (!rules.length || team.some(x => !known(x.seat) || x.identity?.state !== 'verified') ||
      new Set(team.map(x => x.seat)).size !== team.length ||
      rules.some(rule => !team.some(x => x.seat === rule.name))) return { allowed: false, reason: 'team_unproven' };
  try {
    if (!diversityEligible(team.map(x => x.identity))) throw new Error('diversity');
    const assignments = team.map(x => ({ name: x.seat, vendor: x.identity.provider }));
    for (const rule of rules) checkSeatConstraints(assignments, rule);
  } catch { return { allowed: false, reason: 'diversity_violation' }; }
  return { allowed: true, ruleRef: rule.ref ?? null };
}

export function routeSeats({ task = {}, seats = [], candidates = [], policy = {}, facts = {}, pools = {} }) {
  if (['evidence-digest-summary', 'manifest-build', 'deduplication', 'quota-accounting'].includes(task.kind)) return { executor: 'deterministic', reserves: 'nothing', seats: [] };
  const rows = seats.map(seat => {
    const name = typeof seat === 'string' ? seat : seat.seat;
    const pin = policy.pins?.[name] ?? seat.pin;
    const list = candidates.map(candidate => {
      const model = (policy.models ?? []).find(m => m.modelRef === candidate.modelRef);
      const exclusions = [];
      const exclude = (code, owner = 'administrator') => exclusions.push({ code, owner });
      if (!model) exclude('not_allowlisted');
      if (model && policy.providers && !policy.providers.includes(model.provider)) exclude('provider_not_allowed');
      if (model && task.dataScope && !(model.dataScope ?? []).includes(task.dataScope)) exclude('data_scope');
      if (model && (!['low', 'medium', 'high', 'critical'].includes(task.risk) || !['low', 'medium', 'high', 'critical'].includes(model.riskCeiling) || ['low', 'medium', 'high', 'critical'].indexOf(task.risk) > ['low', 'medium', 'high', 'critical'].indexOf(model.riskCeiling))) exclude('risk_ceiling');
      if (model && task.requiredTools?.some(x => !(model.tools ?? []).includes(x))) exclude('tool_missing', 'PE');
      if (model && task.capability && !(model.provenFor ?? []).includes(task.capability)) exclude('capability_unproven', 'PE');
      if (model?.economical && task.local && (facts.comparableSamples ?? 0) < (policy.routing?.minSamples ?? 20)) exclude('capability_unproven', 'PE');
      if (task.needsIndependence && candidate.identity?.state !== 'verified') exclude('identity_unknown');
      if (candidate.available === false) exclude('adapter_unavailable', 'host-maintainer');
      if (candidate.authorConflict) exclude('author_conflict', 'PE');
      if (pin && candidate.modelRef !== pin) exclude('pin_other', 'project-owner');
      const pool = pools[candidate.pool] ?? candidate.poolState ?? {};
      const cause = pool.cause ?? (pool.status === 'cooling' ? 'cooldown' : null);
      const startup = cause ? { state: 'waiting', cause, nextEligibleAt: pool.retryAt ?? null, owner: 'scheduler' } : { state: 'ready' };
      return { ...candidate, exclusions, state: exclusions.length ? 'excluded' : startup.state, axes: { identityState: candidate.identity?.state ?? 'unknown', quotaState: pool.quotaState ?? 'missing', priceState: candidate.priceState ?? 'unknown', diversityEligible: !exclusions.length }, startup };
    });
    const eligible = list.filter(x => !x.exclusions.length);
    const min = policy.routing?.minSamples ?? 20;
    const factors = (policy.routing?.factors ?? []).map(name => ({ name, ...(facts[name] ?? {}), n: facts[name]?.n ?? 0, min, state: (facts[name]?.n ?? 0) >= min ? 'sufficient' : 'insufficient' }));
    eligible.sort ( (a, b) => { const order = policy.defaultOrder ?? []; const rank = x => { const i = order.indexOf(x.modelRef); return i < 0 ? order.length : i; }; return rank(a) - rank(b); });
    const selected = eligible[0] ?? null;
    const pinAllowed = !pin || (policy.models ?? []).some(x => x.modelRef === pin);
    const reason = !pinAllowed ? 'pin_conflict' : pin && !candidates.some(x => x.modelRef === pin && x.available !== false) ? 'pin_absent' : 'no_eligible';
    const fallback = { used: false, available: [], blockedBy: [] };
    // Fallback eligibility is evaluated after all prospective team members are selected.
    return { seat: name, selected: selected ? { modelRef: selected.modelRef, agentId: selected.agentId, why: [pin ? 'pinned' : 'policy-order'] } : null, candidates: list, diversityEligible: !!selected, startup: selected?.startup ?? null, factors, fallback, noEligible: selected ? null : { reason, owner: 'project-owner', options: [{ kind: 'wait-pinned', needs: 'none' }, { kind: 'request-allowlist-addition', needs: 'administrator' }] }, assignment: policy.mode === 'automatic' && (policy.automation?.allowedSeats ?? []).includes(name) && selected?.startup.state === 'ready' ? 'eligible-for-assignment' : 'recommendation' };
  });
  for (let i = 0; i < rows.length; i++) {
    const spec = seats[i];
    const pin = policy.pins?.[rows[i].seat] ?? spec.pin;
    const team = rows.filter((_, j) => j !== i).map(row => ({ seat: row.seat, identity: row.candidates.find(c => c.modelRef === row.selected?.modelRef && c.agentId === row.selected?.agentId)?.identity }));
    for (const target of spec.fallback ?? []) {
      const candidate = rows[i].candidates.find(c => c.modelRef === target);
      const eligible = candidate && candidate.exclusions.every(x => x.code === 'pin_other');
      const result = canFallback(pin, target, rows[i].seat, policy, candidate?.identity, team);
      if (result.allowed && !eligible) { result.allowed = false; result.reason = 'candidate_ineligible'; }
      if (result.allowed) rows[i].fallback.available.push(target);
      else if (!rows[i].fallback.blockedBy.includes(result.reason)) rows[i].fallback.blockedBy.push(result.reason);
    }
  }
  const chosenIdentities = rows.map(row => row.candidates.find(c => c.agentId === row.selected?.agentId && c.modelRef === row.selected?.modelRef)?.identity);
  if (rows.length > 1 && chosenIdentities.every(Boolean) && !diversityEligible(chosenIdentities, policy.declarations ?? {})) {
    for (const row of rows) { row.diversityEligible = false; row.selected = null; row.assignment = 'recommendation'; row.noEligible = { reason: 'diversity_violation', owner: 'PE', options: [{ kind: 'request-allowlist-addition', needs: 'administrator' }, { kind: 'wait-pinned', needs: 'none' }] }; }
  }
  const output = { schema: 'polyforge.routing-explanation/1', policyRevision: policy.revision, mode: policy.mode, seats: rows, reserves: 'nothing' };
  return { ...output, explanationDigest: hash(output) };
}
export const routeSeat = input => routeSeats({ ...input, seats: input.seats ?? [input.seat] });

export const explainSeats = routeSeats;
