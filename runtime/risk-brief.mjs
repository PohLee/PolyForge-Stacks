// Presentation policy only. Existing decision rules still determine authority.
export const riskGuide = [
  'Before asking anyone to accept or downgrade risk, waive a check, defer technical debt or allow an exception, prepare a risk brief in their language.',
  'Each item needs id, risk (failure scenario), impact, affected (users, data and scope), safeguards, evidence (verified references), residualRisk, approveEffect (including checks removed), declineEffect, recommendation, rationale, approver (required role), whyAsked and started (boolean).',
  'For started work also give workDone, missedApprovalImpact and retest (what to rerun or why unnecessary). Never backdate consent.',
  'Route engineering decisions to the assigned engineer. Do not substitute the owner. Explain any valid escalation.',
  'Reconcile every ID and the total against the actual plan. Show each item and allow separate decisions. Never apply a partial answer as blanket approval.',
  'If facts, scope or authority are unclear, collect evidence first. Do not ask for approval or treat silence as consent.',
].join(' ');

const fields = [
  ['id', 'Item', '\u4e8b\u9879'], ['risk', 'What could go wrong', '\u53ef\u80fd\u53d1\u751f\u4ec0\u4e48\u95ee\u9898'],
  ['impact', 'Consequences', '\u53ef\u80fd\u540e\u679c'], ['affected', 'Who and what is affected', '\u53d7\u5f71\u54cd\u7684\u7528\u6237\u3001\u6570\u636e\u548c\u8303\u56f4'],
  ['safeguards', 'Protections', '\u9632\u62a4\u63aa\u65bd'], ['evidence', 'Evidence', '\u9a8c\u8bc1\u4f9d\u636e'],
  ['residualRisk', 'Remaining risk', '\u5269\u4f59\u98ce\u9669'], ['approveEffect', 'If approved', '\u6279\u51c6\u7684\u5f71\u54cd'],
  ['declineEffect', 'If declined', '\u62d2\u7edd\u7684\u5f71\u54cd'], ['recommendation', 'Recommendation', '\u5efa\u8bae'],
  ['rationale', 'Why', '\u5efa\u8bae\u7406\u7531'], ['approver', 'Responsible reviewer', '\u5ba1\u6279\u8d23\u4efb\u4eba'],
  ['whyAsked', 'Why your decision is needed', '\u4e3a\u4ec0\u4e48\u9700\u8981\u4f60\u51b3\u5b9a'],
];
const late = [
  ['workDone', 'Already done', '\u5df2\u6267\u884c\u5de5\u4f5c'], ['missedApprovalImpact', 'Effect of missed approval', '\u6f0f\u6279\u5f71\u54cd'],
  ['retest', 'Checks to repeat or why none', '\u8865\u6d4b\u8981\u6c42\u6216\u65e0\u9700\u8865\u6d4b\u7684\u7406\u7531'],
];

export function riskRequired(node, outcome) {
  return ['verification-exception', 'authorize-tech-debt', 'g5'].includes(node) ||
    outcome === 'exception';
}

export function riskSummary(item, locale) {
  if (typeof item?.started !== 'boolean') throw Error('Risk brief needs started (true or false). ' + riskGuide);
  const zh = /^zh(?:-|_|$)/i.test(locale);
  const rows = item.started ? fields.concat(late) : fields;
  const missing = rows.filter(([key]) => typeof item[key] !== 'string' ||
    !item[key].trim() || /^(?:tbd|todo|unknown|n\/a|[-?]+|\u5f85\u5b9a|\u672a\u77e5)$/i.test(item[key].trim()));
  if (missing.length) throw Error('Complete risk brief before requesting approval: ' + missing.map(([key]) => key).join(', '));
  return rows.map(([key, en, cn]) => (zh ? cn + '\uff1a' : en + ': ') + item[key].trim()).join('\n');
}

// Scheduler plans name the middle tier "medium". Older risk lists name it "normal". Both hosts list both.
export const middleRiskTiers = Object.freeze(['normal', 'medium']);
const riskTiers = Object.freeze(['low', ...middleRiskTiers, 'high']);

export function normalTicketIds(plan) {
  if (!Array.isArray(plan?.tickets) || !plan.tickets.length) throw Error('A technical ticket plan is required');
  const ids = new Set();
  for (const ticket of plan.tickets) {
    if (!ticket || typeof ticket.id !== 'string' || !ticket.id.trim() || ids.has(ticket.id) ||
        !riskTiers.includes(ticket.riskLevel ?? ticket.risk))
      throw Error('Each planned ticket needs a unique ID and a risk classification');
    ids.add(ticket.id);
  }
  return plan.tickets.filter(t => middleRiskTiers.includes(t.riskLevel ?? t.risk)).map(t => t.id);
}

export function checkBatch(brief, expected, locale) {
  if (!Array.isArray(brief?.items) || !brief.items.length) throw Error('Supply individual risk items');
  const ids = brief.items.map(item => item?.id);
  const missing = expected.filter(id => !ids.includes(id));
  const extra = ids.filter(id => !expected.includes(id));
  if (brief.count !== expected.length || ids.length !== expected.length ||
      new Set(ids).size !== ids.length || missing.length || extra.length)
    throw Error('Risk scope mismatch. Expected ' + expected.length + ', received ' + ids.length +
      '. Missing: ' + missing.join(', ') + '. Unexpected: ' + extra.join(', ') + '. Check duplicates and declared count.');
  const items = brief.items.map(item => ({ id: item.id, summary: riskSummary(item, locale) }));
  // A partial reply is a draft for routing, never a workflow verdict.
  const choices = brief.choices ?? {};
  if (typeof choices !== 'object' || Array.isArray(choices) ||
      Object.entries(choices).some(([id, reply]) => !expected.includes(id) || !['accept', 'decline', 'defer'].includes(reply)))
    throw Error('Use only planned IDs and accept, decline or defer');
  return { count: items.length, items: items.map(row => ({ ...row,
    choice: Object.hasOwn(choices, row.id) ? choices[row.id] : 'pending' })), approved: false };
}
