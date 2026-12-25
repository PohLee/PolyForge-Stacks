import { existsSync, readFileSync } from 'node:fs';
import {
  judgeVerificationManifest,
  validateVerificationManifest,
} from '../shared/adlc/product-method-contracts.mjs';
import { runStorage } from './project-path.mjs';
import { isRunId } from './run-id.mjs';
import { verifyRunState } from './run-files.mjs';
import { isGitObjectId } from '../shared/adlc-creative-team/contracts/git-object-id.mjs';
import { validateVerificationDecision } from '../shared/adlc/lifecycle-evidence.mjs';
import { reviewPasses, technicalValidators } from '../shared/adlc/runtime/technical-workflow.mjs';

function stripBom(text) {
  return text.replace(/^\uFEFF/, '');
}

function readJsonFile(filePath) {
  return JSON.parse(stripBom(readFileSync(filePath, 'utf8')));
}

function normalizeCommitSha(value) {
  const sha = typeof value === 'string' ? value.trim() : null;
  return isGitObjectId(sha) ? sha : null;
}

function evaluateManifest(manifest, expectedCommitSha) {
  const errors = [];
  let manifestValid = false;
  let judgmentStatus = 'missing';
  let gaps = [];

  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    errors.push('Verification manifest is missing or not an object.');
    return { manifestValid, judgmentStatus, gaps, errors, commitMatched: false };
  }

  try {
    validateVerificationManifest(manifest);
    manifestValid = true;
  } catch (error) {
    errors.push(`Invalid verification manifest: ${error.message}`);
    return { manifestValid, judgmentStatus, gaps, errors, commitMatched: manifest.checkoutSha === expectedCommitSha };
  }

  const commitMatched = manifest.checkoutSha === expectedCommitSha;
  if (!commitMatched) {
    errors.push(
      `Verification manifest checkoutSha "${manifest.checkoutSha}" does not match required commit "${expectedCommitSha}".`,
    );
  }

  const judgment = judgeVerificationManifest(manifest);
  judgmentStatus = judgment.status;
  gaps = judgment.gaps;

  if (judgment.status !== 'pass') {
    errors.push(`Verification judgment status is "${judgment.status}"; expected "pass".`);
  }
  for (const gap of gaps) {
    const dims = Object.keys(gap.dimensions ?? {}).length
      ? ` ${JSON.stringify(gap.dimensions)}`
      : '';
    errors.push(`Unverified gap for scenario "${gap.scenarioId}"${dims}: ${gap.reason}.`);
  }

  return { manifestValid, judgmentStatus, gaps, errors, commitMatched };
}

function verifyEvidenceFile({ evidencePath, commitSha, runId, pullRequest }) {
  const errors = [];
  const checks = {
    source: 'evidence-file',
    evidencePath,
    evidenceFound: false,
    commitMatched: false,
    graphMatched: true,
    manifestValid: false,
    judgmentStatus: 'missing',
    gapCount: 0,
    gaps: [],
  };

  if (!existsSync(evidencePath)) {
    errors.push(`Evidence file not found: ${evidencePath}`);
    return { ok: false, commitSha, runId: runId ?? null, checks, errors };
  }

  let evidence;
  try {
    evidence = readJsonFile(evidencePath);
  } catch (error) {
    errors.push(`Failed to parse evidence file "${evidencePath}": ${error.message}`);
    return { ok: false, commitSha, runId: runId ?? null, checks, errors };
  }

  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) {
    errors.push(`Evidence file "${evidencePath}" must contain a JSON object.`);
    return { ok: false, commitSha, runId: runId ?? null, checks, errors };
  }

  checks.evidenceFound = true;
  const resolvedRunId = typeof evidence.runId === 'string' && evidence.runId.trim()
    ? evidence.runId.trim()
    : (runId ?? null);

  if (runId && evidence.runId !== runId) {
    errors.push(`Evidence runId "${evidence.runId}" does not match required runId "${runId}".`);
  }

  if (evidence.graphId !== undefined && evidence.graphId !== 'verification') {
    checks.graphMatched = false;
    errors.push(`Evidence graphId "${evidence.graphId}" is not "verification".`);
  }

  if (typeof evidence.commitSha !== 'string' || !evidence.commitSha.trim()) {
    errors.push(`Evidence file "${evidencePath}" is missing commitSha.`);
  } else if (evidence.commitSha !== commitSha) {
    errors.push(
      `Evidence commitSha "${evidence.commitSha}" does not match required commit "${commitSha}". Stale evidence is rejected.`,
    );
  } else {
    checks.commitMatched = true;
  }

  const manifestEval = evaluateManifest(evidence.verificationManifest, commitSha);
  checks.manifestValid = manifestEval.manifestValid;
  checks.judgmentStatus = manifestEval.judgmentStatus;
  checks.gaps = manifestEval.gaps;
  checks.gapCount = manifestEval.gaps.length;
  if (!manifestEval.commitMatched) checks.commitMatched = false;
  errors.push(...manifestEval.errors);
  const g5 = evidence.verificationDecision;
  if (g5?.outcome !== 'accept' || g5.prHead?.headSha !== commitSha)
    errors.push('Evidence lacks an accepted G5 decision for this commit.');
  if (pullRequest) {
    try {
      const decision = validateVerificationDecision(evidence.verificationDecision);
      const manifest = evidence.verificationManifest;
      const review = technicalValidators.pr_reviews(evidence.prReviews);
      if (evidence.graphId !== 'verification' || !isRunId(resolvedRunId) ||
          decision.outcome !== 'accept' || decision.prHead?.repository !== pullRequest.repository ||
          decision.prHead.pullNumber !== pullRequest.number || decision.prHead.headSha !== commitSha ||
          !manifest || decision.manifestRef?.artifactId !== manifest.id || decision.manifestRef?.version !== manifest.version ||
          review?.headSha !== commitSha || !reviewPasses(review))
        throw new Error('Current G5 approval, manifest and passing independent PR reviews must bind this exact pull request and head.');
    } catch (error) {
      errors.push(error.message);
    }
  }

  return {
    ok: errors.length === 0,
    commitSha,
    runId: resolvedRunId,
    checks,
    errors,
  };
}

