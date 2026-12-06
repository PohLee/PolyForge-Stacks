// Read-only views over the accepted disposition and the observed CI reports.
export function triageSummary(report, disposition, rationale) {
  if (!report || report.disposition !== disposition) return undefined;
  if (disposition === 'needs-info') return { disposition, questions: report.questions };
  if (disposition === 'closed') return { disposition, reason: report.reason };
  if (disposition !== 'ready' || !report.brief) return undefined;
  const { problem, owner, nextGraph, acceptanceBoundary, evidenceRef } = report.brief;
  return { disposition, problem, nextGraph, rationale, owner, acceptanceBoundary, evidenceRef };
}

const shortText = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 512;

function proofAcceptanceId({ bddId, defectAcceptanceId } = {}) {
  if (typeof bddId === 'string' && bddId.trim()) return shortText(bddId) ? bddId : undefined;
  if (shortText(defectAcceptanceId) && defectAcceptanceId.startsWith('DEFECT-')) return defectAcceptanceId;
}

export function defectCaseReview({ pr, red, proof }, reports, source) {
  const acceptanceId = proofAcceptanceId(proof ?? {});
  const context = { source, advisory: true, repository: pr?.repository, pullNumber: pr?.pullNumber, headSha: pr?.headSha,
    redCommit: red?.redCommit, checkName: red?.checkName, acceptanceId };
  const unavailable = reason => ({ ...context, status: 'unverified', reason });
  if (!acceptanceId || !red?.redCommit || proof?.redCommit !== red.redCommit ||
      !shortText(red.checkName) || !pr?.headSha || red.redCommit === pr.headSha)
    return unavailable('The defect acceptance item or its distinct commits are missing.');
  if (!Array.isArray(red.testPaths) || !red.testPaths.length || !Array.isArray(proof.testPaths) ||
      red.testPaths.length !== proof.testPaths.length || !Array.isArray(proof.changedPaths) ||
      red.testPaths.some((path, i) => path !== proof.testPaths[i] || proof.changedPaths.includes(path)))
    return unavailable('The fix proof differs from the frozen test paths.');
  const before = reports?.red, after = reports?.green;
  if (!before || !after) return unavailable('One or both checks lack a case report.');
  for (const [report, sha] of [[before, red.redCommit], [after, pr.headSha]]) {
    if (report.headSha !== sha || report.acceptanceId !== acceptanceId || report.checkName !== red.checkName)
      return unavailable('The report does not match the expected commit, acceptance item, or check.');
    if (report.executed !== true || !shortText(report.caseId) || !shortText(report.assertion))
      return unavailable('The identified case and assertion were not reported as executed.');
  }
  if (before.caseId !== after.caseId || before.assertion !== after.assertion)
    return unavailable('The checks report different cases or assertions.');
  if (before.result !== 'failed' || after.result !== 'passed')
    return unavailable('The target assertion did not report a failure followed by a pass.');
  return { ...context, status: 'matched', caseId: before.caseId, assertion: before.assertion,
    redResult: before.result, greenResult: after.result };
}
