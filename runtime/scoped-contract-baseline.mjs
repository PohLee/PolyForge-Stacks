import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { canonical } from '../shared/adlc/scheduling/canonical.mjs';
import { parseContractFolder, validateContractDocument, validateContractIndexEntry,
  validateContractLock, validateContractPath } from '../shared/adlc/product-method-contracts.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const parse = (path, blobs) => JSON.parse(validateContractDocument(path, blobs.get(path)));
function list(value, label) {
  if (!Array.isArray(value)) throw new Error(label + ' must be an array');
  return value;
}

function unique(values, label) {
  if (new Set(values.map(v => v.toLowerCase())).size !== values.length) throw new Error('Duplicate ' + label);
  return values;
}
const paths = (value, label) => unique(list(value, label).map(path => validateContractPath(path)), label);
function scopedEntries(rows, selected) {
  const entries = new Map();
  for (const row of list(rows, 'contract entries')) {
    if (!selected) validateContractIndexEntry(row);
    if (typeof row?.contractId !== 'string') continue;
    const key = row.contractId.toLowerCase();
    if (entries.has(key) && !selected) throw new Error('Duplicate contract ID: ' + row.contractId);
    if (entries.has(key)) entries.set(key, null);
    else entries.set(key, row);
  }
  if (!entries.size) throw new Error('Expected contract entries');
  return entries;
}

function setup(context, manifest, indexRows, contractId) {
  if (manifest.kind !== 'initial-project-baseline' || manifest.version !== 2 ||
      ![manifest.id, manifest.revisionId].every(v => typeof v === 'string' && v.trim()))
    throw new Error('Expected a version 2 initial project baseline');
  const contracts = scopedEntries(manifest.contracts, contractId);
  const index = scopedEntries(indexRows, contractId);
  const sources = paths(manifest.sources, 'sources');
  if (sources.some(path => path.endsWith('/contract.lock.json'))) throw new Error('Sources cannot include contract locks');
  return { ...context, manifest, contracts, index, sources };
}

function declaration(ctx, id) {
  const entry = ctx.contracts.get(id.toLowerCase()), indexed = ctx.index.get(id.toLowerCase());
  if (!entry || entry.contractId !== id || entry.status !== 'active' || indexed?.status !== 'active' ||
      indexed.contractId !== id || indexed.folder !== entry.folder) throw new Error('Missing or inactive baseline dependency: ' + id);
  validateContractIndexEntry(entry);
  validateContractIndexEntry(indexed);
  if (typeof entry.backlogItemRef !== 'string' || !entry.backlogItemRef.trim()) throw new Error('Missing backlogItemRef: ' + id);
  const dependencies = unique(list(entry.dependencies, 'dependencies').map(dep => {
    if (typeof dep !== 'string' || !/^[A-Z][A-Z0-9]{0,9}-[0-9]{12}$/.test(dep)) throw new Error('Invalid dependency: ' + dep);
    return dep;
  }), 'dependencies');
  const shared = paths(entry.shared, 'shared files');
  if (shared.some(path => path.endsWith('/contract.lock.json'))) throw new Error('Shared files cannot include contract locks');
  return { entry, dependencies, shared };
}

function closure(ctx, selected) {
  const seen = new Set(), visiting = new Set(), result = [];
  function visit(id) {
    if (visiting.has(id)) throw new Error('Cyclic contract dependency: ' + id);
    if (seen.has(id)) return;
    visiting.add(id);
    const d = declaration(ctx, id);
    for (const dependency of d.dependencies) visit(dependency);
    visiting.delete(id);
    seen.add(id);
    result.push(id);
  }
  for (const id of selected) visit(id);
  return result;
}

function checkDocument(path, bytes) {
  // Design assets may also live under product/<feature>/design/.
  if (/(^|\/)design\/.*\.png$/i.test(path)) {
    if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a')
      throw new Error('Invalid PNG design asset: ' + path);
    return;
  }
  validateContractDocument(path, bytes);
}

function expectedLock(ctx, id, readFiles) {
  const { entry, dependencies, shared } = declaration(ctx, id);
  const folder = ctx.root + '/' + entry.folder + '/', lockPath = folder + 'contract.lock.json';
  const documentPaths = [...ctx.tree.keys()].filter(path => path.startsWith(folder) && path !== lockPath).sort();
  unique(documentPaths, 'contract file paths');
  if (!documentPaths.length) throw new Error('Baseline contract has no files: ' + id);
  const all = readFiles(new Set([...documentPaths, ...shared]));
  const files = documentPaths.map(path => {
    const relative = path.slice(folder.length), section = relative.split('/')[0];
    validateContractPath(relative);
    if (!['product', 'design', 'technical'].includes(section) || !relative.includes('/')) throw new Error('Invalid section path: ' + relative);
    checkDocument(relative, all.get(path));
    return { path: relative, section, digest: hash(all.get(path)) };
  });
  if (!files.some(file => file.section === 'product')) throw new Error('Baseline contract has no product files: ' + folder);
  const { type, slug } = parseContractFolder(entry.folder);
  const lock = validateContractLock({
    version: 2, contractId: id, epic: type + '-' + slug, backlogItemRef: entry.backlogItemRef,
    supersedes: null, dependencies, shared: shared.map(path => ({ path, digest: hash(all.get(path)) })), files,
  }, { allowScoped: true });
  return { lockPath, folder, slug, all, lock };
}

export function scopedBaseline(context, manifest, indexRows, contractId, generate, readFiles) {
  const ctx = setup(context, manifest, indexRows, contractId);
  const selected = contractId ? [contractId] : [...ctx.contracts.values()].map(entry => entry.contractId);
  const contractIds = closure(ctx, selected);
  if (generate) {
    const locks = selected.map(id => {
      const { lockPath, lock } = expectedLock(ctx, id, readFiles);
      return { path: lockPath, content: JSON.stringify(lock, null, 2) + '\n' };
    });
    return { commit: ctx.commit, locks };
  }
  if (!contractId) for (const entry of ctx.index.values()) {
    if (entry.status === 'active' && !ctx.contracts.has(entry.contractId.toLowerCase()))
      throw new Error('Active index entry omitted from baseline: ' + entry.contractId);
  }
  const inspected = new Map(), blobs = ctx.sources.length ? readFiles(ctx.sources) : new Map();
  for (const id of contractIds) {
    const expected = expectedLock(ctx, id, readFiles);
    const lockBlob = readFiles([expected.lockPath]);
    const actual = parse(expected.lockPath, lockBlob);
    if (!isDeepStrictEqual(actual, expected.lock)) throw new Error('Scoped contract lock differs from committed files or declarations: ' + expected.lockPath);
    for (const [path, bytes] of [...expected.all, ...lockBlob]) blobs.set(path, bytes);
    inspected.set(id, { slug: expected.slug, folder: expected.folder,
      paths: [...ctx.tree.keys()].filter(path => path.startsWith(expected.folder)),
      hasTechnical: expected.lock.files.some(file => file.section === 'technical') });
  }
  const scope = { id: ctx.manifest.id, contractIds,
    declarations: contractIds.map(id => declaration(ctx, id).entry), sources: ctx.sources,
    files: [...blobs].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([path, bytes]) => ({ path, digest: hash(bytes) })) };
  return { ...ctx, id: ctx.manifest.id, revisionId: ctx.manifest.revisionId, version: 2,
    contractIds, baselineDigest: hash(canonical(scope)), inspected, blobs };
}
