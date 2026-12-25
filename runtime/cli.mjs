#!/usr/bin/env node
import { delivery } from './delivery.mjs';
import { readCheckpoint } from './engine.mjs';
import { previewProposal } from './harness-confirmation.mjs';
import { offerSyncGrant, revokeSyncGrant } from './sync-authorization.mjs';
import { normalTicketIds, checkBatch } from './risk-brief.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes, sign } from 'node:crypto';
import path from 'node:path';
import { projectPath, runStorage } from './project-path.mjs';
import { importLocalContractRevision, signLocalContractRevision } from './local-contract-revision.mjs';
import { importInitialContractBaseline } from './initial-contract-baseline.mjs';
import { generateLocks } from './generate-locks.mjs';
import { observeDrift, refreshPullRequest, refreshNotice } from './pr-refresh.mjs';
import { openLocalHost } from './scheduler-local-host.mjs';
import { createOpenCodeDispatcher } from './opencode-dispatch.mjs';
import { dispatchAndStart } from './scheduler-dispatch.mjs';
import { previewSchedule, requestSchedule, checkpointSchedule, resumeSchedule } from './scheduler-host.mjs';
import { answerOffer, capabilities as groomingCapabilities, evaluations as groomingEvaluations, listOffers, portableExperimentalActivation,
  recordLedgerEvents, resyncRun, inspectRun, recordPeReviewReceipt } from './grooming-host.mjs';
import { dispatchGroomingDue, ledgerView, lintCi } from './grooming-automation.mjs';
import {
  start,
  hook,
  next,
  status,
  portableReviewSummary,
  submit,
  review,
  reviewBrief,
  confirmAndApply,
  startCouncil,
  startCouncilForPull,
  recordReviewCatalog,
  publishCouncil,
  decide,
  recover,
  proposeScheduling,
  decisionSigningMessage,
  attestationSigningMessage,
  startChild,
  collectChild,
  startSigningMessage,
} from './engine.mjs';

const usage = `PolyForge portable runtime
  quick-start [--request TEXT] [--type bug|feature|small-change|verification|requirements] [--mode manual|assisted|autonomous] [--inputs FILE] [--project DIR] [--run ID] [--dry-run yes]
  exempt --reason TEXT [--project DIR] [--ttl-minutes N]
  verify-pr --commit SHA [--evidence FILE] [--run ID] [--project DIR]
  adoption-metric [--commits SHA,SHA] [--merged-prs N,N] [--data FILE] [--project DIR]
  queue enqueue|dequeue|inspect|advance [--pr NUMBER] [--head-sha SHA] [--branch NAME] [--base-branch NAME] [--data FILE] [--project DIR]
  sync-grant --run ID --expires ISO_TIMESTAMP [--owner KEY_ID] [--project DIR]
  revoke-sync --run ID [--project DIR]
  check-risk --plan FILE --data FILE [--locale zh|en] [--project DIR]
  generate-locks --commit COMMIT [--contract ID] [--root PATH] [--project DIR]
  import-baseline --commit COMMIT [--contract ID] [--for implementation] [--root PATH] [--project DIR]
  sign-contract-revision --commit COMMIT --contract ID --key FILE --key-id ID [--root PATH] [--project DIR]
  import-contract-revision --commit COMMIT --contract ID [--root PATH] [--project DIR]
  start --stack ID --graph ID --mode manual|assisted|autonomous --inputs FILE [--version VERSION] [--project DIR] [--run ID]
  next|status|hook|recover --run ID [--project DIR]
  review-brief --run ID --node ID [--extract measurements] [--project DIR]
  confirm-apply --run ID --code CODE [--project DIR]
  juries-start|juries-publish --run ID [--project DIR]
  juries-start --pr NUMBER [--project DIR]
  review-catalog --run ID --data FILE [--project DIR]
  status-brief --run ID [--target REF] [--project DIR]
  drift --run ID [--project DIR]   (read-only: compare the PR with the live target)
  refresh --run ID [--data FILE] [--project DIR]   (synchronize the PR branch and start a verified successor; data: repair, resume)
  child-start|child-collect --run ID --node ID [--project DIR]
  sign-decision|sign-attestation --run ID --data FILE --key FILE --key-id ID
  preview-decision|preview-attestation --run ID --data FILE [--project DIR]
  sign-start --stack ID --mode MODE --run ID --graph ID --version VERSION --inputs FILE --data FILE --key FILE --key-id ID
  submit|review|decide --run ID --data FILE [--project DIR]
  delivery --data FILE [--project DIR] [--apply yes] [--ticks N] [--generic yes]
  schedule preview [--run ID] [--policy FILE] [--project DIR]
  schedule request|checkpoint|resume --run ID --data FILE [--project DIR]
  schedule propose --run ID --data FILE [--project DIR]   (data: policy, pools, projectConfig, deliveryLimits)
  schedule dispatch --run ID --data FILE [--project DIR]   (data: entryId, prompt, opencodeUrl; password in POLYFORGE_OPENCODE_PASSWORD)
  schedule enable|plan|confirm-start|confirm-exit|confirm-never-started|reconcile --run ID --data FILE [--project DIR]
  grooming offers [--project DIR]   (pending codebase-grooming offers after architecture-improvement)
  grooming activation-template --by NAME [--capabilities ID,ID] [--expires ISO] [--project DIR]   (prints experimental JSON, defaults to audit only)
  grooming offer-answer --offer ID --data FILE [--project DIR]   (data: answerId, choice start-full|start-affected|continue|later|skip, scope, runId, mode, baselineSha)
  grooming ledger|due --project-id ID --repository REPO [--project DIR]
  grooming dispatch-due --project-id ID --repository REPO [--project DIR]   (set POLYFORGE_GROOMING_DISPATCH or POLYFORGE_GROOMING_OUTBOX)
  grooming lint-ci --data FILE [--project DIR]   (CI diagnostics, nonzero exit on violations)
  grooming record --data FILE [--project DIR]   (data: projectId, repository, expectedRevision, events)
  grooming pe-receipt --data FILE [--project DIR]   (signed grooming_pe_review_receipt for one exact PR head)
  grooming inspect --run ID [--project DIR]   (expected host routes, selectable batches and pending approvals)
  grooming sync --run ID [--project DIR]   (idempotently re-append ledger events of a grooming run or a run carrying grooming work)
  grooming check --kind removal|lint|merge|group|settings --data FILE   (read-only evaluation; group: plan, receipts, groupRevalidated, failures)
  grooming capabilities

Inputs and data are JSON files. Personal manual reviews and decisions return a chat confirmation request.
See docs/running.md for harness replies and signed operator setup.`;

