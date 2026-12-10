import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { parseArgs, isDeepStrictEqual } from 'node:util';
import { validateContractLock, validateContractPath } from '../shared/adlc/product-method-contracts.mjs';
import { isGitObjectId } from '../shared/adlc-creative-team/contracts/git-object-id.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const git = (...args) => execFileSync('git', ['--no-replace-objects', '--literal-pathspecs', ...args],
  { maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
const expect = (condition, reason) => { if (!condition) throw new Error(reason); };
const nonempty = s => typeof s === 'string' && !!s.trim();
const json = bytes => JSON.parse(bytes.toString('utf8'));

function blob(head, path) {
  validateContractPath(path);
  const row = git('ls-tree', '--full-tree', '-z', head, '--', path).toString();
  expect(/^100(?:644|755) blob [0-9a-f]+\t/.test(row), 'Expected regular committed file: ' + path);
  return git('cat-file', 'blob', head + ':' + path);
}

// A candidate helps the new reviewer locate old functional evidence. It grants no workflow disposition.
export function compareRevision({ source, target, ticket, lock, head, evidence }) {
  expect(nonempty(source.run) && nonempty(target.run) && source.run !== target.run && target.events?.length === 0,
    'Use separate source and fresh target ledgers');
  function reviewedPlan(report) {
    expect(nonempty(report.planBase64), 'Export the exact plan with show --revision-input');
    const bytes = Buffer.from(report.planBase64, 'base64');
    expect(sha256(bytes) === report.planSha256, 'Plan digest mismatch');
    return json(bytes);
  }
  const sourcePlan = reviewedPlan(source), targetPlan = reviewedPlan(target);
  expect(isGitObjectId(sourcePlan.baseCommit) && head === targetPlan.baseCommit, 'Compare the base commits bound in the two plans');
  const getTicket = plan => {
    const matches = plan.tickets.filter(t => t.id === ticket);
    expect(matches.length === 1, 'Ticket missing or ambiguous in a ledger');
    return matches[0];
  };
  const { contract_pins: previousPins, ...previous } = getTicket(sourcePlan);
  const { contract_pins: nextPins, ...next } = getTicket(targetPlan);
  expect(isDeepStrictEqual(previous, next), 'Ticket plan or acceptance changed');
  expect(Array.isArray(previous.blockedBy) && !previous.blockedBy.length, 'Dependent tickets require fresh evidence in this pilot');
  expect(!previous.requires?.length && !previous.blockedPrerequisites?.length, 'Shared prerequisites require a fresh check in this pilot');
  const scopePath = validateContractPath(previous.reuseScope);
  const rows = source.events.filter(e => e.ticketId === ticket);
  function one(kind) {
    const matches = rows.filter(e => e.kind === kind);
    expect(matches.length === 1 && Number.isFinite(Date.parse(matches[0].observedAt)), 'Require one dated ' + kind + ' observation');
    return matches[0];
  }
  const green = one('green'), review = one('review'), merge = one('merge');
  const from = green.commit, digest = sha256(evidence);
  expect(green.evidence?.some(e => e.sha256 === digest) && from === merge.commit, 'Evidence differs from the recorded green or merged head');
  expect(nonempty(previous.assignee) && nonempty(green.actor) && nonempty(green.eventId) && nonempty(review.eventId) &&
    nonempty(review.actor) && review.actor !== previous.assignee && review.actor !== green.actor &&
    Date.parse(green.observedAt) <= Date.parse(review.observedAt) && Date.parse(review.observedAt) <= Date.parse(merge.observedAt),
    'Require independent review of the observed green before merge');
  expect(!rows.some(e => e.kind === 'red' && !(Date.parse(e.observedAt) < Date.parse(green.observedAt))), 'Unresolved or undated red observation');
  expect(isGitObjectId(head) && isGitObjectId(from), 'Use exact source and target heads');
  expect(posix.basename(lock) === 'contract.lock.json', 'Supply the contract lock path');
  const readLock = commit => validateContractLock(json(blob(commit, lock)));
  const oldLock = readLock(from), newLock = readLock(head);
  const id = oldLock.contractId;
  expect(id === newLock.contractId && oldLock.epic === newLock.epic && oldLock.backlogItemRef === newLock.backlogItemRef,
    'Changed contract identity or work item');
  function pinFor(pins) {
    const own = pins.filter(p => p.contractId === id);
    const commits = new Set(own.map(p => p.commit));
    expect(own.length && commits.size === 1 && isGitObjectId(own[0].commit), 'Require one exact revision per contract');
    return own[0].commit;
  }
  const oldPin = pinFor(previousPins), newPin = pinFor(nextPins);
  const replacePin = p => p.contractId === id ? { ...p, commit: newPin } : p;
  expect(isDeepStrictEqual(previousPins.map(replacePin), nextPins) && oldPin !== newPin &&
    newLock.supersedes === oldPin, 'Require a direct revision of exactly one pinned contract');
  for (const [a, b] of [[sourcePlan.baseCommit, from], [oldPin, from], [newPin, head], [oldPin, newPin], [from, head]]) {
    for (const c of [a, b]) expect(git('cat-file', '-t', c).toString().trim() === 'commit', 'Expected exact commit object');
    git('merge-base', '--is-ancestor', a, b);
  }
  const folder = posix.dirname(lock);
  const docs = new Set();
  for (const [pin, candidate, record] of [[oldPin, from, oldLock], [newPin, head, newLock]]) {
    expect(blob(pin, lock).equals(blob(candidate, lock)), 'Contract lock differs from its pin');
    for (const file of record.files) {
      const path = folder + '/' + file.path;
      expect(sha256(blob(candidate, path)) === file.digest && sha256(blob(pin, path)) === file.digest, 'Lock digest mismatch: ' + path);
      docs.add(path);
    }
  }
  expect(isDeepStrictEqual(oldLock.files.map(f => f.path).sort(), newLock.files.map(f => f.path).sort()),
    'Contract document set changed');
  const raw = blob(from, scopePath);
  expect(raw.equals(blob(sourcePlan.baseCommit, scopePath)) && raw.equals(blob(head, scopePath)), 'Preregistered evidence scope changed');
  const scope = json(raw);
  expect(scope.kind === 'functional' && scope.ticketId === ticket && scope.contractId === id && nonempty(previous.acceptanceCheck) &&
    scope.acceptanceCheck === previous.acceptanceCheck, 'Require the same functional criterion');
  expect(nonempty(scope.evidenceName) && green.evidence.some(e => e.name === scope.evidenceName && e.sha256 === digest),
    'Require the preregistered evidence filename and digest on the green event');
  const protectedPaths = new Set([scopePath]);
  for (const field of ['contractFiles', 'implementationFiles', 'testFiles', 'environmentFiles']) {
    expect(Array.isArray(scope[field]) && scope[field].length, 'Missing scope: ' + field);
    for (const path of scope[field]) {
      protectedPaths.add(path);
      if (field === 'contractFiles') expect(docs.has(path), 'Unpinned contract input: ' + path);
      expect(blob(from, path).equals(blob(head, path)), 'Changed ' + field + ': ' + path);
    }
  }
  // Unexpected edits invalidate the comparison, including new dependencies, mode changes and deleted files.
  const changed = git('diff', '--no-ext-diff', '--no-renames', '--no-relative', '--ignore-submodules=none',
    '--name-only', '-z', from, head, '--').toString().split('\0').filter(Boolean);
  const allowed = new Set([lock, ...docs]);
  const root = posix.dirname(posix.dirname(posix.dirname(folder)));
  const revisionDir = posix.join(root, 'local-revisions', id);
  const manifestPath = revisionDir + '/revision.json', approvalPath = revisionDir + '/approval.json';
  if (changed.includes(manifestPath) || changed.includes(approvalPath)) {
    const bytes = blob(newPin, manifestPath), manifest = json(bytes);
    expect(sha256(bytes) === newLock.approvalManifest.digest && manifest.kind === 'local-contract-revision' &&
      manifest.contractId === id && manifest.supersedes === oldPin && manifest.id === newLock.approvalManifest.id &&
      manifest.revisionId === newLock.approvalManifest.revisionId, 'Unbound local revision metadata');
    for (const path of changed.filter(p => p === manifestPath || p === approvalPath)) {
      expect(blob(head, path).equals(blob(newPin, path)), 'Revision metadata differs from the new pin');
      allowed.add(path);
    }
  }
  for (const path of changed) expect(allowed.has(path) && !protectedPaths.has(path), 'Unclassified or in-scope Git change: ' + path);
  return { status: 'candidate-for-independent-review', kind: 'functional', sourceRun: source.run, targetRun: target.run,
    ticket, contractId: id, oldPin, newPin, sourceHead: from, targetHead: head, evidenceSha256: digest,
    scopeSha256: sha256(raw), sourcePlanSha256: source.planSha256, targetPlanSha256: target.planSha256,
    sourceEventId: green.eventId, reviewEventId: review.eventId, changedPaths: changed };
}

if (import.meta.main) {
  try {
    const options = Object.fromEntries(['source', 'target', 'ticket', 'lock', 'head', 'evidence'].map(key => [key, { type: 'string' }]));
    const { values } = parseArgs({ options });
    const args = { ...values, source: json(readFileSync(values.source)), target: json(readFileSync(values.target)), evidence: readFileSync(values.evidence) };
    let result;
    try { result = compareRevision(args); }
    catch (error) { result = { status: 'rerun', ticket: values.ticket, reason: error.message }; }
    console.log(JSON.stringify(result, null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
