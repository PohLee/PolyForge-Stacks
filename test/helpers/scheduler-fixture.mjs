import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { pack } from '../../shared/adlc/index.mjs';
import { projectPath } from '../../runtime/project-path.mjs';
import { schedulingRoot, writeDocument } from '../../runtime/scheduler-store.mjs';

export function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'local-host-')), home = mkdtempSync(path.join(tmpdir(), 'local-home-')), old = process.env.POLYFORGE_AUTHORITY;
  t.after(() => { if (old === undefined) delete process.env.POLYFORGE_AUTHORITY; else process.env.POLYFORGE_AUTHORITY = old; rmSync(dir, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); });
  execFileSync('git', ['init', '-q', dir]);
  const project = projectPath(dir);
  const tickets = ['T1', 'T2'].map(id => ({ id, deliverable: 'feature', owner: 'dev', verification: 'test', risk: 'low', blockers: [], review: { scope: 'ticket', seats: 3 } }));
  const plan = { version: 1, tickets, inseparableGroups: [], candidateReview: { independent: true, blind: true, seats: 3, exactSha: true, binding: { kind: 'internal' } }, regressionCheck: ['test'], receipts: [] };
  const settings = { policy: { maxAgentsPerProject: 2, maxAgentsPerProvider: 2, costEstimate: { 'other-ready': 1 } }, pools: [{ poolId: 'pool', maxAgents: 2, observations: [{ source: 'provider', unit: 'credits', value: 100, total: 100, observedAt: new Date().toISOString(), ttlMs: 3600000 }] }], projectConfig: {}, deliveryLimits: {} };
  // Use the repository's own built release so the CLI subprocess resolves the same pin.
  const release = fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]$/, ''), definition = readFileSync(path.join(release, 'dist', 'portable', 'adlc', 'definition.json'));
  const state = { schemaVersion: 1, runId: 'run', project, stack: 'adlc', packId: pack.id, packVersion: pack.version, graphId: 'implementation', graphVersion: '0.2.0', definitionDigest: createHash('sha256').update(definition).digest('hex'), releaseId: path.basename(release), approvalMode: 'signed', mode: 'assisted', events: [], active: [], completed: { 'plan-tickets': true }, artifacts: { technical_tickets: { nodeId: 'plan-tickets', value: plan } }, schedulingProposal: settings };
  state.checksum = createHash('sha256').update(JSON.stringify(state)).digest('hex');
  const runFile = path.join(project, '.polyforge', 'local', 'runs', 'run.json'); mkdirSync(path.dirname(runFile), { recursive: true }); writeFileSync(runFile, JSON.stringify(state));
  const requests = tickets.map((ticket, i) => ({ requestId: `r${i + 1}`, ticketId: ticket.id, projectId: 'local', deliveryKey: 'run', role: 'development', pool: 'pool' }));
  writeDocument(path.join(schedulingRoot(project), 'deliveries', 'run', 'state.json'), { revision: 1, requests }, 0);
  const models = [{ agentId: 'worker', model: 'model', vendor: 'vendor', seats: ['development'] }];
  return { project, home, release, models, requests };
}

