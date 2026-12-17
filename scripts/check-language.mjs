import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// A regression signal for untranslated source text. Reviewers still check English prose.
// Do not run this check against a user's project, knowledge records or runtime inputs.
const root = fileURLToPath(new URL('../', import.meta.url));
const nonLatin = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}]/u;
const failures = [];
function scan(dir) {
  for (const entry of readdirSync(dir,{withFileTypes:true})) {
    if (['.git','node_modules','dist'].includes(entry.name)) continue;
    const path = join(dir,entry.name);
    if (relative(root,path).replaceAll('\\','/') === 'shared/adlc/docs') continue;
    if (entry.isDirectory()) scan(path);
    if (!entry.isFile() || !/\.(md|mjs|js|json|html|py|ya?ml|txt)$/i.test(path)) continue;
    if (/\.md$/i.test(entry.name) && relative(root,path) !== 'GLOSSARY.md' &&
        !/^(?:README|SKILL|AGENTS|decision_model|impeccable-NOTICE|[a-z0-9]+(?:-[a-z0-9]+)*)\.md$/.test(entry.name))
      failures.push(relative(root,path)+' (use lowercase kebab-case for authored documents)');
    const lines = readFileSync(path,'utf8').split('\n');
    for (let i=0; i<lines.length; i++) if (nonLatin.test(lines[i])) failures.push(relative(root,path)+':'+(i+1));
  }
}
scan(root);
if (failures.length) throw new Error('Review non-English source text in '+failures.join(', '));
console.log('No flagged non-Latin source text.');
