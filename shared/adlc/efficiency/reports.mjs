import { sha256 } from '../scheduling/canonical.mjs';
import { assertScope } from './scope.mjs';
import { roundHalfEven } from './stats.mjs';
import { buildFacts, computeMetrics, computeReviewCosts } from './metrics.mjs';
const serialize = value => {
  if (value && typeof value === 'object' && typeof value.num === 'bigint' && typeof value.den === 'bigint') return roundHalfEven(value);
  if (Array.isArray(value)) return value.map(serialize);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k,v]) => [k, serialize(v)]));
  return value;
};
export function buildReport(input, options = {}) {
  const facts = buildFacts(input), metrics = computeMetrics(facts), review = computeReviewCosts(facts);
  // The report is constructed from numeric summaries, not arbitrary event bodies.
  const model = { schema: 'polyforge.efficiency-report/1', revision: options.revision ?? 1, scope: facts.scope, basis: options.basis ?? {}, views: { efficiency: serialize({ directMedian: metrics.directMedian, allocatedMedian: metrics.allocatedMedian, allocatedMean: metrics.allocatedMean, zeroDelivery: metrics.zeroDelivery, utilization: metrics.utilization }), reviewCosts: serialize(review) }, coverage: metrics.coverage, denominators: { completedTickets: metrics.coverage.tickets.completed, fullUsageTickets: metrics.coverage.tickets.fullUsage, attempts: metrics.coverage.attempts.total }, cohorts: { projectId: facts.scope.projectId, basis: options.basis ?? {} }, disclosures: [...(metrics.coverage.tickets.excludedForUsage ? ['incomplete-usage'] : []), ...(metrics.coverage.tickets.fullUsage < (options.minCohortSize ?? 20) ? ['insufficient-cohort'] : [])], readTogether: ['severe-misses', 'latency-p90', 'zero-delivery'], claimsImprovement: false, experimentsStarted: 0, supersedes: options.supersedes ?? null };
  return { ...model, reportDigest: sha256(model) };
}
export function reproduceReport(report, facts) {
  const { reportDigest, ...content } = report;
  if (sha256(content) !== reportDigest) return false;
  return buildReport(facts, { revision: report.revision, supersedes: report.supersedes, basis: report.basis }).reportDigest === reportDigest;
}
export function exportReport(report, { audience = 'owner', createdBy = null, at = null } = {}) {
  if (audience !== 'owner' && audience !== 'pe') throw new Error('unauthorized_audience');
  const { reportDigest, ...content } = report;
  if (sha256(content) !== reportDigest) throw new Error('export_edited');
  const json = JSON.stringify(report, null, 2) + '\n';
  const text = `Efficiency report revision ${report.revision}\nDirect median: ${report.views.efficiency.directMedian}\nAllocated median: ${report.views.efficiency.allocatedMedian}\n`;
  return { json, text, sidecar: { schema: 'polyforge.efficiency-export/1', scope: report.scope, basis: report.basis, audience, reportDigest, createdBy, at, files: [{ name: `report-${report.revision}.json`, sha256: sha256(json) }, { name: `report-${report.revision}.txt`, sha256: sha256(text) }] } };
}
export function aggregate(groups, { crossProject = false, administrator = false, minGroup = 3 } = {}) {
  if (!crossProject || !administrator) throw new Error('cross_project_disabled');
  if (!Number.isInteger(minGroup) || minGroup < 3) throw new Error('invalid_min_group');
  return groups.map(g => {
    if (!Array.isArray(g.projects)) throw new Error('invalid_group');
    for (const project of g.projects) assertScope(project.scope, [project.scope]);
    if (g.projects.length < minGroup) return { alias: g.alias, state: 'aggregate_suppressed' };
    if (g.projects.some(p => !Number.isFinite(p.count) || p.basis === 'characters-only')) throw new Error('usage_incomparable');
    return { alias: g.alias, state: 'available', count: g.projects.reduce((n,p) => n + p.count, 0) };
  });
}
