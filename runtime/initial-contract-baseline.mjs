import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { validateContractPins } from '../shared/adlc-creative-team/contracts/contract-pins.mjs';
import { isGitObjectId } from '../shared/adlc-creative-team/contracts/git-object-id.mjs';
import {
  parseContractFolder, validateContractDocument, validateContractIndexEntry, validateContractLock,
  validateContractPath, validateSha256Digest,
} from '../shared/adlc/product-method-contracts.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const nonempty = value => typeof value === 'string' && value.trim().length > 0;

function indexedContracts(rows) {
  if (!Array.isArray(rows) || !rows.length) throw new Error('Expected contract entries');
  const entries = new Map();
  for (const row of rows) {
    const { contractId } = validateContractIndexEntry(row);
    const key = contractId.toLowerCase();
    if (entries.has(key)) throw new Error('Duplicate contract ID: ' + contractId);
    entries.set(key, row);
  }
  return entries;
}

function fileDigests(rows) {
  if (!Array.isArray(rows) || !rows.length) throw new Error('Expected baseline file digests');
  const files = new Map();
  for (const { path, sha256 } of rows) {
    validateContractPath(path);
    validateSha256Digest(sha256);
    if (files.has(path)) throw new Error('Duplicate baseline file: ' + path);
    files.set(path, sha256);
  }
  return files;
}

function readBlobs(tree, paths, git) {
  const objects = new Map();
  for (const path of paths) {
    const entry = tree.get(path);
    if (!entry || !['100644', '100755'].includes(entry.mode)) throw new Error('Expected a committed regular file: ' + path);
    objects.set(path, entry.object);
  }
  const batch = git(['cat-file', '--batch'], [...objects.values()].join('\n') + '\n');
  const blobs = new Map();
  let cursor = 0;
  for (const [path, object] of objects) {
    const endOfHeader = batch.indexOf(10, cursor);
    const header = /^([a-f0-9]+) blob (\d+)$/.exec(batch.toString('ascii', cursor, endOfHeader));
    const end = endOfHeader + 1 + Number(header?.[2]);
    if (header?.[1] !== object || batch[end] !== 10) throw new Error('Cannot read committed file: ' + path);
    blobs.set(path, batch.subarray(endOfHeader + 1, end));
    cursor = end + 1;
  }
  return blobs;
}

export function importInitialContractBaseline({ project, commit, root = 'knowledge/contracts', contractId }) {
  validateContractPath(root);
  const git = (args, input) => execFileSync('git', ['--no-replace-objects', ...args], {
    cwd: project, input, windowsHide: true, timeout: 10_000, maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'],
  });
  let resolved;
  if (isGitObjectId(commit)) {
    try { resolved = git(['rev-parse', '--verify', commit + '^{commit}']).toString('ascii').trim(); }
    catch { /* Report invalid and unavailable commits at the same boundary. */ }
  }
  if (!resolved || resolved !== commit) throw new Error('Import requires the exact commit of the owner-reviewed baseline');

  const tree = new Map();
  const listing = git(['ls-tree', '-r', '-z', '--full-tree', commit]).toString('utf8');
  for (const row of listing.split('\0').slice(0, -1)) {
    const tab = row.indexOf('\t');
    const [mode, , object] = row.slice(0, tab).split(' ');
    tree.set(row.slice(tab + 1), { mode, object });
  }
  const manifestPath = root + '/initial-baseline.json';
  const indexPath = root + '/INDEX.json';
  const metadata = readBlobs(tree, [manifestPath, indexPath], git);
  const json = (path, blobs) => JSON.parse(validateContractDocument(path, blobs.get(path)));
  const baseline = json(manifestPath, metadata);
  const { id, revisionId, review } = baseline;
  if (baseline.kind !== 'initial-project-baseline' || ![id, revisionId, review].every(nonempty)) {
    throw new Error('Expected an initial project baseline with owner review provenance');
  }
  const contracts = indexedContracts(baseline.contracts);
  const index = indexedContracts(json(indexPath, metadata));
  const baselineDigest = digest(metadata.get(manifestPath));
  const sources = fileDigests(baseline.sources);
  const files = fileDigests(baseline.files);
  const lockPaths = [...contracts.values()].map(({ folder }) => root + '/' + folder + '/contract.lock.json');
  const blobs = readBlobs(tree, new Set([...sources.keys(), ...files.keys(), ...lockPaths]), git);
  for (const [path, sha256] of [...sources, ...files]) {
    if (digest(blobs.get(path)) !== sha256) throw new Error('Baseline digest mismatch: ' + path);
  }
  const pins = [];
  for (const [key, contract] of contracts) {
    const indexed = index.get(key);
    if (contract.status !== 'active' || indexed?.status !== 'active' ||
        indexed.contractId !== contract.contractId || indexed.folder !== contract.folder) {
      throw new Error('Baseline contract does not match an active index entry: ' + contract.contractId);
    }
    const folder = root + '/' + contract.folder + '/';
    const lockPath = folder + 'contract.lock.json';
    const lock = validateContractLock(json(lockPath, blobs));
    const { type, slug } = parseContractFolder(contract.folder);
    const { approvalManifest } = lock;
    if (lock.contractId !== contract.contractId || lock.epic !== type + '-' + slug || lock.supersedes !== null ||
        approvalManifest.id !== id || approvalManifest.revisionId !== revisionId || approvalManifest.digest !== baselineDigest) {
      throw new Error('Lock does not bind the reviewed baseline: ' + lockPath);
    }
    if (!lock.files.some(file => file.section === 'product')) throw new Error('Baseline contract has no product files: ' + folder);
    const committed = new Set([...tree.keys()].filter(path => path.startsWith(folder)));
    committed.delete(lockPath);
    for (const file of lock.files) {
      const path = folder + file.path;
      if (files.get(path) !== file.digest || !committed.delete(path)) {
        throw new Error('Lock file is missing or differs from the baseline: ' + path);
      }
      validateContractDocument(file.path, blobs.get(path));
    }
    if (committed.size) throw new Error('Lock file list differs from the committed folder: ' + folder);
    pins.push({ contractId: contract.contractId, section: 'product', commit });
  }
  const selected = contractId ? pins.filter(pin => pin.contractId === contractId) : pins;
  if (!selected.length) throw new Error('Unknown baseline contract: ' + contractId);
  const result = { baseline: { id, revisionId, commit }, contract_pins: validateContractPins(selected) };
  if (!contractId) return result;
  const { slug } = parseContractFolder(index.get(contractId.toLowerCase()).folder);
  return { ...result, feature: slug, versioned_requirement: { id: contractId, version: commit } };
}
