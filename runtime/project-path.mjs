import { realpathSync } from 'node:fs';
import path from 'node:path';

export function projectPath(project = process.cwd()) {
  const resolved = path.resolve(project);
  if (process.platform !== 'win32') return resolved;
  try {
    return realpathSync.native(resolved);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return resolved;
  }
}

export function sameProjectPath(project, recorded) {
  if (typeof project !== 'string' || typeof recorded !== 'string') return false;
  if (project === recorded) return true;
  return process.platform === 'win32' && path.isAbsolute(project) && path.isAbsolute(recorded) &&
    path.relative(project, recorded) === '' && projectPath(project) === projectPath(recorded);
}
