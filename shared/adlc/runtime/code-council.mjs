import { createHash } from 'node:crypto';
import { independentModels } from '../review-diversity.mjs';

export const councilSeats = ['council-a', 'council-b', 'council-c'];
export const opinionKind = seat => 'code_review_' + seat.slice(-1);
export const publisher = 'publish-code-council';
export const councilGraph = graph => graph.id === 'implementation' && ['0.1.14', '0.1.15', '0.1.16', '0.1.17'].includes(graph.version);
const requireFact = (ok, message) => { if (!ok) throw new Error(message); };
const text = s => typeof s === 'string' && !!s.trim();
const digest = s => createHash('sha256').update(s).digest('hex');

export function checkSubject(pr) {
  requireFact(/^[\w.-]+\/[\w.-]+$/.test(pr?.repository) && pr.repository.split('/').every(p => !['.','..'].includes(p)) &&
    Number.isSafeInteger(pr.pullNumber) && pr.pullNumber > 0 && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(pr.headSha), 'Expected an exact GitHub PR head');
}
export function checkOpinion(row, pr, seat) {
  checkSubject(pr);
  requireFact(row?.seat === seat && ['repository','pullNumber','headSha'].every(k => row[k] === pr[k]), 'Juries opinion must match the seat and exact PR');
  requireFact(Number.isInteger(row.score) && row.score >= 0 && row.score <= 10 && text(row.summary) && row.summary.length <= 2000 &&
    Array.isArray(row.findings) && row.findings.length <= 10 && row.findings.every(f => text(f) && f.length <= 1000),
    'Supply a score (0-10), review summary and findings with file and line references');
  return row;
}
export function councilReport(runId, pr, members) {
  checkSubject(pr);
  const reviewers = members.map(m => m?.reviewer);
  requireFact(members.length === 3 && reviewers.every(r => text(r?.agentId) && text(r.executionId) && text(r.model)) &&
    ['agentId','executionId'].every(key => new Set(reviewers.map(r => r[key])).size === 3) && independentModels(reviewers),
    'Require three independently executed, verified model seats');
  const sections = members.map(({ opinion, reviewer }, i) => {
    const seat = councilSeats[i];
    checkOpinion(opinion, pr, seat);
    // Indent every line, including reviewer-supplied Markdown, as literal evidence.
    const literal = s => s.replace(/\r\n?/g, '\n').split('\n').map(line => '    ' + line).join('\n');
    return ['### ' + seat + ' (' + opinion.score + '/10)', literal(reviewer.vendor + ' / ' + reviewer.model +
      ' | ' + reviewer.agentId + ' | ' + reviewer.executionId), literal(opinion.summary), 'Findings',
      literal(opinion.findings.length ? opinion.findings.join('\n\n') : 'None reported.')].join('\n\n');
  });
  const body = ['## PolyForge Juries implementation PR review', 'Reviewed commit `' + pr.headSha + '`.',
    ...sections, '<!-- polyforge-council ' + digest(runId) + ' -->'].join('\n\n');
  requireFact(Buffer.byteLength(body) < 64000, 'Juries report exceeds the PR review limit');
  return { body, digest: digest(body) };
}
export function checkReceipt(receipt, pr, report) {
  requireFact(receipt?.digest === report.digest && receipt.headSha === pr.headSha && Number.isSafeInteger(receipt.reviewId) &&
    receipt.reviewId > 0 && typeof receipt.url === 'string' &&
    receipt.url.toLowerCase() === 'https://github.com/' + pr.repository.toLowerCase() + '/pull/' + pr.pullNumber + '#pullrequestreview-' + receipt.reviewId,
    'Expected the published review receipt for the exact Juries report');
}
export function checkLivePull(pull, pr) {
  requireFact(pull?.number === pr.pullNumber && pull.state === 'open' && pull.head?.sha === pr.headSha &&
    pull.base?.repo?.full_name?.toLowerCase() === pr.repository.toLowerCase(), 'Project PR is closed, moved or has a different head');
}
export function observedReceipt(row, pr, report) {
  requireFact(row?.state === 'COMMENTED' && row.commit_id === pr.headSha && row.body === report.body, 'Published PR review differs');
  const receipt = { headSha: pr.headSha, digest: report.digest, reviewId: row.id, url: row.html_url };
  checkReceipt(receipt, pr, report);
  return receipt;
}

// GitHub permits one pending review per publisher and PR. Resume it after a lost response.
// Do not send another POST on an ambiguous error; the next attempt lists durable GitHub state.
export async function publishCouncilReview(pr, report, request) {
  checkSubject(pr);
  checkLivePull(await request('GET', ''), pr);
  async function matching() {
    let pending;
    for (let page = 1;; page++) {
      const rows = await request('GET', '/reviews?per_page=100&page=' + page);
      for (const row of rows) if (row.body === report.body && row.commit_id === pr.headSha) {
        if (row.state === 'COMMENTED') return row;
        if (row.state === 'PENDING') pending = row;
      }
      if (rows.length < 100) return pending;
    }
  }
  const existing = await matching();
  if (existing?.state === 'COMMENTED') return observedReceipt(existing, pr, report);
  const pending = existing ?? await request('POST', '/reviews', { commit_id: pr.headSha, body: report.body });
  requireFact(pending.state === 'PENDING' && pending.commit_id === pr.headSha && pending.body === report.body &&
    Number.isSafeInteger(pending.id) && pending.id > 0, 'Unexpected pending GitHub review');
  checkLivePull(await request('GET', ''), pr);
  const concurrent = await matching();
  if (concurrent?.state === 'COMMENTED') {
    if (concurrent.id !== pending.id) await request('DELETE', '/reviews/' + pending.id);
    return observedReceipt(concurrent, pr, report);
  }
  await request('POST', '/reviews/' + pending.id + '/events', { event: 'COMMENT', body: report.body });
  return observedReceipt(await request('GET', '/reviews/' + pending.id), pr, report);
}
