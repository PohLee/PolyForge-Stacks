import assert from 'node:assert/strict';
import test from 'node:test';
import { pack as product } from '../shared/adlc/index.mjs';
import { pack as creative } from '../shared/adlc-creative-team/index.mjs';
import { decisions, labels, ownerCopy, replyLabels } from '../runtime/owner-language.mjs';

for (const pack of [product, creative]) test(pack.id + ' decisions and actions have owner wording', () => {
  for (const graph of pack.graphs) for (const node of graph.nodes) {
    if (node.type !== 'decision') continue;
    const ref = graph.id + '@' + graph.version + '/' + node.id;
    assert.ok(decisions.get(node.id)?.trim(), ref);
    const localized = ownerCopy('zh-CN');
    assert.ok(localized.title(node.id)?.trim(), ref + ' missing Chinese title');
    for (const id of node.outcomes)
      assert.ok(localized.option({ id }, node.id).label?.trim(), ref + '/' + id + ' missing Chinese label');
    for (const outcome of node.outcomes) assert.ok(labels.get(outcome)?.trim(), ref + '/' + outcome);
  }
});

test('confirmation labels follow locale without changing verdict identifiers', () => {
  assert.deepEqual(replyLabels('en-GB'), { confirm: 'Confirm', decline: 'Decline' });
  assert.notEqual(replyLabels('zh-CN').confirm, 'Confirm');
});
