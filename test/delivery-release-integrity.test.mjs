import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregateDeliveryRelease } from '../scripts/scheduling-release-record.mjs';
import { runParity as continuity, referenceRunner as continuityReference } from '../scripts/continuity-parity.mjs';
import { runParity as efficiency, referenceRunner as efficiencyReference } from '../scripts/efficiency-parity.mjs';
import { aggregateSchedulingRelease } from '../scripts/scheduling-release-record.mjs';
import { verifyHostReleaseRecord } from '../scripts/host-release-evidence.mjs';
import { hostReleaseFixture } from './helpers/host-release-fixture.mjs';

test('whole-delivery release cannot infer success from absent continuity or efficiency evidence', () => {
  const report = aggregateDeliveryRelease([]);
  assert.equal(report.status, 'blocked');
  assert.equal(report.mismatches.length, 130);
  assert.ok(report.mismatches.some(row => row.scenario === 'R26'));
  assert.ok(report.mismatches.some(row => row.scenario === 'E12'));
});
test('parity requires an independently supplied host rather than a reference compared to itself', () => {
  for (const [run, reference] of [[continuity, continuityReference], [efficiency, efficiencyReference]]) {
    assert.throws(() => run([{ id: 'one' }]), /Independent host/);
    assert.throws(() => run([{ id: 'one' }], reference), /Independent host/);
  }
});

test('release protocol requires independent trusted host signatures and all 130 records', () => {
  const f=hostReleaseFixture();
  assert.equal(aggregateDeliveryRelease(f.records).status,'blocked');
  assert.equal(aggregateDeliveryRelease(f.records,f.authority).status,'ready');
  assert.equal(aggregateDeliveryRelease(f.records.slice(1),f.authority).status,'blocked');
  assert.equal(aggregateDeliveryRelease([...f.records,f.records[0]],f.authority).status,'blocked');
  assert.equal(aggregateSchedulingRelease(f.records.filter(r=>r.scenario.startsWith('F')),f.authority).status,'ready');
});

test('a dry run or self-selected producer cannot become live evidence', () => {
  const f=hostReleaseFixture([['F',1]]), record=f.records[0];
  record.liveHost=false; f.resign(record);
  assert.equal(verifyHostReleaseRecord(record,f.authority).reason,'dry_run_record');
  record.liveHost=true; f.resign(record);
  assert.equal(verifyHostReleaseRecord(record,{...f.authority,resolveProducer:()=>null}).reason,'producer_unverified');
  assert.equal(verifyHostReleaseRecord(record,{...f.authority,resolveProducer:async()=>f.issuers.get('portable')}).valid,false);
  assert.equal(verifyHostReleaseRecord(record,{...f.authority,readEvidence:async()=>f.archive.get(record.rawEvidence.ref)}).reason,'raw_evidence_unavailable');
  f.issuers.get('portable').revoked=true;
  assert.equal(verifyHostReleaseRecord(record,f.authority).reason,'producer_unverified');
});

test('raw trace bytes and independently normalized results must match their signatures', () => {
  const f=hostReleaseFixture([['F',1]]),record=f.records[0],ref=record.rawEvidence.ref;
  f.archive.set(ref,f.archive.get(ref)+' ');
  assert.equal(verifyHostReleaseRecord(record,f.authority).reason,'raw_evidence_mismatch');
  f.archive.set(ref,f.archive.get(ref).slice(0,-1));
  record.normalizedTraceDigest='sha256:'+'b'.repeat(64); f.resign(record);
  assert.equal(verifyHostReleaseRecord(record,f.authority).reason,'normalized_trace_mismatch');
  record.rawEvidence.ref='../owner.json'; f.resign(record);
  assert.equal(verifyHostReleaseRecord(record,f.authority).reason,'raw_evidence_invalid');
});

test('host identity and release pins cannot be substituted after signing', () => {
  const f=hostReleaseFixture([['F',1]]),record=f.records[0];
  const bad=structuredClone(record);bad.scenario='F02';
  assert.equal(verifyHostReleaseRecord(bad,f.authority).reason,'host_signature_invalid');
  const wrongPin=structuredClone(record);wrongPin.stacksCommit='b'.repeat(40);f.resign(wrongPin);
  assert.equal(verifyHostReleaseRecord(wrongPin,f.authority).reason,'producer_unverified');
  const unbound=structuredClone(record);unbound.scenario='F02';f.resign(unbound);
  assert.equal(verifyHostReleaseRecord(unbound,f.authority).reason,'trace_binding_mismatch');
});

test('different producer labels cannot hide a shared signing key', () => {
  const f=hostReleaseFixture([['F',27]]),p=f.issuers.get('portable'),g=f.issuers.get('graph');
  g.privateKey=p.privateKey;g.publicKey=p.publicKey;
  f.records.filter(r=>r.host==='graph').forEach(f.resign);
  const report=aggregateSchedulingRelease(f.records,f.authority);
  assert.equal(report.status,'blocked');
  assert.ok(report.mismatches.some(r=>r.reason==='host_producers_not_independent'));
});
