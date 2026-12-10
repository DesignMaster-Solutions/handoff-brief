import test from 'node:test';
import assert from 'node:assert/strict';
import { casesFrom, replay } from '../scripts/public-jira-backtest.mjs';

const u = (key) => ({ key, displayName: key.toUpperCase() });
const issue = {
  id: '1', key: 'X-1',
  fields: {
    summary: 's', reporter: u('rep'),
    comment: { comments: [
      { author: u('bob'), created: '2026-03-01T00:00:00Z' },
      { author: u('bob'), created: '2026-03-02T00:00:00Z' },
      { author: u('late'), created: '2026-06-01T00:00:00Z' }, // after the handoff: must not count
    ] },
  },
  changelog: { histories: [
    { created: '2026-01-01T00:00:00Z', items: [{ field: 'assignee', from: null, to: 'ann', toString: 'ANN' }] },
    { created: '2026-05-01T00:00:00Z', items: [{ field: 'assignee', from: 'ann', fromString: 'ANN', to: 'bob', toString: 'BOB' }] },
  ] },
};

test('only person-to-person reassignments become cases', () => {
  const cs = casesFrom(issue, new Date('2025-12-01'));
  assert.equal(cs.length, 1);
  assert.equal(cs[0].from, 'ann');
});

test('replay sees only what existed before the handoff and scores the real taker', () => {
  const [c] = casesFrom(issue, new Date('2025-12-01'));
  const r = replay(issue, c);
  assert.equal(r.suggested, 'BOB');
  assert.equal(r.hit, true);
  assert.equal(r.takerHadTrace, true);
  assert.equal(r.reporterHit, false);
});

test('a comment written after the handoff is not evidence', () => {
  const later = structuredClone(issue);
  later.fields.comment.comments = [{ author: u('late'), created: '2026-06-01T00:00:00Z' }];
  later.fields.reporter = null;
  const [c] = casesFrom(later, new Date('2025-12-01'));
  const r = replay(later, c);
  assert.equal(r.suggested, null);
  assert.equal(r.risk, 'high');
});