function checkpointCommitSha(state) {
  return state?.inputs?.pr_head?.headSha ?? state?.inputs?.candidate?.version ?? null;
}

function extractCheckpointManifest(state) {
  return state?.artifacts?.verification_manifest?.value ?? null;
}

function readCheckpoints(project) {
  const storage = runStorage(project);
  const files = storage.entries('runs').filter(name => name.endsWith('.json')).sort();
  const records = [];
  for (const name of files) {
    const id = name.slice(0, -5);
    if (!isRunId(id)) continue;
    const file = storage.locate('runs', name);
    try {
      const state = readJsonFile(file);
      records.push({ id, file, state, parseError: null });
    } catch (error) {
      records.push({ id, file, state: null, parseError: error.message });
    }
  }
  return records;
}

function evaluateCheckpoint(record, commitSha) {
  const errors = [];
  const checks = {
    source: 'run-checkpoint',
    evidenceFound: true,
    commitMatched: false,
    graphMatched: false,
    checksumValid: false,
    manifestValid: false,
    judgmentStatus: 'missing',
    gapCount: 0,
    gaps: [],
  };

  if (record.parseError || !record.state || typeof record.state !== 'object') {
    errors.push(`Failed to read verification checkpoint "${record.id}": ${record.parseError ?? 'invalid JSON object'}`);
    return { ok: false, commitSha, runId: record.id, checks, errors };
  }

  const state = record.state;
  try {
    verifyRunState(state, record.id);
    checks.checksumValid = true;
  } catch (error) {
    return { ok: false, commitSha, runId: record.id, checks, errors: [error.message] };
  }

  if (state.graphId === 'verification') {
    checks.graphMatched = true;
  } else {
    errors.push(`Checkpoint "${record.id}" has graphId "${state.graphId}"; expected "verification".`);
  }

  if (state.completed?.g5?.outcome !== 'accept' || state.decisions?.findLast(d => d.nodeId === 'g5')?.outcome !== 'accept')
    errors.push('Verification checkpoint lacks an accepted G5 decision.');

  const recordedCommit = checkpointCommitSha(state);
  if (recordedCommit === commitSha) {
    checks.commitMatched = true;
  } else {
    errors.push(
      `Checkpoint "${record.id}" commit "${recordedCommit ?? 'missing'}" does not match required commit "${commitSha}".`,
    );
  }

  const manifestEval = evaluateManifest(extractCheckpointManifest(state), commitSha);
  checks.manifestValid = manifestEval.manifestValid;
  checks.judgmentStatus = manifestEval.judgmentStatus;
  checks.gaps = manifestEval.gaps;
  checks.gapCount = manifestEval.gaps.length;
  if (!manifestEval.commitMatched) checks.commitMatched = false;
  errors.push(...manifestEval.errors);

  return {
    ok: errors.length === 0,
    commitSha,
    runId: state.runId ?? record.id,
    checks,
    errors,
  };
}

/**
 * Verify that an exact commit SHA carries valid, passing verification evidence.
 * Accepts either an explicit evidencePath JSON bundle or searches runStorage(project) checkpoints.
 */
