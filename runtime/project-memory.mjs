import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { parseContractFolder } from '../shared/adlc/product-method-contracts.mjs';

const contractDirectories = ['contract', 'contracts'];
const directories = ['intents', ...contractDirectories];
const maxSources = 12;
const maxBytes = 16 * 1024;
const maxSourceBytes = 4 * 1024;

const words = (value) => value.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join('-') ?? '';

export function readProjectMemory(project, featureInput) {
  const feature = typeof featureInput === 'string' ? featureInput.trim() || null : null;
  const scope = words(feature ?? '');
  const root = realpathSync.native(project);
  const knowledge = path.join(root, 'knowledge');
  const scoped = [];
  const shared = [];
  const result = { feature, sources: [], incomplete: false };
  const relative = (file) => path.relative(root, file).split(path.sep).join('/');

  function matchesFeature(file) {
    const [, directory, ...parts] = relative(file).split('/');
    const name = parts.pop();
    if ([...parts, path.basename(name, path.extname(name))].some((part) => words(part) === scope)) return true;
    if (!contractDirectories.includes(directory) || parts.length < 3) return false;
    try {
      return parseContractFolder(parts.slice(0, 3).join('/')).slug === scope;
    } catch {
      const [year, month, folder] = parts;
      const legacy = /^(\d{2})(\d{2})(\d{2})_(.+)_\d+$/.exec(folder);
      if (!legacy || !/^\d{4}$/.test(year) || year.slice(2) !== legacy[1] || month !== legacy[2]) return false;
      const date = `${year}-${month}-${legacy[3]}`;
      const timestamp = Date.parse(date);
      return Number.isFinite(timestamp) && new Date(timestamp).toISOString().startsWith(date + 'T') &&
        words(legacy[4]) === scope;
    }
  }

  function discover(directory, topLevel) {
    let entries;
    try {
      if (realpathSync.native(directory) !== directory) {
        result.incomplete = true;
        return;
      }
      entries = readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      if (error.code !== 'ENOENT' || !topLevel) result.incomplete = true;
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      if (entry.name.startsWith('.')) continue;
      const file = path.join(directory, entry.name);
      if (entry.isDirectory() && scope) discover(file, false);
      if (!entry.isFile() || !/\.(?:md|json|feature)$/i.test(entry.name)) continue;
      if (scope && matchesFeature(file)) scoped.push(file);
      else if (topLevel) shared.push(file);
    }
  }

  for (const name of directories) discover(path.join(knowledge, name), true);

  let remaining = maxBytes;
  for (const file of [...scoped, ...shared]) {
    if (result.sources.length === maxSources || remaining === 0) {
      result.incomplete = true;
      break;
    }
    try {
      if (realpathSync.native(file) !== file) {
        result.incomplete = true;
        continue;
      }
      const limit = Math.min(remaining, maxSourceBytes);
      const buffer = readExcerpt(file, limit + 1);
      if (!buffer?.length) continue;
      const truncated = buffer.length > limit;
      const bytes = truncated ? buffer.subarray(0, -1) : buffer;
      const content = truncated ? new StringDecoder('utf8').write(bytes) : bytes.toString('utf8');
      const digest = truncated ? null : `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
      result.sources.push({ path: relative(file), content, digest, truncated });
      remaining -= bytes.length;
      result.incomplete ||= truncated;
    } catch {
      result.incomplete = true;
    }
  }
  return result;
}

function readExcerpt(file, limit) {
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    if (!fstatSync(fd).isFile()) return null;
    const buffer = Buffer.alloc(limit);
    let size = 0;
    while (size < limit) {
      const read = readSync(fd, buffer, size, limit - size, null);
      if (read === 0) break;
      size += read;
    }
    return buffer.subarray(0, size);
  } finally {
    closeSync(fd);
  }
}
