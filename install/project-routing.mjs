import { createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { sameProjectPath } from '../runtime/project-path.mjs';

const modes = ['manual', 'assisted', 'autonomous'];
export const routingFile = '.agents/polyforge/routing.json';

export function checkedMode(value) {
  if (!modes.includes(value)) throw Error('Choose a routing mode: ' + modes.join(', '));
  return value;
}

const stripBom = (text) => text.replace(/^\uFEFF/, '');

export function savedMode(file) {
  try {
    return checkedMode(JSON.parse(stripBom(readFileSync(file, 'utf8')))?.defaultMode);
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

function assistedReadiness(project, stacks) {
  const file = process.env.POLYFORGE_AUTHORITY;
  if (!file || !path.isAbsolute(file)) return 'Assisted routing needs an absolute POLYFORGE_AUTHORITY path.';
  let config;
  try {
    config = JSON.parse(stripBom(readFileSync(file, 'utf8')));
  } catch {
    return 'The authority configuration could not be read.';
  }
  const starter = config?.starter;
  if (!sameProjectPath(project, config?.project) || !starter?.id || !Array.isArray(starter.modes) ||
      !starter.modes.includes('assisted') || !Array.isArray(starter.roles))
    return 'Assisted routing needs a project-bound starter with an assisted grant.';
  const keys = (Array.isArray(config.keys) ? config.keys : []).filter(key => {
    if (!key?.id || !Array.isArray(key.roles) || typeof key.publicKey !== 'string') return false;
    try { return createPublicKey(key.publicKey).asymmetricKeyType === 'ed25519'; } catch { return false; }
  });
  const has = (kind, role) => keys.some(key => key.kind === kind && key.roles.includes(role));
  for (const stack of stacks) {
    const definition = JSON.parse(stripBom(readFileSync(new URL('../dist/portable/' + stack + '/definition.json', import.meta.url), 'utf8')));
    const entry = stack === 'adlc' ? 'implementation' : 'creative-intake';
    if (!definition.graphStartRoles[entry].some(role => starter.roles.includes(role)))
      return 'The starter needs a permitted role for ' + entry + '.';
    if (stack === 'adlc') {
      if (!has('agent', 'cto-caio') || !has('agent', 'principal-engineer') || !has('attestor', 'evidence-attestor'))
        return 'Reviewed implementation baselines need CTO, Principal Engineer and evidence-attestor signing roles.';
    } else if (!has('agent', 'head-of-design')) return 'Creative routing needs a Head of Design signer.';
  }
  return null;
}

export async function initialRouting(project, stacks, requested, preview) {
  const file = path.join(project, routingFile);
  const existing = savedMode(file);
  if (existing) {
    if (requested && requested !== existing) throw Error('Existing routing.json sets ' + existing + '. Edit the project file to change it.');
    return { defaultMode: existing };
  }
  const signed = Object.hasOwn(process.env, 'POLYFORGE_AUTHORITY');
  const reason = signed ? assistedReadiness(project, stacks) : null;
  const recommendedMode = signed && !reason ? 'assisted' : 'manual';
  const guidance = [signed ? reason ?? 'The project has an assisted start grant and signing roles.'
    : 'Personal harness runs support manual, assisted and autonomous modes without an operator trust file.',
    stacks.includes('adlc') ? 'In manual implementation, the owner confirms the spike plan and the report separately.'
      : 'In manual mode the owner confirms human decisions and governed reviews.'];
  if (reason) guidance.push('Unset POLYFORGE_AUTHORITY to use harness approval. Signed runs need a grant for the selected mode.');
  if (stacks.includes('adlc')) {
    if (signed) guidance.push('Signed product spike returns also need a CPO agent signer.');
    guidance.push('In every mode the assigned supervisor confirms handoff receipts.');
  }
  const hint = guidance.join(' ');
  let selected = requested;
  if (!selected && !preview && process.stdin.isTTY) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      console.log(hint);
      selected = (await rl.question('Default mode for new runs (' + modes.join('/') + ') [' + recommendedMode + ']: ')).trim() || recommendedMode;
    } finally { rl.close(); }
  }
  if (!selected && !preview && recommendedMode === 'assisted')
    throw Error(hint + ' Select once with --default-mode assisted or --default-mode manual.');
  const defaultMode = checkedMode(selected ?? recommendedMode);
  return { defaultMode, recommendedMode, guidance: hint, write: { p: file, data: JSON.stringify({ defaultMode }, null, 2) + '\n', expectedText: null } };
}
