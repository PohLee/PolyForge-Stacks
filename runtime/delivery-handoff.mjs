import path from 'node:path';
import { readFileSync } from 'node:fs';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { withLocks, readDocument, hasAuthenticatedCostSettlement, readSchedulingLedger, writeDocument, schedulingRoot } from './scheduler-store.mjs';
import { sameProjectPath } from './project-path.mjs';
import { canonical, sha256 } from '../shared/adlc/scheduling/index.mjs';
import { assertWriter, createEvent, foldDelivery, freezeHandoff, thawHandoff, verifyEvents, verifyRefusalProof, instanceId, ledgerEntry, verifyLedger, verifyReceipt, signReceipt, signRefusalProof } from '../shared/adlc/continuity/index.mjs';

const fail = code => { const e = new Error(code); e.code = code; throw e; };
const bytes = (domain, body) => Buffer.from(`${domain}\n${canonical(body)}`);
const ledgerPath = dir => path.join(dir, 'ledger.json');
const validTime = at => typeof at === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(at) && Number.isFinite(Date.parse(at)) && new Date(at).toISOString() === at;
export function handoffAuthorityMessage(action, binding, owner, freeze) {
  return bytes('polyforge.handoff-owner/1', { action, projectId:binding.projectId, deliveryId:binding.deliveryId, handoffId:freeze.handoffId, freezeDigest:freeze.freezeDigest, materialsDigest:freeze.materialsDigest, frozenAuditReceiptDigest:freeze.frozenAuditReceiptDigest, receivingInstanceId:freeze.receivingInstanceId, epoch:owner.epoch, revision:owner.revision });
}
function authorityPolicy(project, authorityFile, receiverTrust, receiverProofService) {
  if (!path.isAbsolute(authorityFile ?? '')) fail('protected_authority_required');
  const config = JSON.parse(readFileSync(authorityFile, 'utf8'));
  if (!config.project || !sameProjectPath(path.resolve(config.project), path.resolve(project))) fail('authority_project_mismatch');
  const keys = structuredClone(config.keys ?? []);
  return {
    receiverTrust,
    verifyControl(action, receipt, owner, freeze) {
      const matches = keys.filter(k => k.id === receipt?.keyId && k.kind === 'human' && k.roles?.includes('human-owner'));
      if (matches.length !== 1 || typeof receipt?.signature !== 'string') return null;
      const key = matches[0];
      try {
        if (!verify(null, handoffAuthorityMessage(action, freeze.freezeKey, owner, freeze), key.publicKey, Buffer.from(receipt.signature, 'base64'))) return null;
        return { id:key.id, kind:'human', roles:[...key.roles] };
      } catch { return null; }
    },
    verifyReceiverProof(proof, freeze) {
      return verifyRefusalProof(proof, freeze, receiverTrust).valid && proof.ledgerId && proof.decisionReceipt?.ledgerId === proof.ledgerId && proof.decisionReceipt?.freezeDigest === freeze.freezeDigest && canonical(proof.decisionReceipt?.freezeKey) === canonical(freeze.freezeKey) && receiverProofService?.verifyDurableRefusal(proof, freeze) === true;
    },
  };
}
function load(dir) {
  const ledger = readDocument(ledgerPath(dir));
  if (!ledger) fail('delivery_missing');
  verifyEvents(ledger.binding, ledger.events);
  return ledger;
}
function assertSettled(project, binding, state, custody, custodyRequired, authorityFile) {
  if (!binding.deliveryKey) fail('capacity_unverifiable');
  if (Object.values(state.jobs).some(job => !['receipted','cancelled','never_started_proved'].includes(job.state))) fail('jobs_unsettled');
  if (Object.values(state.costs).some(cost => cost.type === 'cost.claimed')) fail('cost_unsettled');
  let snapshot;
  try { snapshot = readSchedulingLedger({ project, custody, required: custodyRequired, authorityFile }); }
  catch (error) { if (error.message === 'legacy_occupancy_unverifiable') fail('capacity_unsettled'); throw error; }
  for (const entry of snapshot.entries) {
    if (!entry || !entry.deliveryKey || !entry.state) fail('capacity_unverifiable');
    if (entry.deliveryKey !== binding.deliveryKey) continue;
    // Only the custody-backed projection can establish settlement. A matching
    // claim in a legacy entry file is never independently authoritative.
    if (entry.state !== 'released' || entry.commitment != null && !hasAuthenticatedCostSettlement(snapshot, entry)) fail('capacity_unsettled');
  }
}
// Services and signing keys are installed by the host, never read from command data.
export function createPortableHandoff({ project, dir, authorityFile = process.env.POLYFORGE_AUTHORITY, instancePrivateKey, receiverTrust, receiverProofService, verifyReconciliationReceipt, authorityStore, schedulerCustody }) {
  if (!project || !dir || !instancePrivateKey) fail('handoff_host_unavailable');
  const localInstance = instanceId(createPublicKey(instancePrivateKey));
  const handoffPolicy = Object.freeze(authorityPolicy(project, authorityFile, receiverTrust, receiverProofService));
  const policy = Object.freeze({ handoffPolicy, verifyReconciliationReceipt, authorityStore });
  const capacity = path.join(schedulingRoot(project), 'capacity');
  function checked(ledger) {
    const state = foldDelivery(ledger.events, ledger.binding, policy), writer = state.delivery.writer, owner = ledger.owner;
    if (writer && (writer.instanceId !== owner.writerInstanceId || writer.epoch !== owner.epoch || writer.mode !== owner.state || (writer.mode === 'frozen' && (writer.revision !== owner.revision || canonical(writer.freeze) !== canonical(owner.freeze))))) fail('owner_projection_mismatch');
    return state;
  }
  function read() { const ledger = load(dir); return { ...ledger, state:checked(ledger) }; }
  function freeze({ expected, receivingInstanceId, frozenAuditReceiptDigest, materialsDigest, authorization, eventId, at }) {
    if (!validTime(at) || !eventId || !frozenAuditReceiptDigest || !materialsDigest) fail('invalid_handoff_request');
    return withLocks([schedulingRoot(project), capacity, dir], () => {
      const ledger = load(dir), owner = ledger.owner;
      const state = checked(ledger);
      const last = ledger.events.at(-1);
      if (owner?.state === 'frozen' && owner.writerInstanceId === localInstance && last?.type === 'owner.freeze' && last.eventId === eventId && last.at === at && last.body.owner.epoch === expected?.epoch && last.body.owner.revision === expected?.revision && last.body.freeze.receivingInstanceId === receivingInstanceId && last.body.freeze.frozenAuditReceiptDigest === frozenAuditReceiptDigest && last.body.freeze.materialsDigest === materialsDigest && canonical(last.body.authorization) === canonical(authorization)) return {status:'duplicate',owner,freeze:owner.freeze,event:last};
      assertWriter(owner, expected, localInstance);
      const peer = receiverTrust?.[receivingInstanceId];
      try {
        const publicKey = peer?.publicKey?.type === 'public' ? peer.publicKey : createPublicKey(peer?.publicKey);
        const digest = `sha256:${createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('hex')}`;
        if (instanceId(publicKey) !== receivingInstanceId || peer.spkiDigest !== digest || !Number.isSafeInteger(peer.ledgerHeadSeen?.seq) || peer.ledgerHeadSeen.seq < 0 || (peer.ledgerHeadSeen.seq === 0 ? peer.ledgerHeadSeen.digest !== null : typeof peer.ledgerHeadSeen.digest !== 'string')) fail('unknown_instance');
      } catch { fail('unknown_instance'); }
      const currentAuthority = JSON.parse(readFileSync(authorityFile, 'utf8'));
      if (!currentAuthority.project || !sameProjectPath(project, currentAuthority.project)) fail('authority_project_mismatch');
      assertSettled(project, ledger.binding, state, schedulerCustody, currentAuthority.scheduling?.enabled === true, authorityFile);
      const frozen = freezeHandoff(owner, { ...expected, instanceId:localInstance, projectId:ledger.binding.projectId, deliveryId:ledger.binding.deliveryId }, receivingInstanceId, frozenAuditReceiptDigest, materialsDigest);
      if (state.handoff[frozen.handoffId]) fail('reissue_forbidden');
      const identity = handoffPolicy.verifyControl('freeze', authorization, owner, frozen);
      if (!identity) fail('local_authority_required');
      const event = createEvent({ binding:ledger.binding, events:ledger.events, eventId, type:'owner.freeze', epoch:owner.epoch, at, actor:{ref:localInstance,kind:'instance'}, body:{ owner, freeze:frozen, authorization } });
      foldDelivery([...ledger.events,event], ledger.binding, policy);
      const next = { ...owner, state:'frozen', freeze:frozen, revision:owner.revision+1 };
      writeDocument(ledgerPath(dir), { ...ledger, revision:ledger.revision+1, owner:next, events:[...ledger.events,event] }, ledger.revision);
      return { status:'frozen', owner:next, freeze:frozen, event };
    });
  }
  function thaw({ expected, proof, authorization, eventId, at }) {
    if (!validTime(at) || !eventId) fail('invalid_handoff_request');
    return withLocks([schedulingRoot(project), capacity, dir], () => {
      const ledger = load(dir), owner = ledger.owner, frozen = owner.freeze;
      const last = ledger.events.at(-1);
      if (owner?.state === 'active' && owner.writerInstanceId === localInstance && last?.type === 'owner.thaw' && last.eventId === eventId && last.at === at && last.body.owner.epoch === expected?.epoch && last.body.owner.revision === expected?.revision && canonical(last.body.authorization) === canonical(authorization) && canonical(last.body.proof) === canonical(proof)) { checked(ledger); return {status:'duplicate',owner,event:last}; }
      if (!owner || owner.state !== 'frozen' || owner.writerInstanceId !== localInstance || owner.epoch !== expected?.epoch || owner.revision !== expected?.revision || !frozen) fail('stale_writer');
      checked(ledger);
      const identity = handoffPolicy.verifyControl('thaw', authorization, owner, frozen);
      const next = thawHandoff(owner, frozen, proof, receiverTrust, identity);
      if (!handoffPolicy.verifyReceiverProof(proof, frozen)) fail('invalid_receiver_proof');
      const event = createEvent({ binding:ledger.binding, events:ledger.events, eventId, type:'owner.thaw', epoch:owner.epoch, at, actor:{ref:localInstance,kind:'instance'}, body:{ owner, freeze:frozen, proof, authorization } });
      foldDelivery([...ledger.events,event], ledger.binding, policy);
      writeDocument(ledgerPath(dir), { ...ledger, revision:ledger.revision+1, owner:next, events:[...ledger.events,event] }, ledger.revision);
      return { status:'thawed', owner:next, event };
    });
  }
  return Object.freeze({ freeze, thaw, read, policy });
}

