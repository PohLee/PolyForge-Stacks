import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function coreModule(path) {
  const root = process.env.PINNED_CORE_ARTIFACT;
  return root ? pathToFileURL(resolve(root, path)).href : new URL('../../Paperclip-PolyForge-Graph/' + path, import.meta.url).href;
}
