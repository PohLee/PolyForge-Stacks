import { isGitObjectId } from './git-object-id.mjs';
const nonempty = value => typeof value === 'string' && Boolean(value.trim());
const sections = ['product', 'design', 'technical'];
const assert = (ok, message) => { if (!ok) throw new Error(message); };

export function validateContractPins(pins) {
  assert(Array.isArray(pins) && pins.length && pins.every(pin =>
    nonempty(pin?.contractId) && sections.includes(pin.section) && isGitObjectId(pin.commit)),
  'Expected contract_pins with contract IDs, sections and merge commits');
  const keys = pins.map(pin => JSON.stringify([pin.contractId, pin.section]));
  assert(new Set(keys).size === keys.length, 'Duplicate contract pin');
  return pins;
}

export const requiresVisualContractPins = graph => graph.id === 'g3-visual-contract' &&
  ['0.1.2', '0.1.3', '0.1.4'].includes(graph.version);
