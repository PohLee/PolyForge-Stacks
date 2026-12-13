import { canonical, sha256 } from '../scheduling/canonical.mjs';
export const DECISION_COLUMNS = Object.freeze('schemaVersion seq eventId decisionId atUtc projectId deliveryId runId scopeRef subjectVersion actorRef role modelRef action status choice reason alternative evidenceRef authorityRef supersedes'.split(' '));
export const ACTIONS = Object.freeze(['scope','risk','sequence','resources','verification','findings','handoff','check-order','alternatives','proposals','refusals','waits']);
const statuses = ['proposed','approved','executed','rejected','revoked','superseded'];
const fail = code => { const e = new Error(code); e.code = code; throw e; };
export const isMaterial = action => ACTIONS.includes(action);
export function sanitizeRationale(value) {
  if (typeof value !== 'string' || value.length > 500 || /\]\(https?:\/\//i.test(value) || /(?:-----BEGIN .*PRIVATE KEY-----|\b(?:sk|ghp|github_pat)_[A-Za-z0-9_-]{12,})/.test(value)) fail('invalid_rationale');
  return value;
}
export function validateDecisionRow(row) {
  if (!row || Object.keys(row).some(k => !DECISION_COLUMNS.includes(k)) || !['1',1].includes(row.schemaVersion) || !Number.isSafeInteger(Number(row.seq)) || Number(row.seq) < 1 || !/^[A-Za-z0-9_.:-]+$/.test(row.eventId ?? '') || !/^[A-Za-z0-9_.:-]+$/.test(row.decisionId ?? '') || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(row.atUtc ?? '') || !Number.isFinite(Date.parse(row.atUtc)) || !row.projectId || !row.deliveryId || !row.actorRef || !row.role || !isMaterial(row.action) || !statuses.includes(row.status)) fail('invalid_decision_row');
  if (row.modelRef && row.modelRef !== 'unknown' && !/^[^\s/]+\/[^\s@]+@[^\s]+$/.test(row.modelRef)) fail('invalid_model');
  for (const value of Object.values(row)) { if (value != null && !['string', 'number'].includes(typeof value)) fail('invalid_decision_row'); sanitizeRationale(String(value ?? '')); }
  return true;
}
const escapeCell = value => { let s = String(value ?? '').replaceAll('\\','\\\\').replaceAll('\t','\\t').replaceAll('\r','\\r').replaceAll('\n','\\n'); if (/^\s*[=+\-@]/.test(s)) s = `'${s}`; return s; };
export function encodeDecisionsTsv(rows) {
  const ordered = [...rows].sort((a,b) => Number(a.seq) - Number(b.seq));
  ordered.forEach(validateDecisionRow);
  const bytes = `${DECISION_COLUMNS.join('\t')}\n${ordered.map(row => DECISION_COLUMNS.map(k => escapeCell(row[k])).join('\t')).join('\n')}${ordered.length ? '\n' : ''}`;
  return { bytes, digest: sha256(bytes) };
}
export function decisionChain(events) {
  let digest = sha256('polyforge.decision-chain/1'); let seq = 0;
  for (const event of events.filter(e => e.type?.startsWith('decision.'))) { seq++; digest = sha256([digest, event.digest]); }
  return { lastSeq: seq, decisionChainDigest: digest };
}
export function resolveAuthority(ref, store, context) { return typeof store?.verify === 'function' && store.verify(ref, context) === true; }
export function appendDecision(rows, row, { owner, expected, instanceId, authorityStore } = {}) {
  if (!owner || owner.state !== 'active' || owner.writerInstanceId !== instanceId || owner.epoch !== expected?.epoch || owner.revision !== expected?.revision) fail('stale_writer');
  return reduceDecisionHistory(rows, row, { authorityStore });
}
export function reduceDecisionHistory(rows, row, { authorityStore } = {}) {
  validateDecisionRow(row);
  const duplicate = rows.find(r => r.eventId === row.eventId);
  if (duplicate) { if (canonical(duplicate) !== canonical(row)) fail('event_conflict'); return rows; }
  if (Number(row.seq) !== rows.length + 1 || rows.some(r => r.deliveryId !== row.deliveryId || r.projectId !== row.projectId)) fail('decision_sequence');
  const history = rows.filter(r => r.decisionId === row.decisionId); const last = history.at(-1);
  if (row.status === 'proposed' ? !!last : !last) fail('invalid_transition');
  const permitted = { proposed: ['approved','rejected','executed'], approved: ['executed','revoked','superseded'], executed: ['superseded'] };
  if (last && !permitted[last.status]?.includes(row.status)) fail('invalid_transition');
  if (row.status === 'approved' && !resolveAuthority(row.authorityRef, authorityStore, row)) fail('authority_invalid');
  if (row.status === 'executed' && (!row.evidenceRef?.startsWith('operation:') || (last.status === 'proposed' && (!row.authorityRef?.startsWith('policy:') || !resolveAuthority(row.authorityRef, authorityStore, row))))) fail('authority_invalid');
  if (row.status === 'executed' && row.eventId !== executionEventId(row.decisionId, row.evidenceRef.slice(10))) fail('invalid_execution_id');
  if (row.status === 'approved' && row.supersedes) fail('replacement_requires_atomic_pair');
  if (row.status === 'superseded') fail('replacement_requires_atomic_pair');
  return [...rows, { ...row }];
}
export const executionEventId = (decisionId, operationId) => sha256([decisionId, 'executed', operationId]).slice(7,31);
export function activateReplacement(rows, approved, superseded, context) {
  if (!approved.supersedes || approved.supersedes !== superseded.decisionId || approved.status !== 'approved' || superseded.status !== 'superseded' || superseded.supersedes || approved.atUtc !== superseded.atUtc || superseded.choice !== approved.decisionId || Number(superseded.seq) !== Number(approved.seq) + 1) fail('invalid_replacement');
  validateDecisionRow(approved); validateDecisionRow(superseded);
  const original = rows.filter(r => r.decisionId === superseded.decisionId).at(-1);
  const proposal = rows.filter(r => r.decisionId === approved.decisionId).at(-1);
  if (!original || !['approved','executed'].includes(original.status) || proposal?.status !== 'proposed' || proposal.supersedes !== original.decisionId || !resolveAuthority(approved.authorityRef, context.authorityStore, approved)) fail('invalid_replacement');
  const temp = appendDecision(rows, { ...approved, supersedes: '' }, context);
  if (superseded.projectId !== approved.projectId || superseded.deliveryId !== approved.deliveryId || temp.some(r => r.eventId === superseded.eventId)) fail('invalid_replacement');
  return [...temp.slice(0,-1), { ...approved }, { ...superseded }];
}
export function effectiveDecision(rows, scopeRef, action) {
  const latest = new Map(); for (const row of rows) if (row.scopeRef === scopeRef && row.action === action) latest.set(row.decisionId, row);
  return [...latest.values()].filter(row => ['approved','executed'].includes(row.status)).sort((a,b) => Number(b.seq)-Number(a.seq))[0] ?? null;
}
export function buildExport(rows, { deliveryId, scope, decisionChainDigest, generatedAt, canView }) {
  if (!scope || !['owner','filtered'].includes(scope.kind) || !scope.audience || !scope.filterDigest || rows.some(r => r.deliveryId !== deliveryId)) fail('invalid_export_scope');
  if (scope.audience === 'blind') fail('access_required');
  if (typeof canView !== 'function') fail('access_required');
  if (scope.kind === 'owner' && scope.audience !== 'owner') fail('access_required');
  rows.forEach(validateDecisionRow);
  rows = filterRows(rows, scope.audience, canView);
  const bytes = `${DECISION_COLUMNS.join('\t')}\n${rows.map(row => DECISION_COLUMNS.map(k => escapeCell(row[k])).join('\t')).join('\n')}${rows.length ? '\n' : ''}`;
  const encoded = { bytes, digest: sha256(bytes) };
  return { ...encoded, sidecar: { schema: 'polyforge.decisions-sync/1', deliveryId, scope, lastSeq: rows.reduce((n,r) => Math.max(n, Number.isSafeInteger(Number(r.seq)) ? Number(r.seq) : 0), 0), decisionChainDigest: scope.kind === 'owner' ? decisionChainDigest : null, rowCount: rows.length, fileDigest: encoded.digest, generatedAt, status: 'in_sync' } };
}
export function verifyExport(bytes, sidecar, regenerated) {
  return !!bytes && !!sidecar && sidecar.status === 'in_sync' && sha256(bytes) === sidecar.fileDigest && regenerated.digest === sidecar.fileDigest && JSON.stringify(sidecar) === JSON.stringify(regenerated.sidecar) ? { status: 'in_sync' } : { status: 'out_of_sync', reason: 'export_mismatch' };
}
export function filterRows(rows, audience, canView) {
  if (audience === 'blind') return [];
  if (typeof canView !== 'function') fail('access_required');
  return rows.map(row => { let visible = false; const cells = Object.entries(row).map(([key,value]) => { const allowed = canView(audience, row, key) === true; visible ||= allowed; return [key, allowed ? value : 'redacted']; }); return visible ? Object.fromEntries(cells) : null; }).filter(Boolean);
}
