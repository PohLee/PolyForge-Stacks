import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { scopedBaseline } from './scoped-contract-baseline.mjs';
import { validateContractPins } from '../shared/adlc-creative-team/contracts/contract-pins.mjs';
import { isGitObjectId } from '../shared/adlc-creative-team/contracts/git-object-id.mjs';
import {
  parseContractFolder, validateContractDocument, validateContractIndexEntry, validateContractLock,
  validateContractPath, validateSha256Digest,
} from '../shared/adlc/product-method-contracts.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const normalizedText = bytes => utf8.decode(bytes).replaceAll('\r\n', '\n');

export function indexedContracts(rows) {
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

export function fileDigests(rows) {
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

export function readBlobs(tree, paths, git) {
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

export function readTree(git, commit) {
  const tree = new Map();
  const listing = git(['ls-tree', '-r', '-z', '--full-tree', commit]).toString('utf8');
  for (const row of listing.split('\0').slice(0, -1)) {
    const tab = row.indexOf('\t');
    const [mode, , object] = row.slice(0, tab).split(' ');
    tree.set(row.slice(tab + 1), { mode, object });
  }
  return tree;
}

const json = (path, blobs) => JSON.parse(validateContractDocument(path, blobs.get(path)));

export function verifyReadinessInventory(project, snapshot) {
  const git = contractGit(project);
  requireContractCommit(git, snapshot.baseCommit, 'Project readiness requires an exact commit');
  const tree = readTree(git, snapshot.baseCommit);
  const proofs = [snapshot.catalog, ...snapshot.entries.flatMap(entry => entry.evidence)];
  const blobs = readBlobs(tree, new Set(proofs.map(proof => proof.path)), git);
  for (const proof of proofs) if (digest(blobs.get(proof.path)) !== proof.sha256)
    throw new Error('Project readiness evidence differs from Git: ' + proof.path);
  if (!isDeepStrictEqual(JSON.parse(blobs.get(snapshot.catalog.path)).entries, snapshot.entries))
    throw new Error('Project readiness differs from the committed catalog');
}

export function contractGit(project) {
  return (args, input) => execFileSync('git', ['--no-replace-objects', '--literal-pathspecs', ...args], {
    cwd: project, input, windowsHide: true, timeout: 10_000, maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'],
  });
}

export function requireContractCommit(git, commit, message) {
  let resolved;
  if (isGitObjectId(commit)) {
    try { resolved = git(['rev-parse', '--verify', commit + '^{commit}']).toString('ascii').trim(); }
    catch { /* Report invalid and unavailable commits at the same boundary. */ }
  }
  if (!resolved || resolved !== commit) throw new Error(message);
}

export function hasScopedProductPin(project, pins) {
  if (!Array.isArray(pins)) return false;
  const byCommit = new Map();
  for (const pin of pins) {
    if (pin?.section !== 'product' || !isGitObjectId(pin.commit) || typeof pin.contractId !== 'string') continue;
    if (!byCommit.has(pin.commit)) byCommit.set(pin.commit, new Set());
    byCommit.get(pin.commit).add(pin.contractId.toLowerCase());
  }
  const git = contractGit(project);
  for (const [commit, contractIds] of byCommit) {
    try {
      requireContractCommit(git, commit, 'Product pin is not a local commit');
    } catch {
      // Legacy or hosted pins can refer to objects outside the local checkout.
      continue;
    }
    const tree = readTree(git, commit);
    const manifests = [...tree.keys()].filter(path => /(^|\/)initial-baseline\.json$/.test(path) &&
      ['100644', '100755'].includes(tree.get(path).mode));
    if (!manifests.length) continue;
    for (const bytes of readBlobs(tree, manifests, git).values()) {
      let record;
      try { record = JSON.parse(bytes); }
      catch { continue; }
      if (record?.kind === 'initial-project-baseline' && record.version === 2 &&
          Array.isArray(record.contracts) && record.contracts.some(entry =>
            typeof entry?.contractId === 'string' && contractIds.has(entry.contractId.toLowerCase())))
        return true;
    }
  }
  return false;
}

export function generateScopedContractLocks({ project, commit, root = 'knowledge/contracts', contractId } = {}) {
  return readBaseline({ project, commit, root, contractId, generate: true });
}

export function readBaseline({ project, commit, root, contractId, generate = false }) {
  validateContractPath(root);
  const git = contractGit(project);
  requireContractCommit(git, commit, 'Import requires the exact commit of the owner-reviewed baseline');

  const tree = readTree(git, commit);
  const manifestPath = root + '/initial-baseline.json';
  const indexPath = root + '/INDEX.json';
  const metadata = readBlobs(tree, [manifestPath, indexPath], git);
  const baseline = json(manifestPath, metadata);
  if (baseline.version === 2) {
    const context = { git, tree, commit, root, manifestPath, indexPath, metadata };
    return scopedBaseline(context, baseline, json(indexPath, metadata), contractId, generate,
      paths => readBlobs(tree, paths, git));
  }
  if (generate) throw new Error('Lock generation requires a version 2 baseline');
  if (baseline.version !== undefined && baseline.version !== 1) throw new Error('Unsupported baseline version');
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
  const inspected = new Map();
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
    const paths = [...tree.keys()].filter(path => path.startsWith(folder));
    const committed = new Set(paths);
    committed.delete(lockPath);
    for (const file of lock.files) {
      const path = folder + file.path;
      if (files.get(path) !== file.digest || !committed.delete(path)) {
        throw new Error('Lock file is missing or differs from the baseline: ' + path);
      }
      validateContractDocument(file.path, blobs.get(path));
    }
    if (committed.size) throw new Error('Lock file list differs from the committed folder: ' + folder);
    inspected.set(contract.contractId, { slug, folder, paths, hasTechnical: lock.files.some(file => file.section === 'technical') });
  }
  return { git, tree, root, id, revisionId, commit, baselineDigest, manifestPath, indexPath, metadata, blobs, inspected };
}

const productPin = (contractId, commit) => ({ contractId, section: 'product', commit });

export function selectedContract(baseline, contractId) {
  const contract = baseline.inspected.get(contractId);
  if (!contract) throw new Error('Unknown baseline contract: ' + contractId);
  return contract;
}

function implementationInputs(baseline, contractId) {
  const { slug, hasTechnical } = selectedContract(baseline, contractId);
  if (!hasTechnical) throw new Error('Initial baseline contract has no approved technical files: ' + contractId);
  const { id, revisionId, commit, baselineDigest, root } = baseline;
  const technical = { contractId, section: 'technical', commit };
  return {
    feature: slug,
    versioned_requirement: { id: contractId, version: commit },
    contract_pins: [productPin(contractId, commit), technical],
    initial_contract_baseline: { id, revisionId, commit, digest: baselineDigest, root,
      ...(baseline.version === 2 && { version: 2, contractIds: baseline.contractIds }) },
    // The graph uses this input to identify the technical revision. This binding comes from the local Git baseline.
    contract_merge_receipt: { contractId, section: 'technical', mergeCommitSha: commit, supersedes: null, source: 'initial-project-baseline' },
  };
}

export function importInitialContractBaseline({ project, commit, root = 'knowledge/contracts', contractId, target }) {
  if (target !== undefined && target !== 'implementation') throw new Error('import-baseline --for must be implementation');
  if (target && !contractId) throw new Error('Implementation import requires --contract');
  const baseline = readBaseline({ project, commit, root, contractId });
  if (target) return implementationInputs(baseline, contractId);

  return productInputs(baseline, contractId);
}

function productInputs(baseline, contractId) {
  const { id, revisionId, inspected, commit, root } = baseline;
  const selected = contractId ? [contractId] : [...inspected.keys()];
  const result = { baseline: { id, revisionId, commit }, contract_pins: validateContractPins(selected.map(id => productPin(id, commit))),
    ...(baseline.version === 2 && contractId && { initial_contract_baseline: { id, revisionId, commit, digest: baseline.baselineDigest,
      root, version: 2, contractIds: baseline.contractIds } }) };
  if (!contractId) return result;
  const { slug } = selectedContract(baseline, contractId);
  return { ...result, feature: slug, versioned_requirement: { id: contractId, version: commit } };
}

export function assertCheckoutFile(root, path, expected, label = 'Initial contract baseline') {
  const file = join(root, path);
  try {
    const info = lstatSync(file);
    if (info.isFile() && info.size <= expected.length * 2 && realpathSync.native(file) === file) {
      const bytes = readFileSync(file);
      if (bytes.equals(expected) || normalizedText(bytes) === normalizedText(expected)) return;
    }
  } catch {
    // A missing, linked, or unreadable file cannot be bound to the reviewed checkout.
  }
  throw new Error(label + ' drift in checkout: ' + path);
}

function verifyScopedCheckout(project, baseline, contractId) {
  const { git, commit, root, indexPath, manifestPath, blobs, contractIds } = baseline;
  const currentHead = () => git(['rev-parse', '--verify', 'HEAD^{commit}']).toString('ascii').trim();
  const head = currentHead();
  try { git(['merge-base', '--is-ancestor', commit, head]); }
  catch { throw new Error('The reviewed baseline commit is not in the current checkout history. Use a checkout containing the reviewed commit.'); }
  const current = head === commit ? baseline : readBaseline({ project, commit: head, root, contractId });
  if (current.version !== 2 || current.baselineDigest !== baseline.baselineDigest) throw new Error('Scoped initial contract baseline drift in the current Git commit');
  const checkout = realpathSync.native(project);
  // Metadata can contain unrelated contracts. Compare only the declarations that govern this scope.
  const readCheckoutJson = path => {
    const file = join(checkout, path);
    if (!lstatSync(file).isFile() || realpathSync.native(file) !== file) throw new Error('Invalid baseline metadata checkout: ' + path);
    return JSON.parse(validateContractDocument(path, readFileSync(file)));
  };
  const checkMetadata = (manifest, indexRows) => {
    const selectedRows = rows => {
      if (!Array.isArray(rows)) throw new Error('Invalid scoped contract metadata');
      return indexedContracts(rows.filter(row => typeof row?.contractId === 'string' &&
        contractIds.some(id => id.toLowerCase() === row.contractId.toLowerCase())));
    };
    const index = selectedRows(indexRows), entries = selectedRows(manifest.contracts);
    if (manifest.kind !== current.manifest.kind || manifest.version !== 2 || manifest.id !== current.id ||
        !isDeepStrictEqual(manifest.sources, current.sources) ||
        contractIds.some(id => !isDeepStrictEqual(entries.get(id.toLowerCase()), current.contracts.get(id.toLowerCase())) ||
          !isDeepStrictEqual(index.get(id.toLowerCase()), current.index.get(id.toLowerCase()))))
      throw new Error('Scoped initial contract baseline metadata drift in checkout or index');
  };
  checkMetadata(readCheckoutJson(manifestPath), readCheckoutJson(indexPath));
  checkMetadata(JSON.parse(git(['show', ':' + manifestPath])), JSON.parse(git(['show', ':' + indexPath])));
  const folders = contractIds.map(id => baseline.inspected.get(id).folder);
  const shared = [...blobs.keys()].filter(path => !folders.some(folder => path.startsWith(folder)));
  const relevant = [...folders, ...shared];
  const changes = git(['-c', 'core.fsmonitor=false', 'status', '--porcelain=v1', '-z', '--untracked-files=all',
    '--ignored=matching', '--ignore-submodules=none', '--', ...relevant]);
  if (changes.length) throw new Error('Scoped initial contract baseline drift in the index or checkout');
  for (const [path, bytes] of blobs) assertCheckoutFile(checkout, path, bytes);
  if (head !== currentHead()) throw new Error('Checkout changed during initial baseline verification');
  return { id: baseline.id, revisionId: baseline.revisionId, commit, digest: baseline.baselineDigest, root,
    version: 2, contractIds, contractId, source: 'initial-project-baseline', verifiedHead: head };
}

export function verifyScopedProductBaseline(project, inputs) {
  const reference = inputs.initial_contract_baseline;
  if (reference?.version !== 2 || typeof reference.root !== 'string' || !Array.isArray(inputs.contract_pins) || inputs.contract_pins.length !== 1 ||
      inputs.contract_pins[0].section !== 'product') throw new Error('Expected scoped product baseline inputs');
  const contractId = inputs.contract_pins[0].contractId;
  const baseline = readBaseline({ project, commit: reference.commit, root: reference.root, contractId });
  const expected = productInputs(baseline, contractId);
  for (const key of ['initial_contract_baseline', 'contract_pins', 'feature', 'versioned_requirement'])
    if (!isDeepStrictEqual(inputs[key], expected[key])) throw new Error('Product inputs do not match the reviewed baseline');
  return verifyScopedCheckout(project, baseline, contractId);
}

export function verifyInitialImplementationBaseline(project, inputs) {
  const { initial_contract_baseline: reference, contract_merge_receipt: receipt } = inputs;
  if (!reference || !receipt || typeof reference.root !== 'string') {
    throw new Error('Local implementation requires inputs from import-baseline --for implementation');
  }
  const { commit, root } = reference;
  const baseline = readBaseline({ project, commit, root, contractId: receipt.contractId });
  const expected = implementationInputs(baseline, receipt.contractId);
  if (Object.entries(expected).some(([key, value]) => !isDeepStrictEqual(inputs[key], value))) {
    throw new Error('Implementation inputs do not match the reviewed baseline');
  }
  if (baseline.version === 2) return verifyScopedCheckout(project, baseline, receipt.contractId);

  const { git, tree, manifestPath, indexPath, metadata, blobs } = baseline;
  const { paths, folder } = selectedContract(baseline, receipt.contractId);
  const currentHead = () => git(['rev-parse', '--verify', 'HEAD^{commit}']).toString('ascii').trim();
  const head = currentHead();
  try { git(['merge-base', '--is-ancestor', commit, head]); }
  catch { throw new Error('The reviewed baseline commit is not in the current checkout history'); }

  const current = readTree(git, head);
  const currentIndex = readBlobs(current, [indexPath], git);
  const entry = indexedContracts(json(indexPath, currentIndex)).get(receipt.contractId.toLowerCase());
  if (entry?.status !== 'active' || entry.contractId !== receipt.contractId || root + '/' + entry.folder + '/' !== folder) {
    throw new Error('The baseline contract is no longer active at its reviewed location');
  }
  const currentPaths = [...current.keys()].filter(path => path.startsWith(folder));
  if (!isDeepStrictEqual(currentPaths, paths) ||
      [manifestPath, ...paths].some(path => !isDeepStrictEqual(current.get(path), tree.get(path)))) {
    throw new Error('Initial contract baseline drift in the current Git commit: ' + folder);
  }
  const changes = git(['-c', 'core.fsmonitor=false', 'status', '--porcelain=v1', '-z', '--untracked-files=all',
    '--ignored=matching', '--ignore-submodules=none', '--', indexPath, manifestPath, folder]);
  if (changes.length) throw new Error('Initial contract baseline drift in the index or checkout: ' + folder);
  const checkout = realpathSync.native(project);
  assertCheckoutFile(checkout, manifestPath, metadata.get(manifestPath));
  assertCheckoutFile(checkout, indexPath, currentIndex.get(indexPath));
  for (const path of paths) assertCheckoutFile(checkout, path, blobs.get(path));
  if (head !== currentHead()) throw new Error('Checkout changed during initial baseline verification');
  return { ...reference, contractId: receipt.contractId, source: 'initial-project-baseline', verifiedHead: head };
}
