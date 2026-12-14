import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isGitObjectId } from '../shared/adlc-creative-team/contracts/git-object-id.mjs';
import {
  validateContractDocument, validateContractLock, validateContractPath,
} from '../shared/adlc/product-method-contracts.mjs';
import {
  assertCheckoutFile, contractGit, fileDigests, indexedContracts, readBaseline, readBlobs,
  readTree, requireContractCommit, selectedContract,
} from './initial-contract-baseline.mjs';
import { hasPaperclipAssignment } from './harness-context.mjs';
import { projectPath, sameProjectPath } from './project-path.mjs';

const kind = 'local-contract-revision';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const text = value => typeof value === 'string' && value.trim().length > 0;
const parse = (path, blobs) => JSON.parse(validateContractDocument(path, blobs.get(path)));

function requireAncestor(git, previous, current, message) {
  if (previous === current) throw new Error(message);
  try { git(['merge-base', '--is-ancestor', previous, current]); }
  catch { throw new Error(message); }
}

function revisionAuthority(project) {
  // Revision approval and run authority are separate. A personal run can stay in harness mode.
  const file = process.env.POLYFORGE_CONTRACT_AUTHORITY ?? process.env.POLYFORGE_AUTHORITY;
  if (!file || !isAbsolute(file)) throw new Error('Set POLYFORGE_CONTRACT_AUTHORITY to a protected absolute owner trust file');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  if (!text(config?.project) || !isAbsolute(config.project) || !sameProjectPath(project, projectPath(config.project)))
    throw new Error('Wrong contract revision authority project');
  return config;
}

function ownerKey(authority, keyId) {
  const matches = Array.isArray(authority.keys) ? authority.keys.filter(key => key?.id === keyId) : [];
  const [key] = matches;
  if (!text(keyId) || matches.length !== 1 || key?.kind !== 'human' ||
      !Array.isArray(key.roles) || !key.roles.includes('human-owner')) {
    throw new Error('Contract revision requires an authorized human-owner key');
  }
  const publicKey = createPublicKey(key.publicKey);
  if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error('Contract revision requires an Ed25519 owner key');
  return publicKey;
}

function signedBytes(root, contractId, revision, keyId) {
  return Buffer.from(JSON.stringify({
    purpose: 'polyforge-local-contract-revision-v1',
    root, contractId, keyId,
    manifestDigest: sha256(revision.blobs.get(revision.manifestPath)),
    lockDigest: sha256(revision.blobs.get(revision.lockPath)),
  }));
}

function activeContract(index, contractId, folder) {
  const entry = index.get(contractId.toLowerCase());
  if (entry?.status !== 'active' || entry.contractId !== contractId || entry.folder !== folder)
    throw new Error('The revised contract must remain active at its reviewed location');
}

function readRevision(git, tree, paths, contractId) {
  const blobs = readBlobs(tree, [paths.manifestPath, paths.indexPath], git);
  const record = parse(paths.manifestPath, blobs);
  if (record?.kind !== kind || record.contractId !== contractId || !text(record.id) || !text(record.summary) ||
      !text(record.revisionId) || !isGitObjectId(record.baselineCommit) ||
      !isGitObjectId(record.supersedes)) {
    throw new Error('Expected a local contract revision with an exact baseline and predecessor commit');
  }
  const sources = fileDigests(record.sources);
  const sourceBlobs = readBlobs(tree, sources.keys(), git);
  for (const [source, expected] of sources) {
    if (sha256(sourceBlobs.get(source)) !== expected) throw new Error('Contract revision review source differs: ' + source);
  }
  return { record, blobs: new Map([...blobs, ...sourceBlobs]), ...paths };
}

