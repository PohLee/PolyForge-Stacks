import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { computeAdoptionMetric, verifyPrEvidence } from '../runtime/pr-evidence-gate.mjs';
import { runStorage } from '../runtime/project-path.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const cliScript = path.join(repoRoot, 'scripts', 'check-pr-evidence.mjs');

function makeProject() {
  return mkdtempSync(path.join(tmpdir(), 'polyforge-evidence-gate-'));
}

function passingManifest(checkoutSha) {
  return {
    checkoutSha,
    expectedScenarios: ['BDD-1'],
    dimensions: [{ name: 'env', values: ['ci'] }],
    results: [
      {
        scenarioId: 'BDD-1',
        dimensions: { env: 'ci' },
        result: 'pass',
        evidenceRefs: ['ci-log-1'],
      },
    ],
  };
}

function writeCheckpoint(project, runId, body, { bom = false, corruptChecksum = false } = {}) {
  const storage = runStorage(project, { create: true });
  const runsDir = path.join(storage.primary, 'runs');
  mkdirSync(runsDir, { recursive: true });
  const checksum = corruptChecksum
    ? '0'.repeat(64)
    : createHash('sha256').update(JSON.stringify(body)).digest('hex');
  const file = path.join(runsDir, `${runId}.json`);
  const content = JSON.stringify({ ...body, checksum }, null, 2);
  writeFileSync(file, (bom ? '\uFEFF' : '') + content, 'utf8');
  return file;
}

