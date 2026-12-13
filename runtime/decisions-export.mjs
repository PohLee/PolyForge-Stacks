import path from 'node:path';
import { constants, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import { withLocks } from './scheduler-store.mjs';
import { readDelivery } from './continuity-store.mjs';
import { assertWriter, buildExport, decisionChain, verifyExport } from '../shared/adlc/continuity/index.mjs';
import { canonical, sha256 } from '../shared/adlc/scheduling/index.mjs';

const fail = code => { const error=new Error(code); error.code=code; throw error; };
const signedBytes = (domain, body) => Buffer.from(`${domain}\n${canonical(body)}`);
export const isolationAttestationMessage = body => signedBytes('polyforge.private-vault-isolation/1',body);
const headMessage = body => signedBytes('polyforge.decisions-vault-head/1',body);
const digest = value => sha256(value);
function isWithin(root, child) { const relative=path.relative(root,child); return relative==='' || (!relative.startsWith(`..${path.sep}`) && relative!=='..' && !path.isAbsolute(relative)); }
function noLinks(target) {
  let current=path.resolve(target);
  while (true) {
    try { if (lstatSync(current).isSymbolicLink()) fail('vault_symlink'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const parent=path.dirname(current); if (parent===current) break; current=parent;
  }
}
function readSafe(file) {
  noLinks(file);
  const stat=lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1) fail('vault_invalid_file');
  return readFileSync(file,{encoding:'utf8',flag:constants.O_RDONLY|(constants.O_NOFOLLOW ?? 0)});
}
function putNew(file, bytes) {
  noLinks(path.dirname(file));
  writeFileSync(file,bytes,{flag:constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|(constants.O_NOFOLLOW ?? 0),mode:0o600});
}
function ensureDir(dir) { noLinks(dir); mkdirSync(dir,{recursive:true,mode:0o700}); noLinks(dir); if (!lstatSync(dir).isDirectory()) fail('vault_invalid_directory'); }
function atomicHead(dir, value) {
  const head=path.join(dir,'head.json'), temp=path.join(dir,`.head-${randomUUID()}.tmp`);
  noLinks(head); putNew(temp,JSON.stringify(value)+'\n');
  try { noLinks(head); renameSync(temp,head); } catch (error) { try { if (existsSync(temp)) renameSync(temp,path.join(dir,`.abandoned-${randomUUID()}`)); } catch {} throw error; }
}

// The isolation attestor must run an actual deny canary for the restricted
// principal. Its protected key is a trust anchor, not an operator boolean.
export function createDecisionsExport({ dir, vaultPath, protectedRoots, writerInstanceId, isolationService, isolationKeys, isolationBoundary, restrictedPrincipals, vaultSigningKey, accessService, policy = {} }) {
  if (!dir || !path.isAbsolute(vaultPath ?? '') || !Array.isArray(protectedRoots) || !protectedRoots.length || !writerInstanceId || !vaultSigningKey || !Array.isArray(isolationKeys) || typeof isolationBoundary !== 'string' || !isolationBoundary || !Array.isArray(restrictedPrincipals) || !restrictedPrincipals.length || restrictedPrincipals.some(p=>typeof p!=='string' || !p) || new Set(restrictedPrincipals).size!==restrictedPrincipals.length || typeof isolationService?.attest !== 'function' || typeof accessService?.authenticate !== 'function' || typeof accessService?.ownerPrincipal !== 'function' || typeof accessService?.canView !== 'function' || typeof accessService?.filterDigest !== 'function') fail('private_vault_unavailable');
  noLinks(vaultPath);
  if (!existsSync(vaultPath) || !lstatSync(vaultPath).isDirectory()) fail('private_vault_unavailable');
  const vault=realpathSync(vaultPath);
  if (protectedRoots.some(root=>!path.isAbsolute(root))) fail('vault_path_escape');
  for (const root of [dir,...protectedRoots]) noLinks(root);
  const denyRoots=[realpathSync(dir),...protectedRoots.map(root=>realpathSync(root))];
  if (denyRoots.some(root=>isWithin(root,vault) || isWithin(vault,root))) fail('vault_path_escape');
  const publicKey=createPublicKey(vaultSigningKey);
  const trustedKeys=structuredClone(isolationKeys);
  const principals=[...restrictedPrincipals];
  function requireIsolation() {
    noLinks(vaultPath);
    if (realpathSync(vaultPath)!==vault || denyRoots.some(root=>isWithin(root,vault) || isWithin(vault,root))) fail('vault_path_escape');
    for (const principal of principals) {
      const receipt=isolationService.attest({vaultPath:vault,restrictedPrincipal:principal});
      const body=receipt?.body, keys=trustedKeys.filter(k=>k.id===receipt?.keyId && k.kind==='isolation-attestor' && k.roles?.includes('vault-isolation-attestor'));
      const now=Date.now();
      if (keys.length!==1 || !body || body.kind!=='sandbox-deny-canary' || body.vaultPath!==vault || body.result!=='denied' || body.checks?.readDenied!==true || body.checks?.writeDenied!==true || body.checks?.renameDenied!==true || !/^sha256:[a-f0-9]{64}$/.test(body.canaryDigest ?? '') || body.restrictedPrincipal!==principal || body.isolationBoundary!==isolationBoundary || !Number.isFinite(Date.parse(body.issuedAt)) || !Number.isFinite(Date.parse(body.expiresAt)) || Date.parse(body.issuedAt)>now || Date.parse(body.expiresAt)<=now || Date.parse(body.expiresAt)-Date.parse(body.issuedAt)>300000 || typeof receipt.signature!=='string') fail('private_vault_unavailable');
      try { if (!verify(null,isolationAttestationMessage(body),keys[0].publicKey,Buffer.from(receipt.signature,'base64'))) fail('private_vault_unavailable'); }
      catch { fail('private_vault_unavailable'); }
    }
  }
  function current(expected) {
    const ledger=readDelivery(dir,policy);
    assertWriter(ledger.owner,expected,writerInstanceId);
    return ledger;
  }
  function deliveryVault(ledger) {
    const key=digest([ledger.binding.projectId,ledger.binding.deliveryId]).slice(7);
    const root=path.join(vault,`delivery-${key}`); noLinks(root);
    if (!isWithin(vault,root)) fail('vault_path_escape');
    return root;
  }
  function build(ledger, scope, canView, generatedAt) {
    return buildExport(ledger.state.decisionHistory,{deliveryId:ledger.binding.deliveryId,scope,decisionChainDigest:decisionChain(ledger.events).decisionChainDigest,generatedAt,canView});
  }
  function ownerProjection(ledger, generatedAt) {
    const owner=accessService.ownerPrincipal();
    if (!owner?.id || owner.kind!=='human' || owner.audience!=='owner' || !owner.roles?.includes('human-owner')) fail('access_required');
    const filterDigest=accessService.filterDigest(owner);
    if (typeof filterDigest!=='string' || !filterDigest) fail('access_required');
    const scope={kind:'owner',audience:'owner',filterDigest};
    return build(ledger,scope,(_audience,row,key)=>accessService.canView(owner,row,key)===true,generatedAt);
  }
  function inspect(root) {
    const headFile=path.join(root,'head.json');
    if (!existsSync(headFile)) return {status:'missing'};
    try {
      const head=JSON.parse(readSafe(headFile)); const {signature,...body}=head;
      if (!/^v-[0-9a-f-]{36}$/.test(body.version ?? '') || !verify(null,headMessage(body),publicKey,Buffer.from(signature ?? '','base64'))) fail('export_mismatch');
      const versionDir=path.join(root,'versions',body.version); noLinks(versionDir);
      const bytes=readSafe(path.join(versionDir,'decisions.tsv'));
      const sidecar=JSON.parse(readSafe(path.join(versionDir,'sidecar.json')));
      if (digest(bytes)!==body.fileDigest || digest(canonical(sidecar))!==body.sidecarDigest || sidecar.fileDigest!==body.fileDigest) fail('export_mismatch');
      return {status:'in_sync',head:body,sidecar,bytes,versionDir};
    } catch (error) { if (error.code==='vault_symlink') throw error; return {status:'out_of_sync',reason:'export_mismatch'}; }
  }
  function quarantine(root) {
    const headFile=path.join(root,'head.json'); if (!existsSync(headFile)) return;
    noLinks(headFile); const quarantineDir=path.join(root,'quarantine'); ensureDir(quarantineDir);
    // Preserve the suspect head as evidence. The version is never followed or
    // trusted when the head is invalid; recovery publishes a new version.
    renameSync(headFile,path.join(quarantineDir,`head-${randomUUID()}.json`));
  }
  function publishLocked(ledger,{recover=false}={}) {
    const root=deliveryVault(ledger); ensureDir(root); ensureDir(path.join(root,'versions'));
    const previous=inspect(root);
    if (previous.status==='out_of_sync') {
      if (!recover) return {status:'out_of_sync',reason:'export_mismatch'};
      quarantine(root);
    }
    const generatedAt=new Date().toISOString();
    const output=ownerProjection(ledger,generatedAt);
    const version=`v-${randomUUID()}`, versionDir=path.join(root,'versions',version);
    ensureDir(versionDir);
    putNew(path.join(versionDir,'decisions.tsv'),output.bytes);
    putNew(path.join(versionDir,'sidecar.json'),JSON.stringify(output.sidecar)+'\n');
    const body={schema:'polyforge.decisions-vault-head/1',version,projectId:ledger.binding.projectId,deliveryId:ledger.binding.deliveryId,writerInstanceId,epoch:ledger.owner.epoch,revision:ledger.owner.revision,eventHead:ledger.state.head.digest,fileDigest:output.digest,sidecarDigest:digest(canonical(output.sidecar))};
    const signature=sign(null,headMessage(body),vaultSigningKey).toString('base64');
    requireIsolation();
    atomicHead(root,{...body,signature});
    return {status:'in_sync',version,revision:ledger.owner.revision};
  }
  function publish(expected) {
    return withLocks([dir],()=>{requireIsolation(); return publishLocked(current(expected));});
  }
  function recover(expected) {
    return withLocks([dir],()=>{requireIsolation(); return publishLocked(current(expected),{recover:true});});
  }
  function view(expected, nativeContext) {
    return withLocks([dir],()=>{
      requireIsolation();
      const ledger=current(expected), viewer=accessService.authenticate(nativeContext);
      if (!viewer?.id || !viewer.audience || viewer.audience==='blind') fail('access_required');
      if (viewer.audience==='owner' && (viewer.kind!=='human' || !viewer.roles?.includes('human-owner'))) fail('access_required');
      const root=deliveryVault(ledger), stored=inspect(root);
      if (stored.status!=='in_sync') return {status:'out_of_sync',reason:stored.reason ?? 'export_missing'};
      if (stored.head.projectId!==ledger.binding.projectId || stored.head.deliveryId!==ledger.binding.deliveryId || stored.head.writerInstanceId!==writerInstanceId || stored.head.epoch!==ledger.owner.epoch || stored.head.revision!==ledger.owner.revision || stored.head.eventHead!==ledger.state.head.digest) return {status:'out_of_sync',reason:'export_stale'};
      const regenerated=ownerProjection(ledger,stored.sidecar.generatedAt);
      if (verifyExport(stored.bytes,stored.sidecar,regenerated).status!=='in_sync') return {status:'out_of_sync',reason:'export_mismatch'};
      const filterDigest=accessService.filterDigest(viewer);
      if (typeof filterDigest!=='string' || !filterDigest) fail('access_required');
      const scope={kind:viewer.audience==='owner'?'owner':'filtered',audience:viewer.audience,filterDigest};
      const output=build(ledger,scope,(_audience,row,key)=>accessService.canView(viewer,row,key)===true,new Date().toISOString());
      return {status:'in_sync',bytes:output.bytes,sidecar:output.sidecar};
    });
  }
  return Object.freeze({publish,recover,view});
}
