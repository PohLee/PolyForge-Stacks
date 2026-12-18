import { execFileSync } from 'node:child_process';
import { verify as verifySignature } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { projectPath } from './project-path.mjs';
import { isGitObjectId } from '../shared/adlc-creative-team/contracts/git-object-id.mjs';
import {
  requireThat, present, isObject, time, stableJson, groomingDigest, foldLedger, validateLedger, riskLevels, highestRisk,
  expiryOf, expired, resolveGroomingSettings, prBindingKey, preventionTransitions, GroomingBlocked,
} from '../shared/adlc/runtime/grooming.mjs';

// Lint prevention closes the loop for one rule: the PE-approved proposal, the installed commit,
// the CI check that really blocks, the violating and correct samples, exemption and rollback
// controls and an independent PE acceptance. A rule is `active` only after every stage was
// verified here. A bare `{ status: 'active' }` is never accepted. Hosts call
// preparePreventionEvent from recordLedgerEvents and append only what it returns.
// See docs/grooming-prevention.md.

const DAY = 86_400_000;
export const preventionDocKinds = Object.freeze({
  proposal: 'prevention-proposal', approval: 'prevention-approval', install: 'prevention-install', ci: 'prevention-ci',
  scan: 'prevention-scan', acceptance: 'prevention-acceptance', disposition: 'prevention-disposition',
});
export const preventionTransitionNames = Object.freeze(Object.keys(preventionTransitions));
const requiredFileRoles = ['rule', 'fixture', 'config', 'ci'];
const acceptanceChecks = ['approved', 'installed', 'ciBlocks', 'violationHit', 'correctClean', 'exemptionControl', 'rollbackControl'];
const digestPattern = /^sha256:[0-9a-f]{64}$/;
const blocked = (code, message) => { throw new GroomingBlocked(code, message); };

// ---- Signing and trust -----------------------------------------------------------------------

/** Bytes a signer signs for one document. The purpose separates stages so a signature cannot be reused. */
export function preventionSigningMessage(project, kind, doc) {
  requireThat(Object.values(preventionDocKinds).includes(kind), 'Unknown prevention document kind');
  const { signature: _signature, ...body } = doc ?? {};
  return JSON.stringify({ purpose: 'polyforge-' + kind + '-v1', project: projectPath(project), body: JSON.parse(stableJson(body)) });
}