export function verifyPrEvidence({ project, commitSha, evidencePath, runId, pullRequest } = {}) {
  const normalizedSha = normalizeCommitSha(commitSha);
  if (!normalizedSha) {
    return {
      ok: false,
      commitSha: commitSha ?? null,
      runId: runId ?? null,
      checks: {
        source: 'none',
        evidenceFound: false,
        commitMatched: false,
        graphMatched: false,
        manifestValid: false,
        judgmentStatus: 'missing',
        gapCount: 0,
        gaps: [],
      },
      errors: ['A full commitSha is required.'],
    };
  }

  if (evidencePath) {
    return verifyEvidenceFile({ evidencePath, commitSha: normalizedSha, runId, pullRequest });
  }

  if (!project) {
    return {
      ok: false,
      commitSha: normalizedSha,
      runId: runId ?? null,
      checks: {
        source: 'none',
        evidenceFound: false,
        commitMatched: false,
        graphMatched: false,
        manifestValid: false,
        judgmentStatus: 'missing',
        gapCount: 0,
        gaps: [],
      },
      errors: ['Either evidencePath or project must be provided to verify PR evidence.'],
    };
  }

  const checkpoints = readCheckpoints(project);

  if (runId) {
    const match = checkpoints.find(item => item.id === runId || item.state?.runId === runId);
    if (!match) {
      return {
        ok: false,
        commitSha: normalizedSha,
        runId,
        checks: {
          source: 'run-checkpoint',
          evidenceFound: false,
          commitMatched: false,
          graphMatched: false,
          manifestValid: false,
          judgmentStatus: 'missing',
          gapCount: 0,
          gaps: [],
        },
        errors: [`No verification run checkpoint found for runId "${runId}" and commit "${normalizedSha}".`],
      };
    }
    return evaluateCheckpoint(match, normalizedSha);
  }

  const matching = checkpoints.filter(record =>
    record.state?.graphId === 'verification' && checkpointCommitSha(record.state) === normalizedSha);

  if (matching.length === 0) {
    return {
      ok: false,
      commitSha: normalizedSha,
      runId: null,
      checks: {
        source: 'run-checkpoint',
        evidenceFound: false,
        commitMatched: false,
        graphMatched: false,
        manifestValid: false,
        judgmentStatus: 'missing',
        gapCount: 0,
        gaps: [],
      },
      errors: [
        `No verification run checkpoint found for exact commit "${normalizedSha}". Run verification on this head commit before merging.`,
      ],
    };
  }

  const results = matching.map(record => evaluateCheckpoint(record, normalizedSha));
  const passing = results.filter(item => item.ok);
  if (passing.length > 0) return passing[passing.length - 1];
  return results[results.length - 1];
}

function normalizeTargetItem(item, kind) {
  if (typeof item === 'string') {
    return kind === 'pr' ? { prNumber: Number(item), kind } : { commitSha: item.trim(), kind };
  }
  return {
    commitSha: item?.headSha ?? item?.commitSha ?? item?.sha ?? null,
    prNumber: item?.prNumber,
    runId: item?.runId,
    evidencePath: item?.evidencePath,
    kind,
  };
}

/**
 * Compute the share of merged PRs / commits carrying valid passing verification evidence.
 * When neither commits nor mergedPrs are provided, summarizes verification checkpoints in runStorage(project).
 */
export function computeAdoptionMetric({ project, commits = [], mergedPrs = [], observeMergedPr } = {}) {
  let targets = [
    ...commits.map(item => normalizeTargetItem(item, 'commit')),
    ...mergedPrs.map(item => normalizeTargetItem(item, 'pr')),
  ];

  if (targets.length === 0 && project) {
    const verificationRuns = readCheckpoints(project).filter(
      record => record.state?.graphId === 'verification',
    );
    targets = verificationRuns.map(record => ({
      commitSha: checkpointCommitSha(record.state) ?? extractCheckpointManifest(record.state)?.checkoutSha ?? null,
      prNumber: record.state?.inputs?.pr_head?.pullNumber,
      runId: record.state?.runId ?? record.id,
      evidencePath: undefined,
      kind: 'checkpoint',
    }));
  }

  const details = targets.map(target => {
    let commitSha = target.commitSha;
    let result;
    try {
      if (target.kind === 'pr' && !commitSha) {
        if (!Number.isSafeInteger(target.prNumber) || target.prNumber < 1) throw new Error('A positive PR number is required.');
        const pull = observeMergedPr?.(target.prNumber);
        if (!pull?.merged) throw new Error('The pull request could not be confirmed as merged.');
        commitSha = pull.headSha;
      }
      result = verifyPrEvidence({ project, commitSha, evidencePath: target.evidencePath, runId: target.runId });
    } catch (error) {
      result = { ok: false, runId: null, errors: [error.message] };
    }
    return {
      commitSha: commitSha ?? null,
      ...(target.prNumber !== undefined ? { prNumber: target.prNumber } : {}),
      runId: result.runId,
      ok: result.ok,
      errors: result.errors,
    };
  });

  const total = details.length;
  const verified = details.filter(item => item.ok).length;
  const ratio = total === 0 ? 0 : verified / total;
  return { total, verified, ratio, details };
}
