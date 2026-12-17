import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { readDocument, withLocks, writeDocument } from './scheduler-store.mjs';
import { canonical, sha256 } from '../shared/adlc/scheduling/index.mjs';
import { decideApplicability, createRunPlan, decideProvider, chargeMatrixStart, classifyImage, evaluateRules, selectAttempt } from '../shared/adlc/continuity/matrix.mjs';

const fail=code=>{const error=new Error(code);error.code=code;throw error;};
const bytes=(domain,body)=>Buffer.from(`${domain}\n${canonical(body)}`);
const digestBytes=buffer=>`sha256:${createHash('sha256').update(buffer).digest('hex')}`;
const safeId=value=>typeof value==='string' && /^[A-Za-z0-9_.:-]{1,160}$/.test(value);
const finitePositive=value=>typeof value==='number' && Number.isFinite(value) && value>0;
const clone=value=>structuredClone(value);
function noRowModel(value) {
  if (Array.isArray(value)) return value.every(noRowModel);
  return !value || typeof value!=='object' || Object.entries(value).every(([key,v])=>!/^models?(?:id|ref|name|provider)?$/i.test(key) && noRowModel(v));
}

// Synchronous locked transitions only. Custody and signer are protected host
// services; neither their functions nor their assertions come from request JSON.
export function createMatrixJournal({directory,projectId,deliveryId,custody,signer}) {
  if (!path.isAbsolute(directory ?? '') || !projectId || !deliveryId || typeof custody?.attest !== 'function' || typeof custody?.verify !== 'function' || typeof signer?.sign !== 'function' || typeof signer?.verify !== 'function') fail('journal_unavailable');
  const file=path.join(directory,'matrix-journal.json');
  function protect() {
    const evidence=custody.attest({directory,projectId,deliveryId});
    if (!evidence || typeof evidence!=='object' || evidence.directory!==directory || evidence.projectId!==projectId || evidence.deliveryId!==deliveryId || custody.verify(evidence)!==true) fail('journal_unavailable');
  }
  function load() {
    protect();
    const stored=readDocument(file);
    if (!stored) return {schema:'polyforge.matrix-journal/1',projectId,deliveryId,revision:0,starts:[],jobs:[],attempts:[],late:[]};
    const {signature,...body}=stored;
    if (body.schema!=='polyforge.matrix-journal/1' || body.projectId!==projectId || body.deliveryId!==deliveryId || !Number.isSafeInteger(body.revision) || body.revision<1 || !Array.isArray(body.starts) || !Array.isArray(body.jobs) || !Array.isArray(body.attempts) || !Array.isArray(body.late) || typeof signature!=='string' || signer.verify(bytes('polyforge.matrix-journal/1',body),signature)!==true) fail('journal_tampered');
    return body;
  }
  function read() {return withLocks([directory],()=>clone(load()));}
  function signedSnapshot() {
    return withLocks([directory],()=>{
      const body=load(), stored=readDocument(file);
      return stored ? {body:clone(body),signature:stored.signature} : null;
    });
  }
  function transact(change) {
    return withLocks([directory],()=>{
      const current=load(), next=clone(current), result=change(next);
      if (result && typeof result.then==='function') fail('async_journal_transition');
      if (canonical(current)!==canonical(next)) {
        next.revision=current.revision+1;
        const signature=signer.sign(bytes('polyforge.matrix-journal/1',next));
        if (typeof signature!=='string' || signer.verify(bytes('polyforge.matrix-journal/1',next),signature)!==true) fail('journal_signing_unavailable');
        writeDocument(file,{...next,signature},current.revision);
      }
      return clone(result);
    });
  }
  return Object.freeze({read,signedSnapshot,transact,projectId,deliveryId});
}

