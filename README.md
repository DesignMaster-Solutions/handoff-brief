# Handoff Brief

When someone on a business team goes on leave, changes role or leaves, their work does not leave with a list.
It sits in Jira work items nobody else watches, in Confluence pages only they wrote, in teams and goals the
manager has to rebuild from memory. Handoff Brief is a Forge app for Jira that asks the **Teamwork Graph** what one
person owns and touches, and turns it into a handoff the manager can act on in minutes:

- every open work item assigned to them, with a risk (overdue, due within 7 days, nobody else works on it);
- every Confluence page they created or own, flagged when they are the only author;
- the teams and goals they are part of;
- for each item, the **suggested new owner** and the graph evidence behind it (commented on it, reported it,
  co-wrote the page, same team);
- an **Approve** button per work item that reassigns it, and a **Publish in Confluence** button that writes the
  handoff page.

The same brief is available in Rovo: the **Handoff Brief** agent answers "Prepare the handoff for Priya Nair" and can
publish the page after the user confirms.

**December 19 fix:** work due today was listed as overdue (high risk) for a manager in São Paulo at 21:30, because
"today" was the UTC date. It is now the calendar day of the Jira user asking, and the brief says so if that time zone
cannot be read. Items with 25 or more recent comments are named, since only the first 25 feed the suggested owner.
Both cases are in `test/user-day.test.js` and failed before the fix.

**One failed read no longer costs the brief (December 19):** the Teamwork Graph preview started answering
`atlassianUserContent` and `atlassianUserGoalsAndProjects` with "not implemented yet" on our demo site, and the page
showed only that error. Now only the assigned work is required. Any other read that fails becomes a warning, pages
still come from the ownership traversal, and an item whose comments or co-authors were not read is never labeled
"only the leaver" (`test/read-failures.test.js`; live result in `docs/brief-with-failed-reads.png`).

## Devpost

https://devpost.com/software/handoff-brief (Codegeist 2026, Apps for Business Teams, bonus Best apps with Teamwork Graph integration).

## Demo video

