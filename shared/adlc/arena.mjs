import { createHash } from 'node:crypto';

const text = value => typeof value === 'string' && value.trim().length > 0;

// Use the private execution reference to conceal the mapping. Reverse the order
// for the second reader and map both ballots back to the same drafts for the PM.
function reversed({ authorExecution }, peer) {
  if (!text(authorExecution)) throw new Error('Missing first draft execution');
  const bit = createHash('sha256').update(authorExecution).digest()[0] & 1;
  return Boolean(bit) !== peer;
}

export function validateArenaRubric(rubric) {
  if (!Array.isArray(rubric) || rubric.length < 3 || rubric.length > 6 || !rubric.every(text))
    throw new Error('Supply the pinned rubric as 3-6 strings');
}

export function blindArenaPacket(source, peer = false) {
  const { rubric, draftA, draftB } = source;
  validateArenaRubric(rubric);
  if (![draftA?.text, draftB?.text].every(text)) throw new Error('Both anonymous drafts need text');
  const [left, right] = reversed(source, peer) ? [draftB, draftA] : [draftA, draftB];
  return { rubric: [...rubric], left: left.text, right: right.text };
}

export function arenaFeedback(source, reports) {
  const { rubric } = blindArenaPacket(source);
  const drafts = { draft_a: { total: 0, feedback: [] }, draft_b: { total: 0, feedback: [] } };
  const votes = reports.map((report, index) => {
    const order = reversed(source, index === 1) ? ['draft_b', 'draft_a'] : ['draft_a', 'draft_b'];
    const totals = ['left', 'right'].map((side, i) => {
      const { scores, feedback } = report?.[side] ?? {};
      if (!Array.isArray(scores) || scores.length !== rubric.length || !text(feedback) ||
          !scores.every(score => Number.isInteger(score) && score >= 0 && score <= 10))
        throw new Error('Each draft needs feedback and one integer score (0-10) per rubric item');
      const total = scores.reduce((sum, score) => sum + score, 0);
      const draft = drafts[order[i]];
      draft.total += total;
      draft.feedback.push({ scores, feedback });
      return total;
    });
    if (totals[0] === totals[1]) return 'tie';
    return totals[0] > totals[1] ? order[0] : order[1];
  });
  const difference = drafts.draft_a.total - drafts.draft_b.total;
  const preferred = difference === 0 ? null : difference > 0 ? 'draft_a' : 'draft_b';
  return { rubric, drafts, votes, disagreement: new Set(votes).size > 1, preferred, needsPmDecision: !preferred };
}

export function paperclipArenaSource(run) {
  const attempt = id => run.nodeStates[id]?.attempts?.at(-1);
  const read = (id, kind) => {
    const output = attempt(id)?.output;
    return output?.adlcProductMethods?.[kind] ?? output?.[kind];
  };
  const scope = read('classify-scope', 'product_scope') ?? read('classify-scope', 'scope_record');
  return { rubric: scope?.rubric, authorExecution: attempt('candidate-a')?.actor?.executionId,
    draftA: read('candidate-a', 'draft_a'), draftB: read('candidate-b', 'draft_b') };
}