const stripBom = (text) => text.replace(/^\uFEFF/, '');
const readJson = (target) => JSON.parse(stripBom(readFileSync(target, 'utf8')));
const quickStartTypes = ['bug', 'feature', 'small-change', 'verification', 'requirements'];
const quickStartRoutes = {
  bug: { recommendedGraph: 'bug-fast-lane', entryGraph: 'request-triage', inputKey: 'source_request', idPrefix: 'request-' },
  feature: { recommendedGraph: 'request-triage', entryGraph: 'request-triage', inputKey: 'source_request', idPrefix: 'request-' },
  'small-change': { recommendedGraph: 'small-change', entryGraph: 'request-triage', inputKey: 'source_request', idPrefix: 'request-' },
  verification: { recommendedGraph: 'verification', entryGraph: 'request-triage', inputKey: 'source_request', idPrefix: 'request-' },
  requirements: { recommendedGraph: 'requirements-baseline', entryGraph: 'requirements-baseline', inputKey: 'accepted_intent', idPrefix: 'intent-' },
};

const commandUsage = {
  'quick-start': 'Usage: polyforge quick-start [--request TEXT] [--type bug|feature|small-change|verification|requirements] [--mode manual|assisted|autonomous] [--inputs FILE] [--project DIR] [--run ID] [--dry-run yes]',
  exempt: 'Usage: polyforge exempt --reason TEXT [--project DIR] [--ttl-minutes N]',
  'verify-pr': 'Usage: polyforge verify-pr --commit SHA [--evidence FILE] [--run ID] [--project DIR]',
  'adoption-metric': 'Usage: polyforge adoption-metric [--commits SHA,SHA] [--merged-prs N,N] [--data FILE] [--project DIR]',
  queue: 'Usage: polyforge queue enqueue|dequeue|inspect|advance [--pr NUMBER] [--head-sha SHA] [--branch NAME] [--base-branch NAME] [--data FILE] [--project DIR]',
  'sync-grant': 'Usage: polyforge sync-grant --run ID --expires ISO_TIMESTAMP [--owner KEY_ID] [--project DIR]',
  'revoke-sync': 'Usage: polyforge revoke-sync --run ID [--project DIR]',
  'check-risk': 'Usage: polyforge check-risk --plan FILE --data FILE [--locale zh|en] [--project DIR]',
  'generate-locks': 'Usage: polyforge generate-locks --commit COMMIT [--contract ID] [--root PATH] [--project DIR]',
  'import-baseline': 'Usage: polyforge import-baseline --commit COMMIT [--contract ID] [--for implementation] [--root PATH] [--project DIR]',
  'sign-contract-revision': 'Usage: polyforge sign-contract-revision --commit COMMIT --contract ID --key FILE --key-id ID [--root PATH] [--project DIR]',
  'import-contract-revision': 'Usage: polyforge import-contract-revision --commit COMMIT --contract ID [--root PATH] [--project DIR]',
  start: 'Usage: polyforge start --stack ID --graph ID --mode manual|assisted|autonomous --inputs FILE [--version VERSION] [--project DIR] [--run ID]',
  next: 'Usage: polyforge next --run ID [--project DIR]',
  status: 'Usage: polyforge status --run ID [--project DIR]',
  hook: 'Usage: polyforge hook --run ID [--project DIR]',
  recover: 'Usage: polyforge recover --run ID [--project DIR]',
  'review-brief': 'Usage: polyforge review-brief --run ID --node ID [--extract measurements] [--project DIR]',
  'confirm-apply': 'Usage: polyforge confirm-apply --run ID --code CODE [--project DIR]',
  'juries-start': 'Usage: polyforge juries-start --run ID|--pr NUMBER [--project DIR]',
  'juries-publish': 'Usage: polyforge juries-publish --run ID [--project DIR]',
  'council-start': 'Usage: polyforge council-start --run ID [--project DIR]',
  'council-publish': 'Usage: polyforge council-publish --run ID [--project DIR]',
  'review-catalog': 'Usage: polyforge review-catalog --run ID --data FILE [--project DIR]',
  'status-brief': 'Usage: polyforge status-brief --run ID [--target REF] [--project DIR]',
  drift: 'Usage: polyforge drift --run ID [--project DIR]',
  refresh: 'Usage: polyforge refresh --run ID [--data FILE] [--project DIR]',
  'child-start': 'Usage: polyforge child-start --run ID --node ID [--project DIR]',
  'child-collect': 'Usage: polyforge child-collect --run ID --node ID [--project DIR]',
  'sign-decision': 'Usage: polyforge sign-decision --run ID --data FILE --key FILE --key-id ID [--project DIR]',
  'sign-attestation': 'Usage: polyforge sign-attestation --run ID --data FILE --key FILE --key-id ID [--project DIR]',
  'preview-decision': 'Usage: polyforge preview-decision --run ID --data FILE [--project DIR]',
  'preview-attestation': 'Usage: polyforge preview-attestation --run ID --data FILE [--project DIR]',
  'sign-start': 'Usage: polyforge sign-start --stack ID --mode MODE --run ID --graph ID --version VERSION --inputs FILE --data FILE --key FILE --key-id ID',
  submit: 'Usage: polyforge submit --run ID --data FILE [--project DIR]',
  review: 'Usage: polyforge review --run ID --data FILE [--project DIR]',
  decide: 'Usage: polyforge decide --run ID --data FILE [--project DIR]',
  delivery: 'Usage: polyforge delivery --data FILE [--project DIR] [--apply yes] [--ticks N] [--generic yes]',
  schedule: 'Usage: polyforge schedule preview|request|checkpoint|resume|propose|dispatch|enable|plan|confirm-start|confirm-exit|confirm-never-started|reconcile [options]',
  grooming: 'Usage: polyforge grooming offers|activation-template|offer-answer|ledger|due|dispatch-due|lint-ci|record|pe-receipt|inspect|sync|check|capabilities [options]',
};