function bindContract(git, tree, revision, baseline, contractId) {
  const selected = selectedContract(baseline, contractId);
  const folder = selected.folder;
  activeContract(indexedContracts(parse(revision.indexPath, revision.blobs)), contractId, folder.slice(baseline.root.length + 1, -1));
  if (!isDeepStrictEqual(tree.get(baseline.manifestPath), baseline.tree.get(baseline.manifestPath)))
    throw new Error('A contract revision must preserve the original initial baseline manifest');

  const lockPath = folder + 'contract.lock.json';
  const files = [...tree.keys()].filter(path => path.startsWith(folder));
  const contractBlobs = readBlobs(tree, files, git);
  const candidateLock = parse(lockPath, contractBlobs);
  if (candidateLock?.version === 2) throw new Error('Scoped baselines do not support signed local revisions. Use a scoped amendment.');
  const lock = validateContractLock(candidateLock);
  const originalLock = validateContractLock(parse(lockPath, baseline.blobs));
  const record = revision.record;
  if (lock.contractId !== contractId || lock.epic !== originalLock.epic ||
      lock.backlogItemRef !== originalLock.backlogItemRef || lock.supersedes !== record.supersedes ||
      lock.approvalManifest.id !== record.id || lock.approvalManifest.revisionId !== record.revisionId ||
      lock.approvalManifest.digest !== sha256(revision.blobs.get(revision.manifestPath))) {
    throw new Error('Contract lock does not bind the local revision and its predecessor');
  }
  const remaining = new Set(files);
  remaining.delete(lockPath);
  for (const file of lock.files) {
    const path = folder + file.path;
    if (!remaining.delete(path) || sha256(contractBlobs.get(path)) !== file.digest)
      throw new Error('Contract revision file is missing or differs from the lock: ' + path);
    validateContractDocument(path, contractBlobs.get(path));
  }
  if (remaining.size) throw new Error('Contract revision has files outside its lock: ' + folder);
  if (!lock.files.some(file => file.section === 'product') || !lock.files.some(file => file.section === 'technical'))
    throw new Error('Local implementation revisions require product and technical files');
  return { ...revision, folder, lockPath, lock, slug: selected.slug,
    blobs: new Map([...revision.blobs, ...contractBlobs, [baseline.manifestPath, baseline.metadata.get(baseline.manifestPath)]]) };
}

function inspectRevision({ project, commit, root = 'knowledge/contracts', contractId }, { unsigned = false } = {}) {
  if (hasPaperclipAssignment()) throw new Error('Local contract revisions are unavailable inside an assigned Paperclip task');
  project = projectPath(project);
  validateContractPath(root);
  if (typeof contractId !== 'string' || !/^[A-Z][A-Z0-9]{0,9}-[0-9]{12}$/.test(contractId))
    throw new Error('Local contract revision requires an exact contract ID');
  const git = contractGit(project);
  requireContractCommit(git, commit, 'Local contract revision requires an exact Git commit');
  const directory = root + '/local-revisions/' + contractId;
  const paths = { manifestPath: directory + '/revision.json', approvalPath: directory + '/approval.json', indexPath: root + '/INDEX.json' };

  const tree = readTree(git, commit);
  const candidate = readRevision(git, tree, paths, contractId);
  const base = readBaseline({ project, commit: candidate.record.baselineCommit, root });
  if (base.version === 2) throw new Error('Scoped baselines do not support signed local revisions. Use a scoped amendment.');
  const authority = revisionAuthority(project);
  let revision = bindContract(git, tree, candidate, base, contractId);
  const result = { project, git, tree, root, commit, contractId, base, authority, ...revision };
  let revisionCommit = commit;
  let revisionTree = tree;
  const seenRevisions = new Set();

  // Follow the signed chain back to the immutable initial baseline. Every link
  // moves to a strict Git ancestor and names the immediately prior approval.
  for (;;) {
    if (!unsigned || revisionCommit !== commit) {
      const approval = parse(paths.approvalPath, readBlobs(revisionTree, [paths.approvalPath], git));
      if (!text(approval?.signature) || !verify(null, signedBytes(root, contractId, revision, approval.keyId),
        ownerKey(authority, approval.keyId), Buffer.from(approval.signature, 'base64'))) {
        throw new Error('Invalid owner signature for the local contract revision');
      }
      if (revisionCommit === commit) result.approval = approval;
    }
    const { supersedes, revisionId, id, baselineCommit } = revision.record;
    if (seenRevisions.has(revisionId)) throw new Error('Local contract revision IDs must be distinct');
    seenRevisions.add(revisionId);
    requireContractCommit(git, supersedes, 'Contract revision predecessor must be an exact Git commit');
    requireAncestor(git, supersedes, revisionCommit, 'Contract revision must supersede a Git ancestor');
    const predecessorTree = supersedes === base.commit ? base.tree : readTree(git, supersedes);
    let priorApproval = revisionTree.get(paths.approvalPath);
    if (!unsigned || revisionCommit !== commit) {
      const recordedAt = git(['log', '--first-parent', '-1', '--format=%H', revisionCommit, '--', paths.approvalPath])
        .toString('ascii').trim();
      const parent = git(['rev-parse', '--verify', recordedAt + '^1']).toString('ascii').trim();
      priorApproval = readTree(git, parent).get(paths.approvalPath);
    }
    if (!isDeepStrictEqual(priorApproval, predecessorTree.get(paths.approvalPath)))
      throw new Error('Local revision must supersede the current approved revision');

    if (supersedes === base.commit) break;
    const predecessor = readRevision(git, predecessorTree, paths, contractId);
    if (predecessor.record.id !== id || predecessor.record.baselineCommit !== baselineCommit)
      throw new Error('A local revision must name the preceding revision of the same contract');
    revision = bindContract(git, predecessorTree, predecessor, base, contractId);
    revisionCommit = supersedes;
    revisionTree = predecessorTree;
  }
  return result;
}