function runCli(args) {
  try {
    const stdout = execFileSync(process.execPath, [cliScript, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, json: JSON.parse(stdout) };
  } catch (error) {
    return { status: error.status ?? 1, json: JSON.parse(error.stdout) };
  }
}

test('verifyPrEvidence passes for valid evidence file with matching exact commitSha (including BOM)', () => {
  const project = makeProject();
  try {
    const sha = 'a'.repeat(40);
    const evidencePath = path.join(project, 'evidence.json');
    const bundle = {
      commitSha: sha,
      runId: 'verify-001',
      graphId: 'verification',
      verificationManifest: passingManifest(sha),
      verificationDecision: { outcome: 'accept', prHead: { headSha: sha } },
    };
    writeFileSync(evidencePath, JSON.stringify({ ...bundle, verificationDecision: { outcome: 'hold', prHead: { headSha: sha } } }));
    assert.equal(verifyPrEvidence({ project, commitSha: sha, evidencePath }).ok, false);
    writeFileSync(evidencePath, '\uFEFF' + JSON.stringify(bundle, null, 2), 'utf8');

    const result = verifyPrEvidence({ project, commitSha: sha, evidencePath });
    assert.equal(result.ok, true);
    assert.equal(result.commitSha, sha);
    assert.equal(result.runId, 'verify-001');
    assert.equal(result.checks.commitMatched, true);
    assert.equal(result.checks.judgmentStatus, 'pass');
    assert.equal(result.checks.gapCount, 0);
    assert.deepEqual(result.errors, []);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('verifyPrEvidence rejects stale evidence commitSha and stale manifest checkoutSha', () => {
  const project = makeProject();
  try {
    const headSha = 'b'.repeat(40);
    const staleSha = 'c'.repeat(40);

    const staleOuter = path.join(project, 'stale-outer.json');
    writeFileSync(staleOuter, JSON.stringify({
      commitSha: staleSha,
      verificationManifest: passingManifest(headSha),
    }));
    const r1 = verifyPrEvidence({ commitSha: headSha, evidencePath: staleOuter });
    assert.equal(r1.ok, false);
    assert.equal(r1.checks.commitMatched, false);
    assert.match(r1.errors.join(' '), /does not match required commit/);

    const staleManifest = path.join(project, 'stale-manifest.json');
    writeFileSync(staleManifest, JSON.stringify({
      commitSha: headSha,
      verificationManifest: passingManifest(staleSha),
    }));
    const r2 = verifyPrEvidence({ commitSha: headSha, evidencePath: staleManifest });
    assert.equal(r2.ok, false);
    assert.equal(r2.checks.commitMatched, false);
    assert.match(r2.errors.join(' '), /checkoutSha/);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('verifyPrEvidence rejects missing evidence file, missing checkpoint, and tampered checksum', () => {
  const project = makeProject();
  try {
    const sha = 'd'.repeat(40);

    const missingFile = verifyPrEvidence({ commitSha: sha, evidencePath: path.join(project, 'nope.json') });
    assert.equal(missingFile.ok, false);
    assert.match(missingFile.errors[0], /not found/);

    const missingRun = verifyPrEvidence({ project, commitSha: sha });
    assert.equal(missingRun.ok, false);
    assert.equal(missingRun.checks.evidenceFound, false);
    assert.match(missingRun.errors[0], /No verification run checkpoint/);

    writeCheckpoint(project, 'run-tampered', {
      schemaVersion: 1,
      runId: 'run-tampered',
      project,
      graphId: 'verification',
      inputs: { pr_head: { repository: 'org/repo', pullNumber: 1, headSha: sha } },
      artifacts: { verification_manifest: { value: passingManifest(sha) } },
    }, { corruptChecksum: true });
    const tampered = verifyPrEvidence({ project, commitSha: sha });
    assert.equal(tampered.ok, false);
    assert.equal(tampered.checks.checksumValid, false);
    assert.match(tampered.errors.join(' '), /checksum/i);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('verifyPrEvidence rejects unverified gaps, not-run status, failures, and invalid manifests', () => {
  const project = makeProject();
  try {
    const sha = 'e'.repeat(40);

    const unverifiedPath = path.join(project, 'unverified.json');
    writeFileSync(unverifiedPath, JSON.stringify({
      commitSha: sha,
      verificationManifest: {
        checkoutSha: sha,
        expectedScenarios: ['BDD-1', 'BDD-2'],
        dimensions: [{ name: 'env', values: ['ci'] }],
        results: [
          { scenarioId: 'BDD-1', dimensions: { env: 'ci' }, result: 'unverified', evidenceRefs: ['log'] },
        ],
      },
    }));
    const unverified = verifyPrEvidence({ commitSha: sha, evidencePath: unverifiedPath });
    assert.equal(unverified.ok, false);
    assert.equal(unverified.checks.judgmentStatus, 'unverified');
    assert.equal(unverified.checks.gapCount, 2);

    const failedPath = path.join(project, 'failed.json');
    writeFileSync(failedPath, JSON.stringify({
      commitSha: sha,
      verificationManifest: {
        checkoutSha: sha,
        expectedScenarios: ['BDD-1'],
        dimensions: [],
        results: [{ scenarioId: 'BDD-1', dimensions: {}, result: 'fail', evidenceRefs: ['log'] }],
      },
    }));
    const failed = verifyPrEvidence({ commitSha: sha, evidencePath: failedPath });
    assert.equal(failed.ok, false);
    assert.equal(failed.checks.judgmentStatus, 'fail');

    const invalidPath = path.join(project, 'invalid.json');
    writeFileSync(invalidPath, JSON.stringify({
      commitSha: sha,
      verificationManifest: { expectedScenarios: 'not-an-array' },
    }));
    const invalid = verifyPrEvidence({ commitSha: sha, evidencePath: invalidPath });
    assert.equal(invalid.ok, false);
    assert.equal(invalid.checks.manifestValid, false);
    assert.match(invalid.errors.join(' '), /Invalid verification manifest/);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('verifyPrEvidence resolves verification checkpoints by pr_head.headSha and candidate.version', () => {
  const project = makeProject();
  try {
    const prSha = '1'.repeat(40);
    const candidateSha = '2'.repeat(40);

    writeCheckpoint(project, 'verify-pr', {
      schemaVersion: 1,
      runId: 'verify-pr',
      project,
      completed: { g5: { outcome: 'accept' } }, decisions: [{ nodeId: 'g5', outcome: 'accept' }],
      graphId: 'verification',
      inputs: { pr_head: { repository: 'org/repo', pullNumber: 12, headSha: prSha } },
      artifacts: { verification_manifest: { value: passingManifest(prSha) } },
    }, { bom: true });

    writeCheckpoint(project, 'verify-candidate', {
      schemaVersion: 1,
      runId: 'verify-candidate',
      project,
      completed: { g5: { outcome: 'accept' } }, decisions: [{ nodeId: 'g5', outcome: 'accept' }],
      graphId: 'verification',
      inputs: { candidate: { id: 'cand-1', version: candidateSha } },
      artifacts: { verification_manifest: { value: passingManifest(candidateSha) } },
    });

    const prResult = verifyPrEvidence({ project, commitSha: prSha });
    assert.equal(prResult.ok, true);
    assert.equal(prResult.runId, 'verify-pr');
    assert.equal(prResult.checks.source, 'run-checkpoint');

    const candResult = verifyPrEvidence({ project, commitSha: candidateSha, runId: 'verify-candidate' });
    assert.equal(candResult.ok, true);
    assert.equal(candResult.runId, 'verify-candidate');

    const wrongRunId = verifyPrEvidence({ project, commitSha: candidateSha, runId: 'verify-pr' });
    assert.equal(wrongRunId.ok, false);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('computeAdoptionMetric computes exact ratios and handles empty inputs', () => {
  const project = makeProject();
  try {
    assert.deepEqual(computeAdoptionMetric({ project }), {
      total: 0,
      verified: 0,
      ratio: 0,
      details: [],
    });

    const sha1 = 'a1'.repeat(20);
    const sha2 = 'a2'.repeat(20);
    const sha3 = 'a3'.repeat(20);
    const sha4 = 'a4'.repeat(20);

    writeCheckpoint(project, 'run-1', {
      schemaVersion: 1,
      runId: 'run-1',
      project,
      completed: { g5: { outcome: 'accept' } }, decisions: [{ nodeId: 'g5', outcome: 'accept' }],
      graphId: 'verification',
      inputs: { pr_head: { repository: 'org/repo', pullNumber: 1, headSha: sha1 } },
      artifacts: { verification_manifest: { value: passingManifest(sha1) } },
    });
    writeCheckpoint(project, 'run-2', {
      schemaVersion: 1,
      runId: 'run-2',
      project,
      graphId: 'verification',
      inputs: { pr_head: { repository: 'org/repo', pullNumber: 2, headSha: sha2 } },
      artifacts: {
        verification_manifest: {
          value: {
            checkoutSha: sha2,
            expectedScenarios: ['BDD-1'],
            dimensions: [],
            results: [{ scenarioId: 'BDD-1', dimensions: {}, result: 'unverified', evidenceRefs: ['log'] }],
          },
        },
      },
    });
    writeCheckpoint(project, 'impl-ignored', {
      schemaVersion: 1,
      runId: 'impl-ignored',
      project,
      graphId: 'implementation',
      inputs: {},
      artifacts: {},
    });

    const explicit = computeAdoptionMetric({
      project,
      commits: [sha1, sha3],
      mergedPrs: [
        { prNumber: 2, headSha: sha2 },
        { prNumber: 4, headSha: sha4 },
      ],
    });
    assert.equal(explicit.total, 4);
    assert.equal(explicit.verified, 1);
    assert.equal(explicit.ratio, 0.25);

    const discovered = computeAdoptionMetric({ project });
    assert.equal(discovered.total, 2);
    assert.equal(discovered.verified, 1);
    assert.equal(discovered.ratio, 0.5);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('scripts/check-pr-evidence.mjs exits 0 on valid evidence and 1 on failure', () => {
  const project = makeProject();
  try {
    const sha = 'f'.repeat(40);
    const evidencePath = path.join(project, 'bundle.json');
    writeFileSync(evidencePath, JSON.stringify({
      commitSha: sha,
      runId: 'cli-run',
      verificationManifest: passingManifest(sha),
      verificationDecision: { outcome: 'accept', prHead: { headSha: sha } },
    }));

    const okRun = runCli(['--project', project, '--commit', sha, '--evidence', evidencePath, '--run-id', 'cli-run']);
    assert.equal(okRun.status, 0);
    assert.equal(okRun.json.ok, true);

    const failRun = runCli(['--project', project, '--commit', '0'.repeat(40), '--evidence', evidencePath]);
    assert.equal(failRun.status, 1);
    assert.equal(failRun.json.ok, false);

    const missingCommit = runCli(['--project', project]);
    assert.equal(missingCommit.status, 1);
    assert.equal(missingCommit.json.ok, false);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('PR gate requires accepted G5, matching PR coordinates, and current blocking reviews', t => {
  const project = makeProject();
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const headSha = 'c'.repeat(40);
  const repository = 'org/repo', number = 12;
  const manifest = { ...passingManifest(headSha), id: 'manifest', version: '1' };
  const verificationDecision = {
    id: 'verified', version: '1', decisionId: 'g5-1', outcome: 'accept', decidedAt: '2026-12-25T01:00:00Z',
    decidedBy: 'owner', prHead: { repository, pullNumber: number, headSha },
    candidateRefs: [{ artifactId: 'pr:org/repo#12', version: headSha }],
    manifestRef: { artifactId: manifest.id, version: manifest.version },
  };
  const review = { status: 'completed', dimensions: ['security', 'performance', 'logic', 'data-migration', 'tests', 'api-maintainability'], findings: [] };
  const prReviews = { headSha, reviews: Object.fromEntries(
    ['interrogate', 'deep-review', 'edge-cases', 'security-review', 'council'].map(name => [name, review])) };
  const evidencePath = path.join(project, 'reviewed.json');
  const bundle = { graphId: 'verification', runId: 'verify-12', commitSha: headSha,
    verificationManifest: manifest, verificationDecision, prReviews };
  const verify = (evidence, pullNumber = number) => {
    writeFileSync(evidencePath, JSON.stringify(evidence));
    return verifyPrEvidence({ commitSha: headSha, evidencePath, pullRequest: { repository, number: pullNumber } });
  };
  const passing = verify(bundle);
  assert.equal(passing.ok, true, passing.errors.join('; '));
  assert.equal(verify(bundle, 13).ok, false);
  assert.equal(verify({ ...bundle, verificationDecision: undefined }).ok, false);
  assert.equal(verify({ ...bundle, prReviews: { ...prReviews, headSha: 'd'.repeat(40) } }).ok, false);
});

test('adoption resolves numeric merged PRs to their exact heads', t => {
  const project = makeProject();
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const sha = 'e'.repeat(40);
  writeCheckpoint(project, 'verified', { schemaVersion: 1, project, runId: 'verified', graphId: 'verification',
      completed: { g5: { outcome: 'accept' } }, decisions: [{ nodeId: 'g5', outcome: 'accept' }],
    inputs: { pr_head: { pullNumber: 12, headSha: sha } },
    artifacts: { verification_manifest: { value: passingManifest(sha) } } });
  const report = computeAdoptionMetric({ project, mergedPrs: ['12', '13'],
    observeMergedPr: number => ({ merged: number === 12, headSha: sha }) });
  assert.equal(report.verified, 1);
  assert.equal(report.details[0].prNumber, 12);
  assert.equal(report.details[0].commitSha, sha);
});


test('checkpoint evidence requires an accepted G5 decision', t => {
  const project = makeProject();
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const sha = 'f'.repeat(40);
  const base = { schemaVersion: 1, project, runId: 'held', graphId: 'verification',
    inputs: { pr_head: { headSha: sha } }, artifacts: { verification_manifest: { value: passingManifest(sha) } } };
  writeCheckpoint(project, 'held', { ...base, completed: { g5: { outcome: 'hold' } }, decisions: [{ nodeId: 'g5', outcome: 'hold' }] });
  assert.equal(verifyPrEvidence({ project, commitSha: sha, runId: 'held' }).ok, false);
  writeCheckpoint(project, 'held', base);
  assert.equal(verifyPrEvidence({ project, commitSha: sha, runId: 'held' }).ok, false);
});
