#!/usr/bin/env node
import { verifyPrEvidence } from '../runtime/pr-evidence-gate.mjs';

function parseArgs(argv) {
  const options = {
    project: process.cwd(),
    commitSha: undefined,
    evidencePath: undefined,
    runId: undefined,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--project') {
      options.project = argv[++i];
    } else if (arg === '--commit') {
      options.commitSha = argv[++i];
    } else if (arg === '--evidence') {
      options.evidencePath = argv[++i];
    } else if (arg === '--run-id') {
      options.runId = argv[++i];
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return options;
}

function usage() {
  return 'Usage: node scripts/check-pr-evidence.mjs --commit <sha> [--project <dir>] [--evidence <file>] [--run-id <id>]';
}

try {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    process.exit(0);
  }
  if (!options.commitSha) {
    const result = {
      ok: false,
      commitSha: null,
      runId: options.runId ?? null,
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
      errors: [`Missing required --commit <sha>. ${usage()}`],
    };
    console.log(JSON.stringify(result, null, 2));
    process.exit(1);
  }

  const result = verifyPrEvidence({
    project: options.project,
    commitSha: options.commitSha,
    evidencePath: options.evidencePath,
    runId: options.runId,
  });
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
} catch (error) {
  console.log(JSON.stringify({
    ok: false,
    commitSha: null,
    runId: null,
    checks: {},
    errors: [error.message],
  }, null, 2));
  process.exit(1);
}