export function signLocalContractRevision(options, { keyFile, keyId }) {
  const revision = inspectRevision(options, { unsigned: true });
  const publicKey = ownerKey(revision.authority, keyId);
  const privateKey = createPrivateKey(readFileSync(keyFile));
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('Contract revisions must be signed with Ed25519');
  const message = signedBytes(revision.root, revision.contractId, revision, keyId);
  const signature = sign(null, message, privateKey);
  if (!verify(null, message, publicKey, signature)) throw new Error('Signing key does not match the authorized owner key');
  return { keyId, signature: signature.toString('base64') };
}

function currentCheckout(revision) {
  const { project, git, tree, commit, contractId, base, folder, approvalPath, indexPath, blobs } = revision;
  const headCommit = () => git(['rev-parse', '--verify', 'HEAD^{commit}']).toString('ascii').trim();
  const head = headCommit();
  if (head !== commit) requireAncestor(git, commit, head, 'Reviewed contract revision is not in the checkout history');
  const current = head === commit ? tree : readTree(git, head);
  const index = readBlobs(current, [indexPath], git);
  activeContract(indexedContracts(parse(indexPath, index)), contractId, folder.slice(base.root.length + 1, -1));
  const selectedPaths = source => [...source.keys()].filter(path => path.startsWith(folder));
  const paths = [...blobs.keys()].filter(path => path !== indexPath).concat(approvalPath);
  if (!isDeepStrictEqual(selectedPaths(tree), selectedPaths(current)) ||
      paths.some(path => !isDeepStrictEqual(tree.get(path), current.get(path))))
    throw new Error('Local contract revision drift in the current Git commit: ' + folder);
  const changes = git(['-c', 'core.fsmonitor=false', 'status', '--porcelain=v1', '-z', '--untracked-files=all',
    '--ignored=matching', '--ignore-submodules=none', '--', indexPath, ...paths, folder]);
  if (changes.length) throw new Error('Local contract revision drift in the index or checkout: ' + folder);
  const checkout = realpathSync.native(project);
  const approval = readBlobs(tree, [approvalPath], git);
  for (const path of paths)
    assertCheckoutFile(checkout, path, blobs.get(path) ?? approval.get(path), 'Local contract revision');
  assertCheckoutFile(checkout, indexPath, index.get(indexPath), 'Local contract revision');
  if (head !== headCommit()) throw new Error('Checkout changed during local contract revision verification');
  return head;
}

export function importLocalContractRevision(options) {
  const revision = inspectRevision(options);
  const { contractId, commit, root, slug, record, manifestPath, blobs, approval } = revision;
  const verifiedHead = currentCheckout(revision);
  const reference = { root, commit, id: record.id, revisionId: record.revisionId, baselineCommit: record.baselineCommit,
    supersedes: record.supersedes, digest: sha256(blobs.get(manifestPath)), ownerKeyId: approval.keyId };
  const inputs = {
    feature: slug,
    versioned_requirement: { id: contractId, version: commit },
    contract_pins: ['product', 'technical'].map(section => ({ contractId, section, commit })),
    contract_merge_receipt: { contractId, section: 'technical', mergeCommitSha: commit, supersedes: record.supersedes, source: kind },
    local_contract_revision: reference,
  };
  return { inputs, verified: { ...reference, contractId, source: kind, verifiedHead } };
}

export function verifyLocalContractRevision(project, inputs) {
  const reference = inputs.local_contract_revision;
  if (!text(reference?.root) || !inputs.contract_merge_receipt) throw new Error('Use inputs from import-contract-revision');
  const { inputs: expected, verified } = importLocalContractRevision({
    project, root: reference.root, commit: reference.commit, contractId: inputs.contract_merge_receipt.contractId,
  });
  if (Object.entries(expected).some(([key, value]) => !isDeepStrictEqual(value, inputs[key])))
    throw new Error('Implementation inputs do not match the approved local contract revision');
  return verified;
}
