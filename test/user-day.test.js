import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBrief } from '../src/brief.js';
import { createGraphClient } from '../src/graph.js';

const graph = (dueAt) => ({
  person: { accountId: 'p', name: 'Priya' }, comments: {}, pages: [], teams: [], goals: [],
  workItems: [{ id: 'i1', key: 'OPS-1', summary: 'x', dueAt, status: { name: 'To Do', statusCategory: 'NEW' }, reporter: { accountId: 'r', name: 'Rui' } }],
});

test('work due today is not overdue at 21:30 in Sao Paulo, when UTC is already tomorrow', () => {
  const b = buildBrief(graph('2026-11-30'), new Date('2026-12-01T00:30:00Z'), 'America/Sao_Paulo');
  assert.deepEqual(b.workItems[0].reasons, ['due today']);
  assert.equal(b.workItems[0].risk, 'medium');
});

test('in Tokyo the day turns before UTC', () => {
  const b = buildBrief(graph('2026-11-30'), new Date('2026-11-30T16:00:00Z'), 'Asia/Tokyo');
  assert.deepEqual(b.workItems[0].reasons, ['overdue 1 day']);
});

test('an item whose comments fill the read is named in a warning', async () => {
  const none = { edges: [], pageInfo: { hasNextPage: false } };
  const request = async (query) => {
    if (query.includes('atlassianUserAssignedJiraWorkItems')) return { data: { atlassianUserAssignedJiraWorkItems: { edges: [
      { node: { __typename: 'JiraWorkItem', id: 'i1', key: 'OPS-1', status: { name: 'To Do', statusCategory: { key: 'new' } } } }], pageInfo: { hasNextPage: false } } } };
    if (query.includes('jiraWorkItemComments')) return { data: { o0: { edges: Array.from({ length: 25 }, () => ({ node: { author: { accountId: 'a', name: 'Ana' } } })) } } };
    if (query.includes('customQuery')) return { data: { customQuery: none } };
    return { data: { [query.match(/\{ (\w+)\(/)[1]]: none } };
  };
  const g = await createGraphClient(request).personGraph({ accountId: 'p', name: 'Priya' });
  assert.ok(g.warnings.some((w) => /^Comments: /.test(w) && /OPS-1/.test(w)), JSON.stringify(g.warnings));
});