[Handoff Brief running live in Jira, 2:56](https://youtu.be/29UZRuHsuu0), recorded December 2, 2026: screen
recording of the installed Forge app on `dms-release-gate.atlassian.net`. The brief for Priya Nair, the Approve that
reassigns a work item in Jira, then the Handoff Brief Rovo agent answering from the same Teamwork Graph reads
(file: `video/live/demo-live.mp4`; recording `video/live/raw.mp4`, cut `video/live/cut.mp4`, narration
`video/live/narration.txt`). The Goals read shows the site's Teamwork Graph error on screen, as the app reports it.

Earlier walkthrough, https://youtu.be/CxrLldAqXUE (2:48): Priya Nair, of a Finance Operations team, is going on leave. The brief, the approval
that reassigns OPS-1 to Leo Martins, the handoff page in Confluence and the Rovo agent, all on the demo site
`dms-release-gate.atlassian.net`. Narration is a synthesized voice.

## Checked against a year of real handoffs

The suggested owner is the part a manager has to trust, so I replayed the rule on handoffs that really happened.
`scripts/public-jira-backtest.mjs` reads the public Apache Jira (read-only REST, five projects: Kafka, Cassandra,
Solr, Hive, Spark) and finds every time an open issue was reassigned from one person to another between December
2025 and December 2026. For each one it rebuilds what Handoff Brief would have seen at that moment (the reporter and
only the comments written before the reassignment, the old assignee as the person leaving), runs the production
`buildBrief`, and checks whether the suggested owner is the person who actually took the work.

- **297 real handoffs.** When the person who took over had left any trace on the item before (114 cases), the brief
  suggested exactly that person **68 times (60%)**.
- Over all 297, the suggestion matched 68 times; "give it back to the reporter", the default a manager uses without
  the graph, matched 41.
- **92 items had nobody but the leaver on them**: the brief marks those high risk with "nobody found: pick one"
  instead of guessing.
- 183 takers had never touched the item before (mostly a contributor picking up an issue). No item-level evidence
  can predict them; in the app, Teamwork Graph team membership is the signal for that case, and Apache Jira has no
  teams, so this replay gives that evidence no points.

Limits: an open-source tracker, not a business team; the first 500 issues per project with a reassignment in the
year; reassignment is used as "who took over", whether it was a leave or a re-plan. Per-case results with the issue
key, the leaver, the taker and the evidence: `docs/public-jira-backtest.json`. Run: `node scripts/public-jira-backtest.mjs`.

## How the Teamwork Graph API is used

All reads run inside Forge as the user who opens the app (`api.asUser().requestTeamworkGraph`), so every row is
permission-filtered: a manager only sees what they can already see. Raw `cypherQuery` is refused for new apps
("use a persisted query via customQuery"), so the app uses the two supported paths:

| What | Teamwork Graph call |
|---|---|
| Work assigned to the person | curated `atlassianUserAssignedJiraWorkItems` (status, due date, reporter) |
| Who commented on each open item | curated `jiraWorkItemComments`, one aliased request for all items |
| Pages they created | curated `atlassianUserContent(roles: [CREATED])` |
| Who else wrote those pages | curated `confluencePageContributors` |
| Pages they own and their co-authors | persisted Cypher `owned-pages-coauthors`: `(user)-[:atlassian_user_owns_confluence_page]->(page)<-[:atlassian_user_contributed_to_confluence_page]-(coauthor)` |
| Their teams and teammates | persisted Cypher `teammates`: `(user)-[:atlassian_user_is_in_atlassian_team]->(team)<-[:atlassian_user_is_in_atlassian_team]-(member)` |
| Goals and projects | curated `atlassianUserGoalsAndProjects(roles: [OWNS, CONTRIBUTES])` |

### The two persisted Cypher queries

They live on Atlassian's side, so this is the only copy of their text. Both were registered for this app
(`ari:cloud:ecosystem::app/54d32e01-8c8d-45a0-a7d8-6bfe81dac761`) on 5 Nov 2026 with
`POST /gateway/api/twg/cypher-queries`, each with one required parameter `userId` of type `ARI`; both answered 201,
version 1, status `active`. The keys are in `QUERY_KEYS` in `src/graph.js` and the app runs them with `customQuery`.
`src/graph.js` reads each row by its RETURN names, so a new registration must keep them (`t`, `m` and `p`, `c`).

`teammates`, key `aeab7437-a8cb-462b-a126-3ea722937d97`:

```cypher
MATCH (u:AtlassianUser {ari: $userId})-[:atlassian_user_is_in_atlassian_team]->(t:AtlassianTeam)<-[:atlassian_user_is_in_atlassian_team]-(m:AtlassianUser) RETURN t, m
```

`owned-pages-coauthors`, key `fd3362ee-7b48-44ea-900c-75f424b8dbe4`:

```cypher
MATCH (u:AtlassianUser {ari: $userId})-[:atlassian_user_owns_confluence_page]->(p:ConfluencePage)<-[:atlassian_user_contributed_to_confluence_page]-(c:AtlassianUser) RETURN p, c
```

Request body, one per query:

```json
{ "appId": "<your app ARI>", "name": "teammates", "cypher": "<the text above>",
  "paramsSchema": [{ "name": "userId", "type": "ARI", "required": true }] }
```

In our test the endpoint answered 401 to an API token and 201 to the logged-in browser session of the site admin, so
we sent it from the browser on the site (`fetch('/gateway/api/twg/cypher-queries', { method: 'POST', credentials: 'include', ... })`).
If you `forge register` your own copy, register both queries for your app ID and put the returned `queryKey` values
in `QUERY_KEYS`.

Every GraphQL operation is named `dmsco_<operation>`, as the API requires.

The scoring is plain code (`src/brief.js`), not a model: a comment on the item is worth 3 points per comment, being the
reporter 2, co-writing the page 3, being in the same team 1. The person who is leaving is never suggested. Same graph
in, same brief out; Rovo only explains the result.

## For judges

1. Open the [installation link](https://developer.atlassian.com/console/install/54d32e01-8c8d-45a0-a7d8-6bfe81dac761?signature=AYABeB5COXBXHeAKvfr4WTLY7egAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBX8t4A9K2D79tH5GXmOIMdwAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDMphVUmQqGjdF4Pu7QIBEIA7rO%2FmQRetVyjMxR4JuBZG9npTmej75LN51jvhlJ8ztIUTe5C%2FMZlg%2F31Egwl69W8s5ArZ5P9uXUnUn3gAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgHV9WHDrqIja%2BMQ%2BRAFo%2F0cAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMrijNcn%2BTQBTPDYEEAgEQgDvuw%2FjEeAUP0XBtvhbQ6IS1X9VbiRwh5VcG00B8lOL2f1hhj87iZIFF7JLQePDRhoeAI1YJuhnMa6Ci0QAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAQySa0raapt8Rc05aAmWySQAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAwjn0tIEvM5jNVqXg8CARCAO3nzsf5ii0WnOu0j1aGterPDC2oy1WfIGZTd9RDwiWblJoPu7Vmr8KJFw51vVaI3WBrPqzykB37L4SVIAgAAAAAMAAAQAAAAAAAAAAAAAAAAADWS9fl%2FE0fvkhM3sgxHYGr%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJRK55HTya8tFRee5ewGv2wKEHslIDuG%2FeTNn7YIDS4B9zg9DnZTYYKQ9%2FTBl6cx7VMdVaaesCkGEfn%2ByyhlmCwT%2F0%3D&product=jira) and install Handoff Brief on a Jira Cloud site (installing apps with Teamwork
   Graph scopes needs an organization admin). Install it in Confluence too when asked, for the handoff page.
2. In Jira, open **Apps > Handoff Brief**, pick a person in **Person**. The first time, Forge asks you to allow
   access on your behalf.
3. Approve a suggested owner on any work item (it is reassigned in Jira), then pick a space and **Publish in
   Confluence**.
4. In Rovo, change the agent to **Handoff Brief** and ask "Prepare the handoff for <name>".

On a site where you are the only user, pick yourself: the brief lists your open work and pages, and the new owner
says "nobody found", because the graph has nobody else next to those items. To see a suggestion, invite one colleague
and have them comment on one of your work items; once the Teamwork Graph has the comment, the brief suggests them
("commented 1x"). If your site has no teams or goals, or the graph refuses one of the reads, the brief says which
part could not be read and still lists the work and the pages. The read stops at 100 rows per traversal (open work,
pages, teams, goals); someone with more gets the first 100 and a line saying the brief is cut, never a shorter list
that looks complete. The same lines open the Confluence page, so the record the team keeps says what is missing.

Demo data: `scripts/seed-demo.mjs` creates the Finance Operations project (OPS), the work items and the pages used in
the video, in three phases (admin, the person leaving, a teammate), each with its own API token.

## Run

```bash
npm install
npm test                 # rules and graph parsing, no site needed
forge register && forge deploy && forge install --product jira && forge install --product confluence
```

Runs on Atlassian: no external egress, no storage outside Jira and Confluence. Scopes: `read:graph:*` for the
object types above, `read:jira-work`, `read:jira-user`, `write:jira-work` (reassign), `read:space:confluence`
and `write:page:confluence` (handoff page).

Built by Design Master Solutions LLC for Codegeist 2026 (Apps for Business Teams, Teamwork Graph). MIT.
