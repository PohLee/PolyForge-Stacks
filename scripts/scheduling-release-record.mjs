import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { verifyHostReleaseRecord } from './host-release-evidence.mjs';

// A release is ready only when each scenario has one passing record from each host
// and the independently normalized traces agree. Missing evidence stays visible.
export function aggregateSchedulingRelease(records, authority) {
  return aggregateRelease(records, [['F', 27]], authority);
}
export function aggregateDeliveryRelease(records, authority) {
  return aggregateRelease(records, [['F', 27], ['R', 26], ['E', 12]], authority);
}
function aggregateRelease(records, groups, authority) {
  if (!Array.isArray(records)) throw new TypeError('Expected an array of result records');
  const mismatches = [];
  const digest = /^sha256:[a-f0-9]{64}$/;
  const scenarios = groups.flatMap(([prefix, count]) => Array.from({ length: count }, (_, i) => `${prefix}${String(i + 1).padStart(2, '0')}`));
  const hosts = ['portable', 'graph'];
  for (const record of records) {
    if (!scenarios.includes(record?.scenario) || !hosts.includes(record?.host)) {
      mismatches.push({ scenario: record?.scenario ?? null, host: record?.host ?? null, reason: 'unexpected_record' });
    }
  }
  for (const scenario of scenarios) {
    const pair = [];
    const producers = [];
    for (const host of hosts) {
      const matches = records.filter(record => record?.scenario === scenario && record?.host === host);
      if (matches.length !== 1) {
        mismatches.push({ scenario, host, reason: matches.length ? 'duplicate_record' : 'missing_record' });
        continue;
      }
      const record = matches[0];
      if (record.observed !== 'pass' || !digest.test(record.normalizedTraceDigest ?? '') ||
          !digest.test(record.definitionDigest ?? '') || !record.stacksCommit || !record.hostBuild ||
          !record.rawEvidence || !record.capabilities || typeof record.capabilities !== 'object' || Array.isArray(record.capabilities)) {
        mismatches.push({ scenario, host, reason: 'invalid_or_failed_record' });
      }
      const verification = verifyHostReleaseRecord(record, authority);
      if (!verification.valid) mismatches.push({ scenario, host, reason: verification.reason });
      else producers.push(verification);
      pair.push(record);
    }
    if (pair.length === 2 && (pair[0].normalizedTraceDigest !== pair[1].normalizedTraceDigest ||
        pair[0].definitionDigest !== pair[1].definitionDigest || pair[0].stacksCommit !== pair[1].stacksCommit)) {
      mismatches.push({ scenario, reason: 'host_mismatch' });
    }
    if (producers.length === 2 && (producers[0].producerId === producers[1].producerId ||
        producers[0].instanceId === producers[1].instanceId || producers[0].keyFingerprint === producers[1].keyFingerprint)) {
      mismatches.push({ scenario, reason: 'host_producers_not_independent' });
    }
  }
  const releases = new Set(records.filter(record => scenarios.includes(record?.scenario) && hosts.includes(record?.host))
    .map(record => JSON.stringify([record.stacksCommit, record.definitionDigest])));
  if (releases.size > 1) mismatches.push({ reason: 'mixed_release' });
  return { status: mismatches.length ? 'blocked' : 'ready', records, mismatches };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const [input, output] = process.argv.slice(2);
    if (!input || !output || process.argv.length !== 4) throw new Error('Usage: scheduling-release-record.mjs INPUT.json OUTPUT.json');
    const result = aggregateSchedulingRelease(JSON.parse(readFileSync(input, 'utf8')));
    writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`, { flag: 'wx' });
    if (result.status !== 'ready') process.exitCode = 1;
  } catch (error) {
    console.error(`Scheduling release: ${error.message}`);
    process.exitCode = 1;
  }
}
