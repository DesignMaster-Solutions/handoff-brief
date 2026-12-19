import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBrief } from '../src/brief.js';
import { createGraphClient } from '../src/graph.js';

// Seen live on December 19, 2026: the preview API answered atlassianUserContent with this error and the whole brief was lost.
const DOWN = { errors: [{ message: 'An operation is not implemented: In evaluation not implemented yet' }, { message: "The field at path '/graphStore/cypherQueryV2' was declared as a non null type" }] };
const conn = (...nodes) => ({ edges: nodes.map((node) => ({ node })), pageInfo: { hasNextPage: false } });
const PAGE = { __typename: 'ConfluencePage', id: 'pg1', title: 'Runbook', webUrl: 'https://x/1' };

async function briefWith(failing) {
  const request = async (query) => {
    if (query.includes(failing)) return DOWN;
    if (query.includes('atlassianUserAssignedJiraWorkItems')) return { data: { atlassianUserAssignedJiraWorkItems: conn(
      { __typename: 'JiraWorkItem', id: 'i1', key: 'OPS-1', summary: 'Close the month', status: { name: 'To Do', statusCategory: { key: 'new' } } }) } };
    if (query.includes('atlassianUserContent')) return { data: { atlassianUserContent: conn(PAGE) } };
    if (query.includes('customQuery')) return { data: { customQuery: conn() } };
    if (/jiraWorkItemComments|confluencePageContributors/.test(query)) return { data: { o0: conn() } };
    return { data: { [query.match(/\{ (\w+)\(/)[1]]: conn() } };
  };
  return buildBrief(await createGraphClient(request).personGraph({ accountId: 'p', name: 'Priya' }), new Date('2026-12-19T12:00:00Z'));
}

test('created pages unreadable: the open work still comes, with a warning', async () => {
  const b = await briefWith('atlassianUserContent');
  assert.deepEqual(b.workItems.map((w) => w.key), ['OPS-1']);
  assert.ok(b.warnings.some((w) => w.startsWith('Pages they created: ')), JSON.stringify(b.warnings));
  assert.ok(!/non null type/.test(b.warnings.join()), 'the manager reads the cause, not its GraphQL echo');
});

test('comments unreadable: nobody is called the only one on the item', async () => {
  const b = await briefWith('jiraWorkItemComments');
  assert.deepEqual([b.workItems[0].reasons, b.workItems[0].risk], [['comments could not be read'], 'medium']);
  assert.ok(b.warnings.some((w) => w.startsWith('Comments: ')));
});

test('co-authors unreadable: nobody is called the only author', async () => {
  const b = await briefWith('confluencePageContributors');
  assert.deepEqual([b.pages[0].reasons, b.pages[0].risk], [['co-authors could not be read'], 'medium']);
  assert.ok(b.warnings.some((w) => w.startsWith('Page co-authors: ')));
});