function trustConfig(project) {
  const file = process.env.POLYFORGE_AUTHORITY;
  if (!file || !path.isAbsolute(file)) return null;
  let config;
  try { config = JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
  if (!config?.project || projectPath(config.project) !== projectPath(project) || !Array.isArray(config.keys)) return null;
  return config;
}

function verifies(key, message, signature) {
  if (!key || !present(signature)) return false;
  try { return verifySignature(null, Buffer.from(message), key.publicKey, Buffer.from(signature, 'base64')); } catch { return false; }
}

function signer(project, doc, kind, { role, kinds, human = false, label }) {
  const key = trustConfig(project)?.keys.find(k => k.id === doc?.keyId && kinds.includes(k.kind) && Array.isArray(k.roles) && k.roles.includes(role));
  requireThat(key && verifies(key, preventionSigningMessage(project, kind, doc), doc.signature),
    'Prevention ' + label + ' needs a valid signature from a trusted ' + role + ' key in the protected trust file');
  requireThat(!human || key.kind === 'human', 'Prevention ' + label + ' needs a human ' + role + ': the rule is high risk or the origin requires human review');
  return key;
}
const asPe = (project, doc, kind, label, human) => signer(project, doc, kind, { role: 'principal-engineer', kinds: ['human', 'agent'], human, label });
const asAttestor = (project, doc, kind, label) => signer(project, doc, kind, { role: 'evidence-attestor', kinds: ['attestor'], label });

// ---- Git facts: the installed commit is checked in the repository, not taken from a claim -----

const git = (project, args) => execFileSync('git', args, { cwd: projectPath(project), encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
function gitOk(project, args) { try { git(project, args); return true; } catch { return false; } }

function safePath(file) {
  requireThat(present(file) && !path.isAbsolute(file) && !file.includes('\\') && !file.split('/').some(part => part === '' || part === '..' || part === '.' || part === '.git'),
    'Unsafe repository path ' + file);
  return file;
}
const blobAt = (project, ref, file) => { try { return git(project, ['show', ref + ':' + safePath(file)]); } catch { return undefined; } };
const textDigest = text => groomingDigest(text);

/** The commit must be reachable from HEAD and every listed file must match its digest there and at the commit. */
function verifyInstalled(project, commit, files, { atHead = true } = {}) {
  requireThat(isGitObjectId(commit) && gitOk(project, ['cat-file', '-e', commit + '^{commit}']), 'The installed commit does not exist in this repository');
  requireThat(gitOk(project, ['merge-base', '--is-ancestor', commit, 'HEAD']), 'The installed commit is not part of the checked-out history');
  for (const file of files) {
    const atCommit = blobAt(project, commit, file.path);
    requireThat(atCommit !== undefined && textDigest(atCommit) === file.digest, 'The installed commit does not contain ' + file.path + ' as proposed');
    if (atHead) {
      const head = blobAt(project, 'HEAD', file.path);
      requireThat(head !== undefined && textDigest(head) === file.digest, file.path + ' changed or disappeared after the rule was installed');
    }
  }
}

// ---- Scanner adapters and rule validation ---------------------------------------------------
// An adapter turns a rule definition and file contents into diagnostics: { ruleId, path, line }.

function blankSource(code, { strings }) {
  let out = '';
  let i = 0;
  const n = code.length;
  const keep = ch => (ch === '\n' || ch === '\r' ? ch : ' ');
  while (i < n) {
    const c = code[i], d = code[i + 1];
    if (c === '/' && d === '/') { while (i < n && code[i] !== '\n') { out += ' '; i++; } continue; }
    if (c === '/' && d === '*') {
      out += '  '; i += 2;
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) { out += keep(code[i]); i++; }
      if (i < n) { out += '  '; i += 2; }
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      out += c; i++;
      while (i < n && code[i] !== c && (c === '`' || code[i] !== '\n')) {
        if (code[i] === '\\' && i + 1 < n) { out += strings ? keep(code[i]) + keep(code[i + 1]) : code[i] + code[i + 1]; i += 2; continue; }
        out += strings ? keep(code[i]) : code[i]; i++;
      }
      if (i < n && code[i] === c) { out += c; i++; }
      continue;
    }
    out += c; i++;
  }
  return out;
}

const lineOf = (code, index) => code.slice(0, index).split('\n').length;
const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function importedBindings(code, moduleName) {
  const objects = new Set(), named = new Map();
  const clause = (text, onNamed) => {
    const braces = text.match(/\{([^}]*)\}/);
    const rest = text.replace(/\{[^}]*\}/, '');
    const star = rest.match(/\*\s*as\s+([A-Za-z_$][\w$]*)/);
    if (star) objects.add(star[1]);
    else for (const part of rest.split(',')) if (/^\s*[A-Za-z_$][\w$]*\s*$/.test(part)) objects.add(part.trim());
    for (const item of (braces?.[1] ?? '').split(',').map(x => x.trim()).filter(Boolean)) onNamed(item);
  };
  for (const m of code.matchAll(/\bimport\s+([^'";]+?)\s+from\s*(['"])([^'"]+)\2/g)) {
    if (m[3] !== moduleName) continue;
    clause(m[1], item => { const [imported, local = imported] = item.split(/\s+as\s+/); named.set(local.trim(), imported.trim()); });
  }
  for (const m of code.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*|\{[^}]*\})\s*=\s*require\s*\(\s*(['"])([^'"]+)\2\s*\)/g)) {
    if (m[3] !== moduleName) continue;
    if (m[1].startsWith('{')) clause(m[1], item => { const [imported, local = imported] = item.split(/\s*:\s*/); named.set(local.trim(), imported.trim()); });
    else objects.add(m[1]);
  }
  return { objects, named };
}

/**
 * Built-in dependency-free scanner. The rule forbids calling `method` of `module`. A call is
 * reported only in a file that imports that module, so an unrelated class with the same method
 * name, a text mention in a comment or string and a local compatibility shim stay clean.
 * It tokenizes comments and strings but is not a full parser: see docs/grooming-prevention.md.
 */
export const patternScanAdapter = Object.freeze({
  id: 'polyforge-pattern-scan',
  parseRule(text) {
    let rule;
    try { rule = JSON.parse(text); } catch { return blocked('prevention_rule_invalid', 'The rule file is not valid JSON'); }
    requireThat(isObject(rule) && rule.kind === 'polyforge-pattern-rule' && rule.version === 1 && present(rule.ruleId) &&
      isObject(rule.forbidCall) && present(rule.forbidCall.module) && /^[A-Za-z_$][\w$]*$/.test(rule.forbidCall.method ?? ''),
    'A pattern rule needs kind polyforge-pattern-rule, a ruleId and forbidCall { module, method }');
    return { extensions: ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.tsx'], message: 'Do not call ' + rule.forbidCall.method, ...rule };
  },
  scan(ruleText, files) {
    const rule = this.parseRule(ruleText);
    const { module: moduleName, method } = rule.forbidCall;
    const diagnostics = [];
    for (const file of files) {
      if (!rule.extensions.includes(path.extname(file.path))) continue;
      const text = file.content.replace(/\r\n/g, '\n');
      const { objects, named } = importedBindings(blankSource(text, { strings: false }), moduleName);
      const code = blankSource(text, { strings: true });
      const hits = [];
      for (const object of objects)
        for (const m of code.matchAll(new RegExp('(?<![\\w$.])' + escapeRe(object) + '\\s*\\.\\s*' + escapeRe(method) + '\\s*\\(', 'g'))) hits.push(m.index);
      for (const [local, imported] of named)
        if (imported === method) for (const m of code.matchAll(new RegExp('(?<![\\w$.])' + escapeRe(local) + '\\s*\\(', 'g'))) hits.push(m.index);
      for (const index of hits.sort((a, b) => a - b))
        diagnostics.push({ ruleId: rule.ruleId, path: file.path, line: lineOf(code, index), message: rule.message });
    }
    return diagnostics;
  },
});

/**
 * Run an external linter (ESLint, Semgrep or a project script) on sample files copied into a
 * temporary directory. The command is configured in code by the host, never read from a ledger
 * event. `args` receives { rule, files } absolute paths; `parse` maps stdout to diagnostics.
 */
export function commandScanAdapter({ id, command, args, parse, timeoutMs = 60_000 }) {
  requireThat(present(id) && present(command) && typeof args === 'function' && typeof parse === 'function', 'A command adapter needs id, command, args and parse');
  return Object.freeze({
    id,
    parseRule: text => text,
    scan(ruleText, files) {
      const directory = mkdtempSync(path.join(tmpdir(), 'pf-prevention-'));
      try {
        const rule = path.join(directory, '.rule-config');
        writeFileSync(rule, ruleText);
        const written = files.map(file => {
          const target = path.join(directory, 'samples', safePath(file.path));
          mkdirSync(path.dirname(target), { recursive: true });
          writeFileSync(target, file.content);
          return target;
        });
        let stdout;
        try {
          stdout = execFileSync(command, args({ rule, files: written, directory }), { cwd: directory, encoding: 'utf8', timeout: timeoutMs,
            env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: directory }, stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (error) {
          if (typeof error.stdout !== 'string' || !error.stdout.trim() || error.signal) throw error; // linters exit nonzero when they report
          stdout = error.stdout;
        }
        const root = path.join(directory, 'samples');
        return parse(stdout).map(d => ({ ...d, path: path.isAbsolute(d.path) ? path.relative(root, d.path).split(path.sep).join('/') : d.path }));
      } finally { rmSync(directory, { recursive: true, force: true }); }
    },
  });
}

const adapters = new Map([[patternScanAdapter.id, patternScanAdapter]]);
/** Register a host-trusted adapter in code. Ledger events and proposals can never add one. */
export function registerScannerAdapter(adapter) {
  requireThat(isObject(adapter) && present(adapter.id) && typeof adapter.scan === 'function', 'A scanner adapter needs an id and scan()');
  requireThat(!adapters.has(adapter.id), 'Scanner adapter ' + adapter.id + ' is already registered');
  adapters.set(adapter.id, Object.freeze(adapter));
  return adapter;
}
export const scannerAdapter = id => adapters.get(id);

const sameDiagnostic = (expected, found) => found.ruleId === expected.ruleId && (expected.line === undefined || found.line === expected.line) &&
  (expected.path === undefined || found.path === expected.path);

/**
 * Prove a rule on its own samples: each violating sample must produce every expected diagnostic
 * and nothing else, each correct sample none. Pure and read-only; it writes nothing to the project.
 */
export function validateRule({ adapter, ruleText, violating, correct }) {
  requireThat(adapter && typeof adapter.scan === 'function' && present(ruleText) && Array.isArray(violating) && violating.length && Array.isArray(correct) && correct.length,
    'Rule validation needs an adapter, the rule text and at least one violating and one correct sample');
  const violatingResults = violating.map(sample => {
    const diagnostics = adapter.scan(ruleText, [sample]);
    const expect = (sample.expect ?? []).map(x => ({ ...x, path: sample.path }));
    const missing = expect.filter(x => !diagnostics.some(d => sameDiagnostic(x, d)));
    const unexpected = diagnostics.filter(d => !expect.some(x => sameDiagnostic(x, d)));
    return { id: sample.id, path: sample.path, diagnostics, hit: expect.length > 0 && !missing.length, unexpected: unexpected.length };
  });
  const correctResults = correct.map(sample => {
    const diagnostics = adapter.scan(ruleText, [sample]);
    return { id: sample.id, path: sample.path, diagnostics, clean: diagnostics.length === 0 };
  });
  return { kind: 'prevention-validation', adapter: adapter.id, violating: violatingResults, correct: correctResults,
    passed: violatingResults.every(r => r.hit && r.unexpected === 0) && correctResults.every(r => r.clean) };
}

// ---- Proposal -----------------------------------------------------------------------------------

function checkProposal(proposal, ctx) {
  const p = proposal;
  requireThat(isObject(p) && p.kind === preventionDocKinds.proposal && p.version === 1 && p.projectId === ctx.ledger.projectId && p.repository === ctx.ledger.repository &&
    p.ruleId === ctx.ruleId && p.generation === ctx.plan.generation, 'The rule proposal is for another project, repository, rule or generation');
  requireThat(present(p.patternId) && Array.isArray(p.findingIds) && p.findingIds.length > 0 && p.findingIds.every(present) && present(p.standardRef) &&
    ['existing-rule', 'configured-rule', 'generated-rule', 'regression-check'].includes(p.ruleKind) && riskLevels.includes(p.risk) &&
    typeof p.humanPeReviewRequired === 'boolean' && present(p.executionId) && present(p.proposalsDigest) && p.autofix !== true && p.ambiguous !== true,
  'The rule proposal needs its pattern, findings, standard, kind, risk, execution and the reviewed proposals digest, and no autofix or ambiguity');
  if (p.ruleKind === 'regression-check') requireThat(present(p.lintGapReason), 'A regression check records why lint cannot distinguish the defect');
  time(p.preparedAt, 'preparedAt');
  requireThat(isObject(p.scanner) && present(p.scanner.adapter) && isObject(p.ci) && present(p.ci.checkName) && present(p.ci.branch), 'The proposal names its scanner adapter and CI check');
  requireThat(isObject(p.exemptions) && p.exemptions.requireOwner === true && p.exemptions.requireExpiry === true && Number.isSafeInteger(p.exemptions.maxDays) && p.exemptions.maxDays > 0,
    'Exemptions need an owner, an expiry and a maximum duration');
  requireThat(isObject(p.rollback) && p.rollback.viable === true && present(p.rollback.owner) && Array.isArray(p.rollback.steps) && p.rollback.steps.length > 0,
    'The proposal needs a viable rollback with an owner and steps');
  requireThat(Array.isArray(p.files) && p.files.length > 0, 'The proposal lists the files the rule delivery installs');
  const seen = new Set();
  for (const file of p.files) {
    requireThat(requiredFileRoles.includes(file.role) && digestPattern.test(file.digest) && !seen.has(safePath(file.path)), 'Every installed file needs a unique path, role and digest');
    seen.add(file.path);
  }
  for (const role of requiredFileRoles) requireThat(p.files.some(f => f.role === role), 'The delivery must install a ' + role + ' file');
  requireThat(p.files.filter(f => f.role === 'rule').length === 1, 'Name exactly one rule file');
  const samples = p.samples;
  requireThat(isObject(samples) && Array.isArray(samples.violating) && samples.violating.length > 0 && Array.isArray(samples.correct) && samples.correct.length > 0,
    'The proposal carries violating and correct samples');
  const ids = new Set();
  for (const sample of [...samples.violating, ...samples.correct]) {
    requireThat(present(sample.id) && !ids.has(sample.id) && typeof sample.content === 'string', 'Every sample needs a unique id and content');
    ids.add(sample.id);
    const file = p.files.find(f => f.path === safePath(sample.path));
    requireThat(file?.role === 'fixture' && file.digest === textDigest(sample.content), 'Sample ' + sample.id + ' must be an installed fixture with the same content');
  }
  for (const sample of samples.violating)
    requireThat(Array.isArray(sample.expect) && sample.expect.length > 0 && sample.expect.every(x => present(x.ruleId)),
      'Violating sample ' + sample.id + ' declares the diagnostics it must produce');
  signer(ctx.project, p, preventionDocKinds.proposal, { role: 'lead-engineer', kinds: ['human', 'agent'], label: 'proposal' });
  return p;
}

const effectiveRisk = (proposal, approval) => highestRisk(proposal.risk, approval.peRisk);
const needsHuman = (proposal, risk) => proposal.humanPeReviewRequired === true || risk === 'high';

// ---- Chain plumbing --------------------------------------------------------------------------------

const preventionEvents = (ledger, ruleId) => ledger.events.filter(e => e.type === 'prevention-status' && e.ruleId === ruleId && e.record?.kind === 'prevention-lifecycle');
function chainOf(ledger, ruleId, generation) {
  const byTransition = {};
  for (const e of preventionEvents(ledger, ruleId)) if (e.record.generation === generation) byTransition[e.record.transition] = e.record;
  return byTransition;
}

function planFor(transition, current) {
  const spec = preventionTransitions[transition];
  const known = current?.verified === true;
  if (known && spec.from.includes(current.status))
    return { continuing: true, generation: current.generation, sequence: current.sequence + 1, from: current.status, prev: current.chainDigest };
  requireThat(spec.from.includes(null) && (!known || ['rolled-back', 'declined', 'deferred', 'reopened'].includes(current.status)),
    'A ' + transition + ' cannot follow ' + (known ? current.status : 'a rule with no verified lifecycle') +
    '. Rules advance approve, install, ci-verify, validate, accept in order.');
  return { continuing: false, generation: known ? current.generation + 1 : 1, sequence: 1, from: null, prev: known ? current.chainDigest : null };
}

function common(doc, kind, ctx) {
  requireThat(isObject(doc) && doc.kind === kind && doc.version === 1 && doc.projectId === ctx.ledger.projectId && doc.repository === ctx.ledger.repository &&
    doc.ruleId === ctx.ruleId && doc.generation === ctx.plan.generation && present(doc.keyId) && present(doc.signature),
  'The ' + kind + ' document is for another project, repository, rule or generation');
  requireThat(doc.prev === ctx.plan.prev, 'The ' + kind + ' document is bound to a different lifecycle position. Stale or replayed evidence is refused.');
}

function stamp(value, name, ctx, notBefore) {
  const at = time(value, name);
  requireThat(at <= time(ctx.now, 'now'), name + ' is in the future');
  requireThat(notBefore === undefined || at >= time(notBefore, 'earlier stage'), name + ' predates the previous stage');
  return at;
}

const sorted = files => [...files].map(f => ({ path: f.path, digest: f.digest })).sort((a, b) => a.path.localeCompare(b.path));
const diagKey = d => stableJson({ ruleId: d.ruleId, path: d.path, line: d.line });

// ---- Stage handlers: each verifies one kind of evidence and returns the fields to record -----------

function approve(ctx) {
  const { proposal, approval } = ctx.evidence;
  checkProposal(proposal, ctx);
  const a = approval;
  common(a, preventionDocKinds.approval, ctx);
  requireThat(a.proposalDigest === groomingDigest(proposal) && a.patternId === proposal.patternId && a.decision === 'approve' &&
    present(a.batchId) && digestPattern.test(a.approvalSubjectDigest) && riskLevels.includes(a.peRisk) && present(a.executionId),
  'The PE approval must bind the exact proposal, its batch and approval subject, the risk and a recorded execution');
  const risk = effectiveRisk(proposal, a);
  const human = needsHuman(proposal, risk);
  asPe(ctx.project, a, preventionDocKinds.approval, 'approval', human);
  requireThat(a.keyId !== proposal.keyId && a.executionId !== proposal.executionId, 'The PE approval must be independent of the proposer');
  stamp(a.reviewedAt, 'PE approval time', ctx, proposal.preparedAt);
  const settings = ctx.state.settings.at(-1)?.to;
  const expiresAt = expiryOf({ issuedAt: a.reviewedAt, maxAgeDays: resolveGroomingSettings(settings).remediationApprovalMaxAgeDays, issuerExpiresAt: a.expiresAt });
  requireThat(!expired(expiresAt, ctx.now), 'The PE approval expired. Reapprove the rule.');
  return { evidence: { proposal, approval: a }, evidenceIds: ['digest:' + groomingDigest(proposal), 'digest:' + groomingDigest(a)], at: a.reviewedAt,
    summary: { patternId: proposal.patternId, standardRef: proposal.standardRef, ruleKind: proposal.ruleKind, risk, humanRequired: human, batchId: a.batchId,
      approvalSubjectDigest: a.approvalSubjectDigest, proposalDigest: a.proposalDigest, approvalExpiresAt: expiresAt, ruleConfigDigest: proposal.files.find(f => f.role === 'rule').digest } };
}

function install(ctx) {
  const { install: doc } = ctx.evidence;
  const { proposal, approval } = ctx.chain.approve.evidence;
  common(doc, preventionDocKinds.install, ctx);
  asAttestor(ctx.project, doc, preventionDocKinds.install, 'install observation');
  requireThat(doc.proposalDigest === ctx.current.proposalDigest && doc.merged === true && isGitObjectId(doc.mergeCommitSha) && Number.isSafeInteger(doc.pullNumber) &&
    present(doc.workRef) && present(doc.evidenceRef) && isObject(doc.installedBy) && present(doc.installedBy.id) && present(doc.installedBy.executionId),
  'The install observation must bind the proposal, the actual merged pull request and merge commit, and its author');
  requireThat(doc.installedBy.id !== approval.keyId, 'The approving PE cannot be the author of the installing pull request');
  stamp(doc.mergedAt, 'merge time', ctx, ctx.current.lastEvidenceAt);
  stamp(doc.observedAt, 'observation time', ctx, doc.mergedAt);
  // The install must come through the approved delivery: the handoff for the approved batch and its bound pull request.
  const handoff = ctx.state.handoffs[doc.workRef];
  requireThat(handoff && handoff.batchId === approval.batchId, 'The install is not bound to the approved delivery handoff for batch ' + approval.batchId);
  const binding = handoff.prevention;
  requireThat(binding?.rules.some(row => row.ruleId === ctx.ruleId && row.patternId === proposal.patternId) &&
    binding.proposalsDigest === proposal.proposalsDigest && binding.risk === ctx.current.risk &&
    binding.humanPeReviewRequired === proposal.humanPeReviewRequired &&
    binding.decisions.length === (binding.risk === 'high' ? 2 : 1) &&
    binding.decisions.every(d => d.subjectDigest === approval.approvalSubjectDigest && !expired(d.expiresAt, doc.mergedAt)),
  'The verified handoff must authorize this rule, proposal digest, risk and review mode at merge time');
  requireThat(ctx.state.prBindings[prBindingKey(ctx.ledger.repository, doc.pullNumber)]?.workRef === doc.workRef,
    'Pull request #' + doc.pullNumber + ' is not bound to the approved delivery. Only the authorized delivery can install the rule.');
  requireThat(stableJson(sorted(doc.files ?? [])) === stableJson(sorted(proposal.files)), 'The installed files must be exactly the approved rule, fixtures, configuration and CI integration');
  verifyInstalled(ctx.project, doc.mergeCommitSha, proposal.files);
  return { evidence: { install: doc }, evidenceIds: ['merge:' + ctx.ledger.repository + '#' + doc.pullNumber, 'commit:' + doc.mergeCommitSha, 'digest:' + groomingDigest(doc)], at: doc.observedAt,
    summary: { installCommitSha: doc.mergeCommitSha, pullNumber: doc.pullNumber, workRef: doc.workRef } };
}

function ciVerify(ctx) {
  const { ci: doc } = ctx.evidence;
  const { proposal } = ctx.chain.approve.evidence;
  const { install: installed } = ctx.chain.install.evidence;
  common(doc, preventionDocKinds.ci, ctx);
  asAttestor(ctx.project, doc, preventionDocKinds.ci, 'CI observation');
  requireThat(doc.installCommitSha === installed.mergeCommitSha && doc.checkName === proposal.ci.checkName && present(doc.evidenceRef), 'The CI observation is for another commit or check');
  stamp(doc.observedAt, 'CI observation time', ctx, ctx.current.lastEvidenceAt);
  const protection = doc.protection;
  requireThat(isObject(protection) && protection.branch === proposal.ci.branch && Array.isArray(protection.requiredChecks) && protection.requiredChecks.includes(proposal.ci.checkName) &&
    protection.enforceAdmins === true && Array.isArray(protection.bypassActors) && protection.bypassActors.length === 0,
  'The check must be required on ' + proposal.ci.branch + ' for everyone, with no bypass actors');
  const runs = doc.runs ?? {};
  const names = ['block', 'pass', 'exempt', 'rollback'];
  for (const name of names) requireThat(isObject(runs[name]) && present(runs[name].runId) && isGitObjectId(runs[name].headSha), 'Observe the ' + name + ' CI run');
  requireThat(new Set(names.map(n => runs[n].runId)).size === names.length, 'Each CI probe needs its own run');
  const expected = proposal.samples.violating.flatMap(s => s.expect.map(x => ({ ...x, path: s.path })));
  const block = runs.block;
  requireThat(block.conclusion === 'failure' && block.mergeBlocked === true && Array.isArray(block.diagnostics) && expected.every(x => block.diagnostics.some(d => sameDiagnostic(x, d))),
    'CI must fail and block the merge when the violating sample is introduced, reporting the expected diagnostics');
  requireThat(runs.pass.conclusion === 'success' && runs.pass.mergeBlocked === false && Array.isArray(runs.pass.diagnostics) && runs.pass.diagnostics.length === 0,
    'CI must pass the correct samples without diagnostics');
  const ex = runs.exempt;
  requireThat(ex.conclusion === 'success' && present(ex.exemptionId) && present(ex.owner) && time(ex.expiresAt, 'exemption expiresAt') > time(doc.observedAt, 'observedAt') &&
    time(ex.expiresAt, 'exemption expiresAt') - time(ex.grantedAt, 'exemption grantedAt') <= proposal.exemptions.maxDays * DAY,
  'An exempted occurrence must pass CI under a ledger exemption with an owner and an expiry within ' + proposal.exemptions.maxDays + ' days');
  requireThat(runs.rollback.conclusion === 'success' && isGitObjectId(runs.rollback.revertedCommitSha) && runs.rollback.revertedCommitSha === installed.mergeCommitSha,
    'The rollback rehearsal must revert the installed commit and leave CI passing');
  return { evidence: { ci: doc }, evidenceIds: [...names.map(n => 'run:' + runs[n].runId), 'digest:' + groomingDigest(doc)], at: doc.observedAt, summary: { ciObservedAt: doc.observedAt } };
}

function validate(ctx) {
  const { scan: doc } = ctx.evidence;
  const { proposal } = ctx.chain.approve.evidence;
  const { install: installed } = ctx.chain.install.evidence;
  common(doc, preventionDocKinds.scan, ctx);
  asAttestor(ctx.project, doc, preventionDocKinds.scan, 'scan report');
  const ruleFile = proposal.files.find(f => f.role === 'rule');
  requireThat(doc.installCommitSha === installed.mergeCommitSha && doc.adapter?.id === proposal.scanner.adapter && doc.ruleConfigDigest === ruleFile.digest && present(doc.evidenceRef),
    'The scan report is for another commit, scanner or rule configuration');
  stamp(doc.observedAt, 'scan observation time', ctx, ctx.current.lastEvidenceAt);
  const results = doc.results;
  requireThat(isObject(results) && Array.isArray(results.violating) && Array.isArray(results.correct), 'The scan report lists violating and correct sample results');
  for (const sample of proposal.samples.violating) {
    const row = results.violating.find(r => r.id === sample.id);
    const expected = sample.expect.map(x => ({ ...x, path: sample.path }));
    requireThat(row && Array.isArray(row.diagnostics) && expected.every(x => row.diagnostics.some(d => sameDiagnostic(x, d))) &&
      row.diagnostics.every(d => expected.some(x => sameDiagnostic(x, d))), 'The rule must hit violating sample ' + sample.id + ' with exactly the expected diagnostics');
  }
  for (const sample of proposal.samples.correct) {
    const row = results.correct.find(r => r.id === sample.id);
    requireThat(row && Array.isArray(row.diagnostics) && row.diagnostics.length === 0, 'The rule must not flag correct sample ' + sample.id);
  }
  const baseline = doc.baseline;
  requireThat(isObject(baseline) && Array.isArray(baseline.scope) && baseline.scope.length > 0 && Number.isSafeInteger(baseline.filesScanned) && baseline.filesScanned > 0 &&
    baseline.unexpected === 0 && present(baseline.evidenceRef), 'Scan the scoped baseline and resolve every unexpected match before activation');
  // Re-run the installed rule ourselves when the host has the adapter. The attestor report must agree.
  const adapter = scannerAdapter(proposal.scanner.adapter);
  let rerun = false;
  if (adapter) {
    const ruleText = blobAt(ctx.project, installed.mergeCommitSha, ruleFile.path);
    requireThat(ruleText !== undefined && textDigest(ruleText) === ruleFile.digest, 'The installed rule file is missing at the install commit');
    const local = validateRule({ adapter, ruleText, violating: proposal.samples.violating, correct: proposal.samples.correct });
    requireThat(local.passed, 'The installed rule does not hit the violating samples or flags a correct sample when run by the host');
    for (const row of local.violating) {
      const reported = results.violating.find(r => r.id === row.id).diagnostics.map(diagKey).sort();
      requireThat(stableJson(reported) === stableJson(row.diagnostics.map(diagKey).sort()), 'The scan report disagrees with the host run for sample ' + row.id);
    }
    rerun = true;
  }
  return { evidence: { scan: doc }, evidenceIds: ['scan:' + doc.evidenceRef, 'baseline:' + baseline.evidenceRef, 'digest:' + groomingDigest(doc)], at: doc.observedAt,
    summary: { scanObservedAt: doc.observedAt, hostRerun: rerun, scanner: proposal.scanner.adapter } };
}

function accept(ctx) {
  const { acceptance: doc } = ctx.evidence;
  const { proposal, approval } = ctx.chain.approve.evidence;
  const { install: installed } = ctx.chain.install.evidence;
  common(doc, preventionDocKinds.acceptance, ctx);
  const human = ctx.current.humanRequired === true;
  const key = asPe(ctx.project, doc, preventionDocKinds.acceptance, 'acceptance', human);
  requireThat(doc.installCommitSha === installed.mergeCommitSha && doc.ruleConfigDigest === ctx.current.ruleConfigDigest && present(doc.executionId) && present(doc.evidenceRef),
    'The acceptance must bind the installed commit and rule configuration');
  requireThat(isObject(doc.checks) && acceptanceChecks.every(k => doc.checks[k] === true) && Object.keys(doc.checks).length === acceptanceChecks.length,
    'The PE must confirm each control: ' + acceptanceChecks.join(', '));
  requireThat(![proposal.keyId, installed.installedBy.id].includes(key.id) && ![proposal.executionId, approval.executionId, installed.installedBy.executionId].includes(doc.executionId),
    'The acceptance must come from a PE and a fresh execution independent of the proposer, the approval and the installing author');
  stamp(doc.reviewedAt, 'PE acceptance time', ctx, ctx.current.lastEvidenceAt);
  requireThat(!expired(ctx.current.approvalExpiresAt, ctx.now), 'The PE approval expired before activation. Reapprove the rule.');
  verifyInstalled(ctx.project, installed.mergeCommitSha, proposal.files);
  return { evidence: { acceptance: doc }, evidenceIds: ['digest:' + groomingDigest(doc)], at: doc.reviewedAt, summary: { acceptedBy: key.id, activatedAt: doc.reviewedAt } };
}

function disposition(ctx) {
  const doc = ctx.evidence.disposition;
  common(doc, preventionDocKinds.disposition, ctx);
  requireThat(doc.action === ctx.transition && present(doc.reason) && present(doc.owner) && present(doc.evidenceRef) && present(doc.executionId), 'The disposition needs its action, reason, owner, evidence and execution');
  if (['decline', 'defer'].includes(ctx.transition)) requireThat(present(doc.revisitCondition), 'A ' + ctx.transition + ' records the condition for revisiting it');
  if (ctx.transition === 'rollback') requireThat(present(doc.revertRef), 'A rollback names the revert it applied');
  // Lowering authority stays open to any PE; a human key is only demanded to grant it.
  asPe(ctx.project, doc, preventionDocKinds.disposition, ctx.transition, false);
  stamp(doc.reviewedAt, 'PE disposition time', ctx, ctx.current?.lastEvidenceAt);
  return { evidence: { disposition: doc }, evidenceIds: ['digest:' + groomingDigest(doc)], at: doc.reviewedAt,
    summary: { dispositionReason: doc.reason, dispositionOwner: doc.owner, revisitCondition: doc.revisitCondition } };
}

const handlers = { approve, install, 'ci-verify': ciVerify, validate, accept, rollback: disposition, reopen: disposition, decline: disposition, defer: disposition };
const requiresChain = { install: ['approve'], 'ci-verify': ['approve', 'install'], validate: ['approve', 'install'], accept: ['approve', 'install'] };

/**
 * Verify one prevention-status event against the staged ledger and return the event to append.
 * The result is rebuilt from verified evidence: the caller's own status, time or revision are
 * never copied. Replaying the same evidence returns the stored event unchanged. Throws when
 * any stage is missing, stale, unsigned or not independent.
 *
 * event: { type: 'prevention-status', ruleId, transition, evidence }
 */
export function preparePreventionEvent(project, stagedLedger, event, now) {
  validateLedger(stagedLedger);
  time(now, 'now');
  requireThat(isObject(event) && event.type === 'prevention-status' && present(event.ruleId), 'A prevention event needs a ruleId');
  if (!present(event.transition) || !isObject(event.evidence) || event.record !== undefined || event.status !== undefined)
    blocked('prevention_unverified', 'A bare prevention status cannot be recorded. Submit a lifecycle transition (' + preventionTransitionNames.join(', ') + ') with its signed evidence; only a rule that passed every stage becomes active.');
  const { ruleId, transition, evidence } = event;
  requireThat(Object.hasOwn(handlers, transition), 'Unknown prevention transition ' + transition);
  const evidenceDigest = groomingDigest(evidence);
  const replay = preventionEvents(stagedLedger, ruleId).find(e => e.record.transition === transition && e.record.evidenceDigest === evidenceDigest);
  if (replay) return replay;

  const state = foldLedger(stagedLedger);
  const current = state.prevention[ruleId];
  const plan = planFor(transition, current);
  const chain = plan.continuing ? chainOf(stagedLedger, ruleId, plan.generation) : {};
  for (const needed of requiresChain[transition] ?? []) requireThat(chain[needed], 'Missing verified ' + needed + ' stage for ' + ruleId);
  const ctx = { project, ledger: stagedLedger, state, ruleId, transition, evidence, now, plan, chain, current };
  const built = handlers[transition](ctx);

  // One piece of evidence serves one rule: runs, merges and reports cannot be reused anywhere in the ledger.
  const used = new Set(stagedLedger.events.filter(e => e.type === 'prevention-status').flatMap(e => e.record?.evidenceIds ?? []));
  const reused = built.evidenceIds.find(id => used.has(id));
  requireThat(!reused, 'Evidence ' + reused + ' was already used by the ledger. Replayed evidence is refused.');

  const to = preventionTransitions[transition].to;
  const record = { kind: 'prevention-lifecycle', version: 1, ruleId, projectId: stagedLedger.projectId, repository: stagedLedger.repository,
    transition, from: plan.from, to, generation: plan.generation, sequence: plan.sequence, prev: plan.prev, evidenceDigest, evidenceIds: built.evidenceIds,
    evidence: built.evidence, summary: { ...built.summary, lastEvidenceAt: built.at } };
  const prepared = { type: 'prevention-status', eventId: 'prevention:' + ruleId + ':' + plan.generation + ':' + plan.sequence + ':' + transition, at: now, ruleId, record };
  // The fold is the arbiter of chain order; make sure the event folds before it can be appended.
  foldLedger({ ...stagedLedger, revision: stagedLedger.revision + 1, events: [...stagedLedger.events, { ...prepared, revision: stagedLedger.revision + 1 }] });
  return prepared;
}

// ---- Re-verification and exemptions -------------------------------------------------------------

/**
 * Re-verify a rule before relying on it: every signature in the current chain, the chain links,
 * the approval's age and that the rule files are still installed at HEAD.
 * Returns { active, reasons }. Legacy or unverified records are never active.
 */
export function verifyPreventionRecord(project, ledger, ruleId, now) {
  const current = foldLedger(ledger).prevention[ruleId];
  if (!current) return { active: false, reasons: ['No record for ' + ruleId] };
  if (!current.verified) return { active: false, reasons: ['Legacy record: no verified lifecycle evidence'] };
  if (current.status !== 'active') return { active: false, reasons: ['Rule is ' + current.status] };
  const reasons = [];
  const check = (label, fn) => { try { fn(); } catch (error) { reasons.push(label + ': ' + error.message); } };
  const chain = chainOf(ledger, ruleId, current.generation);
  let prev = null;
  const events = preventionEvents(ledger, ruleId).filter(e => e.record.generation === current.generation).sort((a, b) => a.record.sequence - b.record.sequence);
  for (const e of events) {
    check('chain ' + e.record.transition, () => {
      requireThat(e.record.prev === prev || (e.record.sequence === 1), 'broken chain link');
      prev = groomingDigest(e.record);
    });
  }
  const ev = r => r?.evidence ?? {};
  const { proposal, approval } = ev(chain.approve);
  check('proposal', () => signer(project, proposal, preventionDocKinds.proposal, { role: 'lead-engineer', kinds: ['human', 'agent'], label: 'proposal' }));
  check('approval', () => asPe(project, approval, preventionDocKinds.approval, 'approval', current.humanRequired));
  check('install', () => asAttestor(project, ev(chain.install).install, preventionDocKinds.install, 'install observation'));
  check('ci', () => asAttestor(project, ev(chain['ci-verify']).ci, preventionDocKinds.ci, 'CI observation'));
  check('scan', () => asAttestor(project, ev(chain.validate).scan, preventionDocKinds.scan, 'scan report'));
  check('acceptance', () => asPe(project, ev(chain.accept).acceptance, preventionDocKinds.acceptance, 'acceptance', current.humanRequired));
  check('approval age', () => requireThat(!expired(current.approvalExpiresAt, now), 'approval expired'));
  check('installed', () => verifyInstalled(project, current.installCommitSha, proposal.files));
  return { active: reasons.length === 0, reasons };
}

/**
 * Whether an exemption may be recorded for a rule. Hosts call this for `exemption` events: an
 * exemption needs an owner and an expiry within the rule's approved maximum, and only a rule
 * with a verified lifecycle that is neither rolled back nor declined can carry one.
 */
export function checkPreventionExemption(ledger, exemption) {
  const state = foldLedger(ledger);
  const rule = state.prevention[exemption?.ruleId];
  requireThat(rule?.verified === true && ['installed', 'ci-verified', 'validated', 'active'].includes(rule.status), 'Exemptions apply only to a rule whose installation was verified');
  const { proposal } = chainOf(ledger, exemption.ruleId, rule.generation).approve.evidence;
  requireThat(present(exemption.owner) && present(exemption.grantedAt) && present(exemption.expiresAt) &&
    time(exemption.expiresAt, 'expiresAt') > time(exemption.grantedAt, 'grantedAt') &&
    time(exemption.expiresAt, 'expiresAt') - time(exemption.grantedAt, 'grantedAt') <= proposal.exemptions.maxDays * DAY,
  'An exemption needs an owner and an expiry within ' + proposal.exemptions.maxDays + ' days');
  return true;
}

// ---- Command line: validate a rule on sample files, read-only ------------------------------------
// node runtime/grooming-prevention.mjs validate --rule rule.json --violating bad.mjs:LINE --correct good.mjs

function cli(argv) {
  const [command, ...rest] = argv;
  if (command !== 'validate') { console.error('Usage: grooming-prevention.mjs validate --rule <file> --violating <file:line>... --correct <file>...'); return 2; }
  const rule = [], violating = [], correct = [];
  for (let i = 0; i < rest.length; i += 2) ({ '--rule': rule, '--violating': violating, '--correct': correct })[rest[i]]?.push(rest[i + 1]);
  requireThat(rule.length === 1 && violating.length && correct.length, 'Pass one --rule and at least one --violating and --correct');
  const ruleText = readFileSync(rule[0], 'utf8');
  const parsed = patternScanAdapter.parseRule(ruleText);
  const load = (spec, withLine) => {
    const [file, line] = withLine ? [spec.slice(0, spec.lastIndexOf(':')), spec.slice(spec.lastIndexOf(':') + 1)] : [spec];
    requireThat(existsSync(file), file + ' does not exist');
    return { id: path.basename(file), path: path.basename(file), content: readFileSync(file, 'utf8'), ...(withLine && { expect: [{ ruleId: parsed.ruleId, line: Number(line) }] }) };
  };
  const report = validateRule({ adapter: patternScanAdapter, ruleText, violating: violating.map(s => load(s, true)), correct: correct.map(s => load(s, false)) });
  console.log(JSON.stringify(report, null, 2));
  return report.passed ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { process.exitCode = cli(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exitCode = 2; }
}
