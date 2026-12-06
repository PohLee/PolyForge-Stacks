import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { roleCatalog, roleSkills } from '../../roles/catalog.mjs';
import { graphs } from '../../graphs/catalog.mjs';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..','..');
import { skillCatalog } from '../../skills/catalog.mjs';
test('all proposal roles have five role docs and valid reporting parents',async()=>{
 assert.equal(roleCatalog.length,14); const ids=new Set(roleCatalog.map(r=>r.id));
 for(const r of roleCatalog){assert.ok(r.name&&r.supervisor);assert.ok(r.reportsToRole===null||ids.has(r.reportsToRole));for(const f of ['soul','role','goal','instruction','decision_model']) assert.ok((await readFile(join(root,'roles',r.id,`${f}.md`),'utf8')).length>30);}
});
test('the role catalog lists the decisions declared in each role document', async () => {
  for (const role of roleCatalog) {
    const markdown = await readFile(join(root, 'roles', role.id, 'decision_model.md'), 'utf8');
    const model = JSON.parse(markdown.match(/```json\s*([\s\S]*?)\s*```/)[1]);
    assert.deepEqual(role.rules, model.rules.map(rule => rule.type), role.id);
  }
});
test('skill discovery points to complete graph methods and mode routing',async()=>{
 assert.ok(Object.keys(skillCatalog).length>=10);
 for(const [id,s] of Object.entries(skillCatalog)){const md=await readFile(join(root,'skills',`${id}.md`),'utf8');assert.equal(md.split('\n')[1], `name: ${id}`);assert.ok(md.includes(s.description));}
 const router=await readFile(join(root,'skills','visual-direction-adapter.md'),'utf8');
 for(const term of ['explorationMode','surfaceMode','brand-territory','product-structure','surface-composition','approved project brand']) assert.ok(router.includes(term));
 const sprint=await readFile(join(root,'skills','concept-sprint.md'),'utf8');assert.match(sprint,/3–5 distinct static concept images/);assert.match(sprint,/one HTML gallery/);
});
test('every role skill resolves to discovery metadata',()=>{ for(const ids of Object.values(roleSkills)) for(const id of ids) assert.ok(skillCatalog[id]); });
test('optional attribution resolves to metadata, never source checkout paths',async()=>{
 const references=JSON.parse(await readFile(join(root,'sources','references.json'),'utf8'));
 const sources=new Set(references.sources.map(source=>source.id));
 for(const skill of Object.values(skillCatalog)) {
  assert.equal(skill.upstreamSources,undefined);
  for(const id of skill.optionalReferenceIds??[]) assert.ok(sources.has(id),`unknown source ${id}`);
 }
 assert.deepEqual(skillCatalog['hallmark-design-review'].optionalReferenceIds,['hallmark']);
 for(const role of ['design-director','product-designer','design-engineer','design-qa-accessibility','art-director']) {
  assert.ok(roleSkills[role].includes('hallmark-design-review'));
 }
});
test('every graph decision is explicit and manual decisions are human-owned',async()=>{
 for(const node of graphs.flatMap(graph=>graph.nodes).filter(node=>node.type==='decision')){
  const modelText=await readFile(join(root,'roles',node.role,'decision_model.md'),'utf8');
  const json=JSON.parse(modelText.match(/```json\s*([\s\S]*?)\s*```/)[1]);
  const rule=json.rules.find(item=>item.type===node.decisionType); assert.ok(rule,`${node.decisionType} missing for ${node.role}`);
  for(const mode of ['manual','assisted','autonomous']) assert.ok(rule.modes[mode],`${node.decisionType} missing ${mode}`);
  assert.ok(rule.modes.manual.allowedRoles.includes(node.role));
  assert.ok(rule.modes.manual.allowedRoles.includes('human-owner'));
  assert.deepEqual(rule.modes.manual.allowedKinds,['human']);
  assert.equal(rule.modes.manual.requiresHuman,true);
 }
 const modelText=await readFile(join(root,'roles','head-of-design','decision_model.md'),'utf8');
 const model=JSON.parse(modelText.match(/```json\s*([\s\S]*?)\s*```/)[1]);
 const selection=model.rules.find(item=>item.type==='concept-selection');
 for(const policy of Object.values(selection.modes)){assert.ok(policy.allowedRoles.includes('head-of-design'));assert.ok(policy.allowedRoles.includes('human-owner'));assert.deepEqual(policy.allowedKinds,['human']);assert.equal(policy.requiresHuman,true);}
});


test('assurance methods are embedded for isolated roles and mapped to portable workflows', async()=>{
 const {pack}=await import('../../index.mjs');
 const workflows=JSON.parse(await readFile(resolve(root,'..','workflows.json'),'utf8'))['creative-team'].workflows;
 const methods=['interface-critique','interface-technical-audit','interface-adaptation-hardening'];
 for(const id of methods){
  assert.ok(pack.roles['design-qa-accessibility'].skills.includes(id));
  assert.ok(pack.skills[id].content.length>500);
  for(const graph of ['design-assurance','g3-visual-contract']) assert.ok(workflows[graph].skills.includes(id));
 }
 assert.ok(pack.roles['design-systems-designer'].skills.includes('implementation-design-documentation'));
 assert.ok(workflows['design-system-evolution'].skills.includes('implementation-design-documentation'));
 const assurance=graphs.find(graph=>graph.id==='design-assurance');
 assert.match(assurance.nodes.find(node=>node.id==='visual-review').purpose,/independent observations before tool results/);
 assert.match(assurance.nodes.find(node=>node.id==='behavior-review').purpose,/interface-technical-audit/);
});


test('documented assurance example satisfies artifact and cross-review contracts', async()=>{
 const {validateCreativeArtifact}=await import('../../contracts/validate.mjs');
 const {assertAssuranceConsistency}=await import('../../contracts/assurance.mjs');
 const doc=await readFile(resolve(root,'..','..','docs','creative-assurance.md'),'utf8');
 const example=JSON.parse(doc.match(/~~~json\s*([\s\S]*?)\s*~~~/)[1]);
 for(const [kind,payload] of Object.entries(example)) assert.deepEqual(validateCreativeArtifact(kind,payload),{valid:true,errors:[]},kind);
 assert.doesNotThrow(()=>assertAssuranceConsistency({subject:example.review_subject,visual:example.visual_review_findings,behavior:example.behavior_review_findings,report:example.design_review,outcome:'revision-required',reviewerId:'reviewer-disposition',sourceReviewerIds:{visual:'reviewer-visual',behavior:'reviewer-behavior'}}));
});
