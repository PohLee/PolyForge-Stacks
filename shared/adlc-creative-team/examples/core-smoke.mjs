import pack, { createCreativeHostApi } from '../index.mjs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const core = process.env.PINNED_CORE_ARTIFACT
  ? pathToFileURL(resolve(process.env.PINNED_CORE_ARTIFACT, 'src/core/index.mjs'))
  : new URL('../../../../Paperclip-PolyForge-Graph/src/core/index.mjs', import.meta.url);
const { GraphEngine, runValidationDigest } = await import(core);

const engine=new GraphEngine();
await engine.registerPack(pack);
const host=createCreativeHostApi({
  engine, runValidationDigest,
  resolveActor:async()=>({id:'local-smoke-owner',kind:'human',roles:['human-owner'],executionId:'local-smoke-ui'}),
});
const run=await host.startRun({packId:pack.id,packVersion:pack.version,graphId:'creative-intake',mode:'manual',input:{},actor:{}});
console.log(JSON.stringify({pack:`${pack.id}@${pack.version}`,graphId:run.graph.id,runId:run.id,status:run.status},null,2));
