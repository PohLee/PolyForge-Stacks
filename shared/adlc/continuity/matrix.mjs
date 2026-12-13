import { createHash, sign, verify } from 'node:crypto';
import { canonical, sha256 } from '../scheduling/canonical.mjs';

const digestBytes = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const glob = pattern => new RegExp('^' + pattern.split('**').map(part => part.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*') + '$');
export function decideApplicability({base, candidate, diff, impactMap}) {
  const hits = [], surfaces = new Set();
  let unknown = !Array.isArray(diff) || !impactMap?.approvedBy || !impactMap?.digest || !Array.isArray(impactMap?.rules);
  for (const path of Array.isArray(diff) ? diff : []) {
    const name = typeof path === 'string' ? path : path?.path;
    const rule = typeof name === 'string' && impactMap?.rules?.find(r => glob(r.glob).test(name));
    if (!rule || !['frontend','backend','api','docs','test','infra'].includes(rule.class)) { unknown = true; continue; }
    hits.push({path:name, class:rule.class, glob:rule.glob});
    if (rule.class === 'frontend') for (const s of rule.surfaces ?? []) surfaces.add(s);
    for (const pkg of impactMap.sharedPackages ?? []) if (name === pkg.name || name.startsWith(pkg.name + '/')) for (const s of pkg.consumers ?? []) surfaces.add(s);
  }
  const decision = unknown ? 'hold-pe' : hits.some(h => h.class === 'frontend') || surfaces.size ? 'applicable' : 'not-applicable';
  const inputs = {base, candidate, diff:diff ?? null, impactMap:impactMap ?? null};
  return {base,candidate,decision,affectedSurfaces:[...surfaces].sort(), evidence:{diffDigest:sha256(diff ?? null), impactMapDigest:impactMap?.digest ?? null, hits}, applicabilityDigest:sha256(inputs), existingChecksRemainRequired:true};
}
export function assertApplicable(record, inputs) {
  if (record?.decision !== 'applicable' || !inputs || decideApplicability(inputs).applicabilityDigest !== record.applicabilityDigest || decideApplicability(inputs).decision !== 'applicable') throw new Error('matrix_hold_pe_or_stale');
}
export function createRunPlan(record, inputs, plan) { assertApplicable(record, inputs); if (!plan?.rows?.length) return {status:'unverified',reasonCode:'no_runnable_target'}; return {...plan, applicabilityDigest:record.applicabilityDigest}; }
export const FALLBACK_ELIGIBLE = Object.freeze(['not_installed','not_permitted','version_unsupported','raw_png_unavailable','viewport_control_unavailable','session_correlation_unavailable','instrumentation_unavailable','signing_unavailable','private_capture_unassured','worker_lacks_adapter']);
export function decideProvider({requested='host',fallback='none',approvedProviders=[],probe={},phase='before-capture'}) {
  if (!['host','codex-capture'].includes(requested) || !['none','host'].includes(fallback) || (requested === 'host' && fallback !== 'none')) throw new Error('invalid capture settings');
  let reason = probe.reason;
  if (!reason && requested === 'codex-capture') {
    for (const [field, code] of [['installed','not_installed'],['permitted','not_permitted'],['versionSupported','version_unsupported'],['rawPngAccess','raw_png_unavailable'],['viewportControl','viewport_control_unavailable'],['sessionCorrelation','session_correlation_unavailable'],['instrumentation','instrumentation_unavailable'],['signing','signing_unavailable'],['privateCapture','private_capture_unassured']]) if (probe[field] !== true) { reason=code; break; }
  }
  if (!reason && requested === 'host' && probe.usable !== true) reason='host_runner_missing';
  if (!approvedProviders.includes(requested)) reason='provider_unavailable';
  if (!reason) return {status:'ready',actual:requested,version:probe.version};
  if (requested === 'codex-capture' && fallback === 'host' && phase === 'before-capture' && FALLBACK_ELIGIBLE.includes(reason) && approvedProviders.includes('host') && probe.hostUsable === true) return {status:'ready',actual:'host',requested,fallbackReason:reason};
  return {status:'unverified',actual:null,reasonCode:phase !== 'before-capture' ? 'capability_lost' : reason};
}
export function classifyImage(image, binding) {
  const positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
  const valid = image && binding && [binding.viewport?.w,binding.viewport?.h,binding.dpr,image.width,image.height].every(positive) && ['observationId','contextId','navigationId','buildDigest'].every(key => typeof binding[key] === 'string' && binding[key].length > 0) && image.echoedObservationId === binding.observationId && image.echoedContextId === binding.contextId && image.navigationId === binding.navigationId && image.checkpoint0 && image.checkpoint0 === image.checkpoint1 && image.buildDigestObserved === binding.buildDigest && image.width === binding.viewport?.w * binding.dpr && image.height === binding.viewport?.h * binding.dpr;
  return valid ? 'correlated' : 'diagnostic_only';
}
export function chargeMatrixStart(state, {matrixId,operationId,buildDigest}, policy={}) {
  const starts = state?.starts ?? []; const key=sha256([matrixId,operationId]);
  if (!Number.isSafeInteger(policy.maxStartsPerDelivery) || policy.maxStartsPerDelivery < 1 || !Number.isSafeInteger(policy.maxStartsPerBuild ?? 3) || (policy.maxStartsPerBuild ?? 3) < 1) return {status:'waiting',reasonCode:'matrix_budget_invalid',state};
  if (starts.some(s => s.key === key)) return {status:'charged',state};
  if (starts.filter(s => s.buildDigest === buildDigest).length >= (policy.maxStartsPerBuild ?? 3) || starts.length >= (policy.maxStartsPerDelivery ?? Infinity)) return {status:'waiting',reasonCode:'matrix_budget_exhausted',state};
  return {status:'charged',state:{...state,starts:[...starts,{key,buildDigest}]}};
}
export function evaluateRules(facts, rules={}) {
  const tolerance=rules?.overflow?.tolerancePx ?? 1, configuredMin=rules?.smallTarget?.minPx ?? 24;
  const measured = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  const validTolerance = measured(tolerance), validMinimum = measured(configuredMin) && configuredMin >= 24;
  const documentValid = measured(facts?.document?.scrollWidth) && measured(facts?.document?.clientWidth) && facts.document.clientWidth > 0;
  const clipsValid = Array.isArray(facts?.clipChecks) && facts.clipChecks.every(c => c && typeof c.clipped === 'boolean' && (c.approvedLocalScroll === undefined || typeof c.approvedLocalScroll === 'boolean'));
  const overflow = !validTolerance || !documentValid || !clipsValid ? 'unverified' : facts.document.scrollWidth - facts.document.clientWidth > tolerance || facts.clipChecks.some(c => c.clipped && !c.approvedLocalScroll) ? 'fail' : 'pass';
  const controlsValid = Array.isArray(facts?.controls) && facts.controls.every(c => c && typeof c.enabled === 'boolean' && typeof c.visible === 'boolean' && (!(c.enabled && c.visible) || measured(c.width) && measured(c.height)));
  const targets = !validMinimum || facts?.measurementReliable !== true || !controlsValid ? 'unverified' : facts.controls.some(c => c.enabled && c.visible && (c.width < configuredMin || c.height < configuredMin)) ? 'fail' : 'pass';
  const entriesValid = Array.isArray(facts?.entries) && facts.entries.every(e => e && typeof e.type === 'string' && e.type.length > 0 && (e.exempt === undefined || typeof e.exempt === 'boolean'));
  const exceptions = rules?.consoleErrors?.approvedExceptionIds;
  const exempt = entry => entry.exempt === true && typeof entry.exceptionRef === 'string' && Array.isArray(exceptions) && exceptions.includes(entry.exceptionRef);
  const consoleResult = facts?.collection?.startedBeforeNavigation !== true || facts?.collection?.completedAtReadiness !== true || !entriesValid ? 'unverified' : facts.entries.some(e => ['console.error','uncaught','unhandledrejection'].includes(e.type) && !exempt(e)) ? 'fail' : 'pass';
  return [{rule:'overflow-clipping',result:overflow},{rule:'small-target',result:targets},{rule:'console-errors',result:consoleResult}];
}
export function selectAttempt(attempts, builds=[]) {
  if (!attempts.length) return null;
  const sorted=[...attempts].sort ( (a,b) => (a.attemptNo ?? 0)-(b.attemptNo ?? 0) || String(a.attemptId).localeCompare(String(b.attemptId)) );
  const failures=sorted.filter(a => a.correlated === true && a.checkResults?.some(r => r.result === 'fail'));
  const unresolved=failures.filter(f => !sorted.some(a => a.correlated === true && a.buildDigest !== f.buildDigest && builds.some(b => b.from === f.buildDigest && b.to === a.buildDigest && b.commits?.length) && a.checkResults?.every(r => r.result === 'pass')));
  return unresolved[0] ?? sorted.at(-1);
}
export function signRecord(domain, record, privateKey) { return sign(null, Buffer.from(`${domain}\n${canonical(record)}`), privateKey).toString('base64'); }
export function verifyMatrixBundle(bundle, trust, expected) {
  try { return inspectMatrixBundle(bundle, trust, expected); }
  catch { return {status:'rejected',perRow:[],quarantined:[{ref:'bundle',reasonCode:'malformed_bundle',explain:'malformed_bundle'}],diagnostics:[]}; }
}
function inspectMatrixBundle(bundle, trust, expected) {
  const quarantined=[], perRow=[]; const bad=(ref,reasonCode) => quarantined.push({ref,reasonCode,explain:reasonCode});
  const manifest=bundle?.manifest; if (manifest?.schema !== 'polyforge.matrix-manifest/1') return {status:'rejected',perRow,quarantined:[{ref:'manifest',reasonCode:'wrong_version',explain:'wrong_version'}],diagnostics:[]};
  const checkSig=(record, signature, keyId, domain, ref) => {
    const anchor=trust?.anchors?.find(a => a.keyId === keyId && !a.revoked && a.role === 'executor' && typeof a.principal === 'string' && a.principal.length > 0 && Number.isFinite(Date.parse(record.timestamp)) && Number.isFinite(Date.parse(a.validFrom)) && Number.isFinite(Date.parse(a.validTo)) && Date.parse(a.validFrom) <= Date.parse(record.timestamp) && Date.parse(record.timestamp) <= Date.parse(a.validTo));
    if (!anchor) { bad(ref,'unknown_signer'); return false; }
    if ((expected.authorExecutionIds ?? []).includes(anchor.principal)) { bad(ref,'author_signed_independent'); return false; }
    try { if (verify(null,Buffer.from(`${domain}\n${canonical(record)}`),anchor.spki,Buffer.from(signature ?? '', 'base64'))) return true; } catch {}
    bad(ref,'invalid_signature'); return false;
  };
  checkSig(manifest,bundle.signature,manifest.executor?.keyId,'polyforge.matrix-manifest/1','manifest');
  for (const key of ['planDigest','matrixDigest','buildDigest','subjectVersion']) if (!expected[key] || manifest[key] !== expected[key]) bad('manifest','replayed_old_version');
  const selected=manifest.selected ?? []; if (new Set(selected.map(x=>x.rowId)).size !== selected.length) bad('manifest','duplicate_selected_row');
  const expectedRows=expected.rows ?? []; if (!expectedRows.length || !Array.isArray(expected.startedAttemptIds)) bad('manifest','partial_set_for_all'); for (const id of expectedRows) if (!selected.some(s=>s.rowId===id)) bad(id,'row_omitted');
  if (canonical([...(manifest.expectedRows ?? [])].sort()) !== canonical([...expectedRows].sort())) bad('manifest','partial_set_for_all');
  const attempts=bundle.attempts ?? [];
  for (const id of expected.startedAttemptIds ?? []) if (!attempts.some(a=>a.record?.attemptId === id) || !(manifest.attempts ?? []).includes(id)) bad(id,'attempt_omitted');
  for (const a of attempts) {
    const r=a.record, ref=r?.attemptId ?? 'attempt';
    if (r?.schema !== 'polyforge.matrix-row/1') { bad(ref,'wrong_version'); continue; }
    checkSig(r,a.signature,r.executor?.keyId,'polyforge.matrix-row/1',ref);
    if (!(manifest.attempts ?? []).includes(ref)) bad(ref,'attempt_omitted');
    if (r.buildDigest !== expected.buildDigest || r.matrixDigest !== expected.matrixDigest || r.subjectVersion !== expected.subjectVersion) bad(ref,'replayed_old_version');
    for (const [field,file] of [['pngDigest','png'],['geometryDigest','geometry'],['eventsDigest','events'],['logDigest','log']]) if (r[field] && (!a.files?.[file] || digestBytes(a.files[file]) !== r[field])) bad(ref,a.files?.[file] ? 'substitution' : 'missing_file');
    if ((!r.pngDigest && !r.imageAbsent?.reason) || !r.geometryDigest || !r.eventsDigest) bad(ref,'missing_file');
    if (!a.facts || canonical(evaluateRules(a.facts,expected.rules)) !== canonical(r.checkResults)) bad(ref,'substitution');
    if (!a.binding || !a.sessionEvidence || classifyImage(a.sessionEvidence,a.binding) !== 'correlated' || sha256(a.sessionEvidence) !== r.sessionEvidenceDigest || a.binding.rowId !== r.rowId || a.binding.attemptId !== r.attemptId || a.binding.buildDigest !== r.buildDigest) bad(ref,'invalid_correlation');
    if (!a.signature || !(manifest.rowSignatureRefs ?? []).some(x => x.attemptId === ref && x.signature === a.signature)) bad(ref,'attempt_omitted');
    if (r.retryOf && (!attempts.some(x=>x.record?.attemptId === r.retryOf && x.record?.rowId === r.rowId) || !(expected.authorizedRetries ?? []).includes(ref))) bad(ref,'attempt_omitted');
    perRow.push({rowId:r.rowId,attemptId:ref,checkResults:r.checkResults});
  }
  for (const s of selected) { const group=attempts.filter(a=>a.record?.rowId===s.rowId).map(a=>({...a.record,correlated:classifyImage(a.sessionEvidence,a.binding)==='correlated' && sha256(a.sessionEvidence)===a.record.sessionEvidenceDigest})); if (!group.length || selectAttempt(group,expected.repairs)?.attemptId !== s.attemptId) bad(s.rowId,'substitution'); }
  if (new Set(attempts.map(a => a.record?.attemptId)).size !== attempts.length || new Set(manifest.attempts ?? []).size !== (manifest.attempts ?? []).length || (manifest.attempts ?? []).some(id => !attempts.some(a => a.record?.attemptId === id))) bad('manifest','attempt_omitted');
  if (selected.some(s => !expectedRows.includes(s.rowId)) || expectedRows.some(id => selected.filter(s => s.rowId === id).length !== 1)) bad('manifest','partial_set_for_all');
  const missingTrust = quarantined.some(q => q.reasonCode === 'unknown_signer');
  return {status: quarantined.some(q => q.reasonCode !== 'unknown_signer') ? 'rejected' : 'incomplete',perRow,quarantined,diagnostics: ['Authoritative reconciliation and selection proof verification are not complete.']};
}