function inferQuickStartType(requestText) {
  const text = String(requestText || '');
  if (/\b(bug|fix|broken|crash|error|defect|regression|fail(?:ing|ure)?)\b/i.test(text)) return 'bug';
  if (/\b(verify|verification|audit|validate)\b/i.test(text)) return 'verification';
  if (/\b(requirement|spec|prd|baseline|criteria)\b/i.test(text)) return 'requirements';
  if (/\b(typo|minor|small|tweak|rename|cleanup|small-change)\b/i.test(text)) return 'small-change';
  return 'feature';
}

function readRoutingDefaultMode(project) {
  try {
    const mode = readJson(path.join(project, '.agents/polyforge/routing.json'))?.defaultMode;
    if (['manual', 'assisted', 'autonomous'].includes(mode)) return mode;
  } catch {
    // Missing or unreadable routing.json falls back to manual.
  }
  return 'manual';
}

try {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    console.log(usage);
    process.exit(0);
  }
  if (args.includes('--help') || args.includes('-h')) {
    console.log(commandUsage[command] ?? usage);
    process.exit(0);
  }
  const scheduleCommand = ['schedule', 'grooming', 'queue'].includes(command) ? args.shift() : undefined;
  const opts = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    if (!key?.startsWith('--') || !args[i + 1] || args[i + 1].startsWith('--'))
      throw new Error(`Expected option and value: ${key}`);
    if (Object.hasOwn(opts, key.slice(2))) throw new Error(`Duplicate option: ${key}`);
    opts[key.slice(2)] = args[i + 1];
  }
  const common = { project: opts.project, runId: opts.run };
  let result;
  if (command === 'quick-start') {
    if (Object.keys(opts).some(k => !['request', 'type', 'project', 'mode', 'dry-run', 'run', 'inputs'].includes(k)))
      throw new Error(commandUsage['quick-start']);
    if (!opts.request && !opts.type && !opts.inputs) throw new Error('quick-start requires --request, --type or --inputs');
    if (opts['dry-run'] && !['yes', 'no'].includes(opts['dry-run']))
      throw new Error('--dry-run must be yes or no');
    const selectedType = opts.type ?? inferQuickStartType(opts.request);
    if (!quickStartTypes.includes(selectedType))
      throw new Error(`Invalid --type: ${selectedType}. Choose one of: ${quickStartTypes.join(', ')}`);
    const project = projectPath(opts.project);
    const mode = opts.mode ?? readRoutingDefaultMode(project);
    if (!['manual', 'assisted', 'autonomous'].includes(mode))
      throw new Error('Explicit mode must be manual, assisted or autonomous');
    const route = quickStartRoutes[selectedType];
    const requestText = (opts.request ?? `Quick-start ${selectedType} workflow`).trim();
    const requestHash = createHash('sha256').update(requestText, 'utf8').digest('hex');
    const graphId = opts.inputs ? route.recommendedGraph : route.entryGraph;
    const supplied = opts.inputs ? readJson(opts.inputs === '-' ? 0 : opts.inputs) : null;
    const inputs = supplied ?? {
      [route.inputKey]: {
        id: route.idPrefix + requestHash.slice(0, 12),
        version: requestHash,
        text: requestText,
      },
    };
    const dryRun = opts['dry-run'] === 'yes';
    if (dryRun) {
      result = {
        dryRun: true,
        type: selectedType,
        stack: 'adlc',
        recommendedGraph: route.recommendedGraph,
        graph: graphId,
        mode,
        project,
        inputs,
        nextCommand: `polyforge quick-start --type ${selectedType} --request ${JSON.stringify(requestText)} --mode ${mode} --project ${JSON.stringify(project.replaceAll('\\', '/'))}${opts.inputs ? ` --inputs ${JSON.stringify(opts.inputs.replaceAll('\\', '/'))}` : ''}${opts.run ? ` --run ${JSON.stringify(opts.run)}` : ''}`,
      };
    } else {
      const storage = runStorage(project, { create: true });
      const requestFile = path.join(storage.primary, 'requests', requestHash.slice(0, 12) + '.txt');
      mkdirSync(path.dirname(requestFile), { recursive: true });
      writeFileSync(requestFile, requestText + '\n', 'utf8');
      inputs.requestFile = requestFile;
      const started = start({
        project,
        runId: opts.run,
        stack: 'adlc',
        graphId,
        mode,
        inputs,
      });
      result = {
        started: true,
        type: selectedType,
        stack: 'adlc',
        recommendedGraph: route.recommendedGraph,
        graph: graphId,
        mode,
        runId: started.runId,
        requestFile,
        nextAction: `polyforge next --run ${started.runId} --project ${JSON.stringify(project.replaceAll('\\', '/'))}`,
        hookAction: `polyforge hook --run ${started.runId} --project ${JSON.stringify(project.replaceAll('\\', '/'))}`,
        run: started,
      };
    }
  } else if (command === 'exempt') {
    if (Object.keys(opts).some(k => !['reason', 'project', 'ttl-minutes'].includes(k)))
      throw new Error(commandUsage.exempt);
    const reason = typeof opts.reason === 'string' ? opts.reason.trim() : '';
    if (!reason) throw new Error('exempt requires a non-empty --reason');
    const ttlMinutes = opts['ttl-minutes'] === undefined ? 60 : Number(opts['ttl-minutes']);
    if (!Number.isFinite(ttlMinutes) || ttlMinutes <= 0)
      throw new Error('--ttl-minutes must be a positive number');
    const project = projectPath(opts.project);
    const id = randomBytes(8).toString('hex');
    const createdAt = new Date();
    const expiresAt = new Date(createdAt.getTime() + ttlMinutes * 60_000);
    const storage = runStorage(project, { create: true });
    const file = path.join(storage.primary, 'exemptions', id + '.json');
    mkdirSync(path.dirname(file), { recursive: true });
    const receipt = {
      version: 1,
      id,
      project,
      reason,
      createdAt: createdAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
    };
    writeFileSync(file, JSON.stringify(receipt, null, 2) + '\n', 'utf8');
    result = { exempted: true, ...receipt, file };
  } else if (command === 'verify-pr') {
    if (Object.keys(opts).some(k => !['project', 'commit', 'commit-sha', 'evidence', 'evidence-path', 'run'].includes(k)))
      throw new Error(commandUsage['verify-pr']);
    const { verifyPrEvidence } = await import('./pr-evidence-gate.mjs');
    const res = await verifyPrEvidence({
      project: projectPath(opts.project),
      commitSha: opts.commit ?? opts['commit-sha'],
      evidencePath: opts.evidence ?? opts['evidence-path'],
      runId: opts.run,
    });
    if (!res?.ok) process.exitCode = 1;
    result = res;
  } else if (command === 'adoption-metric') {
    if (Object.keys(opts).some(k => !['project', 'commits', 'merged-prs', 'data'].includes(k)))
      throw new Error(commandUsage['adoption-metric']);
    const { computeAdoptionMetric } = await import('./pr-evidence-gate.mjs');
    const payload = opts.data ? readJson(opts.data === '-' ? 0 : opts.data) : {};
    const commits = opts.commits !== undefined
      ? opts.commits.split(',').map(s => s.trim()).filter(Boolean)
      : payload.commits;
    const mergedPrs = opts['merged-prs'] !== undefined
      ? opts['merged-prs'].split(',').map(s => s.trim()).filter(Boolean)
      : payload.mergedPrs;
    const project = projectPath(opts.project);
    const [{ gitFacts }, { createGhRepositoryAdapter }] = await Promise.all([
      import('./git-facts.mjs'), import('./repository-adapter.mjs'),
    ]);
    result = computeAdoptionMetric({
      project, commits, mergedPrs,
      observeMergedPr: pullNumber => createGhRepositoryAdapter(project).pull({
        repository: gitFacts(project).repository(), pullNumber,
      }),
    });
  } else if (command === 'queue') {
    if (!['enqueue', 'dequeue', 'inspect', 'advance'].includes(scheduleCommand))
      throw new Error(commandUsage.queue);
    if (Object.keys(opts).some(k => !['project', 'data', 'pr', 'head-sha', 'branch', 'base-branch'].includes(k)))
      throw new Error(commandUsage.queue);
    const mod = await import('./merge-queue.mjs');
    const payload = opts.data ? readJson(opts.data === '-' ? 0 : opts.data) : {};
    const project = projectPath(opts.project);
    const prNumber = opts.pr !== undefined ? Number(opts.pr) : payload.prNumber;
    if (scheduleCommand === 'enqueue') {
      result = await mod.enqueuePr(project, {
        ...payload,
        ...(prNumber !== undefined && { prNumber }),
        ...(opts['head-sha'] !== undefined && { headSha: opts['head-sha'] }),
        ...(opts.branch !== undefined && { branch: opts.branch }),
        ...(opts['base-branch'] !== undefined && { baseBranch: opts['base-branch'] }),
      });
    } else if (scheduleCommand === 'dequeue') {
      result = await mod.dequeuePr(project, prNumber);
    } else if (scheduleCommand === 'inspect') {
      result = await mod.inspectQueue(project, prNumber);
    } else {
      result = await mod.advanceQueue(project, prNumber);
    }
  } else if (command === 'sync-grant' || command === 'revoke-sync') {
    const { state } = readCheckpoint(common);
    if (command === 'revoke-sync') result = revokeSyncGrant(state);
    else result = { effect: 'Preview only. Confirm the full G5 decision to delegate one low-risk merge after clean main updates. Independent reviews and checks repeat. Repairs and releases are excluded.',
      sync_grant: offerSyncGrant(state, opts.owner ?? 'local-owner', Date.now(), Date.parse(opts.expires)) };
  } else if (command === 'check-risk') {
    if (!opts.plan || !opts.data || Object.keys(opts).some(k => !['plan','data','locale','project'].includes(k)))
      throw Error('Expected --plan technical_tickets.json --data risk.json');
    const ids = normalTicketIds(readJson(opts.plan));
    result = checkBatch(readJson(opts.data), ids, opts.locale);
  } else if (command === 'delivery') {
    if (!opts.data || Object.keys(opts).some(k => !['data','project','apply','ticks','generic'].includes(k)) ||
        (opts.apply && opts.apply !== 'yes')) throw Error('Expected delivery --data FILE [--project DIR] [--apply yes] [--ticks N] [--generic yes]');
    result = await delivery(readJson(opts.data), opts);
  } else if (command === 'schedule') {
    if (['enable', 'plan', 'confirm-start', 'confirm-exit', 'confirm-never-started', 'reconcile'].includes(scheduleCommand)) {
      if (!opts.run || !opts.data || Object.keys(opts).some(option => !['run', 'data', 'project'].includes(option)))
        throw new Error('schedule command requires --run and --data; accepts --project');
      // The local host signs on behalf of the lead and the dispatch observer
      // under the owner-accepted local trust level; see
      // docs/delivery-optimization/design/host-capability-gaps.md.
      const data = readJson(opts.data);
      const host = openLocalHost({ project: opts.project, home: process.env.POLYFORGE_HOME, models: data.models });
      const action = { enable: 'enable', plan: 'plan', 'confirm-start': 'start', 'confirm-exit': 'exit',
        'confirm-never-started': 'neverStarted', reconcile: 'reconcile' }[scheduleCommand];
      result = host[action](opts.run, data);
    } else if (scheduleCommand === 'propose') {
      if (!opts.run || !opts.data || Object.keys(opts).some(option => !['run', 'data', 'project'].includes(option)))
        throw new Error('schedule propose requires --run and --data; accepts --project');
      result = proposeScheduling({ project: opts.project, runId: opts.run }, readJson(opts.data));
    } else if (scheduleCommand === 'dispatch') {
      if (!opts.run || !opts.data || Object.keys(opts).some(option => !['run', 'data', 'project'].includes(option)))
        throw new Error('schedule dispatch requires --run and --data; accepts --project');
      const data = readJson(opts.data);
      const host = openLocalHost({ project: opts.project, home: process.env.POLYFORGE_HOME });
      const dispatcher = createOpenCodeDispatcher({ baseUrl: data.opencodeUrl ?? process.env.POLYFORGE_OPENCODE_URL,
        password: process.env.POLYFORGE_OPENCODE_PASSWORD });
      result = await dispatchAndStart({ host, dispatcher, project: host.project, runId: opts.run, entryId: data.entryId, prompt: data.prompt, metadata: data.metadata });
    } else if (['request', 'checkpoint', 'resume'].includes(scheduleCommand)) {
      if (!opts.run || !opts.data || Object.keys(opts).some(option => !['run', 'data', 'project'].includes(option)))
        throw new Error('schedule command requires --run and --data; accepts --project');
      result = { request: requestSchedule, checkpoint: checkpointSchedule, resume: resumeSchedule }[scheduleCommand](
        { project: opts.project, deliveryKey: opts.run }, readJson(opts.data));
    } else if (scheduleCommand === 'preview') {
    if (Object.keys(opts).some(option => !['run', 'policy', 'project'].includes(option)))
      throw new Error('schedule preview accepts --run, --policy and --project');
    result = previewSchedule({ project: opts.project, deliveryKey: opts.run,
      policy: opts.policy ? readJson(opts.policy) : undefined });
    } else throw new Error('Unsupported schedule command');
  } else if (command === 'grooming') {
    const allow = (...names) => { if (Object.keys(opts).some(option => ![...names, 'project'].includes(option))) throw new Error('grooming ' + scheduleCommand + ' accepts ' + names.map(n => '--' + n).join(', ') + ' and --project'); };
    const project = opts.project ?? process.cwd();
    const data = () => { if (!opts.data) throw new Error('--data is required'); return readJson(opts.data); };
    if (scheduleCommand === 'offers') { allow(); result = { offers: listOffers(project) }; }
    else if (scheduleCommand === 'activation-template') {
      allow('by', 'capabilities', 'expires');
      if (typeof opts.by !== 'string' || !opts.by.trim()) throw new Error('Name the operator with --by');
      if (opts.expires !== undefined && !(Date.parse(opts.expires) > Date.now())) throw new Error('--expires must be a future timestamp');
      const capabilities = (opts.capabilities ?? 'grooming-audit').split(',').map(id => id.trim());
      result = portableExperimentalActivation(project, { acknowledgedBy: opts.by.trim(), capabilities, expiresAt: opts.expires });
    } else if (scheduleCommand === 'offer-answer') {
      allow('offer', 'data');
      if (!opts.offer) throw new Error('--offer is required');
      result = answerOffer({ project, offerId: opts.offer, answer: data(), start });
    } else if (scheduleCommand === 'lint-ci') {
      allow('data');
      result = lintCi(project, data());
      if (result.blocked) process.exitCode = 1;
    } else if (scheduleCommand === 'dispatch-due') {
      allow('project-id', 'repository');
      if (!opts['project-id'] || !opts.repository) throw new Error('--project-id and --repository are required');
      result = dispatchGroomingDue(project, { projectId: opts['project-id'], repository: opts.repository },
        process.env.POLYFORGE_GROOMING_DISPATCH, process.env.POLYFORGE_GROOMING_OUTBOX);
    } else if (['ledger', 'due'].includes(scheduleCommand)) {
      allow('project-id', 'repository');
      if (!opts['project-id'] || !opts.repository) throw new Error('--project-id and --repository are required');
      const view = ledgerView(project, { projectId: opts['project-id'], repository: opts.repository });
      result = scheduleCommand === 'due' ? { revision: view.revision, due: view.due } : view;
    } else if (scheduleCommand === 'record') { allow('data'); result = recordLedgerEvents(project, data()); }
    else if (scheduleCommand === 'pe-receipt') { allow('data'); result = recordPeReviewReceipt(project, data()); }
    else if (scheduleCommand === 'inspect') { allow('run'); if (!opts.run) throw new Error('--run is required'); result = inspectRun(project, opts.run); }
    else if (scheduleCommand === 'sync') { allow('run'); if (!opts.run) throw new Error('--run is required'); result = { synced: resyncRun(project, opts.run) }; }
    else if (scheduleCommand === 'check') {
      allow('kind', 'data');
      if (!Object.hasOwn(groomingEvaluations, opts.kind ?? '')) throw new Error('--kind must be removal, lint, merge, group or settings');
      result = groomingEvaluations[opts.kind](data());
    } else if (scheduleCommand === 'capabilities') { allow(); result = groomingCapabilities(project); }
    else throw new Error('Unsupported grooming command');
  } else if (command === 'generate-locks') {
    if (!opts.commit || Object.keys(opts).some(option => !['commit', 'contract', 'root', 'project'].includes(option)))
      throw new Error('generate-locks requires --commit and accepts --contract, --root and --project');
    result = generateLocks({ project: opts.project, commit: opts.commit, root: opts.root, contractId: opts.contract });
  } else if (command === 'import-baseline') {
    if (Object.keys(opts).some(option => !['commit', 'contract', 'for', 'root', 'project'].includes(option)))
      throw new Error('import-baseline accepts --commit, --contract, --for, --root and --project');
    result = importInitialContractBaseline({
      project: opts.project, commit: opts.commit, root: opts.root, contractId: opts.contract, target: opts.for,
    });
  } else if (['sign-contract-revision', 'import-contract-revision'].includes(command)) {
    const signing = command === 'sign-contract-revision';
    const allowed = ['commit', 'contract', 'root', 'project', ...(signing ? ['key', 'key-id'] : [])];
    if (Object.keys(opts).some(option => !allowed.includes(option)) || !opts.commit || !opts.contract ||
        (signing && (!opts.key || !opts['key-id'])))
      throw new Error(command + ' requires --commit and --contract' + (signing ? ', --key and --key-id' : ''));
    const selection = { project: opts.project, commit: opts.commit, root: opts.root, contractId: opts.contract };
    result = signing ? signLocalContractRevision(selection, { keyFile: opts.key, keyId: opts['key-id'] })
      : importLocalContractRevision(selection).inputs;
  } else if (command === 'start') {
    if (!opts.stack || !opts.graph || !opts.mode || !opts.inputs)
      throw new Error('start requires --stack, --graph, --mode and --inputs');
    result = start({
      ...common,
      stack: opts.stack,
      graphId: opts.graph,
      graphVersion: opts.version,
      mode: opts.mode,
      inputs: readJson(opts.inputs),
      attestation: opts.attestation ? readJson(opts.attestation) : undefined,
    });
  } else if (command === 'sign-start') {
    if (
      !opts.run ||
      !opts.graph ||
      !opts.version ||
      !opts.inputs ||
      !opts.data ||
      !opts.key ||
      !opts['key-id']
    )
      throw new Error('sign-start requires --run, --graph, --version, --inputs, --data, --key and --key-id');
    const claims = readJson(opts.data);
    const message = startSigningMessage({
      ...common,
      mode: opts.mode,
      stack: opts.stack,
      graphId: opts.graph,
      graphVersion: opts.version,
      inputs: readJson(opts.inputs),
      attestation: { claims },
    });
    result = {
      keyId: opts['key-id'],
      claims,
      signature: sign(null, Buffer.from(message), readFileSync(opts.key)).toString('base64'),
    };
  } else if (['sign-decision', 'sign-attestation','preview-decision','preview-attestation'].includes(command)) {
    const preview = command.startsWith('preview-');
    const attesting = command.endsWith('-attestation');
    if (!opts.run || !opts.data) throw new Error('--run and --data are required');
    if (!preview && (!opts.key || !opts['key-id'])) throw new Error('--key and --key-id are required');
    const data = readJson(opts.data);
    const message = (attesting ? attestationSigningMessage : decisionSigningMessage)(common, data);
    const display = attesting ? JSON.stringify({ ...JSON.parse(message), purpose:'polyforge-harness-attestation-v1' }) : message;
    const explanation = previewProposal(readCheckpoint(common).state, display);
    if (preview) result = explanation;
    else {
      // Preserve the exact signing bytes and the machine-readable stdout contract.
      console.error(explanation.summary);
      const signature = sign(null, Buffer.from(message), readFileSync(opts.key)).toString('base64');
      result = { keyId: opts['key-id'], signature, ...(attesting ? { claims: data.attestation?.claims } : {}) };
    }
  } else if (['child-start', 'child-collect'].includes(command)) {
    if (!opts.run || !opts.node) throw new Error('--run and --node are required');
    result = (command === 'child-start' ? startChild : collectChild)(common, opts.node);
  } else if (command === 'review-brief') {
    if (!opts.run || !opts.node || (opts.extract !== undefined && opts.extract !== 'measurements') ||
        Object.keys(opts).some(key => !['run', 'node', 'project', 'extract'].includes(key)))
      throw new Error('review-brief requires --run and --node and accepts --project');
    result = reviewBrief(common, opts.node, { observations: opts.extract === 'measurements' });
  } else if (command === 'confirm-apply') {
    if (!opts.run || !opts.code || Object.keys(opts).some(k => !['run','code','project'].includes(k))) throw new Error('Expected --run ID --code CODE');
    result = confirmAndApply(common, opts.code);
  } else if (command === 'review-catalog') {
    if (!opts.run || !opts.data || Object.keys(opts).some(k => !['run','project','data'].includes(k)))
      throw new Error('Expected --run ID --data FILE');
    result = recordReviewCatalog(common, readJson(opts.data === '-' ? 0 : opts.data));
  } else if (command === 'juries-start' && opts.pr !== undefined) {
    if (!/^[1-9]\d*$/.test(opts.pr) || Object.keys(opts).some(k => !['pr','project'].includes(k)))
      throw new Error('Expected --pr NUMBER');
    result = startCouncilForPull(common, Number(opts.pr));
  } else if (['juries-start','juries-publish','council-start','council-publish'].includes(command)) {
    if (!opts.run || Object.keys(opts).some(k => !['run','project'].includes(k))) throw new Error('Expected --run ID');
    result = ['juries-start','council-start'].includes(command) ? startCouncil(common) : await publishCouncil(common);
  } else if (command === 'drift' || command === 'refresh') {
    if (!opts.run || Object.keys(opts).some(k => !['run', 'project', ...(command === 'refresh' ? ['data'] : [])].includes(k)))
      throw new Error('Expected --run ID' + (command === 'refresh' ? ' [--data FILE]' : ''));
    result = command === 'drift' ? observeDrift(common)
      : refreshPullRequest(common, opts.data ? readJson(opts.data) : {});
    Object.assign(result, refreshNotice(result));
    // Blocked and escalated outcomes are not failures of the command, but they are not done either.
    if (['evidence-blocked', 'repair-required', 'escalated', 'unrecorded-change', 'repair-not-current'].includes(result.status)) process.exitCode = 2;
  } else if (command === 'status-brief') {
    if (!opts.run || Object.keys(opts).some(k => !['run','project','target'].includes(k))) throw new Error('Expected --run ID [--target REF]');
    result = hook(common, { brief: true, target: opts.target });
  } else if (['next', 'status', 'hook', 'recover'].includes(command)) {
    if (!opts.run) throw new Error('--run is required');
    if (command === 'hook' && Object.keys(opts).some((option) => !['run', 'project'].includes(option)))
      throw new Error('hook accepts --run and --project');
    result = { next, status, hook, recover }[command](common);
  } else if (['submit', 'review', 'decide'].includes(command)) {
    if (!opts.run || !opts.data) throw new Error('--run and --data are required');
    common.replyContext = opts['reply-context'];
    try {
      result = { submit, review, decide }[command](common, readJson(opts.data));
    } catch (error) {
      // Only a configured writer can turn a failed freshness check into a
      // branch update. The rejected mutation is never replayed on the new head.
      if (!['main-advanced','head-changed'].includes(error.blocker?.code) ||
          !['gh','command'].includes(process.env.POLYFORGE_BRANCH_WRITER)) throw error;
      const refresh = refreshPullRequest(common);
      result = { interrupted: command, applied: false, refresh, ...refreshNotice(refresh) };
      process.exitCode = 2;
    }
  } else throw new Error(`Unknown command: ${command}`);
  const response = await result;
  const view = ['submit', 'review', 'decide'].includes(command) ? { ...response, ...portableReviewSummary(response) } : response;
  // Pending grooming offers stay visible at every operator interaction until answered.
  if (['hook', 'status-brief', 'status', 'next', 'decide'].includes(command) && view && typeof view === 'object' && !view.groomingOffer && view.action !== 'host') {
    try {
      const offers = listOffers(opts.project ?? process.cwd());
      if (offers.length) view.groomingOffers = offers.map(({ offerId, prompt, choices, status, activeReviews, holdBinding }) =>
        ({ offerId, prompt, choices, status, activeReviews, holdBinding, answer: 'polyforge grooming offer-answer --offer ' + offerId + ' --data FILE' }));
    } catch (error) { view.groomingOfferError = error.message; }
  }
  console.log(JSON.stringify(view, null, 2));
} catch (error) {
  console.error(`PolyForge: ${error.message}`);
  // A missing fact is reported as a structured blocker. It is not a confirmation request.
  if (error.blocker) console.log(JSON.stringify({ status: error.blocker.status, blocker: error.blocker,
    ...refreshNotice({status:error.blocker.disposition ?? error.blocker.status,blocker:error.blocker}) }, null, 2));
  process.exitCode = error.blocker ? 2 : 1;
}