// Facts, approval, runners, reservations, custody and signing are trusted host
// services installed at construction. Requests contain only an operation ID.
// Reservation reconciliation must fence the old lease at the resource service:
// an in-flight reserve may not succeed after its lease is declared stopped.
export function createMatrixHost({journal,factsService,impactService,planService,adapters={},reservationService,signingService,budget,projectId,deliveryId}) {
  if (!journal || journal.projectId!==projectId || journal.deliveryId!==deliveryId || typeof factsService?.readComparison!=='function' || typeof impactService?.readApproved!=='function' || typeof impactService?.verifyApproval!=='function' || typeof planService?.readApproved!=='function' || typeof planService?.verifyApproval!=='function' || typeof reservationService?.reserve!=='function' || typeof reservationService?.verifyReservation!=='function' || typeof reservationService?.release!=='function' || typeof reservationService?.verifyRelease!=='function' || typeof reservationService?.reconcile!=='function' || typeof reservationService?.verifyReconciliation!=='function' || typeof signingService?.sign!=='function' || typeof signingService?.verify!=='function' || !signingService?.keyId || !Number.isSafeInteger(budget?.matrixRuns) || budget.matrixRuns<1 || !Number.isSafeInteger(budget?.maxPerBuild ?? 3) || (budget.maxPerBuild ?? 3)<1 || !Number.isSafeInteger(budget?.maxAttemptsPerRow ?? 3) || (budget.maxAttemptsPerRow ?? 3)<1) fail('matrix_host_unavailable');
  // matrixRuns counts job starts; this separate cap counts every row reservation attempt.
  const maxRuns=budget.matrixRuns, maxPerBuild=budget.maxPerBuild ?? 3, maxAttemptsPerRow=budget.maxAttemptsPerRow ?? 3;
  const allowedAdapters=Object.freeze({...adapters});
  const jobs=s=>s.jobs;
  const find=(s,id)=>jobs(s).find(j=>j.operationId===id);
  const attemptsFor=(s,id)=>s.attempts.filter(a=>a.jobId===id);
  async function preview() {
    const comparison=await factsService.readComparison({projectId,deliveryId});
    if (!comparison || comparison.projectId!==projectId || comparison.deliveryId!==deliveryId || !comparison.base || !comparison.candidate || !comparison.buildDigest || !comparison.subjectVersion || !Array.isArray(comparison.diff)) return {status:'hold-pe',reasonCode:'comparison_unverified'};
    const impact=await impactService.readApproved({projectId,deliveryId,comparison:clone(comparison)});
    if (!impact || await impactService.verifyApproval({projectId,deliveryId,comparison:clone(comparison),impactMap:clone(impact)})!==true) return {status:'hold-pe',reasonCode:'impact_map_unverified'};
    const inputs={base:comparison.base,candidate:comparison.candidate,diff:comparison.diff,impactMap:impact};
    let applicability;
    try {applicability=decideApplicability(inputs);} catch {return {status:'hold-pe',reasonCode:'impact_map_invalid'};}
    if (applicability.decision!=='applicable') return {status:applicability.decision,applicability};
    const plan=await planService.readApproved({projectId,deliveryId,comparison:clone(comparison),applicability:clone(applicability)});
    if (!plan || await planService.verifyApproval({projectId,deliveryId,comparison:clone(comparison),applicability:clone(applicability),plan:clone(plan)})!==true) return {status:'hold-pe',reasonCode:'plan_unverified'};
    if (!safeId(plan.matrixId) || !Array.isArray(plan.rows) || !plan.rows.length || !Array.isArray(plan.approvedProviders) || plan.rows.some(r=>!r || !safeId(r.rowId) || !noRowModel(r) || !finitePositive(r.viewport?.w) || !finitePositive(r.viewport?.h) || !finitePositive(r.dpr)) || new Set(plan.rows.map(r=>r.rowId)).size!==plan.rows.length) return {status:'hold-pe',reasonCode:'invalid_plan'};
    let resolved;
    try {resolved=createRunPlan(applicability,inputs,plan);} catch {return {status:'hold-pe',reasonCode:'invalid_plan'};}
    return {status:'ready',comparison:clone(comparison),applicability,plan:resolved,planDigest:sha256(resolved)};
  }
  async function probe(provider) {
    const adapter=allowedAdapters[provider];
    if (!adapter || typeof adapter.probe!=='function' || typeof adapter.capture!=='function') return provider==='host'?{usable:false}:{reason:'not_installed'};
    try {const value=await adapter.probe();return value && typeof value==='object' && !Array.isArray(value)?{...value}:provider==='host'?{usable:false}:{reason:'worker_lacks_adapter'};} catch {return provider==='host'?{usable:false}:{reason:'worker_lacks_adapter'};}
  }
  async function choose(plan) {
    const requested=plan.capture?.provider ?? 'host', fallback=plan.capture?.fallback ?? 'none';
    const result=await probe(requested);
    let hostProbe;
    if (requested==='codex-capture' && fallback==='host') {hostProbe=await probe('host');result.hostUsable=hostProbe.usable===true;}
    try {const choice=decideProvider({requested,fallback,approvedProviders:plan.approvedProviders,probe:result,phase:'before-capture'});return choice.actual==='host' && choice.fallbackReason ? {...choice,version:hostProbe?.version} : choice;} catch {return {status:'unverified',reasonCode:'invalid_capture_settings'};}
  }
  function authenticCapture(a) {
    try { return a?.captureOutcome==='verified' && !!a.record && typeof a.signature==='string' && signingService.verify(bytes('polyforge.matrix-row/1',a.record),a.signature)===true; } catch { return false; }
  }
  function verifiedCapture(a) {
    const r=a?.record;
    return authenticCapture(a) && Number.isSafeInteger(r.sequence) && r.sequence>0 && typeof r.providerVersion==='string' && !!r.providerVersion.trim() && r.observedProviderVersion===r.providerVersion && (!Object.hasOwn(a,'executingProviderVersion') || a.executingProviderVersion===r.providerVersion);
  }
  function outcomeEvidence(a) {
    return verifiedCapture(a) || authenticCapture(a) && a.record.checkResults?.some(c=>c.result==='fail');
  }
  // A retained job may supply a pass only while its plan and rows still hash to the digests
  // recorded when the job was created. Ordinary and late attempts share this one check.
  // Historical or damaged records are never rewritten; they simply cannot supply a pass.
  function retainedPlan(job) {
    try {
      const plan=job?.plan;
      return !!job && typeof job==='object' && safeId(job.jobId) && !!plan && typeof plan==='object' && !Array.isArray(plan) && safeId(plan.matrixId) && plan.matrixId===job.matrixId &&
        Array.isArray(plan.rows) && plan.rows.length>0 && Array.from(plan.rows).every(row=>!!row && safeId(row.rowId) && finitePositive(row.viewport?.w) && finitePositive(row.viewport?.h) && finitePositive(row.dpr)) &&
        new Set(plan.rows.map(row=>row.rowId)).size===plan.rows.length &&
        typeof job.planDigest==='string' && typeof job.matrixDigest==='string' && sha256(plan)===job.planDigest && sha256(plan.rows)===job.matrixDigest ? plan : null;
    } catch {return null;}
  }
  // Scope the index to one journal read. Reuse each plan check across rows and attempts.
  function evidenceSources(state) {
    const jobs=new Map(), checked=new Map();
    for(const job of state.jobs) jobs.set(job.jobId,jobs.has(job.jobId) ? null : job);
    return id=>{
      if(!checked.has(id)){
        const job=jobs.get(id);
        checked.set(id,retainedPlan(job) ? job : null);
      }
      return checked.get(id);
    };
  }
  // Pass reuse needs the same approved scope in intact source and destination plans. A signed
  // same-build, same-row failure blocks without it, so malformed plans cannot hide failures.
  function passReusable(source,job,r,destinationVersion) {
    try {
      // Matching verified matrix digests also bind the destination row to the source.
      return !!source && typeof source.buildDigest==='string' && !!source.buildDigest && source.buildDigest===job.buildDigest &&
        !!source.subjectVersion && source.subjectVersion===job.subjectVersion && source.planDigest===job.planDigest && source.matrixDigest===job.matrixDigest &&
        !!source.comparison && typeof source.comparison==='object' && sha256(source.comparison)===sha256(job.comparison) &&
        typeof source.provider==='string' && !!source.provider && source.provider===job.provider && source.requestedProvider===job.requestedProvider && source.fallbackReason===job.fallbackReason &&
        (source.jobId===job.jobId || destinationVersion!==null && r.providerVersion===destinationVersion) &&
        r.matrixDigest===job.matrixDigest && r.subjectVersion===job.subjectVersion && r.actualProvider===job.provider;
    } catch {return false;}
  }
  function lateCapture(state,item,sourceFor) {
    const payload=item?.payload, record=payload?.record;
    if(!record)return payload;
    let version=null;
    try {
      const identities=[item.jobId,item.lease,item.attemptId,item.matrixId].every(safeId);
      const job=sourceFor(item.jobId);
      const matches=state.attempts.filter(a=>a.attemptId===item.attemptId);
      const original=matches.length===1 && matches[0].jobId===item.jobId && matches[0].lease===item.lease ? matches[0] : null;
      const row=job?.plan.rows.find(row=>row.rowId===record.rowId);
      const bound=identities && original?.started===true && !!row &&
        record.attemptId===item.attemptId && original.rowId===record.rowId && original.buildDigest===record.buildDigest && record.buildDigest===job.buildDigest &&
        original.matrixId===item.matrixId && item.matrixId===job.matrixId && record.matrixDigest===job.matrixDigest && record.subjectVersion===job.subjectVersion &&
        Number.isSafeInteger(original.sequence) && original.sequence>0 && original.sequence===record.sequence &&
        Number.isSafeInteger(original.attemptNo) && original.attemptNo>0 && original.attemptNo===record.attemptNo &&
        !!original.binding && !!payload.binding && !!original.binding.viewport && original.binding.attemptId===item.attemptId && original.binding.rowId===record.rowId && original.binding.buildDigest===record.buildDigest &&
        canonical(original.binding)===canonical(payload.binding) && canonical(original.binding.viewport)===canonical(row.viewport) && original.binding.dpr===row.dpr &&
        !!payload.sessionEvidence && record.sessionEvidenceDigest===sha256(payload.sessionEvidence) && classifyImage(payload.sessionEvidence,original.binding)==='correlated';
      if(bound) {
        const observed=Object.hasOwn(original,'executingProviderVersion') ? original.executingProviderVersion : record.providerVersion;
        if(!Object.hasOwn(payload,'executingProviderVersion') || payload.executingProviderVersion===observed)version=observed;
      }
    } catch {
      // Malformed retained metadata must not interrupt authenticated failures.
    }
    // Missing or conflicting provenance cannot supply a pass. Authenticated
    // failures remain conservative evidence through outcomeEvidence.
    return {...payload,executingProviderVersion:version};
  }
  // A journal permits one active job. The broker enforces cross-journal exclusion.
  function held(s,jobId=null,attemptId=null) {
    return s.jobs.some(j=>j.lease && j.jobId!==jobId) || s.attempts.some(a=>a.attemptId!==attemptId && (a.state==='unsettled' || a.started && a.state==='unknown' || ['reserving','capturing','settling'].includes(a.state))) || s.late.some(x=>x.reasonCode==='late_reservation' && x.releaseVerified!==true);
  }
  function rowOutcomes(state,job,sourceFor,late,rowIds) {
    const destinationIntact=sourceFor(job.jobId)===job && rowIds.size===job.plan.rows.length;
    return Array.from(rowIds,rowId=>{
      // A new plan ID cannot erase a product failure on the same immutable
      // build and stable row. A newly approved build is checked independently;
      // the old build's attempts remain in the journal for audit.
      // The destination must have one known execution version for this row.
      // Older journals can supply it from the host-recorded capture record.
      const executions=attemptsFor(state,job.jobId).filter(a=>a.rowId===rowId && a.started);
      const versions=executions.map(a=>{
        const version=Object.hasOwn(a,'executingProviderVersion') ? a.executingProviderVersion : a.record?.providerVersion;
        return a.record?.providerVersion===version && a.record?.observedProviderVersion===version ? version : null;
      });
      const destinationVersion=versions.length && versions.every(v=>typeof v==='string' && v.trim() && v===versions[0]) ? versions[0] : null;
      const eligible=(a,sourceJobId)=>{
        const r=a?.record;
        if (!outcomeEvidence(a) || r?.buildDigest!==job.buildDigest || r.rowId!==rowId) return false;
        if (r.checkResults?.some(c=>c.result==='fail')) return true;
        return destinationIntact && passReusable(sourceFor(sourceJobId),job,r,destinationVersion);
      };
      const all=state.attempts.filter(a=>eligible(a,a.jobId)).map(a=>({...a.record,correlated:a.correlated}));
      for (const {item,a} of late) if(eligible(a,item.jobId))all.push({...a.record,correlated:a.correlated});
      const selected=selectAttempt(all,[]);
      return {rowId,selectedAttemptId:selected?.attemptId ?? null,result:!selected?'unverified':selected.checkResults.some(r=>r.result==='fail')?'fail':selected.correlated && selected.checkResults.every(r=>r.result==='pass')?'pass':'unverified'};
    });
  }
  function publicStatus(state,job) {
    const history=attemptsFor(state,job.jobId).map(a=>({attemptId:a.attemptId,rowId:a.rowId,state:a.state,started:a.started===true,correlated:a.correlated===true,checkResults:a.record?.checkResults ?? null,reasonCode:a.reasonCode ?? null}));
    const sourceFor=evidenceSources(state);
    const planRows=Array.isArray(job.plan?.rows) ? job.plan.rows : [];
    const rowIds=new Set(planRows.map(row=>row?.rowId).filter(safeId));
    // Keep failures visible even if a retained plan lost a row and was rehashed.
    // Extra historical rows invalidate the destination for passing evidence.
    for(const attempt of history) if(safeId(attempt.rowId)) rowIds.add(attempt.rowId);
    // Unsigned measurements cannot establish a product verdict. Keep their
    // diagnostic failures visible even when a later job verifies the same row.
    const diagnostics=state.attempts.filter(a=>a.buildDigest===job.buildDigest && rowIds.has(a.rowId) && !verifiedCapture(a) && a.record?.checkResults?.some(check=>check.result==='fail')).map(a=>({attemptId:a.attemptId,jobId:a.jobId,rowId:a.rowId,status:'unverified',reasonCode:a.captureReason ?? a.reasonCode ?? 'capture_unverified',checkResults:a.record.checkResults}));
    const late=state.late.map(item=>({item,a:lateCapture(state,item,sourceFor)}));
    for (const {item,a} of late) {
      const r=a?.record;
      if (r?.buildDigest===job.buildDigest && rowIds.has(r.rowId) && !outcomeEvidence(a) && r.checkResults?.some(check=>check.result==='fail')) diagnostics.push({attemptId:item.attemptId,jobId:item.jobId,rowId:r.rowId,status:'unverified',reasonCode:item.reasonCode ?? 'capture_unverified',checkResults:r.checkResults});
    }
    const rows=rowOutcomes(state,job,sourceFor,late,rowIds), unknown=state.attempts.some(a=>a.buildDigest===job.buildDigest && rowIds.has(a.rowId) && a.started && ['unknown','unsettled','capturing','settling'].includes(a.state));
    return {status:job.state,jobId:job.jobId,operationId:job.operationId,provider:job.provider,requestedProvider:job.requestedProvider ?? job.provider,fallbackReason:job.fallbackReason ?? null,buildDigest:job.buildDigest,...(job.reasonCode?{reasonCode:job.reasonCode}:{}),rows,attempts:history,diagnostics,verdict:rows.some(r=>r.result==='fail')?'fail':job.state==='completed' && rows.length>0 && !unknown && rows.every(r=>r.result==='pass')?'captured':'unverified',certification:'incomplete'};
  }
  function status({operationId}) {
    if (!safeId(operationId)) fail('invalid_operation');
    const state=journal.read(),job=find(state,operationId);
    return job?publicStatus(state,job):{status:'not_found'};
  }
  function mutateJob(jobId,lease,change) {
    return journal.transact(state=>{
      const job=state.jobs.find(j=>j.jobId===jobId);
      if (!job || job.lease!==lease) return {status:'stale_attempt'};
      return change(state,job);
    });
  }
  async function execute(jobId) {
    const lease=randomUUID();
    const acquired=journal.transact(state=>{
      const job=state.jobs.find(j=>j.jobId===jobId);
      if (!job) fail('job_missing');
      if (job.state==='completed' && job.plan.rows.every(row=>attemptsFor(state,jobId).some(a=>a.rowId===row.rowId && a.state==='completed' && verifiedCapture(a)))) return {status:'complete',operationId:job.operationId};
      if (job.lease) return {status:'in_progress'};
      if (held(state,jobId)) return {status:'waiting',reasonCode:'resource_unsettled'};
      job.lease=lease;job.state='running';delete job.reasonCode;return {status:'acquired'};
    });
    if (acquired.status==='complete') return status({operationId:acquired.operationId});
    if (acquired.status!=='acquired') return acquired;
    while (true) {
      const state=journal.read(),job=state.jobs.find(j=>j.jobId===jobId);
      if (!job || job.lease!==lease) return {status:'stale_attempt'};
      const completed=new Set(attemptsFor(state,jobId).filter(a=>a.state==='completed' && verifiedCapture(a)).map(a=>a.rowId));
      const row=job.plan.rows.find(r=>!completed.has(r.rowId));
      if (!row) {mutateJob(jobId,lease,(_s,j)=>{j.state='completed';j.lease=null;return {status:'completed'};});return status({operationId:job.operationId});}
      let fresh;
      try { fresh=await preview(); } catch { fresh=null; }
      if (fresh?.status!=='ready' || fresh.planDigest!==job.planDigest || sha256(fresh.comparison)!==sha256(job.comparison)) {mutateJob(jobId,lease,(_s,j)=>{j.state='interrupted';j.lease=null;j.reasonCode='matrix_basis_stale';return null;});return status({operationId:job.operationId});}
      const capability=await probe(job.provider);
      const ready=decideProvider({requested:job.provider,fallback:'none',approvedProviders:job.plan.approvedProviders,probe:capability,phase:'before-capture'});
      if (ready.status!=='ready') {mutateJob(jobId,lease,(_s,j)=>{j.state='interrupted';j.lease=null;j.reasonCode='capability_lost';return null;});return status({operationId:job.operationId});}
      const attemptId=`ma_${randomUUID()}`;
      const attempt=mutateJob(jobId,lease,(s,j)=>{
        if (held(s,jobId)) {j.state='queued';j.lease=null;j.reasonCode='resource_unsettled';return {status:'waiting',reasonCode:'resource_unsettled'};}
        const count=attemptsFor(s,jobId).filter(a=>a.rowId===row.rowId).length;
        if (count>=(j.maxAttemptsPerRow ?? maxAttemptsPerRow)) {j.state='interrupted';j.lease=null;j.reasonCode='row_attempt_budget_exhausted';return {status:'exhausted'};}
        const sequence=s.attempts.reduce((maximum,a)=>Math.max(maximum,a.sequence ?? 0),s.attemptSequence ?? 0)+1;if(!Number.isSafeInteger(sequence)) fail('attempt_sequence_exhausted');s.attemptSequence=sequence;
        const a={attemptId,jobId,matrixId:j.matrixId,rowId:row.rowId,attemptNo:count+1,sequence,buildDigest:j.buildDigest,state:'reserving',started:false,lease};s.attempts.push(a);return a;
      });
      if (attempt?.status==='stale_attempt') return attempt;
      if (attempt?.status==='waiting') return attempt;
      if (attempt?.status==='exhausted') return status({operationId:job.operationId});
      let reservation;
      try {
        reservation=await reservationService.reserve({projectId,deliveryId,jobId,attemptId,lease,row:clone(row),provider:job.provider});
        if (!reservation?.id || reservationService.verifyReservation(reservation,{projectId,deliveryId,jobId,attemptId,lease,row:clone(row)})!==true) throw new Error('reservation_unverified');
      } catch {
        let receipt,settled=false;
        if (reservation?.id) try {receipt=await reservationService.release({projectId,deliveryId,jobId,attemptId,reservation:clone(reservation)});settled=reservationService.verifyRelease(receipt,{projectId,deliveryId,jobId,attemptId,reservation:clone(reservation)})===true;} catch {}
        const saved=mutateJob(jobId,lease,(s,j)=>{const a=s.attempts.find(x=>x.attemptId===attemptId);a.state=settled?'cancelled':'unsettled';a.reasonCode=settled?'reservation_unverified':'reservation_unsettled';if(reservation?.id)a.reservationId=reservation.id;if(settled){a.releaseReceipt=clone(receipt);j.lease=null;}j.state='interrupted';return null;});
        if(saved?.status==='stale_attempt' && reservation?.id) journal.transact(s=>{s.late.push({jobId,matrixId:job.matrixId,attemptId,lease,reservationId:reservation.id,releaseVerified:settled,releaseReceipt:settled?clone(receipt):null,reasonCode:'late_reservation'});return null;});
        return status({operationId:job.operationId});
      }
      let stillFresh;
      try {stillFresh=await preview();} catch {stillFresh=null;}
      if (stillFresh?.status!=='ready' || stillFresh.planDigest!==job.planDigest || sha256(stillFresh.comparison)!==sha256(job.comparison)) {
        let receipt,settled=false;
        try {receipt=await reservationService.release({projectId,deliveryId,jobId,attemptId,reservation:clone(reservation)});settled=reservationService.verifyRelease(receipt,{projectId,deliveryId,jobId,attemptId,reservation:clone(reservation)})===true;} catch {}
        const cancelled=mutateJob(jobId,lease,(s,j)=>{const a=s.attempts.find(x=>x.attemptId===attemptId);a.reservationId=reservation.id;a.reasonCode=settled?'matrix_basis_stale':'reservation_unsettled';a.state=settled?'cancelled':'unsettled';if(settled){a.releaseReceipt=clone(receipt);j.lease=null;}j.state='interrupted';return null;});
        if(cancelled?.status==='stale_attempt') journal.transact(s=>{s.late.push({jobId,matrixId:job.matrixId,attemptId,lease,reservationId:reservation.id,releaseVerified:settled,releaseReceipt:settled?clone(receipt):null,reasonCode:'late_reservation'});return null;});
        return status({operationId:job.operationId});
      }
      const binding={rowId:row.rowId,attemptId,contextId:`ctx_${randomUUID()}`,observationId:`obs_${randomUUID()}`,navigationId:`nav_${randomUUID()}`,buildDigest:job.buildDigest,viewport:clone(row.viewport),dpr:row.dpr};
      const started=mutateJob(jobId,lease,(s)=>{if(held(s,jobId,attemptId))return {status:'waiting',reasonCode:'resource_unsettled'};const a=s.attempts.find(x=>x.attemptId===attemptId);a.state='capturing';a.started=true;a.executingProviderVersion=typeof capability.version==='string' && capability.version.trim() ? capability.version : null;a.reservationId=reservation.id;a.binding=binding;return {status:'started'};});
      if (started?.status==='stale_attempt' || started?.status==='waiting') {
        let receipt,verified=false;
        try {receipt=await reservationService.release({projectId,deliveryId,jobId,attemptId,reservation:clone(reservation)});verified=reservationService.verifyRelease(receipt,{projectId,deliveryId,jobId,attemptId,reservation:clone(reservation)})===true;} catch {}
        const saved=mutateJob(jobId,lease,(s,j)=>{const a=s.attempts.find(x=>x.attemptId===attemptId);a.reservationId=reservation.id;a.state=verified?'cancelled':'unsettled';a.reasonCode=verified?'resource_unsettled':'reservation_unsettled';if(verified){a.releaseReceipt=clone(receipt);j.lease=null;}j.state=verified?'queued':'interrupted';return {status:'saved'};});
        if(saved?.status==='stale_attempt') journal.transact(s=>{s.late.push({jobId,matrixId:job.matrixId,attemptId,lease,reservationId:reservation.id,releaseVerified:verified,releaseReceipt:verified?clone(receipt):null,reasonCode:'late_reservation'});return null;});
        return started;
      }
      let captured=null, captureError=null;
      try {captured=await allowedAdapters[job.provider].capture({row:clone(row),binding:clone(binding),reservation:clone(reservation)});} catch {captureError='capability_lost';}
      let payload=null;
      if (!captureError) {
        try {
          if (!captured?.facts || !captured?.sessionEvidence) fail('capture_incomplete');
          const correlated=classifyImage(captured.sessionEvidence,binding)==='correlated';
          const record={schema:'polyforge.matrix-row/1',rowId:row.rowId,attemptId,attemptNo:attempt.attemptNo,sequence:attempt.sequence,buildDigest:job.buildDigest,matrixDigest:job.matrixDigest,subjectVersion:job.subjectVersion,timestamp:new Date().toISOString(),executor:{keyId:signingService.keyId},requestedProvider:job.requestedProvider ?? job.provider,actualProvider:job.provider,fallbackReason:job.fallbackReason ?? null,providerVersion:capability.version ?? null,sessionEvidenceDigest:sha256(captured.sessionEvidence),checkResults:evaluateRules(captured.facts,job.plan.rules)};
          payload={record,signature:null,files:{},facts:captured.facts,binding,sessionEvidence:captured.sessionEvidence,correlated};
          record.observedProviderVersion=typeof captured.providerVersion==='string' ? captured.providerVersion : null;
          const files={};
          for (const name of ['png','geometry','events','log']) {
            if (captured?.files?.[name] != null) {
              const b=Buffer.from(captured.files[name]); if (!b.length || b.length>10*1024*1024) fail('capture_file_invalid');
              files[name]={digest:digestBytes(b),base64:b.toString('base64')};
            }
          }
          payload.files=files;
          if (typeof capability.version!=='string' || !capability.version.trim() || captured.providerVersion!==capability.version) fail('provider_version_unverified');
          if (!files.png || !files.geometry || !files.events) fail('capture_incomplete');
          Object.assign(record,{pngDigest:files.png.digest,geometryDigest:files.geometry.digest,eventsDigest:files.events.digest,...(files.log?{logDigest:files.log.digest}:{})});
          const signature=signingService.sign(bytes('polyforge.matrix-row/1',record));
          if (typeof signature!=='string' || signingService.verify(bytes('polyforge.matrix-row/1',record),signature)!==true) fail('signing_unavailable');
          payload.signature=signature;
        } catch {captureError='capture_unverified';}
      }
      if (payload) payload.captureOutcome=captureError ? 'unverified' : 'verified';
      const saved=mutateJob(jobId,lease,(s)=>{const a=s.attempts.find(x=>x.attemptId===attemptId);a.state='settling';if(payload)Object.assign(a,clone(payload));a.captureOutcome=captureError ? 'unverified' : 'verified';if(captureError){a.captureReason=captureError;a.reasonCode=captureError;}return {status:'saved'};});
      if (saved?.status==='stale_attempt') {
        journal.transact(s=>{s.late.push({jobId,matrixId:job.matrixId,attemptId,lease,payload:clone(payload),payloadDigest:sha256(payload),reasonCode:captureError ?? 'late_capture'});return null;});
        return saved;
      }
      let settled=false, releaseReceipt;
      try {releaseReceipt=await reservationService.release({projectId,deliveryId,jobId,attemptId,reservation:clone(reservation)});settled=reservationService.verifyRelease(releaseReceipt,{projectId,deliveryId,jobId,attemptId,reservation:clone(reservation)})===true;} catch {}
      const outcome=mutateJob(jobId,lease,(s,j)=>{const a=s.attempts.find(x=>x.attemptId===attemptId);if (!settled){a.state='unsettled';a.reasonCode='reservation_unsettled';j.state='interrupted';return {status:'unsettled'};} a.releaseReceipt=clone(releaseReceipt);if(!verifiedCapture(a)){a.state='unknown';j.state='interrupted';j.lease=null;return {status:'interrupted'};} a.state='completed';return {status:'completed'};});
      if (outcome?.status!=='completed') return status({operationId:job.operationId});
    }
  }
  async function run({operationId}) {
    if (!safeId(operationId)) fail('invalid_operation');
    const existing=journal.read(), previous=find(existing,operationId);
    if (previous) return execute(previous.jobId);
    const p=await preview(); if(p.status!=='ready')return p;
    const provider=await choose(p.plan); if(provider.status!=='ready') return provider;
    const id=`mj_${sha256([projectId,deliveryId,operationId]).slice(7,39)}`;
    const created=journal.transact(state=>{
      const existingJob=find(state,operationId); if(existingJob)return {jobId:existingJob.jobId};
      if (held(state)) return {status:'waiting',reasonCode:'resource_unsettled'};
      const charged=chargeMatrixStart({starts:state.starts},{matrixId:p.plan.matrixId,operationId,buildDigest:p.comparison.buildDigest},{maxStartsPerDelivery:maxRuns,maxStartsPerBuild:maxPerBuild});
      if(charged.status!=='charged')return {status:charged.status,reasonCode:charged.reasonCode};
      state.starts=charged.state.starts;
      state.jobs.push({jobId:id,operationId,matrixId:p.plan.matrixId,planDigest:p.planDigest,matrixDigest:sha256(p.plan.rows),buildDigest:p.comparison.buildDigest,subjectVersion:p.comparison.subjectVersion,comparison:p.comparison,applicability:p.applicability,plan:p.plan,provider:provider.actual,requestedProvider:p.plan.capture?.provider ?? 'host',fallbackReason:provider.fallbackReason ?? null,providerVersion:provider.version ?? null,maxAttemptsPerRow,state:'queued',lease:null});
      return {jobId:id};
    });
    return created.jobId?execute(created.jobId):created;
  }
  async function resume({operationId,reconcile=false}) {
    if (!safeId(operationId)) fail('invalid_operation');
    const initial=journal.read(), job=find(initial,operationId);
    if(!job)return {status:'not_found'};
    const a=job.lease
      ? attemptsFor(initial,job.jobId).findLast(x=>x.lease===job.lease && ['reserving','capturing','settling','unsettled','unknown'].includes(x.state))
      : reconcile ? attemptsFor(initial,job.jobId).find(x=>x.state==='unknown' && x.started) : null;
    const needsMain=!!job.lease || !!a;
    if(needsMain && !reconcile)return {status:'in_progress'};
    const pendingLate=s=>s.late.filter(x=>x.jobId===job.jobId && x.reasonCode==='late_reservation' && x.releaseVerified!==true);
    const lateEntries=reconcile ? pendingLate(initial) : [];
    const contexts=lateEntries.map(late=>({projectId,deliveryId,jobId:late.jobId,lease:late.lease,attemptId:late.attemptId,reservationId:late.reservationId}));
    if(needsMain)contexts.push({projectId,deliveryId,jobId:job.jobId,lease:a?.lease ?? job.lease,attemptId:a?.attemptId ?? null,reservationId:a?.reservationId ?? null});
    const proofs=[];
    for(const context of contexts) {
      let proof;
      try {proof=await reservationService.reconcile(clone(context));} catch {return {status:'in_progress',reasonCode:'reconciliation_unavailable'};}
      let valid=false;
      try {valid=!!proof && ['stopped','never_started','settled'].includes(proof.disposition) && proof.executionStopped===true && proof.reservationReleased===true && reservationService.verifyReconciliation(proof,context)===true;} catch {}
      if(!valid)return {status:'in_progress',reasonCode:'reconciliation_unverified'};
      proofs.push(clone(proof));
    }
    if(contexts.length) {
      // Validate every proof before one compare-and-set; no partial settlement.
      const changed=journal.transact(s=>{
        const j=s.jobs.find(x=>x.jobId===job.jobId);
        if(!j || canonical(j)!==canonical(job) || canonical(attemptsFor(s,job.jobId))!==canonical(attemptsFor(initial,job.jobId)) || canonical(pendingLate(s))!==canonical(lateEntries))return {status:'stale_attempt'};
        const targets=lateEntries.map(late=>s.late.filter(x=>x.reasonCode==='late_reservation' && x.jobId===late.jobId && x.lease===late.lease && x.attemptId===late.attemptId && x.reservationId===late.reservationId));
        if(targets.some(matches=>matches.length!==1))return {status:'stale_attempt'};
        for(let i=0;i<targets.length;i++){targets[i][0].releaseVerified=true;targets[i][0].reconciliation=proofs[i];}
        if(needsMain){
          const row=a && s.attempts.find(x=>x.attemptId===a.attemptId), proof=proofs[lateEntries.length];
          if(row){row.reconciliation=proof;row.state=verifiedCapture(row) && proof.disposition==='settled'?'completed':'reconciled';}
          j.lease=null;j.state='interrupted';
        }
        return {status:'reconciled'};
      });
      if(changed?.status!=='reconciled')return changed;
    }
    return execute(job.jobId);
  }
  return Object.freeze({preview,run,status,resume});
}