// The journal's signer and packet verifier are host services, not request fields.
export function createReceiverJournal({ dir, ledgerId, instancePrivateKey, verifyIncoming }) {
  if (!dir || typeof ledgerId !== 'string' || !ledgerId || !instancePrivateKey || typeof verifyIncoming !== 'function') fail('receiver_host_unavailable');
  const receivingInstanceId = instanceId(createPublicKey(instancePrivateKey));
  const publicKey = createPublicKey(instancePrivateKey);
  const file = path.join(dir, 'receiver-journal.json');
  function validate(journal) {
    if (!journal || journal.ledgerId !== ledgerId || journal.receivingInstanceId !== receivingInstanceId || !Array.isArray(journal.entries) || !journal.decisions || !verifyLedger(journal.entries, publicKey)) fail('receiver_journal_invalid');
    const seen = new Set();
    for (const entry of journal.entries) {
      const id = entry.body?.handoffId, record = journal.decisions[id], receipt = record?.receipt;
      if (!id || seen.has(id) || !['handoff.accepted','handoff.refused'].includes(entry.kind) || !record || entry.kind !== `handoff.${record.decision}` || entry.body.ledgerId !== ledgerId || entry.body.receivingInstanceId !== receivingInstanceId || entry.body.freezeDigest !== record.freeze?.freezeDigest || receipt?.ledgerSeq !== entry.seq || receipt?.ledgerHead !== entry.digest || receipt?.handoffId !== id || receipt?.decision !== record.decision || receipt?.receivingInstanceId !== receivingInstanceId || receipt?.ledgerId !== ledgerId || receipt?.packetDigest !== record.packetDigest || receipt?.freezeDigest !== record.freeze.freezeDigest || canonical(receipt?.freezeKey) !== canonical(record.freeze.freezeKey) || !verifyReceipt(receipt, publicKey)) fail('receiver_journal_invalid');
      seen.add(id);
    }
    if (Object.keys(journal.decisions).length !== seen.size) fail('receiver_journal_invalid');
    return journal;
  }
  function decide({ freeze, packet, decision, at }) {
    const key = freeze?.freezeKey;
    let reconstructed;
    try { reconstructed = freezeHandoff({state:'active',writerInstanceId:key.sourceInstanceId,epoch:key.writeEpoch,revision:key.writeRevision}, {instanceId:key.sourceInstanceId,epoch:key.writeEpoch,revision:key.writeRevision,projectId:key.projectId,deliveryId:key.deliveryId}, freeze.receivingInstanceId, freeze.frozenAuditReceiptDigest, freeze.materialsDigest); } catch { fail('invalid_receiver_request'); }
    const verified = verifyIncoming({ freeze, packet, decision });
    if (!validTime(at) || !['accepted','refused'].includes(decision) || !key.projectId || !key.deliveryId || !Number.isSafeInteger(key.writeEpoch) || key.writeEpoch < 1 || !Number.isSafeInteger(key.writeRevision) || key.writeRevision < 0 || freeze?.receivingInstanceId !== receivingInstanceId || canonical(reconstructed) !== canonical(freeze) || verified?.packetVerified !== true || (decision === 'accepted' && (verified.owner?.kind !== 'human' || !verified.owner?.id || !verified.owner?.roles?.includes('human-owner')))) fail('invalid_receiver_request');
    return withLocks([dir], () => {
      const journal = readDocument(file, { revision:0, ledgerId, receivingInstanceId, entries:[], decisions:{} });
      validate(journal);
      const previous = journal.decisions[freeze.handoffId];
      if (previous) {
        if (previous.decision !== decision || canonical(previous.freeze) !== canonical(freeze) || previous.packetDigest !== sha256(packet)) fail('receiver_decision_conflict');
        return structuredClone(previous);
      }
      const entry = ledgerEntry(journal.entries, `handoff.${decision}`, { handoffId:freeze.handoffId, freezeDigest:freeze.freezeDigest, ledgerId, receivingInstanceId }, at, instancePrivateKey);
      const receipt = signReceipt({ schema:'polyforge.handoff-decision/1', handoffId:freeze.handoffId, decision, receivingInstanceId, ledgerId, freezeDigest:freeze.freezeDigest, freezeKey:freeze.freezeKey, packetDigest:sha256(packet), ledgerSeq:entry.seq, ledgerHead:entry.digest, at }, instancePrivateKey);
      const record = { decision, freeze:structuredClone(freeze), packetDigest:sha256(packet), receipt };
      journal.entries.push(entry); journal.decisions[freeze.handoffId] = record; journal.revision++;
      writeDocument(file, journal, journal.revision-1);
      return structuredClone(record);
    });
  }
  function refusalProof(freeze, at) {
    if (!validTime(at)) fail('invalid_handoff_request');
    return withLocks([dir], () => {
      const j = validate(readDocument(file)); const d = j.decisions[freeze.handoffId];
      if (!d || d.decision !== 'refused' || canonical(d.freeze) !== canonical(freeze)) fail('refusal_proof_missing');
      return signRefusalProof({ schema:'polyforge.refusal-proof/1', handoffId:freeze.handoffId, freezeKey:freeze.freezeKey, freezeDigest:freeze.freezeDigest, materialsDigest:freeze.materialsDigest, receivingInstanceId, sourceInstanceId:freeze.freezeKey.sourceInstanceId, ledgerId, decision:'refused', decisionReceipt:d.receipt, receiverLedgerHead:{seq:j.entries.length,digest:j.entries.at(-1)?.digest ?? null}, ledgerExcerpt:j.entries, takeoverCount:0, at }, instancePrivateKey);
    });
  }
  function verifyDurableRefusal(proof, freeze) {
    const j = validate(readDocument(file)); const d = j.decisions[freeze.handoffId];
    return !!d && j.ledgerId === ledgerId && j.receivingInstanceId === receivingInstanceId && d.decision === 'refused' && canonical(d.freeze) === canonical(freeze) && canonical(d.receipt) === canonical(proof.decisionReceipt) && proof.ledgerId === ledgerId && canonical(proof.ledgerExcerpt) === canonical(j.entries);
  }
  return Object.freeze({ receivingInstanceId, ledgerId, decide, refusalProof, verifyDurableRefusal });
}
