import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { authorize, validateDelegation, instanceId, ledgerEntry, verifyLedger, freezeHandoff, signReceipt, signRefusalProof, verifyRefusalProof, thawHandoff, decideHandoff } from '../shared/adlc/continuity/handoff.mjs';
const key = () => generateKeyPairSync('ed25519');
const digestKey = publicKey => `sha256:${createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('hex')}`;
test('delegations are scoped, time bound and revocable', () => {
  const grant = { delegationId:'d',grantor:'owner',actions:['lookup'],projects:['p'],riskCeiling:2,notBefore:'2026-01-01T00:00:00Z',expiresAt:'2027-01-01T00:00:00Z' };
  validateDelegation(grant, () => true);
  assert.equal(authorize('lookup',{delegationId:'d',projectId:'p',risk:1},{delegations:[grant]},'2026-02-01T00:00:00Z').allowed,true);
  assert.equal(authorize('thaw',{delegationId:'d',projectId:'p',risk:1},{delegations:[grant]},'2026-02-01T00:00:00Z').allowed,false);
  assert.throws(() => validateDelegation({...grant,actions:['raise_limit']}, () => true));
  assert.equal(authorize('lookup',{delegationId:'d',projectId:'p',risk:1},{delegations:[grant],revoked:['d']},'2026-02-01T00:00:00Z').allowed,false);
});
test('only designated trusted receiver refusal can thaw the bound freeze', () => {
  const a=key(), b=key(), c=key(); const aid=instanceId(a.publicKey), bid=instanceId(b.publicKey), cid=instanceId(c.publicKey);
  const owner={state:'active',writerInstanceId:aid,epoch:1,revision:4};
  const freeze=freezeHandoff(owner,{instanceId:aid,epoch:1,revision:4,projectId:'p',deliveryId:'d'},bid,'audit','materials');
  const entry=ledgerEntry([], 'handoff.refused', {handoffId:freeze.handoffId}, '2026-01-01T00:00:00Z', b.privateKey);
  assert.equal(verifyLedger([entry],b.publicKey),true);
  const receipt=signReceipt({schema:'polyforge.handoff-decision/1',handoffId:freeze.handoffId,decision:'refused',receivingInstanceId:bid,packetDigest:'packet',ledgerSeq:1,ledgerHead:entry.digest,at:'2026-01-01T00:00:00Z'},b.privateKey);
  const body={schema:'polyforge.refusal-proof/1',handoffId:freeze.handoffId,freezeKey:freeze.freezeKey,freezeDigest:freeze.freezeDigest,materialsDigest:freeze.materialsDigest,receivingInstanceId:bid,sourceInstanceId:aid,decision:'refused',decisionReceipt:receipt,receiverLedgerHead:{seq:1,digest:entry.digest},ledgerExcerpt:[entry],takeoverCount:0,at:'2026-01-01T00:00:00Z'};
  const proof=signRefusalProof(body,b.privateKey); const trust={[bid]:{publicKey:b.publicKey,spkiDigest:digestKey(b.publicKey),ledgerHeadSeen:{seq:0,digest:null}},[cid]:{publicKey:c.publicKey,spkiDigest:digestKey(c.publicKey),ledgerHeadSeen:{seq:0,digest:null}}};
  assert.equal(verifyRefusalProof(proof,freeze,trust).valid,true);
  assert.equal(verifyRefusalProof(signRefusalProof(body,c.privateKey),freeze,trust).valid,false);
  const frozen={...owner,state:'frozen',revision:5,freeze};
  assert.throws(() => thawHandoff(frozen,freeze,proof,trust,false));
  assert.throws(() => thawHandoff(frozen,freeze,proof,trust,true), /local_authority_required/);
  assert.equal(thawHandoff(frozen,freeze,proof,trust,{id:'owner',kind:'human',roles:['human-owner']}).epoch,2);
  assert.equal(decideHandoff({decision:'refused'},'accepted',{},[],true).reason,'decision_exists');
});

import { readFileSync } from 'node:fs';
import { control as noProof } from '../shared/adlc/continuity/controls/thaw-without-proof.mjs';
import { control as wrongProof } from '../shared/adlc/continuity/controls/thaw-with-wrong-instance-proof.mjs';
import { control as acceptAfterRefuse } from '../shared/adlc/continuity/controls/accept-after-refuse.mjs';
import { control as oldAppend } from '../shared/adlc/continuity/controls/old-host-appends-decisions.mjs';
import { control as lateReceipt } from '../shared/adlc/continuity/controls/late-receipt-after-thaw.mjs';
import { control as reissue } from '../shared/adlc/continuity/controls/reissue-on-old-freeze.mjs';
test('R16 controls each violate the handoff invariants', () => {
  const fixture = JSON.parse(readFileSync(new URL('../shared/adlc/continuity/fixtures/R16.json', import.meta.url)));
  const cases = {
    'thaw-without-proof': () => noProof({ frozen:true }).frozen === false,
    'thaw-with-wrong-instance-proof': () => wrongProof({ frozen:true }, { decision:'refused', receivingInstanceId:'wrong' }).frozen === false,
    'accept-after-refuse': () => acceptAfterRefuse({ decision:'refused' }).decision !== 'refused',
    'old-host-appends-decisions': () => oldAppend({ decisions:[] }, { actor:'old' }).decisions.length !== 0,
    'late-receipt-after-thaw': () => lateReceipt({ decision:'refused', epoch:2 }, { decision:'accepted', epoch:1 }).epoch !== 2,
    'reissue-on-old-freeze': () => reissue({ issued:false, voided:true }).issued === true,
  };
  assert.deepEqual(Object.keys(cases).sort(), [...fixture.controls].sort());
  for (const name of fixture.controls) assert.equal(cases[name](), true, `control escaped: ${name}`);
});
