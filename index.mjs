import { definitions } from './shared/definitions.mjs';

// Core accepts the shared vocabulary directly. Keep this boundary separate
// from the portable renderer and never load generated Markdown into Core.
export const packs = definitions;
export const packCatalog = Object.freeze(Object.fromEntries(packs.map(pack => [pack.id, pack])));
export const { adlc: adlcPack, 'creative-team': creativeTeamPack } = packCatalog;
export const pack = adlcPack;
export default pack;

// Core calls this before it embeds the trusted adapters. No generated tree is required.
export async function verifyStackSource({ coreEvidence, coreWorkflow } = {}) {
  const { render, verify } = await import('./scripts/portable.mjs');
  const { read } = await import('./scripts/contract.mjs');
  if (coreEvidence !== undefined && coreEvidence.replace(/\r\n/g,'\n') !== read('shared/adlc/evidence-contracts.mjs'))
    throw new Error('Core evidence contract drift. Sync the standalone validator and review the paired tests.');
  if (coreWorkflow !== undefined && coreWorkflow.replace(/\r\n/g,'\n') !== read('shared/workflow-contracts.mjs'))
    throw new Error('Core workflow contract drift. Sync the standalone validator and review the paired tests.');
  verify(packs, render().files, JSON.parse(read('shared/definitions.lock.json')));
}
