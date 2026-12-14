import { generateKeyPairSync, sign } from 'node:crypto';
import { sha256, normalizeForCompare } from '../../shared/adlc/scheduling/canonical.mjs';
import { HOST_RECORD_SCHEMA, HOST_TRACE_SCHEMA, hostRecordSigningMessage } from '../../scripts/host-release-evidence.mjs';

// Protocol fixtures only: these ephemeral keys and bytes are never release evidence.
export function hostReleaseFixture(groups = [['F',27],['R',26],['E',12]]) {
  const issuers = new Map(['portable','graph'].map(host => {
    const keys = generateKeyPairSync('ed25519');
    const capabilities = { fixtureProtocol: 1 };
    return [host, { ...keys, capabilities, kind:'live-host',host,id:`fixture-${host}`,instanceId:`fixture-instance-${host}`,keyId:`fixture-key-${host}`,
      stacksCommit:'a'.repeat(40),definitionDigest:sha256('fixture-definition'),hostBuild:`fixture-build-${host}`,capabilitiesDigest:sha256(capabilities) }];
  }));
  const archive = new Map(), records=[];
  const resign = record => { record.signature=sign(null,Buffer.from(hostRecordSigningMessage(record)),issuers.get(record.host).privateKey).toString('base64'); return record; };
  for(const [prefix,count] of groups) for(let i=1;i<=count;i++) for(const host of ['portable','graph']) {
    const producer=issuers.get(host),scenario=`${prefix}${String(i).padStart(2,'0')}`;
    const header={host,scenario,producerId:producer.id,instanceId:producer.instanceId,stacksCommit:producer.stacksCommit,definitionDigest:producer.definitionDigest,hostBuild:producer.hostBuild,capabilities:producer.capabilities,observed:'pass',liveHost:true};
    const trace={schema:HOST_TRACE_SCHEMA,...header,nativeContextRef:`fixture-only:${host}:${scenario}`,events:[{at:'2026-12-14T00:00:00Z',entryId:`${host}-${scenario}`,state:'running'},{at:'2026-12-14T00:00:01Z',entryId:`${host}-${scenario}`,state:'released'}]};
    const raw=JSON.stringify(trace),ref=`${host}/${scenario}.json`;
    archive.set(ref,raw);
    records.push(resign({schema:HOST_RECORD_SCHEMA,...header,keyId:producer.keyId,rawEvidence:{ref,digest:sha256(raw)},normalizedTraceDigest:sha256(normalizeForCompare(trace.events))}));
  }
  const authority={resolveProducer:(host,id)=>issuers.get(host)?.id===id?issuers.get(host):null,readEvidence:({ref})=>archive.get(ref)};
  return {records,issuers,archive,authority,resign};
}
