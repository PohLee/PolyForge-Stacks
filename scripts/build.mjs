import { distribution } from './distribution.mjs';
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { packs } from '../index.mjs';
import { root, read } from './contract.mjs';
import { render, verify } from './portable.mjs';

const mode = process.argv[2] ?? '--build';
if (!['--build','--check','--snapshot'].includes(mode)) throw new Error('Unknown mode '+mode);
const { files, lock } = render();
const out = new URL('dist/portable/',root);
if (mode === '--snapshot') {
  writeFileSync(new URL('shared/definitions.lock.json',root),JSON.stringify(lock,null,2)+'\n');
  console.log('Review shared/definitions.lock.json together with the source change.');
} else {
  const graph = new URL('dist/graphs.json',root);
  if (mode === '--build') {
    mkdirSync(out,{recursive:true});
    writeFileSync(graph,JSON.stringify(packs)+'\n');
    for (const [path,text] of files) {
      const url = new URL(path,out);
      mkdirSync(new URL('.',url),{recursive:true});
      writeFileSync(url,text);
    }
  }
  const manifest = new URL('manifest.json',out);
  const expected = distribution(files);
  if (mode === '--build') writeFileSync(manifest,expected);
  if (readFileSync(manifest,'utf8') !== expected) throw new Error('Stale distribution manifest. Rebuild and verify.');
  const actual = new Map();
  for (const path of readdirSync(out,{recursive:true})) {
    const name = path.replaceAll('\\','/');
    if (name === 'manifest.json') continue;
    const url = new URL(name,out);
    const stat = lstatSync(url);
    if (stat.isDirectory()) continue;
    if (!stat.isFile()) throw new Error('Unexpected output '+name);
    actual.set(name,readFileSync(url,'utf8'));
  }
  const exported = JSON.parse(readFileSync(graph,'utf8'));
  if (JSON.stringify(exported) !== JSON.stringify(packs)) throw new Error('Stale Graph export');
  verify(exported,actual,JSON.parse(read('shared/definitions.lock.json')));
  console.log('Verified '+packs.length+' packs, '+packs.flatMap(p=>p.graphs).length+' workflows and '+actual.size+' portable files.');
}
