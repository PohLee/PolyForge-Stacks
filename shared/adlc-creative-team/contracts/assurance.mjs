import { validateCreativeArtifact } from './validate.mjs';
const stable = (value) =>
  JSON.stringify(value, (key, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((name) => [name, item[name]]),
        )
      : item,
  );
export const sameAssuranceRefs = (a, b) =>
  Array.isArray(a) &&
  Array.isArray(b) &&
  a.length > 0 &&
  a.length === b.length &&
  a.every(
    (ref, i) =>
      (ref?.id ?? ref?.artifactId) &&
      (!ref.id || !ref.artifactId || ref.id === ref.artifactId) &&
      (!b[i]?.id || !b[i]?.artifactId || b[i].id === b[i].artifactId) &&
      (ref.id ?? ref.artifactId) === (b[i]?.id ?? b[i]?.artifactId) &&
      ref.version &&
      ref.version === b[i]?.version &&
      ref.kind === b[i]?.kind &&
      ref.digest === b[i]?.digest,
  );

export function assertAssuranceStartRefs(refs) {
  if (
    !Array.isArray(refs) ||
    !refs.length ||
    refs.some((ref) => {
      const id = ref?.id ?? ref?.artifactId;
      return (
        typeof id !== 'string' ||
        !id.trim() ||
        typeof ref.version !== 'string' ||
        !ref.version.trim() ||
        (ref.id != null && ref.artifactId != null && ref.id !== ref.artifactId) ||
        (ref.kind !== undefined && (typeof ref.kind !== 'string' || !ref.kind.trim())) ||
        (ref.digest !== undefined && (typeof ref.digest !== 'string' || !/^[a-f0-9]{64}$/.test(ref.digest)))
      );
    })
  )
    throw new Error('Design assurance needs exact reviewSubjectRefs before review begins');
}
/** Compare current assurance records using identities supplied by the calling host. */
export function assertAssuranceConsistency({
  subject,
  visual,
  behavior,
  report,
  outcome,
  reviewerId,
  sourceReviewerIds,
  startRefs,
}) {
  if (
    !subject ||
    !visual ||
    !behavior ||
    !report ||
    !sameAssuranceRefs(report.subjectRefs, subject.subjectRefs) ||
    !sameAssuranceRefs(visual.subjectRefs, subject.subjectRefs) ||
    !sameAssuranceRefs(behavior.subjectRefs, subject.subjectRefs)
  )
    throw new Error('Design assurance must cite the exact pinned subjects from both current reviews');
  if (outcome === 'verified') assertAssuranceStartRefs(startRefs);
  if (startRefs !== undefined && !sameAssuranceRefs(subject.subjectRefs, startRefs))
    throw new Error('Design assurance subject must match the start reviewSubjectRefs');
  if (![visual, behavior, report].every((record) => Array.isArray(record.findings)))
    throw new Error('Design assurance findings must be arrays');
  if (
    [visual, behavior, report].some(
      (record) => record.coverage !== undefined && !Array.isArray(record.coverage),
    )
  )
    throw new Error('Design assurance coverage must be an array');
  if (
    (report.coverage !== undefined || (visual.coverage?.length ?? 0) > 0 || (behavior.coverage?.length ?? 0) > 0) &&
    stable(report.coverage) !== stable([...(visual.coverage ?? []), ...(behavior.coverage ?? [])])
  )
    throw new Error('Design assurance report coverage must preserve source checks without expanding scope');
  if (stable(report.findings ?? []) !== stable([...(visual.findings ?? []), ...(behavior.findings ?? [])]))
    throw new Error('Design assurance must preserve every finding and disposition from both current reviews');
  if (stable(report.subjectAuthorExecutionIds ?? []) !== stable(subject.subjectAuthorExecutionIds ?? []))
    throw new Error('Design assurance must use pinned subject author provenance');
  if (
    !reviewerId ||
    report.reviewerExecutionId !== reviewerId ||
    subject.subjectAuthorExecutionIds?.includes(reviewerId)
  )
    throw new Error('Design assurance reviewer identity must match the independent disposition actor');
  if (sourceReviewerIds)
    for (const [review, id] of [
      [visual, sourceReviewerIds.visual],
      [behavior, sourceReviewerIds.behavior],
    ]) {
      if (
        !id ||
        review.reviewerExecutionId !== id ||
        subject.subjectAuthorExecutionIds?.includes(id) ||
        stable(review.subjectAuthorExecutionIds ?? []) !== stable(subject.subjectAuthorExecutionIds ?? [])
      )
        throw new Error(
          'Design assurance source review identity must match its independent reviewer and pinned authors',
        );
    }
  if (outcome === 'verified' && report.disposition !== outcome)
    throw new Error('Design assurance outcome requires matching review disposition evidence');
  if (outcome === 'verified') {
    for (const [kind, record] of [
      ['review_subject', subject],
      ['visual_review_findings', visual],
      ['behavior_review_findings', behavior],
      ['design_review', report],
    ]) {
      const result = validateCreativeArtifact(kind, record);
      if (!result.valid) throw new Error(`Invalid ${kind}: ${result.errors.join('; ')}`);
    }
    if (!subject.subjectAuthorExecutionIds?.length)
      throw new Error('Design assurance requires subject author provenance');
    if (
      [visual, behavior, report].some((record) => record.unverified === true) ||
      report.findings.some((f) => !['resolved', 'accepted-exception'].includes(f.status))
    )
      throw new Error('Verified design assurance cannot contain unresolved findings or unverified evidence');
    for (const record of [visual, behavior, report])
      if (record.coverage?.some((row) => row.required && row.relevant && row.status !== 'pass'))
        throw new Error('Verified design assurance requires all relevant required coverage checks to pass');
  }
}

export function assertObservationFirst({observation, visual, accessLog, reviewerId}) {
  if (!reviewerId || observation?.reviewerExecutionId !== reviewerId || visual?.reviewerExecutionId !== reviewerId || !observation.digest || visual.observationRef !== observation.digest || !Number.isFinite(Date.parse(observation.persistedAt)) || !Array.isArray(accessLog)) throw new Error('A persisted observation by the same reviewer is required');
  if (accessLog.some(a => a.reviewerId === reviewerId && a.phase === 'diagnostics' && (!Number.isFinite(Date.parse(a.at)) || Date.parse(a.at) <= Date.parse(observation.persistedAt)))) throw new Error('Diagnostics were accessed before the observation');
}
export function assertCoverageMatchesMatrix(coverage, verificationReport) {
  if (verificationReport?.status !== 'verified' || !Array.isArray(coverage) || !Array.isArray(verificationReport.perRow)) throw new Error('Verified matrix coverage is required');
  for (const row of verificationReport.perRow) for (const check of row.checkResults ?? []) {
    const match=coverage.find(c => c.rowId === row.rowId && c.rule === check.rule);
    if (!match || (match.status === 'not-applicable' ? !match.approvedScopeRef : match.status !== check.result)) throw new Error('Coverage does not match matrix evidence');
  }
}
export function deriveAllowedOutcomes({coverage=[],findings=[],report,independentAcceptance=false}) {
  const failed=coverage.some(c=>c.required && c.relevant && c.status === 'fail') || findings.some(f=>!['resolved','accepted-exception'].includes(f.status));
  const incomplete=report?.status !== 'verified' || !coverage.length || coverage.some(c=>c.required && c.relevant && !['pass','fail'].includes(c.status)) || !independentAcceptance;
  return [...(failed?['revision-required']:[]),...(incomplete?['incomplete']:[]),...(!failed&&!incomplete?['verified']:[])];
}
