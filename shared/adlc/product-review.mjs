import { independentModels } from './review-diversity.mjs';
import { validateSha256Digest } from './product-method-contracts.mjs';
import { productCouncilRoles } from './target-workflow-graphs.mjs';

const text = value => typeof value === 'string' && Boolean(value.trim());
const texts = values => Array.isArray(values) && values.length > 0 && values.every(text);

function checkProductRevisions(rows) {
  if (!Array.isArray(rows) || !['prd', 'acceptance.feature'].every(key => rows.some(row => row?.key === key)) ||
      new Set(rows.map(row => row?.key)).size !== rows.length) throw new Error('Pin distinct PRD and BDD revisions');
  for (const row of rows) {
    if (!text(row?.key) || !text(row.revisionId)) throw new Error('Missing product document revision');
    validateSha256Digest(row.digest);
  }
}

export function sameProductRevisions(left, right) {
  checkProductRevisions(left);
  checkProductRevisions(right);
  return left.length === right.length && left.every(row => right.some(other =>
    row.key === other.key && row.revisionId === other.revisionId && row.digest === other.digest));
}

export function validateProductSpecBasis(basis) {
  checkProductRevisions(basis.deliverables);
  if (!['existing', 'new'].includes(basis.changeType) || !texts(basis.sourceRefs) ||
      !Array.isArray(basis.behaviors) || !basis.behaviors.length) throw new Error('Product spec basis needs sourced behavior');
  for (const row of basis.behaviors) {
    if (!text(row.commitment) || !texts(row.bddIds) || !text(row.rationale) ||
        !['documented', 'inferred', 'unknown'].includes(row.rationaleStatus) ||
        (row.rationaleStatus !== 'unknown' && !texts(row.rationaleRefs)) ||
        (basis.changeType === 'existing' && (!text(row.currentBehavior) || !texts(row.observationRefs)))) {
      throw new Error('Trace each product commitment to BDD, current behavior and the status of its historical rationale');
    }
  }
  return basis;
}

export function validateCouncilOpinion(opinion) {
  checkProductRevisions(opinion.deliverables);
  if (!text(opinion.basisRef?.id) || !text(opinion.basisRef.version) ||
      !['pass', 'rework'].includes(opinion.verdict) || !text(opinion.rationale) || !texts(opinion.evidenceRefs) ||
      !Array.isArray(opinion.findings) || !opinion.findings.every(f =>
        text(f?.id) && text(f.finding) && text(f.sourceRef) && ['blocking', 'advisory'].includes(f.severity)) ||
      new Set(opinion.findings.map(f => f.id)).size !== opinion.findings.length ||
      (opinion.verdict === 'rework') !== opinion.findings.some(f => f.severity === 'blocking')) {
    throw new Error('Council opinion needs an evidenced verdict consistent with its findings');
  }
  return opinion;
}

export function checkCouncilSubject(opinion, basis) {
  if (!basis || opinion.basisRef.id !== basis.id || opinion.basisRef.version !== basis.version ||
      !sameProductRevisions(opinion.deliverables, basis.deliverables)) throw new Error('Council reviewed a different product revision');
}

export function readProductCouncil(run, read) {
  const basis = read('draft-requirements', 'product_spec_basis');
  const author = run.nodeStates['draft-requirements']?.attempts.at(-1)?.actor;
  const receipts = [];
  const opinionIds = new Set();
  const executions = new Set([author?.executionId]);
  const reviewers = new Set([author?.id]);
  let verdict = 'pass';
  const refs = Object.keys(productCouncilRoles).map(nodeId => {
    const opinion = read(nodeId, 'product_council_opinion');
    const actor = run.nodeStates[nodeId]?.attempts.at(-1)?.actor;
    const receipt = opinion?.reviewer;
    const vendor = text(receipt?.vendor) ? receipt.vendor.trim().toLowerCase() : '';
    if (!opinion || !actor || !author || !text(receipt?.model) || !vendor || vendor === 'unverified' ||
        !text(opinion.id) || opinionIds.has(opinion.id) ||
        !text(actor.id) || !text(actor.executionId) || receipt.agentId !== actor.id ||
        receipt.executionId !== actor.executionId || reviewers.has(actor.id) ||
        executions.has(actor.executionId)) throw new Error('Product council requires three independent authenticated vendors and reviewers');
    validateCouncilOpinion(opinion);
    checkCouncilSubject(opinion, basis);
    opinionIds.add(opinion.id);
    receipts.push(receipt);
    reviewers.add(actor.id);
    executions.add(actor.executionId);
    if (opinion.verdict === 'rework') verdict = 'rework';
    return { nodeId, id: opinion.id, version: opinion.version };
  });
  const repeated = new Set(receipts.map(row => row.vendor.trim().toLowerCase())).size !== receipts.length;
  if (!independentModels(receipts) || (repeated && !receipts.some(row => row.diversity === 'family-or-version'))) {
    throw new Error('Product council requires three independent authenticated vendors and reviewers or a verified model fallback');
  }
  return { basis, verdict, refs };
}

export function checkCouncilManifest(council, manifest) {
  if (council.verdict !== 'pass' || !sameProductRevisions(manifest.deliverables, council.basis.deliverables) ||
      !Array.isArray(manifest.councilRefs) || manifest.councilRefs.length !== council.refs.length ||
      !council.refs.every(ref => manifest.councilRefs.some(row =>
        row?.nodeId === ref.nodeId && row.id === ref.id && row.version === ref.version))) {
    throw new Error('G2 manifest must bind all passing council opinions on its exact revisions');
  }
}

export function validateEgmReport(report) {
  if (Array.isArray(report?.deliverables)) {
    for (const row of report.deliverables) validateSha256Digest(row?.digest);
  }
  if (!['small', 'large'].includes(report.scope) || !Array.isArray(report.rounds) || !report.rounds.length) {
    throw new Error('EGM report needs scope and at least one round');
  }
  const large = report.scope === 'large';
  if (report.rounds.length > (large ? 5 : 2)) throw new Error('EGM round cap exceeded');
  if (typeof report.complianceRelevant !== 'boolean') throw new Error('Declare whether compliance review applies');
  const dimensions = ['naive-reader', 'bdd-testability'];
  if (large) dimensions.push('product-critic', 'ux-states');
  if (report.complianceRelevant) dimensions.push('compliance');
  for (const round of report.rounds) {
    if (!dimensions.every(dimension => ['ran', 'not-run'].includes(round.reviewers?.[dimension]))) {
      throw new Error('EGM round must account for every required reviewer');
    }
    if (!Array.isArray(round.findings) || round.findings.some(finding =>
      !['CONTEST', 'ESCALATE', 'PROPOSE FIX', 'DECLINE'].includes(finding.disposition) ||
      !['Blocker', 'Major', 'Minor', 'Nit'].includes(finding.severity) ||
      typeof finding.resolved !== 'boolean' || typeof finding.rationale !== 'string' || !finding.rationale.trim())) {
      throw new Error('EGM finding must have a disposition, severity, resolution status and rationale');
    }
  }
  return report;
}

export function egmConverged(report) {
  validateEgmReport(report);
  const needed = report.scope === 'large' ? 2 : 1;
  return report.rounds.length >= needed && report.rounds.slice(-needed).every(round =>
    Object.values(round.reviewers).every(status => status === 'ran') &&
    round.findings.every(finding => finding.resolved || !['Blocker', 'Major'].includes(finding.severity)));
}
