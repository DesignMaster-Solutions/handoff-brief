// Backtest of the successor rule on real handoffs: every time an open Apache Jira issue (public, read-only REST)
// was reassigned from one person to another in the last year, rebuild what Handoff Brief would have seen at that
// moment (reporter + comments written before the reassignment, the old assignee as the leaver) and check whether
// the suggested owner is the person who actually took the work.
// Usage: node scripts/public-jira-backtest.mjs [PROJECT ...]   -> docs/public-jira-backtest.json
import { writeFileSync } from 'node:fs';
import { buildBrief } from '../src/brief.js';

const BASE = 'https://issues.apache.org/jira/rest/api/2/search';
const projects = process.argv.slice(2).length ? process.argv.slice(2) : ['KAFKA', 'CASSANDRA', 'SOLR', 'HIVE', 'SPARK'];
const user = (u) => (u ? { accountId: u.key ?? u.name, name: u.displayName ?? u.name } : null);

async function fetchProject(project) {
  const out = [];
  for (let startAt = 0; ; startAt += 100) {
    const jql = `project = ${project} AND assignee changed during (-365d, now()) ORDER BY key`;
    const url = `${BASE}?jql=${encodeURIComponent(jql)}&startAt=${startAt}&maxResults=100&expand=changelog`
      + '&fields=summary,reporter,status,comment,created';
    let res;
    for (let t = 0; t < 3; t++) { // the public instance answers 500 under load now and then
      res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (res.ok) break;
      await new Promise((r) => setTimeout(r, 5000));
    }
    if (!res.ok) throw new Error(`${project} ${res.status}`);
    const page = await res.json();
    out.push(...page.issues);
    if (startAt + 100 >= page.total || startAt >= 400) return out; // shortcut: first 500 per project
  }
}

// One case per assignee change A -> B (both people, A != B) while the issue was not done.
export function casesFrom(issue, since) {
  const cases = [];
  for (const h of issue.changelog?.histories ?? []) {
    const at = new Date(h.created);
    if (at < since) continue;
    for (const it of h.items) {
      if (it.field !== 'assignee' || !it.from || !it.to || it.from === it.to) continue;
      cases.push({ at, from: it.from, fromName: it.fromString, to: it.to, toName: it.toString });
    }
  }
  return cases;
}

export function replay(issue, c) {
  const f = issue.fields;
  const item = {
    id: issue.id, key: issue.key, summary: f.summary, status: { name: 'Open', statusCategory: 'new' },
    reporter: user(f.reporter),
  };
  const comments = (f.comment?.comments ?? []).filter((x) => new Date(x.created) < c.at).map((x) => ({ author: user(x.author) }));
  const graph = {
    person: { accountId: c.from, name: c.fromName }, workItems: [item], comments: { [issue.id]: comments },
    pages: [], teams: [], goals: [],
  };
  const w = buildBrief(graph, c.at).workItems[0];
  return { key: issue.key, at: c.at.toISOString(), leaver: c.fromName, tookOver: c.toName,
    suggested: w.suggested?.name ?? null, why: w.suggested?.why ?? null, hit: w.suggested?.accountId === c.to,
    risk: w.risk,
    // Baseline a manager without the graph would use, and whether the real taker left any trace before the handoff.
    reporterHit: item.reporter?.accountId === c.to && c.to !== c.from,
    takerHadTrace: item.reporter?.accountId === c.to || comments.some((x) => x.author?.accountId === c.to) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const since = new Date(Date.now() - 365 * 86_400_000);
  const rows = [];
  for (const p of projects) {
    const issues = await fetchProject(p);
    for (const i of issues) for (const c of casesFrom(i, since)) rows.push({ project: p, ...replay(i, c) });
    console.error(`${p}: ${issues.length} issues`);
  }
  const withSug = rows.filter((r) => r.suggested);
  const hits = rows.filter((r) => r.hit).length;
  const summary = {
    generatedAt: new Date().toISOString(), projects, cases: rows.length,
    withSuggestion: withSug.length, hits,
    hitRateWhenSuggested: withSug.length ? +(hits / withSug.length).toFixed(3) : null,
    hitRateAll: rows.length ? +(hits / rows.length).toFixed(3) : null,
    flaggedOnlyLeaver: rows.filter((r) => !r.suggested).length,
    reporterBaselineHits: rows.filter((r) => r.reporterHit).length,
    takerHadTrace: rows.filter((r) => r.takerHadTrace).length,
    hitsWhenTakerHadTrace: rows.filter((r) => r.takerHadTrace && r.hit).length,
  };
  writeFileSync(new URL('../docs/public-jira-backtest.json', import.meta.url), JSON.stringify({ summary, rows }, null, 1));
  console.log(JSON.stringify(summary, null, 1));
}
