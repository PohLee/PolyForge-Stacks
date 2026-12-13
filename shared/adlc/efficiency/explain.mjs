const families = {
  routing: 'pin_conflict pin_absent pin_other not_allowlisted provider_not_allowed data_scope risk_ceiling tool_missing access_missing context_insufficient capability_unproven adapter_unavailable author_conflict fallback_not_authorized',
  identity: 'identity_unknown identity_unmapped adapter_reports_unverified identity_missing identity_agent_claim identity_changed identity_operator_attested identity_unreliable diversity_violation alias_collapse unauthorized_execution',
  startup: 'cooldown capacity rate quota_probe queue',
  tenancy: 'scope_violation restricted_omitted aggregate_suppressed',
  metrics: 'usage_conflict usage_incomplete usage_incomparable price_unknown price_version_changed incomplete-sample no-sample context_stale unknown-fit deferred_policy',
  escalation: 'refusal incompatible-tools context-overflow throttling insufficient-evidence implementation-failure host-fault'
};
export const REASON_CODES = Object.freeze(Object.fromEntries(Object.entries(families).map(([family, codes]) => [family, Object.freeze(codes.split(' '))])));
export const REASONS = Object.freeze(Object.fromEntries(Object.values(REASON_CODES).flat().map(code => [code, code.replaceAll(/[_-]/g, ' ')])));
export function explain(code) { if (!Object.hasOwn(REASONS, code)) throw new RangeError('Unknown reason code'); return REASONS[code]; }
